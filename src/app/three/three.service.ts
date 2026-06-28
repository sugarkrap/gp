import { Injectable, signal, inject, Injector } from '@angular/core';
import * as THREE from 'three';
import { Subscription } from 'rxjs';
import { MapLoaderService } from '../common/services/map-loader.service';
import { UI } from '../../api/game-api.types';
import type {
   GameScriptAPI,
   PreloadAPI,
   LoadModelOptions,
   LoadedScene,
   FpsControllerAPI,
   DecalMapAPI,
   SfxAddOptions,
   SfxPreloadOptions,
   SfxType,
   SpawnPropOptions,
   SpawnedProp,
   PropMountOptions,
   PropLightType,
   PropLightOptions,
   PropAddLightOptions,
} from '../../api/game-api.types';
import { FpsController } from './controller/fps-controller';
import type { MountConfig } from './controller/fps-controller';
import { GameBridgeService } from '../../api/game-bridge.service';
import { GameSceneService } from './game-scene.service';
import { GameWorldService } from './game-world.service';
import { GameEntitiesService } from './game-entities.service';
import type { SpawnEntry, EntityEntry } from './game-entities.service';
import { ModelVisibilityService } from './model-visibility.service';
import { DebugRaycastService } from './debug-raycast.service';
import { RoadService } from './world/road.service';
import { GameNetworkService } from './game-network.service';
import { PropSfxService } from './prop-sfx.service';
import { PropPhysicsService } from './prop-physics.service';
import { PropMountService } from './prop-mount.service';
import { ScriptRunnerService } from './script-runner.service';

export type { SpawnEntry, EntityEntry };

@Injectable({ providedIn: 'root' })
export class ThreeService {
   private readonly sceneSvc = inject(GameSceneService);
   private readonly worldSvc = inject(GameWorldService);
   private readonly entitiesSvc = inject(GameEntitiesService);
   private readonly mapLoader = inject(MapLoaderService);
   private readonly injector = inject(Injector);
   private readonly bridge = inject(GameBridgeService);
   private readonly modelVis = inject(ModelVisibilityService);
   private readonly debugSvc = inject(DebugRaycastService);
   private readonly roadSvc = inject(RoadService);
   private readonly networkSvc = inject(GameNetworkService);
   private readonly sfxSvc = inject(PropSfxService);
   private readonly physicsSvc = inject(PropPhysicsService);
   private readonly mountSvc = inject(PropMountService);
   private readonly scriptSvc = inject(ScriptRunnerService);

   readonly fps = signal<number | null>(null);
   readonly loadingProgress = signal<number | null>(null);
   /** True while the player is sitting in a camera mount. */
   readonly isMounted = signal(false);

   private fpsController: FpsController | null = null;
   private _decalMapEntries:
      | import('../common/models/map.model').DecalMapEntry[]
      | undefined;
   private _missingDecalMap = false;
   private _controllerApi: FpsControllerAPI | null = null;
   private _decalMapApi: DecalMapAPI | null = null;

   private scriptFrameToggle = false;
   private prevFrameTime = performance.now();
   private lastTime = performance.now();
   private frames = 0;
   private _lastPositionSend = 0;
   private rafId = 0;
   private _prevCrouching = false;
   private _inputSub: Subscription | null = null;
   /**
    * Optional model whose Y rotation tracks the player heading each frame.
    * Set via `game.set('fps.controller.model', name)`.
    */
   private _followModel: THREE.Group | null = null;
   private _followModelYaw = true;
   private _followModelPitch = false;

   /** Active FOV tween (null when inactive). */
   private _fovTween: {
      from: number;
      to: number;
      elapsed: number;
      duration: number;
   } | null = null;

   /** Active camera lerp tween (null when inactive). */
   private _cameraTween: {
      fromPos: THREE.Vector3;
      /**
       * Target position for the lerp.  `null` when tweening a mounted camera:
       * each frame we lerp toward wherever `_updateMounted` just placed the
       * camera, so the target naturally tracks a moving model.
       */
      toPos: THREE.Vector3 | null;
      tweenPosition: boolean;
      tweenRotation: boolean;
      fromYaw: number;
      toYaw: number;
      fromPitch: number;
      toPitch: number;
      elapsed: number;
      duration: number;
      /** Model the tween follows (mounted tweens only) — used to re-base
       *  `fromPos` by the model's movement so a walking model doesn't leave the
       *  lerp origin behind. Null for fixed-target (teleport) tweens. */
      modelRoot: THREE.Object3D | null;
      /** World position of `modelRoot` when the tween began. */
      modelStartPos: THREE.Vector3 | null;
   } | null = null;

   private readonly _onDocKeyDown = (e: KeyboardEvent): void => {
      if (
         e.code === 'KeyH' &&
         this.fpsController &&
         !this.fpsController.frozen
      ) {
         const on = this.debugSvc.toggle();
         console.log(`[Debug] Raycast debug ${on ? 'ON' : 'OFF'}`);
         return;
      }
      if (!this.scriptSvc.hasApi || this.fpsController?.frozen) return;
      for (const s of this.scriptSvc.scripts)
         this.scriptSvc.runScript(s, () =>
            s.onKeyPressed?.(e.code, this.scriptSvc.getScriptApi(s)),
         );
   };

   registerScriptAction(
      namespace: string,
      action: string,
      handler: (...args: unknown[]) => unknown | Promise<unknown>,
   ): () => void {
      return this.scriptSvc.registerScriptAction(namespace, action, handler);
   }

   async callScriptAction<T = unknown>(
      namespace: string,
      action: string,
      ...args: unknown[]
   ): Promise<T> {
      return this.scriptSvc.callScriptAction<T>(namespace, action, ...args);
   }

