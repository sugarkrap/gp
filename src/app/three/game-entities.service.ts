import { Injectable, inject } from '@angular/core';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkeleton } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { retargetClip } from './animation-retarget';
import { propAnimationToClip, fetchPropAnimation, ease } from './prop-clip';
import {
   canonicalBone,
   UPPER_BODY_BONES,
   LOWER_BODY_BONES,
   UPPER_LEFT_BONES,
   UPPER_RIGHT_BONES,
   LOWER_LEFT_BONES,
   LOWER_RIGHT_BONES,
} from './bone-names';
import type { EasingType } from '../common/models/prop-animation.model';
import type { PropAnimation } from '../common/models/prop-animation.model';
import { GameSceneService } from './game-scene.service';
import { AssetRegistryService } from '../common/services/asset-registry.service';
import { GraphicsService } from './world/graphics.service';
import type {
   ParsedMapObject,
   ParsedMapSpawner,
} from '../common/models/map.model';
import { IntelligentCubeEntity } from './entities/intelligent-cube.entity';
import { StaticEntity } from './entities/static-entity';
import {
   worldObbsFromCollision,
   worldObbFromLocal,
   worldCapsuleFromLocal,
   worldRampFromLocal,
   type WorldShape,
} from './static-bounds';
import {
   isBox,
   isCapsule,
   isTriangle,
} from '../common/models/bounding-box.model';
import type {
   BoundingShape,
   CollisionFile,
   PropCamera,
} from '../common/models/bounding-box.model';

/** A named, runtime-togglable collision shape entry. */
interface StaticBoundEntry {
   shape: WorldShape;
   /** Runtime enabled flag — initialized from `BoundingShape.enabled`, togglable via API. */
   enabled: boolean;
   /** Display name of the scene object that owns this shape. */
   modelName: string;
   /** Collision shape name (from `BoundingShape.name`), or empty for auto-AABB fallback. */
   shapeName: string;
   /** Spawn ID for props whose bounds are updated at runtime. */
   spawnId?: string;
}

/**
 * A camera mount point for a spawned model, usable by the FPS controller.
 * `cam` holds the model-local position/quaternion authored in the prop-camera tool.
 */
export interface MountPoint {
   cam: PropCamera;
   modelRoot: THREE.Group;
   spawnId: string;
}

/**
 * A standalone scene camera placed via the editor Spawn→Camera tool.
 * Referenced by name alone (no model prefix) in game scripts.
 */
export interface SceneCamera {
   /** The unique name given by the author (the object's `name` field). */
   name: string;
   /** World position of the camera viewpoint. */
   position: THREE.Vector3;
   /** World orientation — forward is −Z. */
   quaternion: THREE.Quaternion;
   spawnId: string;
}

/** Minimal contract shared by all entity types. */
export interface GameEntity {
   readonly group: THREE.Group;
   readonly isStatic: boolean;
   update(
      delta: number,
      getFloor: (x: number, z: number) => number,
      playerPos: THREE.Vector3,
   ): void;
   dispose(): void;
}

/** Metadata + Three.js group for a spawned scene object. */
export interface SpawnEntry {
   id: string;
   name: string;
   type: string;
   color: string;
   group: THREE.Group;
   /** Asset registry definition id so animation clips can be shared across instances. */
   defId?: string;
   /** Local-space AABB for accurate ray intersection (non-rotated, tight fit). */
   localBbox?: THREE.Box3;
   /** Cached inverse of matrixWorld for static entries (avoids per-frame invert). */
   _invMatrixWorld?: THREE.Matrix4;
   /** Cheap fingerprint to detect matrix changes for cache invalidation. */
   _matrixHash?: number;
   /** Raw collision data so bounds can be rebaked when the prop moves. */
   collisionData?: CollisionFile;
   /** ID of the prop/model this prop is currently mounted to, if any. */
   mountedTo?: string;
   /** Whether this spawn should contribute static collision bounds.
    *  Script-spawned props with `collision: false` set this to `false`. */
   collisionEnabled?: boolean;
   /** Physics simulation flags. */
   physics?: { position?: boolean; rotation?: boolean; weight?: number };
   /** Linear velocity for position physics (m/s, world space). */
   physicVelocity?: THREE.Vector3;
   /** Angular velocity for rotation physics (axis×speed, rad/s, world space). */
   physicAngularVelocity?: THREE.Vector3;
   /** True while the prop is sleeping: simulation is skipped until contact,
    *  an impulse, or an external transform wakes it. */
   physicsAsleep?: boolean;
   /** Seconds the prop has been at rest; sleeps once this passes the threshold. */
   physicsSleepTimer?: number;
   /** Pose snapshot taken on falling asleep, used to detect external moves. */
   physicsSleepPos?: THREE.Vector3;
}

/** Metadata + Three.js group for a spawner entity. */
export interface EntityEntry {
   id: string;
   name: string;
   type: string;
   group: THREE.Group;
   /** Local-space AABB for accurate ray intersection (non-rotated, tight fit). */
   localBbox?: THREE.Box3;
   /** Cached inverse of matrixWorld (avoids per-frame invert). */
   _invMatrixWorld?: THREE.Matrix4;
   /** Cheap fingerprint to detect matrix changes for cache invalidation. */
   _matrixHash?: number;
}

@Injectable({ providedIn: 'root' })
export class GameEntitiesService {
   private readonly sceneSvc = inject(GameSceneService);
   private readonly registry = inject(AssetRegistryService);
   private readonly gfxSvc = inject(GraphicsService);

   constructor() {
      this.gfxSvc.roughnessNormal$.subscribe((on) =>
         this.applyRoughnessNormal(on),
      );
   }

   private _spawnEntries: SpawnEntry[] = [];
   private _entities: GameEntity[] = [];
   private _entityEntries: EntityEntry[] = [];
   /**
    * Named, runtime-togglable collision shapes for every spawned static obstacle.
    * Use `setShapeEnabled()` to toggle individual shapes from a game script.
    */
   private _staticBoundEntries: StaticBoundEntry[] = [];
   /** Cached flat array rebuilt whenever an entry's enabled flag changes. */
   private _staticBoundsCache: WorldShape[] | null = null;
   /**
    * All camera mounts authored in the prop-camera tool, across all loaded
    * models. Used to find mount candidates near the player.
    */
   private _mountPoints: MountPoint[] = [];
   /**
    * Standalone scene cameras placed via the editor Spawn→Camera tool.
    * Referenced by name alone (no model prefix) by game scripts.
    */
   private _sceneCameras: SceneCamera[] = [];
   /**
    * IDs of models spawned via spawnByName (script-managed). These are
    * character models that track the player, so their collision bounds
    * must not be registered as static obstacles.
    */
   private _scriptSpawnIds = new Set<string>();
   /** All spawners keyed by name — used for player spawn-point lookup. */
   private _spawnerRegistry = new Map<
      string,
      { position: THREE.Vector3; rotationY: number }
   >();
   private static readonly _tmpMountPos = new THREE.Vector3();

   /**
    * Registered `game.animate.onEvent` callbacks.
    * Outer key: clip name. Inner key: marker name. Value: set of callbacks.
    */
   private readonly _markerListeners = new Map<
      string,
      Map<string, Set<() => void>>
   >();

   /**
    * Subscribe to a named animation marker event. `callback` is called every
    * time the playhead crosses `markerName` within `clipName` during runtime
    * playback. Returns an unsubscribe function.
    */
   onAnimationEvent(
      clipName: string,
      markerName: string,
      callback: () => void,
   ): () => void {
      let byClip = this._markerListeners.get(clipName);
      if (!byClip) {
         byClip = new Map();
         this._markerListeners.set(clipName, byClip);
      }
      let set = byClip.get(markerName);
      if (!set) {
         set = new Set();
         byClip.set(markerName, set);
      }
      set.add(callback);
      return () => set!.delete(callback);
   }

   get animationsReady(): Promise<void> {
      return this.registry.animationsReady;
   }

   get spawnEntries(): readonly SpawnEntry[] {
      return this._spawnEntries;
   }
   get entityEntries(): readonly EntityEntry[] {
      return this._entityEntries;
   }
   get entities(): readonly GameEntity[] {
      return this._entities;
   }
   get staticBounds(): readonly WorldShape[] {
      if (!this._staticBoundsCache) {
         this._staticBoundsCache = this._staticBoundEntries
            .filter((e) => e.enabled)
            .map((e) => e.shape);
      }
      return this._staticBoundsCache;
   }

   /**
    * Enable or disable a named collision shape at runtime.
    * `modelName` is the scene-object's display name; `shapeName` is the
    * name given to the shape in the bounds editor.
    * Returns `true` when at least one matching shape was found.
    */
   setShapeEnabled(
      modelName: string,
      shapeName: string,
      enabled: boolean,
   ): boolean {
      let found = false;
      for (const e of this._staticBoundEntries) {
         if (e.modelName === modelName && e.shapeName === shapeName) {
            e.enabled = enabled;
            found = true;
         }
      }
      if (found) this._staticBoundsCache = null;
      return found;
   }
   get mountPoints(): readonly MountPoint[] {
      return this._mountPoints;
   }
   get sceneCameras(): readonly SceneCamera[] {
      return this._sceneCameras;
   }

   /**
    * Parsed-GLTF cache keyed by encoded URL. Each model file is fetched and
    * parsed once; every spawn gets its own instance via _instantiateGltfScene.
    */
   private readonly _gltfCache = new Map<string, Promise<GLTF>>();
   private readonly _gltfLoader = new GLTFLoader();

   private _loadGltfCached(encodedUrl: string): Promise<GLTF> {
      const cached = this._gltfCache.get(encodedUrl);
      if (cached) return cached;
      const p: Promise<GLTF> = this._gltfLoader.loadAsync(encodedUrl);
      this._gltfCache.set(encodedUrl, p);
      // Don't poison the cache with a failed load.
      p.catch(() => this._gltfCache.delete(encodedUrl));
      return p;
   }

   /**
    * Clone the cached scene for one spawn. The node graph and skeletons are
    * cloned, and materials are cloned per instance (scripts mutate them via
    * `prop.set('texture', ...)` and the roughness/normal toggle). Geometries
    * and textures stay shared so the GPU uploads each asset only once across
    * all instances of a model.
    */
   private _instantiateGltfScene(source: THREE.Group): THREE.Group {
      const inst = cloneSkeleton(source) as THREE.Group;
      const cloned = new Map<THREE.Material, THREE.Material>();
      const cloneMat = (m: THREE.Material): THREE.Material => {
         let c = cloned.get(m);
         if (!c) {
            c = m.clone();
            cloned.set(m, c);
         }
         return c;
      };
      inst.traverse((node: THREE.Object3D) => {
         const mesh = node as THREE.Mesh;
         if (!mesh.isMesh) return;
         mesh.material = Array.isArray(mesh.material)
            ? mesh.material.map(cloneMat)
            : cloneMat(mesh.material);
      });
      return inst;
   }

   /**
    * Instantiate a PropLight definition and attach it under a prop root.
    * Shared by the spawn pipeline (collision-file lights) and the runtime
    * prop light API (`game.prop.addLight` / `prop.add('light', ...)`).
    */
   attachPropLight(
      root: THREE.Group,
      l: import('../common/models/prop-light.model').PropLight,
   ): THREE.Light {
      let threeLight: THREE.Light;
      if (l.type === 'point') {
         threeLight = new THREE.PointLight(
            new THREE.Color(l.color),
            l.intensity,
            l.range ?? 10,
            1.4,
         );
      } else {
         const dl = new THREE.DirectionalLight(
            new THREE.Color(l.color),
            l.intensity,
         );
         const target = new THREE.Object3D();
         const off = l.targetOffset ?? [0, -1, 0];
         target.position.set(
            l.position[0] + off[0],
            l.position[1] + off[1],
            l.position[2] + off[2],
         );
         root.add(target);
         dl.target = target;
         // Kept for removal and position/targetOffset updates via the prop
         // light API.
         dl.userData['_dlTarget'] = target;
         dl.userData['_dlOffset'] = off;
         threeLight = dl;
      }
      threeLight.name = l.name;
      threeLight.position.set(l.position[0], l.position[1], l.position[2]);
      this.setPropLightAnimation(root, threeLight, l);
      root.add(threeLight);
      return threeLight;
   }

   private static readonly _waterZonePlaneGeo = (() => {
      const g = new THREE.PlaneGeometry(1, 1);
      g.rotateX(-Math.PI / 2);
      return g;
   })();

   private static readonly _waterZoneCircleGeo = (() => {
      const g = new THREE.CircleGeometry(0.5, 48);
      g.rotateX(-Math.PI / 2);
      return g;
   })();

   /**
    * Create a horizontal plane mesh for each authored water zone, parent them
    * to the model root, and register them in `root.userData['waterZoneMeshes']`
    * (a `Map<string, THREE.Mesh>`) so `propSetWaterZoneEnabled` can find them.
    */
   attachWaterZones(
      root: THREE.Group,
      zones: import('../common/models/water-zone.model').PropWaterZone[],
   ): void {
      const meshMap = new Map<string, THREE.Mesh>();
      for (const zone of zones) {
         const mat = new THREE.MeshBasicMaterial({
            color: 0x3399ff,
            transparent: true,
            opacity: 0.35,
            side: THREE.DoubleSide,
            depthWrite: false,
         });
         const geo = zone.shape === 'circle'
            ? GameEntitiesService._waterZoneCircleGeo
            : GameEntitiesService._waterZonePlaneGeo;
         const mesh = new THREE.Mesh(geo, mat);
         mesh.name = zone.name;
         mesh.position.set(zone.position[0], zone.position[1], zone.position[2]);
         mesh.rotation.y = zone.rotation;
         mesh.scale.set(zone.size[0], 1, zone.size[1]);
         mesh.visible = zone.enabled;
         root.add(mesh);
         meshMap.set(zone.name, mesh);
      }
      root.userData['waterZoneMeshes'] = meshMap;
   }

   /** Toggle a water zone plane on a prop by zone name. Pass `''` for all zones. */
   setWaterZoneEnabled(root: THREE.Group, zoneName: string, enabled: boolean): boolean {
      const meshMap = root.userData['waterZoneMeshes'] as Map<string, THREE.Mesh> | undefined;
      if (!meshMap) return false;
      if (!zoneName) {
         let found = false;
         for (const mesh of meshMap.values()) { mesh.visible = enabled; found = true; }
         return found;
      }
      const mesh = meshMap.get(zoneName);
      if (!mesh) return false;
      mesh.visible = enabled;
      return true;
   }

   /** Update colour/opacity of a water zone mesh. Pass `''` for all zones. */
   setWaterZoneColor(
      root: THREE.Group,
      zoneName: string,
      options: { color?: number | string; opacity?: number },
   ): boolean {
      const meshMap = root.userData['waterZoneMeshes'] as Map<string, THREE.Mesh> | undefined;
      if (!meshMap) return false;
      const apply = (mesh: THREE.Mesh) => {
         const mat = mesh.material as THREE.MeshBasicMaterial;
         if (options.color !== undefined) mat.color.set(options.color as THREE.ColorRepresentation);
         if (options.opacity !== undefined) mat.opacity = options.opacity;
      };
      if (!zoneName) {
         let found = false;
         for (const mesh of meshMap.values()) { apply(mesh); found = true; }
         return found;
      }
      const mesh = meshMap.get(zoneName);
      if (!mesh) return false;
      apply(mesh);
      return true;
   }

   /** Find a light under a prop root by its authored/assigned name. */
   findPropLight(root: THREE.Group, name: string): THREE.Light | undefined {
      let found: THREE.Light | undefined;
      root.traverse((node: THREE.Object3D) => {
         if (found) return;
         const light = node as THREE.Light;
         if (light.isLight && light.name === name) found = light;
      });
      return found;
   }

   /**
    * Apply (or clear) intensity-animation settings on a prop light and keep
    * the root's `animLights` registry — read by the per-frame flame driver in
    * `updateAnimations` — in sync. Omitted fields keep their current values.
    */
   setPropLightAnimation(
      root: THREE.Group,
      light: THREE.Light,
      settings: {
         intensityAnimation?: import('../common/models/prop-light.model').IntensityAnimation;
         intensityAnimMin?: number;
         intensityAnimMax?: number;
         intensityAnimSpeed?: number;
      },
   ): void {
      if (settings.intensityAnimMin !== undefined)
         light.userData['animMin'] = settings.intensityAnimMin;
      if (settings.intensityAnimMax !== undefined)
         light.userData['animMax'] = settings.intensityAnimMax;
      if (settings.intensityAnimSpeed !== undefined)
         light.userData['animSpeed'] = settings.intensityAnimSpeed;

      const mode =
         settings.intensityAnimation ??
         (light.userData['intensityAnim'] as
            | import('../common/models/prop-light.model').IntensityAnimation
            | undefined) ??
         'none';
      const animLights =
         (root.userData['animLights'] as THREE.Light[] | undefined) ?? [];

      if (mode === 'none') {
         delete light.userData['intensityAnim'];
         root.userData['animLights'] = animLights.filter((x) => x !== light);
         return;
      }

      light.userData['intensityAnim'] = mode;
      if (light.userData['animMin'] === undefined)
         light.userData['animMin'] = 0;
      if (light.userData['animMax'] === undefined)
         light.userData['animMax'] = light.intensity * 2.5;
      if (light.userData['animSpeed'] === undefined)
         light.userData['animSpeed'] = 1.0;
      if (!animLights.includes(light)) {
         animLights.push(light);
         root.userData['animLights'] = animLights;
      }
   }

   /** Detach and dispose a prop light (and a directional light's target). */
   removePropLight(root: THREE.Group, light: THREE.Light): void {
      const animLights =
         (root.userData['animLights'] as THREE.Light[] | undefined) ?? [];
      root.userData['animLights'] = animLights.filter((x) => x !== light);
      const target = light.userData['_dlTarget'] as
         | THREE.Object3D
         | undefined;
      if (target) target.parent?.remove(target);
      light.parent?.remove(light);
      light.dispose();
   }