   async init(canvas: HTMLCanvasElement): Promise<void> {
      this.disposeAll();

      // Route server messages into the local event bus.
      this.networkSvc.onServerMessage = (type, data) =>
         this.scriptSvc.emitLocal(type, data);

      await this.sceneSvc.init(canvas);

      this.fpsController = new FpsController(this.sceneSvc.camera, canvas);
      this.fpsController.followYaw = this._followModelYaw;
      this.fpsController.followPitch = this._followModelPitch;
      this.fpsController.onEvent = (event) => {
         if (!this.scriptSvc.hasApi) return;
         for (const s of this.scriptSvc.scripts)
            this.scriptSvc.runScript(s, () =>
               s.onControllerEvent?.(event, this.scriptSvc.getScriptApi(s)),
            );
      };

      this.worldSvc.buildFallbackGround();

      document.addEventListener('keydown', this._onDocKeyDown);
      this._inputSub = this.bridge.gameInput$.subscribe((evt) => {
         if (!this.scriptSvc.hasApi) return;
         for (const s of this.scriptSvc.scripts)
            this.scriptSvc.runScript(s, () =>
               s.onInputEvent?.(evt.action, this.scriptSvc.getScriptApi(s)),
            );
      });
      this.animate();

      void import('../../api/game-api.service').then(
         async ({ GameApiService }) => {
            const api = this.injector.get(GameApiService);

            // Split scripts into priority and normal.
            const priorityScripts = this.scriptSvc.scripts.filter(
               (s) => s.priority === true,
            );
            const normalScripts = this.scriptSvc.scripts.filter((s) => !s.priority);

            // ── Phase 1: dry-run preload() collecting model/anim manifests and scene loads ──
            const manifest: Array<{
               name: string;
               options?: LoadModelOptions;
            }> = [];
            const animManifest: Array<{ modelName: string; clipName: string }> =
               [];
            const seen = new Set<string>();
            const seenAnim = new Set<string>();
            const sceneLoadPromises: Promise<LoadedScene>[] = [];
            const three = this;

            const makePreloadAPI = (): PreloadAPI => ({
               loadModel: (name, options?) => {
                  const names = Array.isArray(name) ? name : [name];
                  for (const n of names) {
                     if (!seen.has(n)) {
                        seen.add(n);
                        manifest.push({ name: n, options });
                     }
                  }
               },
               loadAnimation: (modelName, clipName) => {
                  const clips = Array.isArray(clipName) ? clipName : [clipName];
                  for (const c of clips) {
                     const key = `${modelName}::${c}`;
                     if (!seenAnim.has(key)) {
                        seenAnim.add(key);
                        animManifest.push({ modelName, clipName: c });
                     }
                  }
               },
               camera: { create: (_name: string) => {} },
               sfx: {
                  preload: (type, options) => three.sfxSvc.preload(type, options),
               },
               loadScene: (path: string): Promise<LoadedScene> => {
                  const p = three.mapLoader
                     .load(path, (pct) => three.loadingProgress.set(pct))
                     .then((map) => {
                        const scene: import('../../api/game-api.types').LoadedScene =
                           { _data: map, path };
                        return scene;
                     });
                  sceneLoadPromises.push(p);
                  return p;
               },
            });

            // Run priority scripts' preload first (may be async for scene loading).
            const preloadAPI = makePreloadAPI();
            for (const s of priorityScripts)
               await (s.preload?.(preloadAPI) ?? Promise.resolve());
            // Wait for all scene loads initiated by priority scripts.
            await Promise.all(sceneLoadPromises);
            // Run normal scripts' preload (sync only — no scene loading expected here).
            for (const s of normalScripts) s.preload?.(preloadAPI);

            // ── Phase 2: load all declared models in parallel, tracking progress ────
            if (manifest.length > 0) {
               let done = 0;
               this.loadingProgress.set(0);
               await Promise.all(
                  manifest.map(async (entry) => {
                     try {
                        await this.entitiesSvc.spawnByName(
                           entry.name,
                           entry.options,
                        );
                     } catch (err) {
                        console.error(
                           `[Preload] Failed to load '${entry.name}':`,
                           err,
                        );
                     }
                     this.loadingProgress.set(
                        Math.round((++done / manifest.length) * 100),
                     );
                  }),
               );
               this.loadingProgress.set(null);
            }

            // ── Phase 2.5: load declared animation clips ─────────────────────────────
            if (animManifest.length > 0) {
               await Promise.all(
                  animManifest.map(async ({ modelName, clipName }) => {
                     try {
                        await this.entitiesSvc.loadAnimationForModel(
                           modelName,
                           clipName,
                        );
                     } catch (err) {
                        console.error(
                           `[Preload] Failed to load animation '${clipName}' for '${modelName}':`,
                           err,
                        );
                     }
                  }),
               );
            }

            // ── Phase 3: build script API and call onLoad ─────────────────────────────
            this.scriptSvc.setApi(api as GameScriptAPI);
            api.exposeOnWindow();

            // Priority scripts first, then normal.
            for (const s of priorityScripts)
               await this.scriptSvc.runScriptAsync(s, () =>
                  s.onLoad?.(this.scriptSvc.getScriptApi(s)),
               );
            for (const s of normalScripts)
               this.scriptSvc.runScript(s, () => s.onLoad?.(this.scriptSvc.getScriptApi(s)));
         },
      );
   }

   getCameraRef(): THREE.PerspectiveCamera {
      return this.sceneSvc.camera;
   }

   /** Returns true if the map was loaded without a decalMap.json (old format). */
   isMissingDecalMap(): boolean {
      return this._missingDecalMap;
   }

   /** Returns the decal canvas entries built from the loaded map. */
   getDecalCanvasEntries(): import('../three/game-world.service').DecalCanvasEntry[] {
      return this.worldSvc.getDecalCanvasEntries();
   }

   /**
    * Returns the FPS controller API singleton — created once after the controller
    * is initialized, then cached.
    */
   getControllerApi(objectQuerySvc: {
      getFacingObject(
         distance?: number,
      ): import('../../api/game-api.types').SceneObject | null;
   }): FpsControllerAPI {
      if (!this._controllerApi) {
         const three = this;
         this._controllerApi = {
            get: (key: string) => {
               const camera = three.sceneSvc.camera;
               if (key === 'position') return camera.position.clone();
               if (key === 'model.position')
                  return (
                     three.fpsController?.bodyPosition.clone() ??
                     camera.position.clone()
                  );
               if (key === 'body.position')
                  return (
                     three.fpsController?.bodyPosition.clone() ??
                     camera.position.clone()
                  );
               if (key === 'body.rotation') {
                  const y = three.fpsController?.bodyRotation ?? 0;
                  return { x: 0, y, z: 0 };
               }
               if (key === 'quaternion') return camera.quaternion.clone();
               throw new Error(
                  `[fps.controller.get] Unknown key '${key}'. Known: 'position', 'model.position', 'body.position', 'body.rotation', 'quaternion'.`,
               );
            },
            getFacingObject: (minDistOrMax = 2, maxDist?: number) =>
               objectQuerySvc.getFacingObject(minDistOrMax, maxDist),
            getFacingDecalContext: (minDistOrMax = 2, maxDist?: number) => {
               if (three._missingDecalMap) {
                  console.warn(
                     '[game.get] getFacingDecalContext: map is missing decalMap.json — re-save the map in the editor first.',
                  );
                  return [];
               }
               const far = maxDist !== undefined ? maxDist : minDistOrMax;
               const minDist = maxDist !== undefined ? minDistOrMax : 0;
               const camera = three.sceneSvc.camera;
               const entries = three.worldSvc.getDecalCanvasEntries();
               if (!entries.length) return [];
               const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(
                  camera.quaternion,
               );
               const worldPt = three.worldSvc.raycastTerrain(
                  camera.position,
                  dir,
               );
               if (!worldPt) return [];
               const dist = camera.position.distanceTo(worldPt);
               if (dist < minDist || dist > far) return [];
               // Return every layer whose bounds contain the terrain hit point.
               return entries.filter((e) => {
                  const { minX, maxX, minZ, maxZ } = e.bounds;
                  return (
                     worldPt.x >= minX &&
                     worldPt.x <= maxX &&
                     worldPt.z >= minZ &&
                     worldPt.z <= maxZ
                  );
               });
            },
         };
      }
      return this._controllerApi;
   }