   async spawnObjects(objects: ParsedMapObject[]): Promise<void> {
      const texLoader = new THREE.TextureLoader();
      const modelPromises: Promise<void>[] = [];

      for (const obj of objects) {
         const root = new THREE.Group();
         root.position.set(obj.position.x, obj.position.y, obj.position.z);
         root.rotation.set(obj.rotation.x, obj.rotation.y, obj.rotation.z);
         const sc = obj.scale ?? { x: 1, y: 1, z: 1 };
         root.scale.set(sc.x, sc.y, sc.z);

         if (obj.kind === 'mesh' && obj.type === 'model') {
            const useBaked = !!obj.bakedModelUrl;
            const modelUrl =
               obj.bakedModelUrl ??
               obj.modelUrl ??
               this.registry.objects().find((o) => o.id === obj.defId)
                  ?.modelUrl;
            if (!modelUrl) continue;
            root.userData['spawnId'] = obj.id;
            this.sceneSvc.scene.add(root);
            this._spawnEntries.push({
               id: obj.id,
               name: obj.name,
               type: obj.type,
               color: obj.color,
               defId: obj.defId,
               group: root,
               collisionEnabled: !this._scriptSpawnIds.has(obj.id),
               ...(obj.physics ? {
                  physics: { ...obj.physics },
                  ...(obj.physics.position ? { physicVelocity: new THREE.Vector3() } : {}),
                  ...(obj.physics.rotation ? { physicAngularVelocity: new THREE.Vector3() } : {}),
               } : {}),
            });
            modelPromises.push(
               (async () => {
                  const encodedUrl = modelUrl
                     .split('/')
                     .map((s) => encodeURIComponent(s))
                     .join('/');
                  let gltf: GLTF;
                  try {
                     gltf = await this._loadGltfCached(encodedUrl);
                  } catch (err) {
                     console.warn(
                        '[Game] Failed to load model',
                        modelUrl,
                        err,
                     );
                     return;
                  }
                  // Per-spawn instance of the cached, shared asset.
                  const instScene = this._instantiateGltfScene(gltf.scene);
                  {
                        const roughNormalOn = this.gfxSvc.roughnessNormal();
                        instScene.traverse((node: THREE.Object3D) => {
                           const mesh = node as THREE.Mesh;
                           if (mesh.isMesh) {
                              mesh.castShadow = true;
                              mesh.receiveShadow = true;
                              const mats = Array.isArray(mesh.material)
                                 ? mesh.material
                                 : [mesh.material];
                              for (const m of mats) {
                                 const std = m as THREE.MeshStandardMaterial;
                                 if (!std.isMeshStandardMaterial) continue;
                                 std.userData['_normalMap'] =
                                    std.normalMap ?? null;
                                 std.userData['_roughnessMap'] =
                                    std.roughnessMap ?? null;
                                 if (!roughNormalOn) {
                                    std.normalMap = null;
                                    std.roughnessMap = null;
                                    std.needsUpdate = true;
                                 }
                              }
                           }
                           node.userData['spawnId'] = obj.id;
                        });
                        this.fixMaterialTransparency(instScene);
                        root.add(instScene);
                        // Keep a reference to the GLTF scene for animation mixer creation.
                        root.userData['gltfScene'] = instScene;
                        // Cache an AABB for cheap ray-box intersection in getFacingObject.
                        root.userData['bbox'] = new THREE.Box3().setFromObject(
                           root,
                        );
                        const entry = this._spawnEntries.find(
                           (e) => e.id === obj.id,
                        );
                        if (entry) {
                           entry.localBbox = this._localBboxFromGroup(root);
                           this._cacheInvMatrix(entry);
                        }
                        // Cache clips so scripts can play them by name via game.animate().
                        if (gltf.animations?.length) {
                           // Copy: the cached gltf is shared across instances.
                           root.userData['clips'] = [
                              ...gltf.animations,
                           ] as THREE.AnimationClip[];
                        }

                        // Also copy externally-loaded clips from sibling instances
                        // of the same model definition so props share animations.
                        const siblingClips: THREE.AnimationClip[] = [];
                        const seen = new Set<string>(
                           (
                              root.userData['clips'] as
                                 | THREE.AnimationClip[]
                                 | undefined
                           )?.map((c) => c.name) ?? [],
                        );
                        for (const e of this._spawnEntries) {
                           if (e.defId === obj.defId && e.group !== root) {
                              const clips = e.group.userData['clips'] as
                                 | THREE.AnimationClip[]
                                 | undefined;
                              for (const c of clips ?? []) {
                                 if (!seen.has(c.name)) {
                                    seen.add(c.name);
                                    siblingClips.push(c);
                                 }
                              }
                           }
                        }
                        if (siblingClips.length) {
                           const cached =
                              (root.userData['clips'] as
                                 | THREE.AnimationClip[]
                                 | undefined) ?? [];
                           root.userData['clips'] = [
                              ...cached,
                              ...siblingClips,
                           ];
                        }

                        if (useBaked) {
                           // Baked model already has rotation/scale in geometry;
                           // only apply position. Scale defaults to 1,1,1.
                           root.rotation.set(0, 0, 0);
                           root.scale.set(1, 1, 1);
                        }

                        // Fused clips (layered) take precedence, then a single prop clip,
                        // then an embedded clip.
                        if (!useBaked && obj.fusedAnimationIds?.length) {
                           const mixer = new THREE.AnimationMixer(instScene);
                           root.userData['mixer'] = mixer;
                           void Promise.all(
                              obj.fusedAnimationIds.map((id) =>
                                 fetchPropAnimation(id),
                              ),
                           ).then((anims) => {
                              for (const anim of anims) {
                                 if (!anim) continue;
                                 mixer
                                    .clipAction(propAnimationToClip(anim))
                                    .setLoop(THREE.LoopRepeat, Infinity)
                                    .play();
                              }
                           });
                        } else if (!useBaked && obj.propAnimationId) {
                           void fetchPropAnimation(obj.propAnimationId).then(
                              (anim) => {
                                 if (!anim) return;
                                 const mixer = new THREE.AnimationMixer(
                                    instScene,
                                 );
                                 mixer
                                    .clipAction(propAnimationToClip(anim))
                                    .setLoop(THREE.LoopRepeat, Infinity)
                                    .play();
                                 root.userData['mixer'] = mixer;
                              },
                           );
                        } else if (
                           !useBaked &&
                           obj.animationClip &&
                           gltf.animations &&
                           gltf.animations.length > 0
                        ) {
                           const clip = gltf.animations.find(
                              (a) => a.name === obj.animationClip,
                           );
                           if (clip) {
                              const mixer = new THREE.AnimationMixer(
                                 instScene,
                              );
                              // Retarget remaps bone names and drops Z-up position/scale tracks.
                              mixer
                                 .clipAction(retargetClip(instScene, clip))
                                 .play();
                              // Store mixer on the root so it can be updated
                              root.userData['mixer'] = mixer;
                           }
                        }

                        // Load collision bounds → world-space shapes + camera mounts.
                        // Await this as part of the model-load promise so that mount
                        // points are registered before spawnObjects/spawnByName resolves.
                        const collisionUrl = encodedUrl.replace(
                           /\.gltf$/,
                           '.collision.json',
                        );
                        let data: CollisionFile | null = null;
                        try {
                           const r = await fetch(collisionUrl);
                           data = r.ok
                              ? ((await r.json()) as CollisionFile)
                              : null;
                        } catch {
                           // no collision file — proceed without bounds
                        }
                        {
                              root.updateWorldMatrix(true, false);
                              // If the collision file has user-authored shapes, derive a
                              // tight local AABB from them. This avoids the stale/oversized
                              // auto-generated `bounds` field, which caused false positives
                              // in getFacingObject when the stored AABB was much larger than
                              // the visible mesh.
                              const entry = this._spawnEntries.find(
                                 (e) => e.id === obj.id,
                              );
                              if (entry) {
                                 entry.collisionData = data ?? undefined;
                                 if (data?.boxes?.length) {
                                    const shapeBbox = this._bboxFromShapes(
                                       data.boxes,
                                    );
                                    if (shapeBbox && !shapeBbox.isEmpty()) {
                                       entry.localBbox = shapeBbox;
                                       this._cacheInvMatrix(entry);
                                    }
                                 }
                              }
                              // Only add static collision bounds for map objects, not
                              // script-spawned character models that follow the player.
                              if (!this._scriptSpawnIds.has(obj.id)) {
                                 this._pushStaticBounds(
                                    data,
                                    root.matrixWorld,
                                    obj.name,
                                    obj.id,
                                 );
                              }
                              // Always register camera mounts (needed for game.set('camera', ...)).
                              if (data?.cameras?.length) {
                                 for (const cam of data.cameras) {
                                    this._mountPoints.push({
                                       cam,
                                       modelRoot: root,
                                       spawnId: obj.id,
                                    });
                                 }
                              }
                              // Attach prop-tool lights as children of the model root.
                              if (data?.lights?.length) {
                                 for (const l of data.lights) {
                                    this.attachPropLight(root, l);
                                 }
                              }
                              // Attach prop-tool water zones as flat plane meshes.
                              if (data?.waterZones?.length) {
                                 this.attachWaterZones(root, data.waterZones);
                              }
                        }
                  }
               })(),
            );
            continue;
         } else if (obj.kind === 'mesh') {
            const size = 0.6;
            const geo =
               obj.type === 'cube'
                  ? new THREE.BoxGeometry(size, size, size)
                  : new THREE.SphereGeometry(size / 2, 16, 16);
            const mat = new THREE.MeshStandardMaterial({
               color: new THREE.Color(obj.color),
               roughness: 0.5,
            });
            if (obj.textureId) {
               const texDef = this.registry
                  .textures()
                  .find((t) => t.id === obj.textureId);
               if (texDef?.url) {
                  mat.map = texLoader.load(texDef.url, (t: THREE.Texture) => {
                     t.wrapS = t.wrapT = THREE.RepeatWrapping;
                  });
                  const normalMap = texDef.normalUrl
                     ? texLoader.load(texDef.normalUrl)
                     : null;
                  const roughnessMap = texDef.roughnessUrl
                     ? texLoader.load(texDef.roughnessUrl)
                     : null;
                  mat.userData['_normalMap'] = normalMap;
                  mat.userData['_roughnessMap'] = roughnessMap;
                  const on = this.gfxSvc.roughnessNormal();
                  mat.normalMap = on ? normalMap : null;
                  mat.roughnessMap = on ? roughnessMap : null;
               }
            }
            const mesh = new THREE.Mesh(geo, mat);
            mesh.position.y = size / 2;
            mesh.castShadow = true;
            mesh.receiveShadow = true;
            root.add(mesh);
         } else if (obj.kind === 'light') {
            const lightColor = new THREE.Color(obj.color);
            if (obj.type === 'light-point') {
               const light = new THREE.PointLight(
                  lightColor,
                  obj.intensity ?? 1.5,
                  obj.lightRange ?? 12,
                  1.4,
               );
               light.position.y = 1.2;
               root.add(light);
            } else {
               const dl = new THREE.DirectionalLight(
                  lightColor,
                  obj.intensity ?? 1.0,
               );
               dl.position.set(0, 3, 0);
               const target = new THREE.Object3D();
               target.position.set(0, 0, 0);
               root.add(target);
               dl.target = target;
               root.add(dl);
            }
         } else if (obj.kind === 'particle') {
            const COUNT = 80;
            const positions = new Float32Array(COUNT * 3);
            for (let i = 0; i < COUNT; i++) {
               positions[i * 3] = (Math.random() - 0.5) * 0.8;
               positions[i * 3 + 1] = Math.random() * 0.8;
               positions[i * 3 + 2] = (Math.random() - 0.5) * 0.8;
            }
            const geo = new THREE.BufferGeometry();
            geo.setAttribute(
               'position',
               new THREE.BufferAttribute(positions, 3),
            );
            root.add(
               new THREE.Points(
                  geo,
                  new THREE.PointsMaterial({
                     color: new THREE.Color(obj.color),
                     size: 0.08,
                     transparent: true,
                     opacity: 0.85,
                     depthWrite: false,
                  }),
               ),
            );
         } else if (obj.kind === 'camera') {
            // Standalone scene camera — register as a teleport waypoint; invisible at runtime.
            const camPos = root.position.clone();
            const euler = new THREE.Euler(
               obj.rotation.x,
               obj.rotation.y,
               obj.rotation.z,
               'YXZ',
            );
            const camQuat = new THREE.Quaternion().setFromEuler(euler);
            this._sceneCameras.push({
               name: obj.name,
               position: camPos,
               quaternion: camQuat,
               spawnId: obj.id,
            });
            // Don't add the root to the scene — no visible mesh needed at runtime.
            continue;
         }

         root.userData['spawnId'] = obj.id;
         root.traverse((child: THREE.Object3D) => {
            child.userData['spawnId'] = obj.id;
         });

         if (obj.rimLight) {
            const rimLight = new THREE.DirectionalLight(
               new THREE.Color(obj.rimColor ?? '#ffffff'),
               obj.rimIntensity ?? 0.8,
            );
            // Middle-bottom of the model, aimed straight up into it.
            rimLight.position.set(0, 0, 0);
            rimLight.target.position.set(0, 1, 0);
            rimLight.add(rimLight.target);
            root.add(rimLight);
         }

         this.sceneSvc.scene.add(root);
         // Cache an AABB for cheap ray-box intersection in getFacingObject.
         root.userData['bbox'] = new THREE.Box3().setFromObject(root);
         const localBbox = this._localBboxFromGroup(root);
         this._spawnEntries.push({
            id: obj.id,
            name: obj.name,
            type: obj.type,
            color: obj.color,
            group: root,
            localBbox,
         });
         const entry = this._spawnEntries[this._spawnEntries.length - 1];
         this._cacheInvMatrix(entry);
      }

      await Promise.all(modelPromises);
   }

   spawnEntities(spawners: ParsedMapSpawner[]): void {
      this.disposeEntities();
      this._spawnerRegistry.clear();

      for (const sp of spawners) {
         const pos = new THREE.Vector3(
            sp.position.x,
            sp.position.y,
            sp.position.z,
         );
         this._spawnerRegistry.set(sp.name, {
            position: pos,
            rotationY: sp.rotationY,
         });

         let entity: GameEntity | null = null;
         if (sp.entityType === 'intelligent-cube')
            entity = new IntelligentCubeEntity(pos);
         else if (sp.entityType === 'static') entity = new StaticEntity(pos);
         if (!entity) continue;

         entity.group.rotation.y = sp.rotationY;
         entity.group.traverse((child: THREE.Object3D) => {
            child.userData['entityId'] = sp.id;
         });

         if (sp.rimLight) {
            const rimLight = new THREE.DirectionalLight(
               new THREE.Color(sp.rimColor ?? '#ffffff'),
               sp.rimIntensity ?? 0.8,
            );
            // Middle-bottom of the model, aimed straight up into it.
            rimLight.position.set(0, 0, 0);
            rimLight.target.position.set(0, 1, 0);
            rimLight.add(rimLight.target);
            entity.group.add(rimLight);
         }

         this.sceneSvc.scene.add(entity.group);
         this._entities.push(entity);
         this._entityEntries.push({
            id: sp.id,
            name: sp.name,
            type: sp.entityType,
            group: entity.group,
            localBbox: this._localBboxFromGroup(entity.group),
         });
         const eEntry = this._entityEntries[this._entityEntries.length - 1];
         this._cacheInvMatrix(eEntry);
      }
   }

   /** Push overlapping dynamic entities apart. Call once per frame. */
   separate(minDist: number): void {
      for (let i = 0; i < this._entities.length - 1; i++) {
         for (let j = i + 1; j < this._entities.length; j++) {
            const a = this._entities[i];
            const b = this._entities[j];
            if (a.isStatic && b.isStatic) continue;
            const dx = b.group.position.x - a.group.position.x;
            const dz = b.group.position.z - a.group.position.z;
            const distSq = dx * dx + dz * dz;
            if (distSq === 0 || distSq >= minDist * minDist) continue;
            const dist = Math.sqrt(distSq);
            const push = minDist - dist;
            const nx = dx / dist;
            const nz = dz / dist;
            if (a.isStatic) {
               b.group.position.x += nx * push;
               b.group.position.z += nz * push;
            } else if (b.isStatic) {
               a.group.position.x -= nx * push;
               a.group.position.z -= nz * push;
            } else {
               a.group.position.x -= nx * push * 0.5;
               a.group.position.z -= nz * push * 0.5;
               b.group.position.x += nx * push * 0.5;
               b.group.position.z += nz * push * 0.5;
            }
         }
      }
   }

   /**
    * Find the nearest camera mount to `worldPos` within `maxDist` metres.
    * Returns null when no mount is in range.
    */
   findNearestMount(
      worldPos: THREE.Vector3,
      maxDist: number,
   ): MountPoint | null {
      let best: MountPoint | null = null;
      let bestDistSq = maxDist * maxDist;
      const tmp = GameEntitiesService._tmpMountPos;
      for (const mp of this._mountPoints) {
         tmp.set(mp.cam.position[0], mp.cam.position[1], mp.cam.position[2]);
         tmp.applyMatrix4(mp.modelRoot.matrixWorld);
         const distSq = worldPos.distanceToSquared(tmp);
         if (distSq < bestDistSq) {
            bestDistSq = distSq;
            best = mp;
         }
      }
      return best;
   }

   /**
    * Find a specific mount by model display name and camera name.
    * Used by `game.set('camera', 'ModelName/CameraName')`.
    */
   findMountByPath(modelName: string, cameraName: string): MountPoint | null {
      const entry = this._spawnEntries.find((e) => e.name === modelName);
      if (!entry) return null;
      return (
         this._mountPoints.find(
            (mp) => mp.spawnId === entry.id && mp.cam.name === cameraName,
         ) ?? null
      );
   }