   getDecalMapApi(): DecalMapAPI {
      if (!this._decalMapApi) {
         const three = this;
         this._decalMapApi = {
            get: (layerNameOrKey, field?) => {
               const entries = three.worldSvc.getDecalCanvasEntries();
               if (layerNameOrKey === 'context') return entries;
               const filtered = entries.filter((e) => e.layer === layerNameOrKey);
               if (field === 'position') {
                  return filtered.map((e) => ({ x: e.position.x, y: e.position.y, z: e.position.z }));
               }
               return filtered;
            },
            apply: (layerName, brush, options = {}) => {
               const { strength = 1, size = 1, distanceLimit } = options;
               const q = new THREE.Quaternion(
                  brush.quaternion.x,
                  brush.quaternion.y,
                  brush.quaternion.z,
                  brush.quaternion.w,
               );
               const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
               const origin = new THREE.Vector3(
                  brush.position.x,
                  brush.position.y,
                  brush.position.z,
               );
               const worldPt = three.worldSvc.raycastTerrain(origin, dir);
               if (!worldPt) return [[], null] as const;
               if (
                  distanceLimit !== undefined &&
                  origin.distanceTo(worldPt) > distanceLimit
               )
                  return [[], null] as const;
               const hits = three.worldSvc.eraseDecalLayer(
                  layerName,
                  worldPt.x,
                  worldPt.z,
                  size,
                  strength,
               );
               return [hits, { x: worldPt.x, y: worldPt.y, z: worldPt.z }];
            },
            paint: (layerName, image, options) => {
               return three.worldSvc.paintDecalLayer(
                  layerName,
                  image,
                  options.position.x,
                  options.position.z,
                  options.radius,
                  options.rotation ?? 0,
                  (options.composite ?? 'source-over') as GlobalCompositeOperation,
               );
            },
            create: (name, options) => {
               three.worldSvc.createProgrammaticDecal(name, options.position, options.linkedLayer, options.tint);
            },
            set: (name: string, key: string, value: unknown) => {
               if (key === 'texture') three.worldSvc.setProgrammaticDecalTexture(name, value as HTMLCanvasElement);
               else if (key === 'opacity') three.worldSvc.setProgrammaticDecalOpacity(name, value as number);
            },
            overlay: (layerName, color, options) => {
               const {
                  position,
                  distance = Infinity,
                  duration = 300,
                  frameSkip = 1,
               } = options;
               if (three._missingDecalMap) {
                  console.warn(
                     '[decalMap.overlay] Map is missing decalMap.json — re-save the map in the editor first.',
                  );
                  return;
               }

               type OverlayTarget = {
                  context: CanvasRenderingContext2D;
                  markDirty: () => void;
                  baseCanvas: HTMLCanvasElement;
                  tintedCanvas: HTMLCanvasElement;
                  centerX: number;
                  centerY: number;
                  radius: number;
               };

               const targets: OverlayTarget[] = [];
               const entries = three.worldSvc.getDecalCanvasEntries();
               for (const entry of entries) {
                  if (entry.layer !== layerName) continue;
                  const minX = entry.bounds.minX;
                  const maxX = entry.bounds.maxX;
                  const minZ = entry.bounds.minZ;
                  const maxZ = entry.bounds.maxZ;
                  const nearestX = Math.max(minX, Math.min(position.x, maxX));
                  const nearestZ = Math.max(minZ, Math.min(position.z, maxZ));
                  const dx = position.x - nearestX;
                  const dz = position.z - nearestZ;
                  if (Math.hypot(dx, dz) > distance) continue;

                  const width = entry.context.canvas.width;
                  const height = entry.context.canvas.height;
                  if (!width || !height) continue;

                  const spanX = Math.max(1e-6, maxX - minX);
                  const spanZ = Math.max(1e-6, maxZ - minZ);
                  const centerX = ((position.x - minX) / spanX) * width;
                  const centerY = ((position.z - minZ) / spanZ) * height;
                  const radiusX = (distance / spanX) * width;
                  const radiusY = (distance / spanZ) * height;
                  const radius = Math.max(radiusX, radiusY);

                  const baseCanvas = document.createElement('canvas');
                  baseCanvas.width = width;
                  baseCanvas.height = height;
                  const baseContext = baseCanvas.getContext('2d');
                  if (!baseContext) continue;
                  baseContext.drawImage(entry.context.canvas, 0, 0);

                  const tintedCanvas = document.createElement('canvas');
                  tintedCanvas.width = width;
                  tintedCanvas.height = height;
                  const tintedContext = tintedCanvas.getContext('2d');
                  if (!tintedContext) continue;
                  tintedContext.drawImage(baseCanvas, 0, 0);
                  tintedContext.globalCompositeOperation = 'source-atop';
                  tintedContext.fillStyle = color;
                  tintedContext.fillRect(0, 0, width, height);
                  tintedContext.globalCompositeOperation = 'source-over';

                  targets.push({
                     context: entry.context,
                     markDirty: entry.markDirty,
                     baseCanvas,
                     tintedCanvas,
                     centerX,
                     centerY,
                     radius,
                  });
               }

               if (!targets.length) {
                  console.warn(
                     `[decalMap.overlay] No decal entries matched layer '${layerName}' within distance ${distance}.`,
                  );
                  return;
               }

               const applyFrame = (alpha: number): void => {
                  for (const target of targets) {
                     const width = target.context.canvas.width;
                     const height = target.context.canvas.height;
                     target.context.clearRect(0, 0, width, height);
                     target.context.globalAlpha = 1;
                     target.context.drawImage(target.baseCanvas, 0, 0);
                     if (alpha > 0) {
                        target.context.save();
                        target.context.beginPath();
                        target.context.arc(
                           target.centerX,
                           target.centerY,
                           target.radius,
                           0,
                           Math.PI * 2,
                        );
                        target.context.clip();
                        target.context.globalAlpha = alpha;
                        target.context.drawImage(target.tintedCanvas, 0, 0);
                        target.context.restore();
                     }
                     target.context.globalAlpha = 1;
                     target.markDirty();
                  }
               };

               if (duration <= 0) {
                  applyFrame(0);
                  return;
               }

               const start = performance.now();
               const step = Math.max(0, Math.floor(frameSkip)) + 1;
               let frameIndex = 0;
               const tick = (): void => {
                  const elapsed = performance.now() - start;
                  const t = Math.min(elapsed / duration, 1);

                  frameIndex++;
                  const shouldRedraw = t >= 1 || frameIndex % step === 0;
                  if (!shouldRedraw) {
                     requestAnimationFrame(tick);
                     return;
                  }

                  // Temporary overlay: fade in, then fade out, ending at original texture.
                  const alpha = Math.sin(Math.PI * t);
                  applyFrame(alpha);
                  if (t < 1) {
                     requestAnimationFrame(tick);
                  } else {
                     applyFrame(0);
                  }
               };
               requestAnimationFrame(tick);
            },
         };
      }
      return this._decalMapApi;
   }

   async _buildScene(
      map: import('../common/models/map.model').ParsedMap,
   ): Promise<void> {
      this.sceneSvc.waterSvc.enabled.set(map.waterEnabled);
      this.sceneSvc.fogSvc.enabled.set(map.fogEnabled);
      this.sceneSvc.fogSvc.color.set(map.fogColor);
      this.sceneSvc.fogSvc.distance.set(map.fogDistance);
      this.sceneSvc.cloudSvc.enabled.set(map.cloudsEnabled);
      this.sceneSvc.cloudSvc.coverage.set(map.cloudCoverage);
      this.sceneSvc.cloudSvc.density.set(map.cloudDensity);
      this.sceneSvc.cloudSvc.speed.set(map.cloudSpeed);
      this.sceneSvc.moonSvc.enabled.set(map.moonEnabled);
      this.sceneSvc.moonSvc.textureId.set(map.moonTextureId);
      this.sceneSvc.moonSvc.elevation.set(map.moonElevation);
      this.sceneSvc.moonSvc.azimuth.set(map.moonAzimuth);
      this.sceneSvc.moonSvc.lightEnabled.set(map.moonLightEnabled);
      this.sceneSvc.moonSvc.lightIntensity.set(map.moonLightIntensity);
      this.sceneSvc.moonSvc.lightColor.set(map.moonLightColor);
      this.sceneSvc.moonSvc.lightShadow.set(map.moonLightShadow);
      this.sceneSvc.moonSvc.bloomEnabled.set(map.moonBloomEnabled);
      this.sceneSvc.moonSvc.bloom.set(map.moonBloomStrength);
      this.worldSvc.buildFromTiles(map.tiles);
      this.worldSvc.displayCanvasDecal(map.decalLayer ?? null);
      if (map.decalLayers && map.decalLayers.length > 0) {
         this.worldSvc.displayCanvasDecalLayers(
            map.decalLayers,
            map.decalMapEntries ?? [],
         );
      }
      this._decalMapEntries = map.decalMapEntries;
      this._missingDecalMap = map.missingDecalMap ?? false;
      this.roadSvc.loadSegments(map.roadSegments ?? []);
      await this.entitiesSvc.spawnObjects(map.objects);
      this.entitiesSvc.spawnEntities(map.spawners);
   }

   emitEvent(name: string, data?: unknown): void {
      this.scriptSvc.emitEvent(name, data);
   }

   onEvent(name: string, handler: (data: unknown) => void): () => void {
      return this.scriptSvc.onEvent(name, handler);
   }

   async connectTo(
      url: string,
      nickname?: string,
   ): Promise<{ playerId: string; players: string[] }> {
      return this.networkSvc.connectTo(url, nickname);
   }

   disconnect(): void {
      this.networkSvc.disconnect();
   }

   get isConnected(): boolean {
      return this.networkSvc.isConnected;
   }

   getServerPlayers(): readonly string[] {
      return this.networkSvc.players;
   }

   async loadSceneFromPath(
      path: string,
   ): Promise<import('../../api/game-api.types').LoadedScene> {
      const map = await this.mapLoader.load(path, (pct) =>
         this.loadingProgress.set(pct),
      );
      this.loadingProgress.set(null);
      return { _data: map, path };
   }

   async applyScene(
      scene: import('../../api/game-api.types').LoadedScene,
   ): Promise<void> {
      const map = scene._data as import('../common/models/map.model').ParsedMap;
      await this._buildScene(map);
   }

   getSpawnEntries(): readonly SpawnEntry[] {
      return this.entitiesSvc.spawnEntries;
   }

   findBone(modelName: string, boneName: string): THREE.Object3D | null {
      return this.entitiesSvc.findBone(modelName, boneName);
   }

   isActiveMountConfig(config: MountConfig): boolean {
      return this.fpsController?.activeMount === config;
   }

   setFov(fov: number, durationMs = 0): void {
      const camera = this.sceneSvc.camera;
      if (durationMs <= 0) {
         this._fovTween = null;
         camera.fov = fov;
         camera.updateProjectionMatrix();
      } else {
         this._fovTween = {
            from: camera.fov,
            to: fov,
            elapsed: 0,
            duration: durationMs / 1000,
         };
      }
   }

   getEntityEntries(): readonly EntityEntry[] {
      return this.entitiesSvc.entityEntries;
   }

   /** The spawnId of the current follow model, or null when none is set. */
   get followModelId(): string | null {
      return (
         (this._followModel?.userData['spawnId'] as string | undefined) ?? null
      );
   }

   freezeController(): void {
      this.fpsController?.freeze();
   }

   unfreezeController(): void {
      this.fpsController?.unfreeze();
   }

   disableCrouchCamera(): void {
      if (this.fpsController) this.fpsController.crouchCameraEnabled = false;
   }

   enableCrouchCamera(): void {
      if (this.fpsController) this.fpsController.crouchCameraEnabled = true;
   }

   /** Minimum ms between crouch-state changes (0 = no cooldown). */
   setCrouchCooldown(ms: number): void {
      if (this.fpsController)
         this.fpsController.crouchCooldown = Math.max(0, ms);
   }

   /** Walk speed (FpsOptions.speed). */
   setControllerSpeed(speed: number): void {
      if (this.fpsController) this.fpsController.speed = Math.max(0, speed);
   }

   /** Crouch speed as a fraction of walk speed (FpsOptions.crouchSpeedFactor). */
   setCrouchSpeedFactor(factor: number): void {
      if (this.fpsController)
         this.fpsController.crouchSpeedFactor = Math.max(0, factor);
   }

   /** Player mass for physics prop collisions. */
   setControllerWeight(weight: number): void {
      if (this.fpsController) this.fpsController.weight = Math.max(0.01, weight);
   }

   /**
    * Mount the player camera into the named prop-camera on the named model.
    * Returns true on success, false when the mount path is not found.
    */
   mountCamera(
      modelName: string,
      cameraName: string,
      tweenPos = false,
      tweenRot = false,
   ): boolean {
      const mp = this.entitiesSvc.findMountByPath(modelName, cameraName);
      if (!mp) return false;
      const config: MountConfig = {
         localPosition: mp.cam.position,
         localQuaternion: mp.cam.quaternion ?? [0, 0, 0, 1],
         modelRoot: mp.modelRoot,
      };
      return this._applyMount(config, tweenPos, tweenRot);
   }

   mountCameraFromConfig(
      config: MountConfig,
      tweenPos = false,
      tweenRot = false,
   ): boolean {
      return this._applyMount(config, tweenPos, tweenRot);
   }

   private _applyMount(
      config: MountConfig,
      tweenPos: boolean,
      tweenRot: boolean,
   ): boolean {
      if (!this.fpsController) return false;
      // When already mounted, preserve the player's current look direction —
      // only the delta between the two mounts' canonical forwards is applied.
      const preserveLook = this.fpsController.isMounted;

      if (tweenPos || tweenRot) {
         const fromPos = this.fpsController.position.clone();
         const fromYaw = this.fpsController.heading;
         const fromPitch = (this.fpsController as unknown as { pitch: number })
            .pitch;
         this.fpsController.mountOn(config, true); // always preserve look during tween
         this.isMounted.set(true);
         const toYaw = this.fpsController.heading; // = fromYaw + delta (may be 0)
         const toPitch = (this.fpsController as unknown as { pitch: number })
            .pitch;
         // For mounted tweens, toPos = null: each frame we lerp toward wherever
         // _updateMounted places the camera, so a moving model is tracked live.
         this._cameraTween = {
            fromPos,
            toPos: null,
            tweenPosition: tweenPos,
            tweenRotation: tweenRot,
            fromYaw,
            toYaw,
            fromPitch,
            toPitch,
            elapsed: 0,
            duration: 0.5,
            modelRoot: config.modelRoot,
            modelStartPos: config.modelRoot.getWorldPosition(
               new THREE.Vector3(),
            ),
         };
         // Only restore yaw/pitch if we're tweening rotation; otherwise leave
         // the controller at its new values so mouse-look works immediately.
         if (tweenRot) {
            (this.fpsController as unknown as { yaw: number }).yaw = fromYaw;
            (this.fpsController as unknown as { pitch: number }).pitch =
               fromPitch;
         }
      } else {
         this.fpsController.mountOn(config, preserveLook);
         this.isMounted.set(true);
      }
      return true;
   }

   private readonly _loadModelCache = new Map<string, Promise<void>>();

   /** Load a model from the asset registry by name into the live scene. */
   async loadModel(name: string, options?: LoadModelOptions): Promise<void> {
      const cached = this._loadModelCache.get(name);
      if (cached) return cached;
      const promise = this.entitiesSvc.spawnByName(name, options);
      this._loadModelCache.set(name, promise);
      return promise;
   }

   /** Spawn an independent named instance; returns a rich prop object. */
   async spawnProp(
      name: string,
      options?: SpawnPropOptions,
   ): Promise<SpawnedProp> {
      const propId = crypto.randomUUID();
      console.log(
         `[spawnProp] ${name} at`,
         options?.position,
         'collision=',
         options?.collision !== false,
      );
      await this.entitiesSvc.spawnByName(
         name,
         { position: options?.position, rotation: options?.rotation },
         propId,
         options?.collision !== false,
      );
      if (options?.scale !== undefined) {
         const [x, y, z] = options.scale;
         this.setModelScale(propId, x, y, z);
      }
      // Warm GPU resources while the prop is (typically) parked off-screen so
      // its first visible frame — e.g. right after mountTo — doesn't hitch on
      // pipeline compilation and texture uploads.
      {
         const entry = this.entitiesSvc.spawnEntries.find(
            (e) => e.id === propId,
         );
         if (entry) void this._warmupPropGpu(entry.group);
      }
      const reserved = new Set(['scale', 'position', 'rotation', 'collision', 'physics']);
      for (const [nodePath, val] of Object.entries(options ?? {})) {
         if (reserved.has(nodePath) || val == null) continue;
         const nodeOpts = val as {
            visibility?: { visible: boolean; shadow: boolean };
         };
         if (nodeOpts.visibility) {
            this.setModelNodeVisibility(
               propId,
               nodePath,
               nodeOpts.visibility.visible,
               nodeOpts.visibility.shadow,
            );
         }
      }
      if (options?.physics) {
         const entry = this.entitiesSvc.spawnEntries.find((e) => e.id === propId);
         if (entry) {
            entry.physics = { ...options.physics };
            if (options.physics.position) entry.physicVelocity = new THREE.Vector3();
            if (options.physics.rotation) entry.physicAngularVelocity = new THREE.Vector3();
         }
      }
      return this._makeSpawnedProp(propId);
   }