   /**
    * Find a standalone scene camera by name.
    * Used by `game.set('camera', 'camera1')` (no model prefix).
    */
   findSceneCamera(name: string): SceneCamera | null {
      return this._sceneCameras.find((c) => c.name === name) ?? null;
   }

   /** Find a spawner by name, returning its world position and Y rotation. */
   findSpawner(
      name: string,
   ): { position: THREE.Vector3; rotationY: number } | null {
      return this._spawnerRegistry.get(name) ?? null;
   }

   /**
    * Find the THREE.Group of a spawned object by display name.
    * Used by `game.set('fps.controller.model', 'ModelName')`.
    */
   findGroupByName(name: string): THREE.Group | null {
      return this._spawnEntries.find((e) => e.name === name)?.group ?? null;
   }

   /** Find a spawned group by its unique instance ID (prop ID). */
   findGroupById(id: string): THREE.Group | null {
      return this._spawnEntries.find((e) => e.id === id)?.group ?? null;
   }

   /** Find a named bone (or any Object3D) within a spawned model's hierarchy. */
   findBone(modelName: string, boneName: string): THREE.Object3D | null {
      const group = this.findGroupByName(modelName);
      return group?.getObjectByName(boneName) ?? null;
   } /**
    * Play a named animation clip on a spawned model.
    * `target` can be a model display name or a prop instance ID.
    * Stops all currently playing actions on that model first.
    * Throws if the model or clip is not found.
    */
   playAnimation(
      target: string,
      clipName: string | string[],
      options?:
         | boolean
         | {
              duration?: number;
              easing?: EasingType;
              loop?: boolean;
              mustCompleteOnce?: boolean;
              blend?: boolean;
              immediate?: boolean;
              exclude?: string[];
              include?: string[];
              upperBodyAnimation?: boolean;
              lowerBodyAnimation?: boolean;
              upperRightAnimation?: boolean;
              upperLeftAnimation?: boolean;
              lowerRightAnimation?: boolean;
              lowerLeftAnimation?: boolean;
              blending?: Record<
                 string,
                 {
                    exclude?: string[];
                    include?: string[];
                    upperBodyAnimation?: boolean;
                    lowerBodyAnimation?: boolean;
                    upperRightAnimation?: boolean;
                    upperLeftAnimation?: boolean;
                    lowerRightAnimation?: boolean;
                    lowerLeftAnimation?: boolean;
                 }
              >;
              lazyApply?: boolean;
           },
   ): void {
      let group = this.findGroupById(target);
      let resolvedName = target;
      if (!group) {
         group = this.findGroupByName(target);
         if (group) {
            resolvedName =
               this._spawnEntries.find((e) => e.group === group)?.name ??
               target;
         }
      } else {
         resolvedName =
            this._spawnEntries.find((e) => e.id === target)?.name ?? target;
      }
      if (!group) {
         throw new Error(
            `[animate] No prop or model '${target}' found in the scene.`,
         );
      }
      let clips = group.userData['clips'] as THREE.AnimationClip[] | undefined;

      // If this instance has no clips, try to borrow from a sibling instance
      // of the same model definition (e.g. a prop spawned after loadAnimation).
      if (!clips?.length) {
         const entry = this._spawnEntries.find((e) => e.group === group);
         if (entry?.defId) {
            for (const e of this._spawnEntries) {
               if (e.defId === entry.defId && e.group !== group) {
                  const siblingClips = e.group.userData['clips'] as
                     | THREE.AnimationClip[]
                     | undefined;
                  if (siblingClips?.length) {
                     clips = [...siblingClips];
                     group.userData['clips'] = clips;
                     break;
                  }
               }
            }
         }
      }

      if (!clips?.length) {
         throw new Error(`[animate] '${resolvedName}' has no animations.`);
      }

      const processedOptions =
         typeof options === 'object' && options !== null ? options : null;

      const lockUntil = group.userData['mustCompleteLockUntil'] as
         | number
         | undefined;
      const now = performance.now();
      if (lockUntil && now < lockUntil) {
         group.userData['pendingAnimationRequest'] = {
            clipName,
            options,
         };
         return;
      }
      if (lockUntil && now >= lockUntil) {
         group.userData['mustCompleteLockUntil'] = undefined;
      }

      const isArray = Array.isArray(clipName);
      const clipNames = isArray ? clipName : [clipName];

      // Resolve all requested clips.
      const resolvedClips: THREE.AnimationClip[] = [];
      for (const cn of clipNames) {
         let c = clips.find((x) => x.name === cn);
         if (!c) {
            const entry = this._spawnEntries.find((e) => e.group === group);
            if (entry?.defId) {
               for (const e of this._spawnEntries) {
                  if (e.defId === entry.defId && e.group !== group) {
                     const siblingClips = e.group.userData['clips'] as
                        | THREE.AnimationClip[]
                        | undefined;
                     const siblingClip = siblingClips?.find(
                        (x) => x.name === cn,
                     );
                     if (siblingClip) {
                        clips.push(siblingClip);
                        c = siblingClip;
                        break;
                     }
                  }
               }
            }
         }
         if (!c) {
            const available = clips.map((x) => `'${x.name}'`).join(', ');
            throw new Error(
               `[animate] Clip '${cn}' not found on '${resolvedName}'. Available: ${available}`,
            );
         }
         resolvedClips.push(c);
      }

      // Resolve mixer (bound to gltfScene so retargeted tracks bind correctly).
      const gltfScene =
         (group.userData['gltfScene'] as THREE.Object3D | undefined) ?? group;
      let mixer = group.userData['mixer'] as THREE.AnimationMixer | undefined;
      if (!mixer) {
         mixer = new THREE.AnimationMixer(gltfScene);
         group.userData['mixer'] = mixer;
      }

      // Track every action that may still carry weight, so a new crossfade can
      // fade them ALL out from wherever they currently are (mid-tween included).
      let live = group.userData['liveActions'] as
         | Set<THREE.AnimationAction>
         | undefined;
      if (!live) {
         live = new Set<THREE.AnimationAction>();
         group.userData['liveActions'] = live;
      }

      // Helper to build effective clip for a given entry.
      const buildEffectiveClip = (
         clip: THREE.AnimationClip,
         opts: {
            include?: string[];
            exclude?: string[];
            upperBodyAnimation?: boolean;
            lowerBodyAnimation?: boolean;
            upperRightAnimation?: boolean;
            upperLeftAnimation?: boolean;
            lowerRightAnimation?: boolean;
            lowerLeftAnimation?: boolean;
         },
      ): THREE.AnimationClip => {
         const { include, exclude } = _resolveBodyPartFilters(gltfScene, opts);
         return include || exclude ? _filterClip(clip, include, exclude) : clip;
      };

      const applyLoopMode = (
         action: THREE.AnimationAction,
         loop: boolean,
      ): THREE.AnimationAction => {
         if (loop) {
            action.clampWhenFinished = false;
            return action.setLoop(THREE.LoopRepeat, Infinity);
         }
         action.clampWhenFinished = true;
         return action.setLoop(THREE.LoopOnce, 1);
      };

      const shouldLoop = processedOptions?.loop ?? true;

      // -- Blend mode: layer alongside existing clips without stopping them -----
      if (!isArray && processedOptions?.blend === true) {
         const effectiveClip = buildEffectiveClip(
            resolvedClips[0]!,
            processedOptions,
         );
         const action = applyLoopMode(
            mixer.clipAction(effectiveClip),
            shouldLoop,
         );
         if (!action.isRunning()) {
            action.reset().setEffectiveWeight(1).play();
         }
         live.add(action);
         return;
      }

      // Build actions for all clips (single or array).
      const namedActions =
         (group.userData['namedActions'] as
            | Map<string, THREE.AnimationAction>
            | undefined) ?? new Map<string, THREE.AnimationAction>();
      group.userData['namedActions'] = namedActions;

      const newActions: THREE.AnimationAction[] = [];
      for (let i = 0; i < resolvedClips.length; i++) {
         const clip = resolvedClips[i]!;
         const name = clipNames[i]!;

         // lazyApply: if this clip is already live, reuse its action so it
         // keeps playing without resetting to the beginning.
         if (processedOptions?.lazyApply) {
            const existing = namedActions.get(name);
            if (existing && live.has(existing)) {
               newActions.push(existing);
               continue;
            }
         }

         const blendEntry = processedOptions?.blending?.[name] ?? {};
         const merged: Parameters<typeof buildEffectiveClip>[1] = {
            include: processedOptions?.include,
            exclude: processedOptions?.exclude,
            upperBodyAnimation: processedOptions?.upperBodyAnimation,
            lowerBodyAnimation: processedOptions?.lowerBodyAnimation,
            upperRightAnimation: processedOptions?.upperRightAnimation,
            upperLeftAnimation: processedOptions?.upperLeftAnimation,
            lowerRightAnimation: processedOptions?.lowerRightAnimation,
            lowerLeftAnimation: processedOptions?.lowerLeftAnimation,
            ...blendEntry,
         };
         const effectiveClip = buildEffectiveClip(clip, merged);
         const action = applyLoopMode(
            mixer.clipAction(effectiveClip),
            shouldLoop,
         );
         namedActions.set(name, action);
         newActions.push(action);
      }

      // Resolve transition options. `immediate` forces a hard cut (no cross-fade)
      // regardless of any duration/easing -- used for snapping to poses.
      const immediate =
         typeof options === 'object' &&
         options !== null &&
         options.immediate === true;
      const opts = immediate
         ? null
         : options === true
           ? { duration: 300, easing: 'linear' as EasingType }
           : options && typeof options === 'object' && options.duration != null
             ? { duration: options.duration, easing: options.easing }
             : null;

      // Cancel any in-flight crossfade so it stops driving weights -- otherwise
      // its closure keeps tweening its own actions and, when it finishes, snaps
      // the model back to its (now stale) target, overriding this new call.
      const inflight = group.userData['animTween'] as
         | { cancelled: boolean }
         | undefined;
      if (inflight) inflight.cancelled = true;
      group.userData['animTween'] = undefined;

      const prevAction = group.userData['currentAction'] as
         | THREE.AnimationAction
         | undefined;

      const shouldCrossFade =
         opts &&
         ((isArray && live.size > 0) ||
            (!isArray && prevAction != null && prevAction !== newActions[0]));

      if (shouldCrossFade) {
         // Make sure every target action is playing, but keep its current weight
         // if it was already mid-fade so we tween from the real pose.
         for (const action of newActions) {
            if (!action.isRunning()) {
               action
                  .reset()
                  .setEffectiveWeight(0)
                  .setEffectiveTimeScale(1)
                  .play();
            }
            live.add(action);
         }

         const fadingOut = [...live]
            .filter((a) => !newActions.includes(a))
            .map((a) => ({ action: a, from: a.getEffectiveWeight() }));
         const newFromWeights = newActions.map((a) => ({
            action: a,
            from: a.getEffectiveWeight(),
         }));

         const token = { cancelled: false };
         group.userData['animTween'] = token;
         const startTime = performance.now();
         const { duration, easing } = opts;
         const tick = (): void => {
            if (token.cancelled) return;
            const t = Math.min((performance.now() - startTime) / duration, 1);
            const w = ease(easing, t);

            for (const { action, from } of newFromWeights) {
               action.setEffectiveWeight(from + (1 - from) * w);
            }
            for (const { action, from } of fadingOut) {
               action.setEffectiveWeight(from * (1 - w));
            }

            if (t < 1) {
               requestAnimationFrame(tick);
            } else {
               for (const { action } of fadingOut) {
                  action.stop();
                  live!.delete(action);
               }
               for (const { action } of newFromWeights) {
                  action.setEffectiveWeight(1);
               }
               group.userData['animTween'] = undefined;
            }
         };
         requestAnimationFrame(tick);
      } else {
         // Instant switch (no transition, or same/first action).
         mixer.stopAllAction();
         live.clear();
         for (const action of newActions) {
            action.reset().setEffectiveWeight(1).play();
            live.add(action);
         }
      }

      group.userData['currentAction'] = newActions[0];

      if (processedOptions?.mustCompleteOnce) {
         const clipDurationsMs = resolvedClips
            .map((clip) => (clip.duration || 0) * 1000)
            .filter((ms) => Number.isFinite(ms) && ms > 0);
         const firstCycleMs =
            clipDurationsMs.length > 0 ? Math.min(...clipDurationsMs) : 0;
         if (firstCycleMs > 0) {
            group.userData['mustCompleteLockUntil'] =
               performance.now() + firstCycleMs;
         }
      }
   }