   /**
    * Pre-upload a prop's textures and compile its render pipelines while it is
    * parked off-screen. Without this, both costs are paid synchronously on the
    * prop's first visible frame (e.g. right after mountTo) — for texture-heavy
    * props like the Lamparina (four 2048² PBR maps) that is a visible freeze.
    */
   private async _warmupPropGpu(group: THREE.Object3D): Promise<void> {
      const renderer = this.sceneSvc.renderer as
         | {
              initTexture?: (texture: THREE.Texture) => void;
              compileAsync?: (
                 scene: THREE.Object3D,
                 camera: THREE.Camera,
                 targetScene?: THREE.Scene | null,
              ) => Promise<unknown>;
           }
         | undefined;
      const camera = this.sceneSvc.camera;
      if (!renderer || !camera) return;

      // Upload every texture referenced by the prop's materials now; uploads
      // otherwise happen lazily on first draw.
      if (renderer.initTexture) {
         const seen = new Set<THREE.Texture>();
         group.traverse((node: THREE.Object3D) => {
            const mesh = node as THREE.Mesh;
            if (!mesh.isMesh) return;
            const mats = Array.isArray(mesh.material)
               ? mesh.material
               : [mesh.material];
            for (const m of mats) {
               if (!m) continue;
               for (const value of Object.values(
                  m as unknown as Record<string, unknown>,
               )) {
                  const tex = value as THREE.Texture | null;
                  if (!tex?.isTexture || seen.has(tex)) continue;
                  seen.add(tex);
                  try {
                     renderer.initTexture!(tex);
                  } catch {
                     // best-effort warm-up only
                  }
               }
            }
         });
      }

      if (!renderer.compileAsync) return;
      // compileAsync projects the scene through the camera and honours frustum
      // culling, and parked props sit off-screen — lift culling for the
      // duration of the warm-up so their pipelines actually get compiled.
      const restore: Array<[THREE.Object3D, boolean]> = [];
      group.traverse((node: THREE.Object3D) => {
         restore.push([node, node.frustumCulled]);
         node.frustumCulled = false;
      });
      try {
         await renderer.compileAsync(group, camera, this.sceneSvc.scene);
      } catch {
         // best-effort warm-up only
      } finally {
         for (const [node, culled] of restore) node.frustumCulled = culled;
      }
   }

   /** Remove a previously spawned prop by its instance ID. */
   despawnProp(spawnId: string): void {
      this.entitiesSvc.removeSpawnById(spawnId);
   }

   propMountTo(src: string, tgt: string, opts?: import('../../api/game-api.types').PropMountOptions): void { this.mountSvc.propMountTo(src, tgt, opts); }
   propUnmount(src: string): void { this.mountSvc.propUnmount(src); }
   propSetMountRotation(src: string, r: NonNullable<import('../../api/game-api.types').PropMountOptions['rotation']>): void { this.mountSvc.propSetMountRotation(src, r); }
   propRotateMount(src: string, r: NonNullable<import('../../api/game-api.types').PropMountOptions['rotation']>): void { this.mountSvc.propRotateMount(src, r); }


   /**
    * Attach a new light under a prop. Source resolution matches mountTo:
    * spawn id, loadModel singleton name, or editor-placed object name.
    */
   propAddLight(
      nameOrId: string,
      type: PropLightType,
      options: PropAddLightOptions = {},
   ): void {
      const entry = this._resolveSpawnEntry(nameOrId);
      if (!entry) {
         console.warn(`[prop.addLight] Prop '${nameOrId}' not found.`);
         return;
      }
      let name = options.name;
      if (name) {
         if (this.entitiesSvc.findPropLight(entry.group, name)) {
            console.warn(
               `[prop.addLight] Light '${name}' already exists on '${nameOrId}'.`,
            );
            return;
         }
      } else {
         let i = 1;
         while (this.entitiesSvc.findPropLight(entry.group, `Light ${i}`)) i++;
         name = `Light ${i}`;
      }
      this.entitiesSvc.attachPropLight(entry.group, {
         id: crypto.randomUUID(),
         type: type === 'omni' ? 'point' : type,
         name,
         color: options.color ?? '#ffffff',
         intensity: options.intensity ?? 1,
         position: options.position ?? [0, 0, 0],
         range: options.range,
         targetOffset: options.targetOffset,
         intensityAnimation: options.intensityAnimation,
         intensityAnimMin: options.intensityAnimMin,
         intensityAnimMax: options.intensityAnimMax,
         intensityAnimSpeed: options.intensityAnimSpeed,
      });
   }

   /** Tweak a light on a prop by light name. Omitted fields are unchanged. */
   propSetLight(
      nameOrId: string,
      lightName: string,
      options: PropLightOptions,
   ): void {
      const entry = this._resolveSpawnEntry(nameOrId);
      if (!entry) {
         console.warn(`[prop.setLight] Prop '${nameOrId}' not found.`);
         return;
      }
      const light = this.entitiesSvc.findPropLight(entry.group, lightName);
      if (!light) {
         console.warn(
            `[prop.setLight] Light '${lightName}' not found on '${nameOrId}'.`,
         );
         return;
      }
      if (options.color !== undefined) light.color.set(options.color);
      if (options.intensity !== undefined) light.intensity = options.intensity;
      if (options.position) {
         light.position.set(
            options.position[0],
            options.position[1],
            options.position[2],
         );
      }
      if (
         options.range !== undefined &&
         (light as THREE.PointLight).isPointLight
      ) {
         (light as THREE.PointLight).distance = options.range;
      }
      if (
         (options.targetOffset || options.position) &&
         (light as THREE.DirectionalLight).isDirectionalLight
      ) {
         const target = light.userData['_dlTarget'] as
            | THREE.Object3D
            | undefined;
         if (options.targetOffset) {
            light.userData['_dlOffset'] = options.targetOffset;
         }
         const off = (light.userData['_dlOffset'] as
            | [number, number, number]
            | undefined) ?? [0, -1, 0];
         target?.position.set(
            light.position.x + off[0],
            light.position.y + off[1],
            light.position.z + off[2],
         );
      }
      this.entitiesSvc.setPropLightAnimation(entry.group, light, options);
      console.log(
         `[prop.setLight] '${lightName}' on '${nameOrId}' updated:`,
         options,
      );
   }

   /** Remove a light from a prop by light name. */
   propRemoveLight(nameOrId: string, lightName: string): void {
      const entry = this._resolveSpawnEntry(nameOrId);
      if (!entry) {
         console.warn(`[prop.removeLight] Prop '${nameOrId}' not found.`);
         return;
      }
      const light = this.entitiesSvc.findPropLight(entry.group, lightName);
      if (!light) {
         console.warn(
            `[prop.removeLight] Light '${lightName}' not found on '${nameOrId}'.`,
         );
         return;
      }
      this.entitiesSvc.removePropLight(entry.group, light);
   }

   propSetWaterZoneEnabled(nameOrId: string, zoneName: string, enabled: boolean): void {
      const entry = this._resolveSpawnEntry(nameOrId);
      if (!entry) {
         console.warn(`[prop.setWaterZoneEnabled] Prop '${nameOrId}' not found.`);
         return;
      }
      const found = this.entitiesSvc.setWaterZoneEnabled(entry.group, zoneName, enabled);
      if (!found) {
         console.warn(
            `[prop.setWaterZoneEnabled] Zone '${zoneName}' not found on '${nameOrId}'.`,
         );
      }
   }

   propSetWaterZoneColor(
      nameOrId: string,
      zoneName: string,
      options: { color?: number | string; opacity?: number },
   ): void {
      const entry = this._resolveSpawnEntry(nameOrId);
      if (!entry) {
         console.warn(`[prop.setWaterZoneColor] Prop '${nameOrId}' not found.`);
         return;
      }
      const found = this.entitiesSvc.setWaterZoneColor(entry.group, zoneName, options);
      if (!found) {
         console.warn(`[prop.setWaterZoneColor] Zone '${zoneName}' not found on '${nameOrId}'.`);
      }
   }

   applyImpulse(nameOrId: string, impulse: { x?: number; y?: number; z?: number }): void {
      this.physicsSvc.applyImpulse(nameOrId, impulse);
   }

   getAllPhysicsProps(): import('../../api/game-api.types').PhysicsPropState[] {
      return this.entitiesSvc.spawnEntries
         .filter(e => e.physics?.position || e.physics?.rotation)
         .map(e => ({
            id: e.id,
            name: e.name,
            position: { x: e.group.position.x, y: e.group.position.y, z: e.group.position.z },
            rotation: { x: e.group.rotation.x, y: e.group.rotation.y, z: e.group.rotation.z },
            prop: this._makeSpawnedProp(e.id),
         }));
   }

   private _resolveSpawnEntry(
      nameOrId: string,
   ): import('./game-entities.service').SpawnEntry | undefined {
      return this.entitiesSvc.spawnEntries.find(
         (e) => e.id === nameOrId || e.name === nameOrId,
      );
   }

   private _findNamedMaterials(
      root: THREE.Object3D,
      materialName: string,
   ): THREE.Material[] {
      const out: THREE.Material[] = [];
      root.traverse((node) => {
         const mesh = node as THREE.Mesh;
         if (!mesh.isMesh) return;
         const mats = Array.isArray(mesh.material)
            ? mesh.material
            : [mesh.material];
         for (const m of mats) {
            if (m && m.name === materialName) out.push(m);
         }
      });
      return [...new Set(out)];
   }

   private _textureToContext(
      texture: THREE.Texture | null | undefined,
   ): CanvasRenderingContext2D | null {
      const image = texture?.image as unknown;
      if (!image || typeof document === 'undefined') return null;

      const width =
         (image as { width?: number; naturalWidth?: number }).width ??
         (image as { naturalWidth?: number }).naturalWidth;
      const height =
         (image as { height?: number; naturalHeight?: number }).height ??
         (image as { naturalHeight?: number }).naturalHeight;
      if (!width || !height) return null;

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;

      if (typeof ImageData !== 'undefined' && image instanceof ImageData) {
         ctx.putImageData(image, 0, 0);
         return ctx;
      }
      ctx.drawImage(image as CanvasImageSource, 0, 0, width, height);
      return ctx;
   }

   private _sourceToTexture(source: unknown): THREE.Texture | null {
      if (!source || typeof source !== 'object') return null;

      if ((source as { isTexture?: boolean }).isTexture === true) {
         return source as THREE.Texture;
      }

      if (source instanceof CanvasRenderingContext2D) {
         return new THREE.CanvasTexture(source.canvas);
      }

      if (source instanceof HTMLCanvasElement) {
         return new THREE.CanvasTexture(source);
      }

      if (typeof ImageBitmap !== 'undefined' && source instanceof ImageBitmap) {
         const tex = new THREE.Texture(source);
         tex.needsUpdate = true;
         return tex;
      }

      if (typeof ImageData !== 'undefined' && source instanceof ImageData) {
         const canvas = document.createElement('canvas');
         canvas.width = source.width;
         canvas.height = source.height;
         const ctx = canvas.getContext('2d');
         if (!ctx) return null;
         ctx.putImageData(source, 0, 0);
         return new THREE.CanvasTexture(canvas);
      }

      return null;
   }

   addSfx(options: SfxAddOptions): string { return this.sfxSvc.add(options); }
   preloadSfx(type: SfxType, options?: SfxPreloadOptions): void { this.sfxSvc.preload(type, options); }
   removeSfx(id: string): boolean { return this.sfxSvc.remove(id); }
   clearSfx(): void { this.sfxSvc.dispose(); }

   private _makeSpawnedProp(spawnId: string): SpawnedProp {
      const three = this;
      return {
         get id() {
            return spawnId;
         },
         get position() {
            const g = three.entitiesSvc.spawnEntries.find(
               (e) => e.id === spawnId,
            )?.group;
            if (!g) return { x: 0, y: 0, z: 0 };
            return { x: g.position.x, y: g.position.y, z: g.position.z };
         },
         get rotation() {
            const g = three.entitiesSvc.spawnEntries.find(
               (e) => e.id === spawnId,
            )?.group;
            if (!g) return { x: 0, y: 0, z: 0 };
            return { x: g.rotation.x, y: g.rotation.y, z: g.rotation.z };
         },
         add(
            key: 'light',
            type: PropLightType,
            options?: PropAddLightOptions,
         ): void {
            if (key !== 'light') return;
            three.propAddLight(spawnId, type, options);
         },
         remove(key: 'light', lightName: string): void {
            if (key !== 'light') return;
            three.propRemoveLight(spawnId, lightName);
         },
         get(
            key: 'texture',
            materialName: string,
         ): CanvasRenderingContext2D | null {
            if (key !== 'texture') return null;
            const g = three.entitiesSvc.spawnEntries.find(
               (e) => e.id === spawnId,
            )?.group;
            if (!g) {
               console.warn(
                  `[SpawnedProp] Cannot get '${key}' — prop '${spawnId}' not found.`,
               );
               return null;
            }
            const materials = three._findNamedMaterials(g, materialName);
            if (materials.length === 0) {
               console.warn(
                  `[SpawnedProp] Material '${materialName}' not found on prop '${spawnId}'.`,
               );
               return null;
            }
            for (const m of materials) {
               const map = (
                  m as THREE.Material & { map?: THREE.Texture | null }
               ).map;
               const ctx = three._textureToContext(map);
               if (ctx) return ctx;
            }
            return null;
         },
         set(
            key: 'position' | 'rotation' | 'scale' | 'texture' | 'light',
            valueOrMaterial: unknown,
            maybeValue?: unknown,
         ): void {
            if (key === 'light') {
               three.propSetLight(
                  spawnId,
                  valueOrMaterial as string,
                  (maybeValue ?? {}) as PropLightOptions,
               );
               return;
            }
            const entry = three.entitiesSvc.spawnEntries.find(
               (e) => e.id === spawnId,
            );
            const g = entry?.group;
            if (!g) {
               console.warn(
                  `[SpawnedProp] Cannot set '${key}' — prop '${spawnId}' not found.`,
               );
               return;
            }

            if (key === 'texture') {
               const materialName = valueOrMaterial as string;
               const nextTexture = three._sourceToTexture(maybeValue);
               if (!nextTexture) {
                  console.warn(
                     `[SpawnedProp] Invalid texture source for material '${materialName}' on prop '${spawnId}'.`,
                  );
                  return;
               }

               const materials = three._findNamedMaterials(g, materialName);
               if (materials.length === 0) {
                  console.warn(
                     `[SpawnedProp] Material '${materialName}' not found on prop '${spawnId}'.`,
                  );
                  return;
               }

               for (const m of materials) {
                  const mat = m as THREE.Material & {
                     map?: THREE.Texture | null;
                     needsUpdate: boolean;
                  };
                  const prev = mat.map ?? null;
                  const tex = nextTexture.clone();

                  if (prev) {
                     tex.wrapS = prev.wrapS;
                     tex.wrapT = prev.wrapT;
                     tex.repeat.copy(prev.repeat);
                     tex.offset.copy(prev.offset);
                     tex.rotation = prev.rotation;
                     tex.center.copy(prev.center);
                     tex.flipY = prev.flipY;
                     tex.colorSpace = prev.colorSpace;
                  } else {
                     tex.colorSpace = THREE.SRGBColorSpace;
                  }

                  tex.needsUpdate = true;
                  mat.map = tex;
                  mat.needsUpdate = true;
               }
               return;
            }

            if (key === 'position') {
               const v = valueOrMaterial as { x: number; y: number; z: number };
               g.position.set(v.x, v.y, v.z);
            } else if (key === 'rotation') {
               const v = valueOrMaterial as { x: number; y: number; z: number };
               g.rotation.set(v.x, v.y, v.z);
            } else if (key === 'scale') {
               const v = valueOrMaterial as [number, number, number];
               g.scale.set(v[0], v[1], v[2]);
            } else if (key === 'water') {
               const zoneName = valueOrMaterial as string;
               const opts = maybeValue as { color?: number | string; opacity?: number } ?? {};
               three.entitiesSvc.setWaterZoneColor(g, zoneName, opts);
               return;
            }
            g.updateWorldMatrix(true, false);
            three.entitiesSvc.updateStaticBounds(spawnId);
         },
         setWaterZoneEnabled(zoneName: string, enabled: boolean): void {
            three.propSetWaterZoneEnabled(spawnId, zoneName, enabled);
         },
         mountTo(target: string, options?: PropMountOptions): void {
            three.propMountTo(spawnId, target, options);
         },
         unmount(): void {
            three.propUnmount(spawnId);
         },
         applyImpulse(impulse: { x?: number; y?: number; z?: number }): void {
            three.applyImpulse(spawnId, impulse);
         },
      };
   }