   /**
    * Load a model from the asset registry by display name and spawn it into
    * the scene. Used by the preload pipeline and `game.loadModel()`.
    * Throws if the name is not found in the registry.
    */
   /**
    * Load animation clips from the registry for a named model.
    * Searches all animation entries for one that contains `clipName`,
    * fetches the GLTF, retargets the clip, and caches it on the group.
    * Safe to call multiple times — skips if the clip is already cached.
    */
   async loadAnimationForModel(
      modelName: string,
      clipName: string,
   ): Promise<void> {
      const def = this.registry.objects().find((o) => o.name === modelName);

      // Gather every spawned instance that belongs to this model definition.
      const targets: THREE.Group[] = [];
      for (const e of this._spawnEntries) {
         if (e.defId && e.defId === def?.id) {
            targets.push(e.group);
         }
      }

      // Fallback: a map object or loadModel() instance whose name matches directly.
      if (targets.length === 0) {
         const g = this.findGroupByName(modelName);
         if (g) targets.push(g);
      }

      if (targets.length === 0) {
         throw new Error(
            `[preload] Model '${modelName}' not found — declare it with loadModel() before loadAnimation().`,
         );
      }

      // Already cached on at least one instance?
      for (const g of targets) {
         const existing = g.userData['clips'] as
            | THREE.AnimationClip[]
            | undefined;
         if (existing?.find((c) => c.name === clipName)) return;
      }

      // ── Priority 1: prop animations ─────────────────────────────────────────
      if (def) {
         const r = await fetch(
            `/api/prop-animations?objectId=${encodeURIComponent(def.id)}`,
         );
         if (r.ok) {
            const data = (await r.json()) as { animations: PropAnimation[] };
            const propAnim = data.animations.find((a) => a.name === clipName);
            if (propAnim) {
               const clip = propAnimationToClip(propAnim);
               for (const g of targets) {
                  const cached =
                     (g.userData['clips'] as
                        | THREE.AnimationClip[]
                        | undefined) ?? [];
                  if (!cached.find((c) => c.name === clipName)) {
                     cached.push(clip);
                     g.userData['clips'] = cached;
                  }
               }
               return;
            }
         }
      }

      // ── Fallback: registry GLTF animations ──────────────────────────────────
      const entry = this.registry
         .animations()
         .find((a) => a.clips.includes(clipName));
      if (!entry) {
         throw new Error(
            `[preload] Animation clip '${clipName}' not found in prop animations or registry.`,
         );
      }
      const gltf = await new Promise<{ animations: THREE.AnimationClip[] }>(
         (resolve, reject) => {
            new GLTFLoader().load(
               entry.url,
               resolve as never,
               undefined,
               reject,
            );
         },
      );
      const rawClip = gltf.animations.find((a) => a.name === clipName);
      if (!rawClip) {
         throw new Error(
            `[preload] Clip '${clipName}' not found in '${entry.url}'.`,
         );
      }

      // Retarget once against the first target's scene; identical models share
      // the same rig, so the retargeted clip is valid for every instance.
      const gltfScene =
         (targets[0].userData['gltfScene'] as THREE.Object3D | undefined) ??
         targets[0];
      const retargeted = retargetClip(
         gltfScene as THREE.Object3D & { skeleton?: unknown },
         rawClip,
      );

      for (const g of targets) {
         const cached =
            (g.userData['clips'] as THREE.AnimationClip[] | undefined) ?? [];
         if (!cached.find((c) => c.name === clipName)) {
            cached.push(retargeted);
            g.userData['clips'] = cached;
         }
      }
   }

   async spawnByName(
      name: string,
      options?: {
         position?: { x: number; y: number; z: number };
         rotation?: { x: number; y: number; z: number };
      },
      instanceId?: string,
      withCollision = false,
   ): Promise<void> {
      const def = this.registry.objects().find((o) => o.name === name);
      if (!def) {
         throw new Error(
            `[loadModel] '${name}' not found in the asset registry. Check the name matches exactly what appears in the editor.`,
         );
      }
      const pos = options?.position ?? { x: 0, y: 0, z: 0 };
      const rot = options?.rotation ?? { x: 0, y: 0, z: 0 };
      const spawnId = instanceId ?? `script_${name}_${Date.now()}`;
      const spawnName = instanceId ?? name;
      // Mark this id so spawnObjects skips registering its collision bounds
      // unless the caller explicitly requested collision (e.g. spawnProp).
      if (!withCollision) {
         this._scriptSpawnIds.add(spawnId);
      }
      await this.spawnObjects([
         {
            id: spawnId,
            defId: def.id,
            type: def.type,
            category: def.category,
            kind: def.kind,
            name: spawnName,
            position: pos,
            rotation: rot,
            color: def.defaultColor ?? '#ffffff',
            textureId: def.textureId ?? null,
            modelUrl: def.modelUrl,
            intensity: 1,
            rimLight: false,
            rimColor: '#ffffff',
            rimIntensity: 0.8,
            shadow: false,
            shadowColor: '#000000',
            shadowDirection: 0,
            shadowOpacity: 0.5,
            shadowDistance: 1.5,
            shadowBaked: false,
            shadowBlur: 0,
         },
      ]);
   }