   /**
    * Play a named animation clip on a spawned model.
    * `target` can be a model display name or a prop instance ID.
    */
   playAnimation(
      target: string,
      clipName: string | string[],
      options?:
         | boolean
         | {
              duration?: number;
              easing?: string;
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
           },
   ): void {
      this.entitiesSvc.playAnimation(target, clipName, options as never);
   }

   onAnimationEvent(
      clipName: string,
      markerName: string,
      callback: () => void,
   ): () => void {
      return this.entitiesSvc.onAnimationEvent(clipName, markerName, callback);
   }

   /** Dismount the player camera and return to free-roaming FPS. */
   dismountCamera(): void {
      if (this.fpsController) {
         // Cancel any active tween so it doesn't overwrite the restored position.
         this._cameraTween = null;

         // When mounted on an external object the camera tracks the mount point.
         // mountOff() only clears _mount, leaving fpsController.position at that
         // world location. The next follow-model sync frame would then snap the
         // player model to that spot (the "teleport" bug). Return the camera to
         // the model's current eye position before dismounting.
         if (this._followModel) {
            const feet = this._followModel.position;
            this.fpsController.position.set(
               feet.x,
               feet.y + this.fpsController.eyeHeight,
               feet.z,
            );
         }

         this.fpsController.mountOff();
      }
      this.isMounted.set(false);
   }

   /**
    * Teleport the player to a standalone scene camera (placed via Spawn→Camera).
    * Sets the player's position and look direction to the camera's world transform.
    * Returns `false` if the camera is not found.
    */
   teleportToSceneCamera(
      name: string,
      tweenPos = false,
      tweenRot = false,
   ): boolean {
      const sc = this.entitiesSvc.findSceneCamera(name);
      if (!sc || !this.fpsController) return false;
      if (tweenPos || tweenRot) {
         const fromPos = this.fpsController.position.clone();
         const fromYaw = this.fpsController.heading;
         const fromPitch = (this.fpsController as unknown as { pitch: number })
            .pitch;
         this.fpsController.mountOff();
         this.isMounted.set(false);
         const euler = new THREE.Euler().setFromQuaternion(
            sc.quaternion,
            'YXZ',
         );
         this._cameraTween = {
            fromPos,
            toPos: sc.position.clone(),
            tweenPosition: tweenPos,
            tweenRotation: tweenRot,
            fromYaw,
            toYaw: euler.y,
            fromPitch,
            toPitch: euler.x,
            elapsed: 0,
            duration: 0.5,
            modelRoot: null,
            modelStartPos: null,
         };
         if (tweenRot) {
            this.fpsController.position.copy(fromPos);
            (this.fpsController as unknown as { yaw: number }).yaw = fromYaw;
            (this.fpsController as unknown as { pitch: number }).pitch =
               fromPitch;
         }
      } else {
         // Dismount if currently mounted
         this.fpsController.mountOff();
         this.isMounted.set(false);
         // Extract yaw and pitch from the scene camera quaternion
         const euler = new THREE.Euler().setFromQuaternion(
            sc.quaternion,
            'YXZ',
         );
         this.fpsController.teleportTo(sc.position, euler.y, euler.x);
      }
      return true;
   }

   /**
    * Teleport the player to a named spawner's position and facing.
    * Returns `false` if the spawner is not found.
    */
   teleportToSpawner(name: string): boolean {
      const sp = this.entitiesSvc.findSpawner(name);
      if (!sp || !this.fpsController) return false;
      this.fpsController.mountOff();
      this.isMounted.set(false);
      this.entitiesSvc.removeEntityBySpawnerName(name);
      // Move the follow model first so any bone-mounted camera reads the right
      // world position when the mount activates in the same game.set() call.
      if (this._followModel) {
         this._followModel.position.set(
            sp.position.x,
            sp.position.y,
            sp.position.z,
         );
         this._followModel.rotation.y = sp.rotationY;
         this._followModel.updateMatrixWorld(true);
      }
      const eyePos = sp.position.clone();
      eyePos.y += this.fpsController.eyeHeight;
      this.fpsController.teleportTo(eyePos, sp.rotationY, 0);
      const ry = sp.rotationY;
      const halfY = ry / 2;
      this.emitEvent('client:spawn', {
         position: { x: sp.position.x, y: sp.position.y, z: sp.position.z },
         rotation: { x: 0, y: Math.sin(halfY), z: 0, w: Math.cos(halfY) },
      });
      return true;
   }

   /** Set the scale of a spawned model's root group. Returns false if not found. */
   setModelScale(name: string, x: number, y: number, z: number): boolean {
      const group = this.entitiesSvc.findGroupByName(name);
      if (!group) return false;
      group.scale.set(x, y, z);
      return true;
   }

   /**
    * Assign a follow-model by display name. While assigned (and not mounted),
    * the model's XZ position and Y rotation mirror the player every frame.
    * Pass `null` to detach.
    */
   setFollowModel(name: string | null): void {
      this._followModel = name
         ? (this.entitiesSvc.findGroupByName(name) ?? null)
         : null;
   }

   setFollowModelYaw(enabled: boolean): void {
      this._followModelYaw = enabled;
      if (this.fpsController) this.fpsController.followYaw = enabled;
      if (!enabled && this._followModel) this._followModel.rotation.y = 0;
   }

   setFollowModelPitch(enabled: boolean): void {
      this._followModelPitch = enabled;
      if (this.fpsController) this.fpsController.followPitch = enabled;
      if (!enabled && this._followModel) this._followModel.rotation.x = 0;
   }

   /**
    * Set a model node's camera visibility + shadow casting independently.
    * Delegates to {@link ModelVisibilityService}.
    */
   setModelNodeVisibility(
      modelName: string,
      nodeName: string,
      visible: boolean,
      shadow: boolean,
   ): void {
      this.modelVis.setNodeVisibility(modelName, nodeName, visible, shadow);
   }

   /**
    * Enable or disable a named collision shape on a scene object.
    * Returns `true` when the shape was found.
    */
   setCollisionEnabled(
      modelName: string,
      shapeName: string,
      enabled: boolean,
   ): boolean {
      return this.entitiesSvc.setShapeEnabled(modelName, shapeName, enabled);
   }

   debugCollision(): void {
      this.debugSvc.logCollision(this.fpsController);
   }

   private animate(): void {
      this.rafId = requestAnimationFrame(this.animate.bind(this));

      const now = performance.now();
      const delta = Math.min((now - this.prevFrameTime) / 1000, 0.1);
      this.prevFrameTime = now;

      // Physics props move each frame; remove their stale static bounds before
      // anything runs so floor-snap can't teleport the player onto them.
      for (const entry of this.entitiesSvc.spawnEntries) {
         if (entry.physics?.position) this.entitiesSvc.removeStaticBounds(entry.id);
      }

      this.fpsController?.update(
         delta,
         (x, z) => this.worldSvc.getFloorHeight(x, z),
         this.entitiesSvc.staticBounds,
      );

      if (
         this.fpsController &&
         this.networkSvc.isConnected &&
         now - this._lastPositionSend >= 50
      ) {
         this._lastPositionSend = now;
         const pos = this.fpsController.bodyPosition;
         const hy = this.fpsController.heading / 2;
         this.networkSvc.sendPosition({
            position: { x: pos.x, y: pos.y, z: pos.z },
            rotation: { x: 0, y: Math.sin(hy), z: 0, w: Math.cos(hy) },
         });
      }

      // Follow-model: position + yaw only in free mode (controller handles both when mounted).
      if (
         this._followModel &&
         this.fpsController &&
         !this.fpsController.isMounted
      ) {
         const pos = this.fpsController.position;
         this._followModel.position.set(
            pos.x,
            pos.y - this.fpsController.eyeHeight,
            pos.z,
         );
         if (this._followModelYaw)
            this._followModel.rotation.y = this.fpsController.heading;
      }
      // Pitch follow in free mode (mounted mode is handled inside fpsController.update()).
      if (this._followModel && this.fpsController && this._followModelPitch && !this.fpsController.isMounted)
         this._followModel.rotation.x = this.fpsController.inclination;

      if (this.fpsController && this.entitiesSvc.entities.length > 0) {
         // Use bodyPosition so entity push logic operates on the model feet,
         // not the camera/eye position, when the player is mounted.
         const playerPos = this.fpsController.bodyPosition;
         for (const e of this.entitiesSvc.entities) {
            e.update(
               delta,
               (x, z) => this.worldSvc.getFloorHeight(x, z),
               playerPos,
            );
         }
         // Only sync camera from player pos in free-FPS mode; mounted mode has
         // already placed the camera at the head bone in _updateMounted.
         if (!this.fpsController.isMounted) {
            this.sceneSvc.camera.position.copy(playerPos);
         }
      }

      this.physicsSvc.update(delta, this.fpsController);
      this.entitiesSvc.updateAnimations(delta);
      this.mountSvc.updateMidpointAnchors();
      this.mountSvc.updateLaggedMounts(delta);
      this.sfxSvc.update(delta);
      this.entitiesSvc.separate(0.7);

      const crouching = this.fpsController?.isCrouching ?? false;
      if (crouching !== this._prevCrouching) {
         this._prevCrouching = crouching;
         this.bridge.emit(UI.CROUCH, crouching);
      }

      this.scriptFrameToggle = !this.scriptFrameToggle;
      if (this.scriptFrameToggle && this.scriptSvc.hasApi) {
         for (const s of this.scriptSvc.scripts)
            this.scriptSvc.runScript(s, () => s.update(this.scriptSvc.getScriptApi(s)));
      }

      this.frames++;
      if (now - this.lastTime >= 500) {
         this.fps.set(Math.round((this.frames * 1000) / (now - this.lastTime)));
         this.frames = 0;
         this.lastTime = now;
      }

      // ── Camera lerp tween ───────────────────────────────────────────────────
      if (this._cameraTween && this.fpsController) {
         const tw = this._cameraTween;
         tw.elapsed += delta;
         const t = Math.min(tw.elapsed / tw.duration, 1);
         const e = t * t * (3 - 2 * t); // smooth step

         if (tw.tweenPosition) {
            // For mounted tweens toPos is null: each frame _updateMounted has
            // already placed camera at the mount world position — lerp toward that.
            // For teleport tweens toPos is a fixed target.
            const targetPos = tw.toPos ?? this.sceneSvc.camera.position;
            // Re-base the start point by how far the model has moved since the
            // tween began, so a walking model doesn't leave the lerp origin behind
            // (which previously dragged the camera back/down into the body).
            const fromPos = tw.fromPos.clone();
            if (tw.toPos === null && tw.modelRoot && tw.modelStartPos) {
               const drift = tw.modelRoot
                  .getWorldPosition(new THREE.Vector3())
                  .sub(tw.modelStartPos);
               fromPos.add(drift);
            }
            const lerpedPos = new THREE.Vector3().lerpVectors(
               fromPos,
               targetPos,
               e,
            );
            this.sceneSvc.camera.position.copy(lerpedPos);
            this.fpsController.position.copy(lerpedPos);
         }

         if (tw.tweenRotation) {
            // Lock yaw/pitch to the lerped values, overriding mouse look.
            const lerpedYaw = tw.fromYaw + (tw.toYaw - tw.fromYaw) * e;
            const lerpedPitch = tw.fromPitch + (tw.toPitch - tw.fromPitch) * e;
            (this.fpsController as unknown as { yaw: number }).yaw = lerpedYaw;
            (this.fpsController as unknown as { pitch: number }).pitch =
               lerpedPitch;
            this.sceneSvc.camera.rotation.set(lerpedPitch, lerpedYaw, 0, 'YXZ');
         }

         if (t >= 1) this._cameraTween = null;
      }

      // ── FOV tween ────────────────────────────────────────────────────────────
      if (this._fovTween) {
         const ft = this._fovTween;
         ft.elapsed += delta;
         const progress = Math.min(ft.elapsed / ft.duration, 1);
         const e = progress * progress * (3 - 2 * progress); // smooth step
         this.sceneSvc.camera.fov = ft.from + (ft.to - ft.from) * e;
         this.sceneSvc.camera.updateProjectionMatrix();
         if (progress >= 1) this._fovTween = null;
      }

      if (this.debugSvc.enabled) {
         this.debugSvc.update(this.followModelId);
      }

      // ── Shadow camera follows player ─────────────────────────────────────────
      // Snap to shadow-map texel grid to prevent shadow swimming as the player moves.
      if (this.fpsController && this.sceneSvc.sunLight) {
         const sl = this.sceneSvc.sunLight;
         const pos = this.fpsController.position;
         const frustumSize = 40; // matches camera.top/right = 20
         const texel = frustumSize / sl.shadow.mapSize.width;
         const tx = Math.round(pos.x / texel) * texel;
         const tz = Math.round(pos.z / texel) * texel;
         sl.target.position.set(tx, 0, tz);
         sl.target.updateMatrixWorld();
         sl.position.copy(
            new THREE.Vector3(tx, 0, tz).add(
               this.sceneSvc.sun.clone().multiplyScalar(100),
            ),
         );
      }

      this.sceneSvc.render(now);

      // ── Moon shadow camera follows player ────────────────────────────────────
      // Must run after render() so syncMoonLight has (re)created the light first.
      const ml = this.sceneSvc.currentMoonLight;
      if (this.fpsController && ml?.castShadow) {
         const pos = this.fpsController.position;
         const frustumSize = 40; // matches cam.top/right = 20
         const texel = frustumSize / ml.shadow.mapSize.width;
         const tx = Math.round(pos.x / texel) * texel;
         const tz = Math.round(pos.z / texel) * texel;
         ml.position.x += tx;
         ml.position.z += tz;
         ml.target.position.set(tx, 0, tz);
         ml.target.updateMatrixWorld();
      }
   }

   private disposeAll(): void {
      if (this.rafId) {
         cancelAnimationFrame(this.rafId);
         this.rafId = 0;
      }
      document.removeEventListener('keydown', this._onDocKeyDown);
      this._inputSub?.unsubscribe();
      this._inputSub = null;
      this.fpsController?.dispose();
      this.fpsController = null;
      this.worldSvc.disposeTerrain();
      this.entitiesSvc.dispose();
      this.scriptSvc.reset();
      this.mountSvc.dispose();
      this.sfxSvc.dispose();
      this.sceneSvc.dispose();
   }
}