   /**
    * Compute a local-space AABB for a group by temporarily zeroing its world
    * transform. This gives a tight, non-rotated box that can be intersected in
    * local space for accurate ray-object tests.
    */
   /**
    * Convert a collision file's shapes to world-space entries and push them
    * into `_staticBoundEntries`. Handles per-shape `enabled` defaults and
    * falls back to the auto-generated AABB when no user shapes exist.
    */
   private _pushStaticBounds(
      data: CollisionFile | null,
      modelMatrix: THREE.Matrix4,
      modelName: string,
      spawnId?: string,
   ): void {
      if (!data) return;
      const shapes = data.boxes;
      if (Array.isArray(shapes) && shapes.length > 0) {
         for (const s of shapes as BoundingShape[]) {
            let worldShape: WorldShape | null = null;
            if (isCapsule(s))
               worldShape = worldCapsuleFromLocal(s, modelMatrix);
            else if (isBox(s)) worldShape = worldObbFromLocal(s, modelMatrix);
            else if (isTriangle(s))
               worldShape = worldRampFromLocal(s, modelMatrix);
            if (!worldShape) continue;
            this._staticBoundEntries.push({
               shape: worldShape,
               enabled: s.enabled !== false,
               modelName,
               shapeName: s.name ?? '',
               spawnId,
            });
         }
      } else if (data.bounds) {
         // Auto-AABB fallback — nameless, always enabled.
         for (const shape of worldObbsFromCollision(data, modelMatrix)) {
            this._staticBoundEntries.push({
               shape,
               enabled: true,
               modelName,
               shapeName: '',
               spawnId,
            });
         }
      }
      this._staticBoundsCache = null;
   }

   /**
    * Remove world-space collision bounds for a spawned prop.
    * Called when the prop is mounted so it no longer collides with its parent.
    */
   removeStaticBounds(spawnId: string): void {
      this._staticBoundEntries = this._staticBoundEntries.filter(
         (e) => e.spawnId !== spawnId,
      );
      this._staticBoundsCache = null;
   }

   /**
    * Re-bake world-space collision bounds for a spawned prop after its
    * transform has changed. Removes the old shapes and pushes new ones.
    */
   updateStaticBounds(spawnId: string): void {
      const entry = this._spawnEntries.find((e) => e.id === spawnId);
      if (!entry || !entry.collisionData || entry.collisionEnabled === false)
         return;

      // Remove old bounds belonging to this spawn.
      this._staticBoundEntries = this._staticBoundEntries.filter(
         (e) => e.spawnId !== spawnId,
      );
      this._staticBoundsCache = null;

      // Recompute world matrix and push updated bounds.
      entry.group.updateWorldMatrix(true, false);
      this._pushStaticBounds(
         entry.collisionData,
         entry.group.matrixWorld,
         entry.name,
         spawnId,
      );
   }

   private _localBboxFromGroup(root: THREE.Group): THREE.Box3 {
      const pos = root.position.clone();
      const quat = root.quaternion.clone();
      const scl = root.scale.clone();
      root.position.set(0, 0, 0);
      root.quaternion.set(0, 0, 0, 1);
      root.scale.set(1, 1, 1);
      root.updateMatrixWorld(true);
      const bbox = new THREE.Box3().setFromObject(root);
      root.position.copy(pos);
      root.quaternion.copy(quat);
      root.scale.copy(scl);
      root.updateMatrixWorld(true);
      return bbox;
   }

   /**
    * Derive a tight local-space AABB from user-authored collision shapes.
    * Encloses all 8 OBB corners for boxes and both hemisphere centres ± radius
    * for capsules, all expressed in model-local space.
    */
   private _bboxFromShapes(shapes: BoundingShape[]): THREE.Box3 | null {
      if (!shapes.length) return null;
      const box = new THREE.Box3();
      box.makeEmpty();
      const corner = new THREE.Vector3();
      const q = new THREE.Quaternion();
      const c = new THREE.Vector3();
      const h = new THREE.Vector3();
      for (const s of shapes) {
         c.set(s.center[0], s.center[1], s.center[2]);
         q.set(
            s.quaternion[0],
            s.quaternion[1],
            s.quaternion[2],
            s.quaternion[3],
         );
         if (isCapsule(s)) {
            const r = s.radius;
            const axis = new THREE.Vector3(0, s.height / 2, 0).applyQuaternion(
               q,
            );
            const p1 = c.clone().add(axis);
            const p2 = c.clone().sub(axis);
            box.expandByPoint(new THREE.Vector3(p1.x - r, p1.y - r, p1.z - r));
            box.expandByPoint(new THREE.Vector3(p1.x + r, p1.y + r, p1.z + r));
            box.expandByPoint(new THREE.Vector3(p2.x - r, p2.y - r, p2.z - r));
            box.expandByPoint(new THREE.Vector3(p2.x + r, p2.y + r, p2.z + r));
         } else if (isBox(s)) {
            h.set(s.halfExtents[0], s.halfExtents[1], s.halfExtents[2]);
            for (let i = 0; i < 8; i++) {
               corner.set(
                  i & 1 ? h.x : -h.x,
                  i & 2 ? h.y : -h.y,
                  i & 4 ? h.z : -h.z,
               );
               corner.applyQuaternion(q).add(c);
               box.expandByPoint(corner);
            }
         }
      }
      return box;
   }

   /** Compute and cache the inverse world matrix for an entry (used by getFacingObject). */
   private _cacheInvMatrix(entry: SpawnEntry | EntityEntry): void {
      const m = entry.group.matrixWorld;
      // Cheap hash: sum of diagonal + translation. Good enough to catch most changes.
      const hash =
         m.elements[0] +
         m.elements[5] +
         m.elements[10] +
         m.elements[12] +
         m.elements[13] +
         m.elements[14];
      if (!entry._invMatrixWorld || entry._matrixHash !== hash) {
         entry._invMatrixWorld = new THREE.Matrix4().copy(m).invert();
         entry._matrixHash = hash;
      }
   }

   disposeObjects(): void {
      // Drop cached assets: disposed entries dispose shared geometries, and a
      // stale cache would also mask asset edits across scene reloads.
      this._gltfCache.clear();
      this._staticBoundEntries = [];
      this._staticBoundsCache = null;
      this._mountPoints = [];
      this._sceneCameras = [];
      for (const entry of this._spawnEntries) {
         this.sceneSvc.scene?.remove(entry.group);
         entry.group.traverse((child: THREE.Object3D) => {
            if ((child as THREE.Mesh).isMesh) {
               (child as THREE.Mesh).geometry?.dispose();
               const mat = (child as THREE.Mesh).material;
               if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
               else (mat as THREE.Material)?.dispose();
            }
         });
      }
      this._spawnEntries = [];
   }

   /** Remove a script-spawned prop by its spawn ID. */
   removeSpawnById(spawnId: string): void {
      const idx = this._spawnEntries.findIndex((e) => e.id === spawnId);
      if (idx < 0) return;
      const entry = this._spawnEntries[idx];
      this.sceneSvc.scene.remove(entry.group);
      this._spawnEntries.splice(idx, 1);
      this.removeStaticBounds(spawnId);
   }

   /** Remove the entity spawned at a named spawner, if any. Used by spawnAt. */
   removeEntityBySpawnerName(name: string): void {
      const idx = this._entityEntries.findIndex((e) => e.name === name);
      if (idx < 0) return;
      const entry = this._entityEntries[idx];
      const entityIdx = this._entities.findIndex(
         (e) => e.group === entry.group,
      );
      if (entityIdx >= 0) {
         this.sceneSvc.scene.remove(this._entities[entityIdx].group);
         this._entities[entityIdx].dispose();
         this._entities.splice(entityIdx, 1);
      }
      this._entityEntries.splice(idx, 1);
   }

   disposeEntities(): void {
      for (const e of this._entities) {
         this.sceneSvc.scene?.remove(e.group);
         e.dispose();
      }
      this._entities = [];
      this._entityEntries = [];
   }

   /** Update animation mixers on all spawned objects. Call once per frame. */
   updateAnimations(delta: number): void {
      const now = performance.now();
      const t = now / 1000;
      for (const entry of this._spawnEntries) {
         const animLights = entry.group.userData['animLights'] as THREE.Light[] | undefined;
         if (animLights?.length) {
            for (const light of animLights) {
               if (light.userData['intensityAnim'] === 'flame') {
                  const min   = light.userData['animMin']   as number;
                  const max   = light.userData['animMax']   as number;
                  const speed = light.userData['animSpeed'] as number;
                  // Layered sines — peak sum ±1.5, normalised to [0, 1].
                  const raw = Math.sin(t * 1.7 * speed) * 0.9
                            + Math.sin(t * 3.1 * speed) * 0.4
                            + Math.sin(t * 5.3 * speed) * 0.2;
                  const normalized = (raw + 1.5) / 3.0;
                  light.intensity = min + normalized * (max - min);
               }
            }
         }
         const mixer = entry.group.userData['mixer'] as
            | THREE.AnimationMixer
            | undefined;
         if (mixer) {
            mixer.update(delta);

            // ── Fire marker callbacks ──────────────────────────────────────
            if (this._markerListeners.size > 0) {
               const namedActions = entry.group.userData['namedActions'] as
                  | Map<string, THREE.AnimationAction>
                  | undefined;
               if (namedActions) {
                  const prevTimes = (entry.group.userData['_markerPrevTimes'] ??
                     new Map<string, number>()) as Map<string, number>;
                  entry.group.userData['_markerPrevTimes'] = prevTimes;

                  for (const [clipName, action] of namedActions) {
                     if (!action.isRunning()) continue;
                     const byClip = this._markerListeners.get(clipName);
                     if (!byClip?.size) continue;
                     const clip = action.getClip();
                     const markers = clip.userData['markers'] as
                        | Array<{ time: number; name: string }>
                        | undefined;
                     if (!markers?.length) continue;

                     const prevTime = prevTimes.get(clipName) ?? -1;
                     const curTime = action.time;

                     for (const marker of markers) {
                        const byMarker = byClip.get(marker.name);
                        if (!byMarker?.size) continue;
                        // Forward crossing: we passed the marker this frame.
                        // Loop crossing: curTime wrapped behind prevTime (looped).
                        const crossed =
                           (prevTime >= 0 &&
                              prevTime < marker.time &&
                              marker.time <= curTime) ||
                           (curTime < prevTime && marker.time <= curTime);
                        if (crossed) {
                           for (const cb of byMarker) {
                              try {
                                 cb();
                              } catch (err) {
                                 console.error(
                                    `[animate.onEvent] Error in callback for marker '${marker.name}' on clip '${clipName}':`,
                                    err,
                                 );
                              }
                           }
                        }
                     }

                     prevTimes.set(clipName, curTime);
                  }
               }
            }
         }

         const lockUntil = entry.group.userData['mustCompleteLockUntil'] as
            | number
            | undefined;
         if (lockUntil && now < lockUntil) continue;

         const pending = entry.group.userData['pendingAnimationRequest'] as
            | {
                 clipName: string | string[];
                 options?:
                    | boolean
                    | {
                         duration?: number;
                         easing?: EasingType;
                         loop?: boolean;
                         mustCompleteOnce?: boolean;
                         blend?: boolean;
                         immediate?: boolean;
                         exclude?: string[];
                         include?: string[];
                         upperBodyAnimation?: boolean;
                         lowerBodyAnimation?: boolean;
                         upperRightAnimation?: boolean;
                         upperLeftAnimation?: boolean;
                         lowerRightAnimation?: boolean;
                         lowerLeftAnimation?: boolean;
                         blending?: Record<
                            string,
                            {
                               exclude?: string[];
                               include?: string[];
                               upperBodyAnimation?: boolean;
                               lowerBodyAnimation?: boolean;
                               upperRightAnimation?: boolean;
                               upperLeftAnimation?: boolean;
                               lowerRightAnimation?: boolean;
                               lowerLeftAnimation?: boolean;
                            }
                         >;
                         lazyApply?: boolean;
                      };
              }
            | undefined;
         if (pending) {
            entry.group.userData['pendingAnimationRequest'] = undefined;
            this.playAnimation(entry.id, pending.clipName, pending.options);
         }
      }
   }

   dispose(): void {
      this.disposeObjects();
      this.disposeEntities();
   }

   /**
    * Safety-net for textured glTF materials that FBX→glTF converters mis-flag.
    *
    * Two failure modes, both fixed by turning the material into an opaque
    * alpha-cutout (depthWrite on, hard alphaTest):
    *   • alphaMode omitted  → opaque material whose texture has alpha holes
    *     that never get discarded.
    *   • alphaMode "BLEND"  → material.transparent=true (so depthWrite=false),
    *     which on a solid mesh causes back/overlapping faces to blend in
    *     arbitrary draw order — the dark "Z-fighting" triangles on characters.
    *
    * Genuinely translucent materials (opacity < 1) are left untouched.
    */
   private applyRoughnessNormal(on: boolean): void {
      const allGroups = [
         ...this._spawnEntries.map((e) => e.group),
         ...this._entityEntries.map((e) => e.group),
      ];
      for (const group of allGroups) {
         group.traverse((node) => {
            const mesh = node as THREE.Mesh;
            if (!mesh.isMesh) return;
            const mats = Array.isArray(mesh.material)
               ? mesh.material
               : [mesh.material];
            for (const m of mats) {
               const std = m as THREE.MeshStandardMaterial;
               if (!std.isMeshStandardMaterial) continue;
               std.normalMap = on ? (std.userData['_normalMap'] ?? null) : null;
               std.roughnessMap = on
                  ? (std.userData['_roughnessMap'] ?? null)
                  : null;
               std.needsUpdate = true;
            }
         });
      }
   }

   private fixMaterialTransparency(model: THREE.Group): void {
      model.traverse((node) => {
         const mesh = node as THREE.Mesh;
         if (mesh.isMesh && mesh.material) {
            const mats = Array.isArray(mesh.material)
               ? mesh.material
               : [mesh.material];
            for (const mat of mats) {
               const std = mat as THREE.MeshStandardMaterial;
               if (
                  std.isMeshStandardMaterial &&
                  std.map &&
                  std.alphaTest === 0 &&
                  std.opacity >= 1
               ) {
                  std.transparent = false;
                  std.depthWrite = true;
                  std.alphaTest = 0.5;
                  std.needsUpdate = true;
               }
            }
         }
      });
   }
}

/** Match a string against a glob pattern where `*` = any chars, `?` = one char. */
function _globMatch(pattern: string, str: string): boolean {
   const re = new RegExp(
      '^' +
         pattern
            .replace(/[.+^${}()|[\]\\]/g, '\\$&')
            .replace(/\*/g, '.*')
            .replace(/\?/g, '.') +
         '$',
   );
   return re.test(str);
}

const BODY_PART_MAP: Record<string, ReadonlySet<string>> = {
   upperBodyAnimation: UPPER_BODY_BONES,
   lowerBodyAnimation: LOWER_BODY_BONES,
   upperLeftAnimation: UPPER_LEFT_BONES,
   upperRightAnimation: UPPER_RIGHT_BONES,
   lowerLeftAnimation: LOWER_LEFT_BONES,
   lowerRightAnimation: LOWER_RIGHT_BONES,
};

/** Resolve body-part shortcuts and explicit include/exclude into bone lists. */
function _resolveBodyPartFilters(
   modelRoot: THREE.Object3D,
   options: {
      include?: string[];
      exclude?: string[];
      upperBodyAnimation?: boolean;
      lowerBodyAnimation?: boolean;
      upperRightAnimation?: boolean;
      upperLeftAnimation?: boolean;
      lowerRightAnimation?: boolean;
      lowerLeftAnimation?: boolean;
   },
): { include: string[] | null; exclude: string[] | null } {
   const activeParts = Object.keys(BODY_PART_MAP).filter(
      (k) => (options as Record<string, boolean | undefined>)[k] === true,
   );

   let includeBones = options.include?.length ? [...options.include] : null;

   if (activeParts.length > 0) {
      const partBones = new Set<string>();
      modelRoot.traverse((node) => {
         if ((node as THREE.Bone).isBone) {
            const c = canonicalBone(node.name);
            if (!c) return;
            for (const part of activeParts) {
               if (BODY_PART_MAP[part]!.has(c)) {
                  partBones.add(node.name);
               }
            }
         }
      });

      if (includeBones) {
         for (const b of partBones) includeBones.push(b);
      } else {
         includeBones = Array.from(partBones);
      }
      includeBones = [...new Set(includeBones)];
   }

   const excludeBones = options.exclude?.length ? options.exclude : null;

   return {
      include: includeBones?.length ? includeBones : null,
      exclude: excludeBones,
   };
}

/**
 * Return a copy of `clip` with tracks filtered by `includeNames` and/or
 * `excludeNames`. Tracks are matched by the node name portion of their name
 * (everything before the final dot, e.g. `"J_Bip_C_Head"` from
 * `"J_Bip_C_Head.quaternion"`). If `includeNames` is provided, only tracks for
 * bones in that list are kept (exclude is ignored). If only `excludeNames` is
 * provided, tracks for bones in that list are removed. The original clip is
 * never mutated.
 *
 * Names in `includeNames` and `excludeNames` may contain glob wildcards:
 * `*` matches any sequence of characters, `?` matches one character.
 */
function _filterClip(
   clip: THREE.AnimationClip,
   includeNames: string[] | null,
   excludeNames: string[] | null,
): THREE.AnimationClip {
   const tracks = clip.tracks.filter((track) => {
      const dot = track.name.lastIndexOf('.');
      const nodeName = dot >= 0 ? track.name.slice(0, dot) : track.name;
      if (includeNames) {
         return includeNames.some((pattern) => _globMatch(pattern, nodeName));
      }
      if (excludeNames) {
         return !excludeNames.some((pattern) => _globMatch(pattern, nodeName));
      }
      return true;
   });
   const filtered = new THREE.AnimationClip(
      clip.name,
      clip.duration,
      tracks,
      clip.blendMode,
   );
   // Preserve clip-level metadata (e.g. userData.markers) so animate.onEvent
   // callbacks still fire on bone-filtered copies of the clip.
   Object.assign(filtered.userData, clip.userData);
   return filtered;
}
