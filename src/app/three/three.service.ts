import { Injectable, signal, inject, Injector } from '@angular/core';
import * as THREE from 'three';
import { Subscription } from 'rxjs';
import { MapLoaderService } from '../common/services/map-loader.service';
import { UI } from '../../api/game-api.types';
import type {
   GameScript,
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
/** A mount that lerps the prop toward the target bone each frame instead of hard-parenting. */
interface _LaggedMount {
   spawnId: string;
   targetObj: THREE.Object3D;
   /** The prop's local position in the target's space (computed at mount time). */
   localPosition: THREE.Vector3;
   /** The prop's local quaternion in the target's space (computed at mount time). */
   localQuaternion: THREE.Quaternion;
   weight: number; // 0 = instant (no lag), 1 = very slow
}

/**
 * A scene-root virtual anchor tracking the midpoint of two bones (e.g. both
 * hands), used by `PropMountOptions.targetBonesMidpoint`. Position follows
 * the bone midpoint each frame; orientation follows the target model's root
 * so a carried prop yaws with its holder.
 */
interface _MidpointAnchor {
   spawnId: string;
   anchor: THREE.Object3D;
   boneA: THREE.Object3D;
   boneB: THREE.Object3D;
   targetGroup: THREE.Object3D;
}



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
   private readonly _eventBus = new Map<string, Set<(data: unknown) => void>>();
   private readonly scripts: GameScript[] = Object.values(
      import.meta.glob<{ default: new () => GameScript }>(
         '../../gamescripts/*.ts',
         { eager: true },
      ),
   )
      .filter((m) => typeof m.default === 'function')
      .map((m) => new m.default());
   private scriptAPI: GameScriptAPI | null = null;
   private _scriptApis = new WeakMap<GameScript, GameScriptAPI>();
   private _scriptActions = new Map<
      string,
      (...args: unknown[]) => unknown | Promise<unknown>
   >();
   private _sfxIdCounter = 0;
   private _splashTexture: THREE.CanvasTexture | null = null;
   private readonly _activeSfx = new Map<string, RuntimeSfxEffect>();
   private readonly _sfxPool: RuntimeSfxEffect[] = [];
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

   /** Lagged mounts: props that lerp toward a target bone instead of hard-parenting. */
   private _laggedMounts: _LaggedMount[] = [];

   /** Virtual anchors for midpoint-of-two-bones mounts (carried items). */
   private _midpointAnchors: _MidpointAnchor[] = [];

   /** Scratch quaternions reused each frame to avoid per-frame allocation. */
   private static readonly _tmpQA = new THREE.Quaternion();
   private static readonly _tmpQB = new THREE.Quaternion();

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
      if (!this.scriptAPI || this.fpsController?.frozen) return;
      for (const s of this.scripts)
         this._runScript(s, () =>
            s.onKeyPressed?.(e.code, this._getScriptApi(s)),
         );
   };

   private _scriptNamespace(s: GameScript): string {
      const raw = s.constructor?.name ?? 'script';
      return raw.replace(/script$/i, '').toLowerCase();
   }

   private _scriptActionKey(namespace: string, action: string): string {
      return `${namespace.toLowerCase()}::${action.toLowerCase()}`;
   }

   registerScriptAction(
      namespace: string,
      action: string,
      handler: (...args: unknown[]) => unknown | Promise<unknown>,
   ): () => void {
      const key = this._scriptActionKey(namespace, action);
      this._scriptActions.set(key, handler);
      return () => {
         const current = this._scriptActions.get(key);
         if (current === handler) this._scriptActions.delete(key);
      };
   }

   async callScriptAction<T = unknown>(
      namespace: string,
      action: string,
      ...args: unknown[]
   ): Promise<T> {
      const key = this._scriptActionKey(namespace, action);
      const handler = this._scriptActions.get(key);
      if (!handler) {
         throw new Error(
            `[game.call] Action '${action}' is not registered under namespace '${namespace}'.`,
         );
      }
      const result = await handler(...args);
      return result as T;
   }

   private _getScriptApi(script: GameScript): GameScriptAPI {
      const cached = this._scriptApis.get(script);
      if (cached) return cached;
      if (!this.scriptAPI) {
         throw new Error('[scripts] Script API not initialized.');
      }

      const namespace = this._scriptNamespace(script);
      const scoped = new Proxy(this.scriptAPI as Record<string, unknown>, {
         get: (target, prop) => {
            if (prop === 'register') {
               return (
                  action: string,
                  handler: (...args: unknown[]) => unknown | Promise<unknown>,
               ) => this.registerScriptAction(namespace, action, handler);
            }
            if (prop === 'call') {
               return <T = unknown>(
                  targetNamespace: string,
                  action: string,
                  ...args: unknown[]
               ) => this.callScriptAction<T>(targetNamespace, action, ...args);
            }

            const value = Reflect.get(target, prop, target);
            if (typeof value === 'function') {
               // Callable objects that carry extra own properties (e.g.
               // `animate.onEvent`) must NOT be rebound — binding strips those
               // properties. They use closures instead of `this`.
               if (Object.keys(value as object).length > 0) return value;
               return value.bind(target);
            }
            return value;
         },
      }) as unknown as GameScriptAPI;

      this._scriptApis.set(script, scoped);
      return scoped;
   }

   async init(canvas: HTMLCanvasElement): Promise<void> {
      this.disposeAll();

      // Route server messages into the local event bus.
      this.networkSvc.onServerMessage = (type, data) =>
         this._emitLocal(type, data);

      await this.sceneSvc.init(canvas);

      this.fpsController = new FpsController(this.sceneSvc.camera, canvas);
      this.fpsController.onEvent = (event) => {
         if (!this.scriptAPI) return;
         for (const s of this.scripts)
            this._runScript(s, () =>
               s.onControllerEvent?.(event, this._getScriptApi(s)),
            );
      };

      this.worldSvc.buildFallbackGround();

      document.addEventListener('keydown', this._onDocKeyDown);
      this._inputSub = this.bridge.gameInput$.subscribe((evt) => {
         if (!this.scriptAPI) return;
         for (const s of this.scripts)
            this._runScript(s, () =>
               s.onInputEvent?.(evt.action, this._getScriptApi(s)),
            );
      });
      this.animate();

      void import('../../api/game-api.service').then(
         async ({ GameApiService }) => {
            const api = this.injector.get(GameApiService);

            // Split scripts into priority and normal.
            const priorityScripts = this.scripts.filter(
               (s) => s.priority === true,
            );
            const normalScripts = this.scripts.filter((s) => !s.priority);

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
                  preload: (type, options) => three.preloadSfx(type, options),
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
            this.scriptAPI = api as GameScriptAPI;
            api.exposeOnWindow();

            // Priority scripts first, then normal.
            for (const s of priorityScripts)
               await this._runScriptAsync(s, () =>
                  s.onLoad?.(this._getScriptApi(s)),
               );
            for (const s of normalScripts)
               this._runScript(s, () => s.onLoad?.(this._getScriptApi(s)));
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

   /** Fire event on the local bus only (used for incoming server messages). */
   private _emitLocal(name: string, data?: unknown): void {
      const handlers = this._eventBus.get(name);
      if (handlers) for (const h of handlers) h(data);
   }

   /**
    * Broadcast an event. If the name starts with `'client:'` and the client is
    * connected to a server, the event is also forwarded over the events channel.
    */
   emitEvent(name: string, data?: unknown): void {
      if (name.startsWith('client:') && this.networkSvc.isConnected) {
         this.networkSvc.sendEvent(name, data);
      }
      this._emitLocal(name, data);
   }

   onEvent(name: string, handler: (data: unknown) => void): () => void {
      let set = this._eventBus.get(name);
      if (!set) {
         set = new Set();
         this._eventBus.set(name, set);
      }
      set.add(handler);
      return () => set!.delete(handler);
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

   /**
    * Physics simulation for spawned props: gravity + slope-based rolling.
    * Called each frame before animation updates so world matrices are fresh.
    */
   private static readonly _physTmpAxis = new THREE.Vector3();
   private static readonly _physTmpQuat = new THREE.Quaternion();
   private static readonly _physTmpLocal = new THREE.Vector3();
   private static readonly _physTmpPush = new THREE.Vector3();
   private static readonly _physTmpLever = new THREE.Vector3();
   private static readonly _physTmpCorners = new Float64Array(24);

   /**
    * Returns the Y offset from the group origin to its lowest corner after
    * applying the current rotation and scale.  Used so floor collision is
    * resolved against the actual bottom of a rotated prop, not its centre.
    *
    * Only the Y row of the quaternion rotation matrix is needed, so we
    * compute it directly rather than building the full matrix.
    */
   private _lowestCornerOffset(entry: SpawnEntry): number {
      const bbox = entry.localBbox;
      if (!bbox) return 0;

      const { x: qx, y: qy, z: qz, w: qw } = entry.group.quaternion;
      const { x: sx, y: sy, z: sz } = entry.group.scale;

      // Y row of the rotation matrix derived from the unit quaternion.
      const r10 = 2 * (qx * qy + qw * qz);
      const r11 = 1 - 2 * (qx * qx + qz * qz);
      const r12 = 2 * (qy * qz - qw * qx);

      // Walk all 8 AABB corners, keep the minimum rotated Y.
      let minY = Infinity;
      for (let i = 0; i < 8; i++) {
         const cx = (i & 1 ? bbox.max.x : bbox.min.x) * sx;
         const cy = (i & 2 ? bbox.max.y : bbox.min.y) * sy;
         const cz = (i & 4 ? bbox.max.z : bbox.min.z) * sz;
         const ry = r10 * cx + r11 * cy + r12 * cz;
         if (ry < minY) minY = ry;
      }
      return minY; // negative when any corner hangs below the origin
   }

   /**
    * Horizontal lever arm from the support footprint to the centre of mass,
    * in world space (y is left at 0).  Corners within 4 cm of the lowest one
    * form the support; the lever is the XZ offset from their centroid to the
    * rotated bbox centre.  Zero when a prop rests flat (CoM over the support),
    * a restoring arm when slightly tilted, and a growing arm once the CoM
    * passes the support edge — i.e. past the tipping point.
    */
   private _tipLeverArm(entry: SpawnEntry, out: THREE.Vector3): THREE.Vector3 | null {
      const corners = this._rotatedCorners(entry);
      if (!corners) return null;

      let minY = Infinity;
      for (let i = 0; i < 8; i++) {
         if (corners[i * 3 + 1] < minY) minY = corners[i * 3 + 1];
      }

      // CoM = rotated bbox centre = mean of the rotated corners.
      let sumX = 0, sumZ = 0, n = 0, comX = 0, comZ = 0;
      for (let i = 0; i < 8; i++) {
         comX += corners[i * 3] / 8;
         comZ += corners[i * 3 + 2] / 8;
         if (corners[i * 3 + 1] <= minY + 0.04) {
            sumX += corners[i * 3];
            sumZ += corners[i * 3 + 2];
            n++;
         }
      }
      if (!n) return null;

      return out.set(comX - sumX / n, 0, comZ - sumZ / n);
   }

   /**
    * Rotates the scaled local-bbox corners into world space (as offsets from
    * the group origin) into the shared `_physTmpCorners` scratch buffer.
    * Returns null when the entry has no local bbox.
    */
   private _rotatedCorners(entry: SpawnEntry): Float64Array | null {
      const bbox = entry.localBbox;
      if (!bbox) return null;

      const { x: qx, y: qy, z: qz, w: qw } = entry.group.quaternion;
      const { x: sx, y: sy, z: sz } = entry.group.scale;

      // Full rotation matrix derived from the unit quaternion.
      const r00 = 1 - 2 * (qy * qy + qz * qz), r01 = 2 * (qx * qy - qw * qz), r02 = 2 * (qx * qz + qw * qy);
      const r10 = 2 * (qx * qy + qw * qz), r11 = 1 - 2 * (qx * qx + qz * qz), r12 = 2 * (qy * qz - qw * qx);
      const r20 = 2 * (qx * qz - qw * qy), r21 = 2 * (qy * qz + qw * qx), r22 = 1 - 2 * (qx * qx + qy * qy);

      const corners = ThreeService._physTmpCorners;
      for (let i = 0; i < 8; i++) {
         const cx = (i & 1 ? bbox.max.x : bbox.min.x) * sx;
         const cy = (i & 2 ? bbox.max.y : bbox.min.y) * sy;
         const cz = (i & 4 ? bbox.max.z : bbox.min.z) * sz;
         corners[i * 3]     = r00 * cx + r01 * cy + r02 * cz;
         corners[i * 3 + 1] = r10 * cx + r11 * cy + r12 * cz;
         corners[i * 3 + 2] = r20 * cx + r21 * cy + r22 * cz;
      }
      return corners;
   }

   private static readonly _physTmpExtents = { minY: 0, maxY: 0, radius: 0 };

   /**
    * World-space collision extents of a prop derived from its rotated bbox
    * corners: vertical min/max offsets from the group origin and the
    * horizontal bounding radius.  Unlike reading the raw local bbox, this is
    * correct for props spawned (or knocked) into a rotated pose.  The result
    * is written into a shared scratch object — copy values before the next call.
    */
   private _worldExtents(entry: SpawnEntry): { minY: number; maxY: number; radius: number } | null {
      const corners = this._rotatedCorners(entry);
      if (!corners) return null;

      let minY = Infinity, maxY = -Infinity, r2 = 0;
      for (let i = 0; i < 8; i++) {
         const x = corners[i * 3], y = corners[i * 3 + 1], z = corners[i * 3 + 2];
         if (y < minY) minY = y;
         if (y > maxY) maxY = y;
         const d2 = x * x + z * z;
         if (d2 > r2) r2 = d2;
      }

      const out = ThreeService._physTmpExtents;
      out.minY = minY;
      out.maxY = maxY;
      out.radius = Math.sqrt(r2);
      return out;
   }

   /** Wake a sleeping physics prop and restart its rest timer. */
   private _wakeProp(entry: SpawnEntry): void {
      entry.physicsAsleep = false;
      entry.physicsSleepTimer = 0;
   }

   private _updatePhysicsProps(delta: number): void {
      for (const entry of this.entitiesSvc.spawnEntries) {
         if (!entry.physics?.position && !entry.physics?.rotation) continue;
         if (entry.mountedTo) continue;

         const group = entry.group;
         const pos = group.position;

         // ── Sleep mode: skip simulation while at rest ─────────────────────
         // Wake if something external (editor gizmo, script) moved the prop,
         // so it doesn't hover where it was dragged.
         if (entry.physicsAsleep) {
            const sp = entry.physicsSleepPos;
            const moved = !sp
               || Math.abs(pos.x - sp.x) > 1e-4
               || Math.abs(pos.y - sp.y) > 1e-4
               || Math.abs(pos.z - sp.z) > 1e-4;
            if (!moved) continue;
            this._wakeProp(entry);
         }

         if (!entry.physicVelocity) entry.physicVelocity = new THREE.Vector3();
         if (!entry.physicAngularVelocity) entry.physicAngularVelocity = new THREE.Vector3();
         const vel = entry.physicVelocity;
         const angVel = entry.physicAngularVelocity;

         // ── Position: gravity ────────────────────────────────────────────
         if (entry.physics.position) {
            vel.y -= 15 * delta;
            pos.x += vel.x * delta;
            pos.y += vel.y * delta;
            pos.z += vel.z * delta;
         }

         // ── Rotation: integrate angular velocity into quaternion ──────────
         // Done before the floor check so we can resolve against the new pose.
         if (entry.physics.rotation) {
            const speed = angVel.length();
            if (speed > 0.001) {
               ThreeService._physTmpAxis.copy(angVel).divideScalar(speed);
               ThreeService._physTmpQuat.setFromAxisAngle(ThreeService._physTmpAxis, speed * delta);
               group.quaternion.premultiply(ThreeService._physTmpQuat);
            }
         }

         // ── Floor collision (centre + rotated bbox) ──────────────────────
         // lowestCornerOffset is the Y distance from the group origin to its
         // lowest corner in world space — negative when a corner dips below.
         const lowestOffset = this._lowestCornerOffset(entry);
         const floorH = this.worldSvc.getFloorHeight(pos.x, pos.z);
         const lowestY  = pos.y + lowestOffset;
         const onGround  = lowestY <= floorH + 0.05;

         if (lowestY < floorH) {
            pos.y += floorH - lowestY; // push up so lowest corner sits on floor
            if (vel.y < 0) {
               // A resting prop re-enters this branch every frame (gravity sinks
               // it, the floor pushes it back), so spin may only be damped on a
               // real impact or tipping motion dies within a few frames.
               const impact = Math.abs(vel.y) > 0.5;
               vel.y = impact ? -vel.y * 0.3 : 0;
               vel.x *= 0.85;
               vel.z *= 0.85;
               if (impact) angVel.multiplyScalar(0.6);
            }
         }

         // ── Static obstacle collision (sphere vs OBB / capsule / ramp) ─────
         if (entry.localBbox) {
            const bbox = entry.localBbox;
            const sc   = entry.group.scale;
            // Bounding sphere: largest half-extent from bbox origin, scaled.
            const propR = Math.max(
               Math.max(Math.abs(bbox.max.x), Math.abs(bbox.min.x)) * Math.abs(sc.x),
               Math.max(Math.abs(bbox.max.y), Math.abs(bbox.min.y)) * Math.abs(sc.y),
               Math.max(Math.abs(bbox.max.z), Math.abs(bbox.min.z)) * Math.abs(sc.z),
            );
            const local = ThreeService._physTmpLocal;
            const push  = ThreeService._physTmpPush;

            for (const obs of this.entitiesSvc.staticBounds) {
               if (obs.kind === 'ramp') {
                  const surfY = obs.surfaceWorldYAt(pos.x, pos.z);
                  if (surfY === -Infinity) continue;
                  const bottomY = pos.y + bbox.min.y * Math.abs(sc.y);
                  if (bottomY < surfY) {
                     pos.y += surfY - bottomY;
                     if (vel.y < 0) {
                        const impact = Math.abs(vel.y) > 0.5;
                        vel.y = impact ? -vel.y * 0.3 : 0;
                        vel.x *= 0.85; vel.z *= 0.85;
                        if (impact) angVel.multiplyScalar(0.6);
                     }
                  }
                  continue;
               }

               if (obs.kind === 'capsule') {
                  const p0 = obs.p0, p1 = obs.p1;
                  const abx = p1.x - p0.x, aby = p1.y - p0.y, abz = p1.z - p0.z;
                  const abLenSq = abx*abx + aby*aby + abz*abz;
                  const t = abLenSq > 1e-12
                     ? Math.max(0, Math.min(1, ((pos.x-p0.x)*abx + (pos.y-p0.y)*aby + (pos.z-p0.z)*abz) / abLenSq))
                     : 0;
                  const cx = p0.x + t*abx, cy = p0.y + t*aby, cz = p0.z + t*abz;
                  const dx = pos.x - cx, dy = pos.y - cy, dz = pos.z - cz;
                  const dist = Math.sqrt(dx*dx + dy*dy + dz*dz);
                  const minD = obs.radius + propR;
                  if (dist >= minD || dist < 1e-8) continue;
                  const pen = minD - dist;
                  const nx = dx/dist, ny = dy/dist, nz = dz/dist;
                  pos.x += nx*pen; pos.y += ny*pen; pos.z += nz*pen;
                  const vAlong = vel.x*nx + vel.y*ny + vel.z*nz;
                  if (vAlong < 0) {
                     const r = Math.abs(vel.y) > 0.5 ? 0.4 : 0.1;
                     vel.x -= nx*vAlong*(1+r); vel.y -= ny*vAlong*(1+r); vel.z -= nz*vAlong*(1+r);
                     vel.multiplyScalar(0.9);
                     angVel.multiplyScalar(0.7);
                  }
                  continue;
               }

               // OBB: sphere vs oriented box.
               const obb = obs;
               const hx = obb.halfExtents.x, hy = obb.halfExtents.y, hz = obb.halfExtents.z;
               // Broad phase: axis-aligned.
               const dx0 = pos.x - obb.center.x, dy0 = pos.y - obb.center.y, dz0 = pos.z - obb.center.z;
               if (Math.abs(dx0) > hx+propR+0.1 || Math.abs(dy0) > hy+propR+0.1 || Math.abs(dz0) > hz+propR+0.1) continue;

               obb.worldToLocal(pos, local);
               // Closest point on OBB surface to sphere centre (in OBB local space).
               const clx = Math.max(-hx, Math.min(hx, local.x));
               const cly = Math.max(-hy, Math.min(hy, local.y));
               const clz = Math.max(-hz, Math.min(hz, local.z));
               const ddx = local.x - clx, ddy = local.y - cly, ddz = local.z - clz;
               const dist2 = ddx*ddx + ddy*ddy + ddz*ddz;

               let nlx: number, nly: number, nlz: number, pen: number;
               if (dist2 < 1e-16) {
                  // Sphere centre inside OBB — push out along min-penetration axis.
                  const dNX = hx - Math.abs(local.x);
                  const dNY = hy - Math.abs(local.y);
                  const dNZ = hz - Math.abs(local.z);
                  if (dNX <= dNY && dNX <= dNZ) { nlx = local.x >= 0 ? 1 : -1; nly = 0; nlz = 0; pen = dNX + propR; }
                  else if (dNY <= dNZ)           { nlx = 0; nly = local.y >= 0 ? 1 : -1; nlz = 0; pen = dNY + propR; }
                  else                           { nlx = 0; nly = 0; nlz = local.z >= 0 ? 1 : -1; pen = dNZ + propR; }
               } else {
                  const dist = Math.sqrt(dist2);
                  if (dist >= propR) continue;
                  pen = propR - dist;
                  nlx = ddx/dist; nly = ddy/dist; nlz = ddz/dist;
               }

               // Convert local push normal to world space.
               obb.localDirToWorld(push.set(nlx, nly, nlz), push);
               pos.addScaledVector(push, pen);
               const vAlong = vel.dot(push);
               if (vAlong < 0) {
                  const r = Math.abs(vel.y) > 0.5 ? 0.4 : 0.1;
                  vel.addScaledVector(push, -vAlong * (1 + r));
                  vel.multiplyScalar(0.9);
                  angVel.multiplyScalar(0.7);
               }
            }
         }

         // ── Rotation: angular acceleration from slope / airborne tumble ───
         if (entry.physics.rotation) {
            if (onGround) {
               const eps = 0.25;
               const h0 = this.worldSvc.getFloorHeight(pos.x, pos.z);
               const hX = this.worldSvc.getFloorHeight(pos.x + eps, pos.z);
               const hZ = this.worldSvc.getFloorHeight(pos.x, pos.z + eps);
               const slopeX = (hX - h0) / eps;
               const slopeZ = (hZ - h0) / eps;

               // Static-friction deadzone: gentle slopes shouldn't torque the
               // prop at all, or uneven terrain keeps feeding spin and the
               // prop can never settle below the sleep threshold.
               if (slopeX * slopeX + slopeZ * slopeZ > 0.04) {
                  const rollAccel = 10;
                  angVel.x += -slopeZ * rollAccel * delta;
                  angVel.z +=  slopeX * rollAccel * delta;
               }

               if (entry.localBbox) {
                  const bbox = entry.localBbox;
                  const sc = entry.group.scale;
                  const halfR = Math.max(
                     (bbox.max.x - bbox.min.x) * Math.abs(sc.x),
                     (bbox.max.y - bbox.min.y) * Math.abs(sc.y),
                     (bbox.max.z - bbox.min.z) * Math.abs(sc.z),
                  ) / 2;

                  // Ground friction torque: drag pins the sliding base while
                  // inertia carries the top onward, steering the spin toward
                  // forward rolling (ω → (v.z, −v.x)/r). Gated on sliding speed
                  // so it can't damp gravity tipping on a stationary prop.
                  const hspeed = Math.sqrt(vel.x * vel.x + vel.z * vel.z);
                  if (hspeed > 0.3) {
                     const invR = 1 / Math.max(0.1, halfR);
                     const blend = Math.min(1, 6 * delta);
                     angVel.x += ( vel.z * invR - angVel.x) * blend;
                     angVel.z += (-vel.x * invR - angVel.z) * blend;
                  }

                  // Gravity torque about the support edge (τ = r × mg): rights a
                  // nudged prop, and once the CoM passes the support it keeps the
                  // prop falling so a player impulse can flip it all the way over.
                  const lever = this._tipLeverArm(entry, ThreeService._physTmpLever);
                  if (lever) {
                     // g / I with a box-ish inertia estimate from the half-extent.
                     const tipAccel = 15 * 0.5 / Math.max(0.05, halfR * halfR);
                     angVel.x += lever.z * tipAccel * delta;
                     angVel.z -= lever.x * tipAccel * delta;

                     // The restoring torque is a lossless spring, so a nudged
                     // prop rocks forever. Real props bleed energy in each
                     // face-slap; approximate that by damping hard while the
                     // gravity torque does negative work (brakes the swing).
                     // A genuine flip has the torque assisting — unaffected.
                     const work = lever.z * angVel.x - lever.x * angVel.z;
                     if (work < 0) angVel.multiplyScalar(Math.max(0, 1 - 8 * delta));
                  }
               }
               angVel.multiplyScalar(Math.max(0, 1 - 1.5 * delta));
            } else {
               const hspeed = Math.sqrt(vel.x * vel.x + vel.z * vel.z);
               if (hspeed > 0.1) {
                  // Tumble forward over the direction of travel (ω = (v.z, −v.x)).
                  const scale = 3 * delta / hspeed;
                  angVel.x +=  vel.z * scale;
                  angVel.z += -vel.x * scale;
               }
               angVel.multiplyScalar(Math.max(0, 1 - 0.3 * delta));
            }
         }

         // ── Fall asleep once settled ──────────────────────────────────────
         // Stops the per-frame gravity/floor churn (and its micro-jitter) for
         // props at rest; contacts, impulses, or external moves wake them.
         const restingLin = vel.lengthSq() < 0.01;        // < 0.1 m/s
         const restingAng = angVel.lengthSq() < 0.0225;   // < 0.15 rad/s
         if (onGround && restingLin && restingAng) {
            entry.physicsSleepTimer = (entry.physicsSleepTimer ?? 0) + delta;
            if (entry.physicsSleepTimer >= 0.5) {
               entry.physicsAsleep = true;
               vel.set(0, 0, 0);
               angVel.set(0, 0, 0);
               (entry.physicsSleepPos ??= new THREE.Vector3()).copy(pos);
            }
         } else {
            entry.physicsSleepTimer = 0;
         }

         // Physics-enabled (movable) props are handled by the impulse system below;
         // registering them as static obstacles would cause the player to step on top.
         if (entry.collisionEnabled !== false && !entry.physics?.position) {
            this.entitiesSvc.updateStaticBounds(entry.id);
         }
      }

      // ── Prop-to-prop collision (weight-based impulse) ────────────────────
      // Collect active physics props once per frame to avoid inner-loop re-scan.
      const physProps = this.entitiesSvc.spawnEntries.filter(
         (e) => (e.physics?.position || e.physics?.rotation) && !e.mountedTo,
      );

      for (let i = 0; i < physProps.length; i++) {
         for (let j = i + 1; j < physProps.length; j++) {
            const a = physProps[i];
            const b = physProps[j];
            // Two sleeping props can't start colliding on their own.
            if (a.physicsAsleep && b.physicsAsleep) continue;

            const posA = a.group.position;
            const posB = b.group.position;

            // Horizontal radii from rotated bbox corners (the shared extents
            // scratch is overwritten per call, so read the radius immediately).
            const extA = this._worldExtents(a);
            const radA = extA ? extA.radius : 0.5;
            const extB = this._worldExtents(b);
            const radB = extB ? extB.radius : 0.5;

            const dx = posB.x - posA.x;
            const dz = posB.z - posA.z;
            const dist2 = dx * dx + dz * dz;
            const minDist = radA + radB;
            if (dist2 >= minDist * minDist || dist2 < 1e-6) continue;

            // A moving prop ran into a sleeping one — wake it so it reacts.
            if (a.physicsAsleep) this._wakeProp(a);
            if (b.physicsAsleep) this._wakeProp(b);

            const dist = Math.sqrt(dist2);
            const nx = dx / dist;
            const nz = dz / dist;

            const massA = Math.max(0.01, a.physics?.weight ?? 0.5);
            const massB = Math.max(0.01, b.physics?.weight ?? 0.5);
            const invTotal = 1 / (massA + massB);

            // Position correction: push apart, heavier prop yields less.
            const overlap = minDist - dist;
            const shareA = massB * invTotal; // fraction A must move
            const shareB = massA * invTotal; // fraction B must move
            if (a.physics?.position) { posA.x -= nx * overlap * shareA; posA.z -= nz * overlap * shareA; }
            if (b.physics?.position) { posB.x += nx * overlap * shareB; posB.z += nz * overlap * shareB; }

            // Velocity impulse along normal (only when approaching).
            const velA = a.physicVelocity;
            const velB = b.physicVelocity;
            if (velA && velB) {
               const relVn = (velA.x - velB.x) * nx + (velA.z - velB.z) * nz;
               if (relVn < 0) {
                  const restitution = 0.3;
                  const j = -(1 + restitution) * relVn * invTotal;
                  if (a.physics?.position) { velA.x += j * massB * nx; velA.z += j * massB * nz; }
                  if (b.physics?.position) { velB.x -= j * massA * nx; velB.z -= j * massA * nz; }
               }
            }
         }
      }

      // ── Player → prop impulse ────────────────────────────────────────────
      const fps = this.fpsController;
      if (fps) {
         const playerPos = fps.bodyPosition;
         const playerVel = (fps as unknown as { velocity: THREE.Vector3 }).velocity;
         const PLAYER_R = 0.3;
         // When mounted, bodyPosition is model root (feet level); free-FPS it's the eye.
         const playerFeetY = fps.isMounted ? playerPos.y : playerPos.y - fps.eyeHeight;
         const playerHeadY = fps.isMounted ? playerPos.y + fps.eyeHeight : playerPos.y;

         for (const entry of physProps) {
            const hasPosPhys = !!entry.physics?.position;
            const hasRotPhys = !!(entry.physics?.rotation && entry.physicAngularVelocity);
            if (!hasPosPhys && !hasRotPhys) continue;

            const propPos = entry.group.position;
            // Rotated-corner extents so props spawned (or knocked) into a
            // rotated pose still pass the overlap tests below.
            const ext = this._worldExtents(entry);
            const propMinY = propPos.y + (ext ? ext.minY : -0.5);
            const propMaxY = propPos.y + (ext ? ext.maxY :  0.5);
            const propR = ext ? ext.radius : 0.5;

            const dx = propPos.x - playerPos.x;
            const dz = propPos.z - playerPos.z;
            const dist2 = dx * dx + dz * dz;
            const minDist = PLAYER_R + propR;

            // Skip if there is no vertical overlap between player and prop.
            if (propMinY >= playerHeadY || propMaxY <= playerFeetY) continue;

            if (dist2 >= minDist * minDist || dist2 < 1e-6) continue;

            if (entry.physicsAsleep) this._wakeProp(entry);

            const dist = Math.sqrt(dist2);
            const nx = dx / dist;
            const nz = dz / dist;

            const playerMass = fps.weight;
            const propMass = Math.max(0.01, entry.physics?.weight ?? 0.5);
            const totalMass = playerMass + propMass;
            const propShare = playerMass / totalMass;
            const playerShare = propMass / totalMass;

            // Split the position correction by mass so heavy props push the player
            // back. Rotation-only props don't translate; the static-bounds
            // resolver keeps blocking the player against them.
            if (hasPosPhys) {
               const overlap = minDist - dist;
               propPos.x += nx * overlap * propShare;
               propPos.z += nz * overlap * propShare;
               playerPos.x -= nx * overlap * playerShare;
               playerPos.z -= nz * overlap * playerShare;
            }

            const relVn = playerVel.x * nx + playerVel.z * nz;
            if (relVn > 0) {
               const restitution = 0.4;
               const impulseMag = (1 + restitution) * relVn * playerMass / totalMass;

               if (hasPosPhys) {
                  // Cancel the player's velocity component into the prop so the FPS
                  // controller doesn't immediately undo the position correction next frame.
                  playerVel.x -= relVn * nx * playerShare;
                  playerVel.z -= relVn * nz * playerShare;

                  const propVel = entry.physicVelocity!;
                  propVel.x += impulseMag * nx;
                  propVel.z += impulseMag * nz;
               }

               // Angular impulse: rolling + tipping from contact-point torque (r × F).
               if (hasRotPhys) {
                  const angVel = entry.physicAngularVelocity!;
                  // Rolling: tangential spin as if there were surface friction —
                  // forward over the push direction (ω = (n.z, −n.x)).
                  angVel.x +=  nz * impulseMag * 0.5;
                  angVel.z += -nx * impulseMag * 0.5;
                  // Tipping: τ = r × F where r.y = (playerCenterY − propCenterY).
                  // Hitting above the prop CoM tips it forward; below tips it backward.
                  const playerCenterY = playerFeetY + fps.eyeHeight * 0.5;
                  const propCenterY = (propMinY + propMaxY) / 2;
                  const yOffset = playerCenterY - propCenterY;
                  const tipScale = 1.5 / Math.max(0.1, propR);
                  angVel.x += yOffset * nz * impulseMag * tipScale;
                  angVel.z -= yOffset * nx * impulseMag * tipScale;
               }
            }
         }
      }
   }

   private _clearLaggedMount(spawnId: string): void {
      this._laggedMounts = this._laggedMounts.filter((m) => m.spawnId !== spawnId);
   }

   /** Parse the PropMountOptions.rotation formats into a quaternion. */
   private static _parseRotation(
      r: NonNullable<PropMountOptions['rotation']>,
   ): THREE.Quaternion {
      if (Array.isArray(r)) {
         if (r.length === 3) {
            const deg = Math.PI / 180;
            return new THREE.Quaternion().setFromEuler(
               new THREE.Euler(r[0] * deg, r[1] * deg, r[2] * deg),
            );
         }
         return new THREE.Quaternion(r[0], r[1], r[2], r[3]);
      }
      if ('w' in r) return new THREE.Quaternion(r.x, r.y, r.z, r.w);
      return new THREE.Quaternion().setFromEuler(new THREE.Euler(r.x, r.y, r.z));
   }

   private static readonly _midTmpA = new THREE.Vector3();
   private static readonly _midTmpB = new THREE.Vector3();

   /** Snap a midpoint anchor to its bones (position) and target root (yaw). */
   private _updateMidpointAnchor(rec: _MidpointAnchor): void {
      rec.boneA.updateWorldMatrix(true, false);
      rec.boneB.updateWorldMatrix(true, false);
      const a = ThreeService._midTmpA.setFromMatrixPosition(
         rec.boneA.matrixWorld,
      );
      const b = ThreeService._midTmpB.setFromMatrixPosition(
         rec.boneB.matrixWorld,
      );
      rec.anchor.position.copy(a).add(b).multiplyScalar(0.5);
      rec.targetGroup.getWorldQuaternion(rec.anchor.quaternion);
      rec.anchor.updateWorldMatrix(false, false);
   }

   private _updateMidpointAnchors(): void {
      for (const rec of this._midpointAnchors) this._updateMidpointAnchor(rec);
   }

   private _clearMidpointAnchor(spawnId: string): void {
      this._midpointAnchors = this._midpointAnchors.filter((m) => {
         if (m.spawnId !== spawnId) return true;
         m.anchor.parent?.remove(m.anchor);
         return false;
      });
   }

   private static readonly _lagTmpVec = new THREE.Vector3();
   private static readonly _lagTmpQuat = new THREE.Quaternion();
   private static readonly _lagTmpMat = new THREE.Matrix4();
   private static readonly _lagTmpScale = new THREE.Vector3(1, 1, 1);

   private _updateLaggedMounts(delta: number): void {
      if (!this._laggedMounts.length) return;
      const tmpVec  = ThreeService._lagTmpVec;
      const tmpQuat = ThreeService._lagTmpQuat;
      const tmpMat  = ThreeService._lagTmpMat;
      for (const m of this._laggedMounts) {
         const entry = this.entitiesSvc.spawnEntries.find((e) => e.id === m.spawnId);
         if (!entry) continue;
         m.targetObj.updateWorldMatrix(true, false);
         // Target world transform = targetObj.matrixWorld × localTransform
         tmpMat.compose(m.localPosition, m.localQuaternion, ThreeService._lagTmpScale);
         tmpMat.premultiply(m.targetObj.matrixWorld);
         tmpVec.setFromMatrixPosition(tmpMat);
         tmpQuat.setFromRotationMatrix(tmpMat);
         // Exponential lerp toward target. weight=0 snaps instantly;
         // weight=1 is very slow. k range: 0→∞ so small weights feel snappy.
         if (m.weight <= 0) {
            entry.group.position.copy(tmpVec);
            entry.group.quaternion.copy(tmpQuat);
         } else {
            // Map (0,1] weight to (∞,0] k via reciprocal so low weights are fast.
            const k = (1 - m.weight) / m.weight * 6;
            const t = 1 - Math.exp(-k * delta);
            entry.group.position.lerp(tmpVec, t);
            entry.group.quaternion.slerp(tmpQuat, t);
         }
      }
   }

   /**
    * Mount a spawned prop onto another model or prop.
    *
    * Reparents the source prop's Three.js group so it follows the target
    * automatically when the target moves or animates.
    */
   propMountTo(
      sourceNameOrId: string,
      targetNameOrId: string,
      options?: PropMountOptions,
   ): void {
      const sourceEntry = this._resolveSpawnEntry(sourceNameOrId);
      if (!sourceEntry) {
         console.warn(
            `[prop.mountTo] Source prop '${sourceNameOrId}' not found.`,
         );
         return;
      }

      const targetEntry = this._resolveSpawnEntry(targetNameOrId);
      if (!targetEntry) {
         console.warn(`[prop.mountTo] Target '${targetNameOrId}' not found.`);
         return;
      }

      // Re-mounting: drop stale lag/anchor records from a previous mount.
      this._clearLaggedMount(sourceEntry.id);
      this._clearMidpointAnchor(sourceEntry.id);

      const sourceGroup = sourceEntry.group;
      // Captured before reparenting so midpoint mounts can preserve the
      // prop's world transform at grab time (used as the lag starting point).
      const preMountWorldQuat = sourceGroup.getWorldQuaternion(
         new THREE.Quaternion(),
      );
      const preMountWorldPos = sourceGroup.getWorldPosition(
         new THREE.Vector3(),
      );
      let parentObj: THREE.Object3D = targetEntry.group;
      const basePos = new THREE.Vector3(0, 0, 0);
      const baseQuat = new THREE.Quaternion(0, 0, 0, 1);
      let mountPointUsed = false;
      let midpointUsed = false;

      // Midpoint-of-two-bones anchor? Takes precedence over mount points/bones.
      if (options?.targetBonesMidpoint) {
         const [nameA, nameB] = options.targetBonesMidpoint;
         const boneA =
            this.findBone(targetEntry.name, nameA) ??
            targetEntry.group.getObjectByName(nameA);
         const boneB =
            this.findBone(targetEntry.name, nameB) ??
            targetEntry.group.getObjectByName(nameB);
         if (boneA && boneB && this.sceneSvc.scene) {
            const anchor = new THREE.Object3D();
            this.sceneSvc.scene.add(anchor);
            const rec: _MidpointAnchor = {
               spawnId: sourceEntry.id,
               anchor,
               boneA,
               boneB,
               targetGroup: targetEntry.group,
            };
            this._midpointAnchors.push(rec);
            this._updateMidpointAnchor(rec);
            parentObj = anchor;
            midpointUsed = true;
         } else {
            console.warn(
               `[prop.mountTo] Midpoint bones '${nameA}'/'${nameB}' not found on '${targetNameOrId}', mounting to model root.`,
            );
         }
      }

      // Mount point?
      if (!midpointUsed && options?.targetMountPointName) {
         const mount = targetEntry.collisionData?.mounts?.find(
            (m) => m.name === options!.targetMountPointName,
         );
         if (mount) {
            basePos.set(
               mount.position[0],
               mount.position[1],
               mount.position[2],
            );
            if (mount.quaternion) {
               baseQuat.set(
                  mount.quaternion[0],
                  mount.quaternion[1],
                  mount.quaternion[2],
                  mount.quaternion[3],
               );
            }
            mountPointUsed = true;

            // If mount point is tied to a bone and user didn't override with targetBoneToMount
            if (mount.boneName && !options?.targetBoneToMount) {
               const bone = targetEntry.group.getObjectByName(mount.boneName);
               if (bone) {
                  parentObj = bone;
               } else {
                  console.warn(
                     `[prop.mountTo] Bone '${mount.boneName}' for mount point '${mount.name}' not found on '${targetNameOrId}', mounting to model root.`,
                  );
               }
            }
         } else {
            console.warn(
               `[prop.mountTo] Mount point '${options.targetMountPointName}' not found on '${targetNameOrId}'.`,
            );
         }
      }

      // Bone attachment? (explicit override)
      if (!midpointUsed && options?.targetBoneToMount) {
         const bone =
            this.findBone(targetEntry.name, options.targetBoneToMount) ??
            targetEntry.group.getObjectByName(options.targetBoneToMount);
         if (bone) {
            parentObj = bone;
         } else {
            console.warn(
               `[prop.mountTo] Bone '${options.targetBoneToMount}' not found on '${targetNameOrId}', mounting to model root.`,
            );
         }
      }

      // Collect user position tweak separately — applied after coordinate conversion
      // so it is always in parent-local space (matching the editor preview behaviour).
      const userPosOffset = new THREE.Vector3(0, 0, 0);
      if (options?.position) {
         const p = options.position;
         if (Array.isArray(p)) {
            userPosOffset.set(p[0], p[1], p[2]);
         } else {
            userPosOffset.set(p.x, p.y, p.z);
         }
      }

      // Apply user rotation tweak (in model-local space)
      if (options?.rotation) {
         baseQuat.multiply(ThreeService._parseRotation(options.rotation));
      }

      // Preserve local scale across reparenting, unless overridden.
      const localScale = options?.scale
         ? new THREE.Vector3(...options.scale)
         : sourceGroup.scale.clone();

      // Reparent
      if (sourceGroup.parent) {
         sourceGroup.parent.remove(sourceGroup);
      }
      parentObj.add(sourceGroup);

      if (midpointUsed) {
         // Anchor space (anchor is scene-root, so its local == world): place
         // the prop at the anchor plus the user offset, and keep its
         // grab-time world orientation unless a rotation was specified.
         sourceGroup.position.copy(userPosOffset);
         if (options?.rotation) {
            sourceGroup.quaternion.copy(baseQuat);
         } else {
            sourceGroup.quaternion
               .copy(parentObj.quaternion)
               .invert()
               .multiply(preMountWorldQuat);
         }
      } else if (parentObj !== targetEntry.group) {
         // If parenting to a bone, convert basePos/baseQuat from model-local to bone-local.
         // The mount point data is stored in model-local space, but once reparented to a bone
         // the source's position/quaternion are interpreted in the bone's local space.
         // Find the skeleton that owns this bone to access its bind-pose inverse matrices.
         // Using the bind-pose (boneInverses) rather than the current animated matrixWorld
         // makes the mount position independent of what animation frame is playing at mount time.
         let boneBindInv: THREE.Matrix4 | undefined;
         targetEntry.group.traverse((node: THREE.Object3D) => {
            const sm = node as THREE.SkinnedMesh;
            if (!sm.isSkinnedMesh || !sm.skeleton || boneBindInv !== undefined) return;
            const idx = sm.skeleton.bones.indexOf(parentObj as THREE.Bone);
            if (idx >= 0) boneBindInv = sm.skeleton.boneInverses[idx];
         });

         if (boneBindInv !== undefined) {
            // boneInverses[i] maps world-space (at bind time, model at origin) → bone-local.
            // basePos is in model-local units; multiply by the model's intrinsic scale first
            // to bring it into the same world-unit space that boneInverses expects.
            // The model's current T and R cancel out in the derivation, so the result is
            // animation-independent AND model-rotation-independent.
            const modelScale = new THREE.Vector3();
            targetEntry.group.getWorldScale(modelScale);
            sourceGroup.position
               .copy(basePos)
               .multiply(modelScale)
               .applyMatrix4(boneBindInv);
            sourceGroup.position.add(userPosOffset);
            const boneBindInvQuat = new THREE.Quaternion().setFromRotationMatrix(boneBindInv);
            sourceGroup.quaternion.copy(boneBindInvQuat).multiply(baseQuat);
         } else {
            // Fallback for non-skinned rig nodes: model-local → world → parent-local.
            targetEntry.group.updateWorldMatrix(true, false);
            const modelWorldQuat = new THREE.Quaternion().setFromRotationMatrix(
               targetEntry.group.matrixWorld,
            );
            const parentWorldQuat = new THREE.Quaternion().setFromRotationMatrix(
               parentObj.matrixWorld,
            );
            const parentWorldInv = new THREE.Matrix4()
               .copy(parentObj.matrixWorld)
               .invert();
            sourceGroup.position
               .copy(basePos)
               .applyMatrix4(targetEntry.group.matrixWorld)
               .applyMatrix4(parentWorldInv);
            sourceGroup.position.add(userPosOffset);
            const worldQuat = modelWorldQuat.clone().multiply(baseQuat);
            sourceGroup.quaternion.copy(
               parentWorldQuat.clone().invert().multiply(worldQuat),
            );
         }
      } else {
         // Parent is model root — both spaces are the same; add offset directly.
         sourceGroup.position.copy(basePos).add(userPosOffset);
         sourceGroup.quaternion.copy(baseQuat);
      }

      sourceGroup.scale.copy(localScale);
      sourceGroup.updateMatrix();
      sourceGroup.updateWorldMatrix(true, false);

      // Remove collision bounds so the mounted prop doesn't push against its parent.
      sourceEntry.mountedTo = targetEntry.id;
      this.entitiesSvc.removeStaticBounds(sourceEntry.id);

      // ── Lagged mount: prop lerps toward bone each frame instead of hard-parenting ──
      if (options?.lag !== undefined) {
         const w = options.lag === true ? 0.7 : (options.lag.weight ?? 0.7);
         const localPos  = sourceGroup.position.clone();
         const localQuat = sourceGroup.quaternion.clone();
         parentObj.remove(sourceGroup);
         this.sceneSvc.scene?.add(sourceGroup);
         // Start at the pre-grab world transform so the prop tweens smoothly
         // from where it was instead of snapping to the hands on frame 1.
         sourceGroup.position.copy(preMountWorldPos);
         sourceGroup.quaternion.copy(preMountWorldQuat);
         this._laggedMounts.push({ spawnId: sourceEntry.id, targetObj: parentObj, localPosition: localPos, localQuaternion: localQuat, weight: w });
      }
   }

   /**
    * Unmount a previously mounted prop and restore it as an independent
    * world-root object. Collision bounds are re-enabled at the current world
    * position.
    */
   propUnmount(sourceNameOrId: string): void {
      const sourceEntry = this._resolveSpawnEntry(sourceNameOrId);
      if (!sourceEntry) {
         console.warn(
            `[prop.unmount] Source prop '${sourceNameOrId}' not found.`,
         );
         return;
      }
      if (!sourceEntry.mountedTo) {
         console.warn(
            `[prop.unmount] Prop '${sourceNameOrId}' is not mounted.`,
         );
         return;
      }

      const sourceGroup = sourceEntry.group;
      const scene = this.sceneSvc.scene;
      if (!scene) {
         console.warn(`[prop.unmount] No scene available.`);
         return;
      }

      // Ensure world matrices are current before capturing the transform
      // (critical when the parent bone is animated).
      sourceGroup.updateWorldMatrix(true, false);

      // Capture current world transform before reparenting.
      const worldPos = new THREE.Vector3();
      const worldQuat = new THREE.Quaternion();
      const worldScl = new THREE.Vector3();
      sourceGroup.matrixWorld.decompose(worldPos, worldQuat, worldScl);

      // Reparent to scene root.
      if (sourceGroup.parent) {
         sourceGroup.parent.remove(sourceGroup);
      }
      scene.add(sourceGroup);

      // Restore world transform in local space (now equals world space).
      sourceGroup.position.copy(worldPos);
      sourceGroup.quaternion.copy(worldQuat);
      sourceGroup.scale.copy(worldScl);
      sourceGroup.updateMatrix();
      sourceGroup.updateWorldMatrix(true, false);

      // Re-enable collision bounds.
      sourceEntry.mountedTo = undefined;
      this.entitiesSvc.updateStaticBounds(sourceEntry.id);

      // Physics props resume simulation from rest at the release point, so an
      // object released mid-air falls; static props simply stay put.
      if (sourceEntry.physics?.position || sourceEntry.physics?.rotation) {
         sourceEntry.physicVelocity?.set(0, 0, 0);
         sourceEntry.physicAngularVelocity?.set(0, 0, 0);
         this._wakeProp(sourceEntry);
      }

      this._clearLaggedMount(sourceEntry.id);
      this._clearMidpointAnchor(sourceEntry.id);
   }

   /**
    * Re-orient a mounted prop relative to its mount parent/anchor. On a
    * lagged mount the lag itself smooths the change — an in-place tween
    * toward the new orientation. Accepts PropMountOptions.rotation formats.
    */
   propSetMountRotation(
      nameOrId: string,
      rotation: NonNullable<PropMountOptions['rotation']>,
   ): void {
      const entry = this._resolveSpawnEntry(nameOrId);
      if (!entry) {
         console.warn(`[prop.setMountRotation] Prop '${nameOrId}' not found.`);
         return;
      }
      if (!entry.mountedTo) {
         console.warn(
            `[prop.setMountRotation] Prop '${nameOrId}' is not mounted.`,
         );
         return;
      }
      const quat = ThreeService._parseRotation(rotation);
      const lag = this._laggedMounts.find((m) => m.spawnId === entry.id);
      if (lag) {
         lag.localQuaternion.copy(quat);
         return;
      }
      entry.group.quaternion.copy(quat);
      entry.group.updateWorldMatrix(true, false);
   }

   /**
    * Rotate a mounted prop by a delta, applied in the mount parent/anchor's
    * space (premultiplied), so e.g. `[0, 15, 0]` always turns the prop about
    * the anchor's vertical axis regardless of its current orientation. On a
    * lagged mount the lag smooths the step.
    */
   propRotateMount(
      nameOrId: string,
      rotation: NonNullable<PropMountOptions['rotation']>,
   ): void {
      const entry = this._resolveSpawnEntry(nameOrId);
      if (!entry) {
         console.warn(`[prop.rotateMount] Prop '${nameOrId}' not found.`);
         return;
      }
      if (!entry.mountedTo) {
         console.warn(
            `[prop.rotateMount] Prop '${nameOrId}' is not mounted.`,
         );
         return;
      }
      const quat = ThreeService._parseRotation(rotation);
      const lag = this._laggedMounts.find((m) => m.spawnId === entry.id);
      if (lag) {
         lag.localQuaternion.premultiply(quat);
         return;
      }
      entry.group.quaternion.premultiply(quat);
      entry.group.updateWorldMatrix(true, false);
   }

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
      const entry = this._resolveSpawnEntry(nameOrId);
      if (!entry) { console.warn(`[physics.applyImpulse] Prop '${nameOrId}' not found.`); return; }
      if (!entry.physics) entry.physics = { position: true, weight: 0.5 };
      if (!entry.physics.position) entry.physics.position = true;
      if (!entry.physicVelocity) entry.physicVelocity = new THREE.Vector3();
      this._wakeProp(entry);
      entry.physicVelocity.x += impulse.x ?? 0;
      entry.physicVelocity.y += impulse.y ?? 0;
      entry.physicVelocity.z += impulse.z ?? 0;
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

   addSfx(options: SfxAddOptions): string {
      const scene = this.sceneSvc.scene;
      if (!scene) {
         throw new Error('[sfx.add] Scene is not ready yet.');
      }

      if (options.type !== 'splash') {
         throw new Error(
            `[sfx.add] Unsupported sfx type '${String(options.type)}'.`,
         );
      }

      const origin = this._toVector3(options.position);
      const loop = options.loop ?? false;
      const burstCount = this._clampInt(options.count ?? 14, 1, 64);
      const durationMs = Math.max(50, options.duration ?? 550);
      const durationSec = durationMs / 1000;
      const effectSize = Math.max(0.05, options.size ?? 0.45);
      const spread = Math.max(0.05, options.spread ?? effectSize);
      const baseSize = Math.max(0.02, effectSize * 0.42);
      const color = options.color ?? '#9fdcff';

      const effect = this._acquireSfxEffect(burstCount);
      effect.id = `sfx-${++this._sfxIdCounter}`;
      effect.group.position.copy(origin);
      effect.activeParticleCount = burstCount;
      scene.add(effect.group);

      for (let i = 0; i < effect.particles.length; i++) {
         const p = effect.particles[i];
         const active = i < burstCount;
         p.sprite.visible = active;
         p.sprite.material.opacity = 0;
         if (active) {
            p.sprite.material.color.set(color);
         }
      }

      effect.group.visible = true;
      effect.group.matrixAutoUpdate = true;

      effect.loop = loop;
      effect.durationSec = durationSec;
      effect.spread = spread;
      effect.baseSize = baseSize;
      effect.elapsed = 0;

      this._respawnSfxBurst(effect);
      this._activeSfx.set(effect.id, effect);
      return effect.id;
   }

   preloadSfx(type: SfxType, options: SfxPreloadOptions = {}): void {
      if (type !== 'splash') {
         throw new Error(
            `[sfx.preload] Unsupported sfx type '${String(type)}'.`,
         );
      }

      // Ensure texture is baked once before first playback.
      this._getSplashTexture();

      const targetCount = this._clampInt(options.count ?? 14, 1, 64);
      const targetInstances = this._clampInt(options.instances ?? 1, 1, 32);

      // Keep enough prewarmed pooled effects for expected burst concurrency.
      let pooledOfSize = this._sfxPool.filter(
         (e) => e.capacity >= targetCount,
      ).length;
      while (pooledOfSize < targetInstances) {
         this._sfxPool.push(this._createSfxEffect(targetCount));
         pooledOfSize++;
      }
   }

   private _acquireSfxEffect(particleCount: number): RuntimeSfxEffect {
      for (let i = 0; i < this._sfxPool.length; i++) {
         const candidate = this._sfxPool[i];
         if (candidate.capacity >= particleCount) {
            this._sfxPool.splice(i, 1);
            return candidate;
         }
      }
      return this._createSfxEffect(particleCount);
   }

   private _createSfxEffect(capacity: number): RuntimeSfxEffect {
      const group = new THREE.Group();
      const particles: RuntimeSfxParticle[] = [];
      const texture = this._getSplashTexture();

      for (let i = 0; i < capacity; i++) {
         const material = new THREE.SpriteMaterial({
            map: texture,
            color: new THREE.Color('#9fdcff'),
            transparent: true,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
            opacity: 0,
         });
         const sprite = new THREE.Sprite(material);
         sprite.visible = false;
         group.add(sprite);
         particles.push({
            sprite,
            velocity: new THREE.Vector3(),
            age: 0,
            life: 0,
            startScale: 0,
         });
      }

      return {
         id: '',
         group,
         particles,
         capacity,
         activeParticleCount: 0,
         loop: false,
         durationSec: 0.55,
         spread: 0.45,
         baseSize: 0.2,
         elapsed: 0,
      };
   }

   removeSfx(id: string): boolean {
      const effect = this._activeSfx.get(id);
      if (!effect) return false;
      this._releaseSfx(effect);
      this._activeSfx.delete(id);
      return true;
   }

   clearSfx(): void {
      for (const effect of this._activeSfx.values()) {
         this._releaseSfx(effect);
      }
      this._activeSfx.clear();

      while (this._sfxPool.length) {
         const pooled = this._sfxPool.pop();
         if (!pooled) continue;
         this._destroySfxEffect(pooled);
      }
   }

   private _toVector3(
      position: [number, number, number] | { x: number; y: number; z: number },
   ): THREE.Vector3 {
      if (Array.isArray(position)) {
         const [x = 0, y = 0, z = 0] = position;
         return new THREE.Vector3(x, y, z);
      }
      return new THREE.Vector3(position.x, position.y, position.z);
   }

   private _clampInt(value: number, min: number, max: number): number {
      return Math.max(min, Math.min(max, Math.round(value)));
   }

   private _getSplashTexture(): THREE.CanvasTexture {
      if (this._splashTexture) return this._splashTexture;

      const size = 64;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
         const fallback = new THREE.CanvasTexture(canvas);
         fallback.needsUpdate = true;
         this._splashTexture = fallback;
         return fallback;
      }

      const r = size * 0.5;
      const gradient = ctx.createRadialGradient(r, r, 0, r, r, r);
      gradient.addColorStop(0, 'rgba(255,255,255,0.95)');
      gradient.addColorStop(0.45, 'rgba(185,225,255,0.65)');
      gradient.addColorStop(1, 'rgba(185,225,255,0)');
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.arc(r, r, r, 0, Math.PI * 2);
      ctx.fill();

      const tex = new THREE.CanvasTexture(canvas);
      tex.needsUpdate = true;
      this._splashTexture = tex;
      return tex;
   }

   private _respawnSfxBurst(effect: RuntimeSfxEffect): void {
      effect.elapsed = 0;
      for (let i = 0; i < effect.activeParticleCount; i++) {
         const p = effect.particles[i];
         p.sprite.visible = true;
         const angle = Math.random() * Math.PI * 2;
         const radial = Math.random() * effect.spread;
         const vx = Math.cos(angle) * radial * 1.2;
         const vz = Math.sin(angle) * radial * 1.2;
         const vy = 0.75 + Math.random() * 1.35;
         p.velocity.set(vx, vy, vz);
         p.age = 0;
         p.life = effect.durationSec * (0.6 + Math.random() * 0.5);
         p.startScale = effect.baseSize * (0.65 + Math.random() * 0.9);
         p.sprite.position.set(0, 0, 0);
         p.sprite.scale.setScalar(p.startScale);
         p.sprite.material.opacity = 0.85;
      }

      for (
         let i = effect.activeParticleCount;
         i < effect.particles.length;
         i++
      ) {
         const p = effect.particles[i];
         p.sprite.visible = false;
         p.sprite.material.opacity = 0;
      }
   }

   private _updateSfx(delta: number): void {
      if (!this._activeSfx.size) return;

      const gravity = -4.2;
      const drag = 0.92;
      const expired: string[] = [];

      for (const [id, effect] of this._activeSfx.entries()) {
         effect.elapsed += delta;

         let anyAlive = false;
         for (let i = 0; i < effect.activeParticleCount; i++) {
            const p = effect.particles[i];
            p.age += delta;
            if (p.age >= p.life) {
               p.sprite.material.opacity = 0;
               continue;
            }
            anyAlive = true;

            p.velocity.y += gravity * delta;
            p.velocity.x *= drag;
            p.velocity.z *= drag;
            p.sprite.position.addScaledVector(p.velocity, delta);

            const t = p.age / p.life;
            const alpha = 1 - t;
            const scale = p.startScale * (0.6 + 0.9 * alpha);
            p.sprite.material.opacity = Math.max(0, alpha * 0.9);
            p.sprite.scale.setScalar(scale);
         }

         if (!anyAlive) {
            if (effect.loop) {
               this._respawnSfxBurst(effect);
            } else {
               expired.push(id);
            }
         }
      }

      for (const id of expired) {
         const effect = this._activeSfx.get(id);
         if (!effect) continue;
         this._releaseSfx(effect);
         this._activeSfx.delete(id);
      }
   }

   private _releaseSfx(effect: RuntimeSfxEffect): void {
      effect.group.removeFromParent();
      effect.group.visible = false;
      effect.id = '';
      effect.activeParticleCount = 0;
      for (const p of effect.particles) {
         p.sprite.visible = false;
         p.sprite.material.opacity = 0;
         p.sprite.position.set(0, 0, 0);
      }

      if (this._sfxPool.length < 32) {
         this._sfxPool.push(effect);
      } else {
         this._destroySfxEffect(effect);
      }
   }

   private _destroySfxEffect(effect: RuntimeSfxEffect): void {
      effect.group.removeFromParent();
      for (const p of effect.particles) {
         p.sprite.material.dispose();
      }
      effect.particles.length = 0;
   }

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

      // Follow-model: keep the assigned model's heading in sync with the player.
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
         this._followModel.rotation.y = this.fpsController.heading;
      }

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

      this._updatePhysicsProps(delta);
      this.entitiesSvc.updateAnimations(delta);
      this._updateMidpointAnchors();
      this._updateLaggedMounts(delta);
      this._updateSfx(delta);
      this.entitiesSvc.separate(0.7);

      const crouching = this.fpsController?.isCrouching ?? false;
      if (crouching !== this._prevCrouching) {
         this._prevCrouching = crouching;
         this.bridge.emit(UI.CROUCH, crouching);
      }

      this.scriptFrameToggle = !this.scriptFrameToggle;
      if (this.scriptFrameToggle && this.scriptAPI) {
         for (const s of this.scripts)
            this._runScript(s, () => s.update(this._getScriptApi(s)));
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
         const frustumSize = 80; // matches camera.top/right = 40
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
   }

   /**
    * Call a game-script method inside a safety net that catches both synchronous
    * throws and async Promise rejections, logging a clear error without crashing
    * the engine's render loop.
    */
   private _runScript(
      script: { constructor: { name: string } },
      fn: () => void | Promise<void> | undefined,
   ): void {
      let result: void | Promise<void> | undefined;
      try {
         result = fn();
      } catch (err) {
         console.error(`[GameScript:${script.constructor.name}]`, err);
         return;
      }
      if (result instanceof Promise) {
         result.catch((err) =>
            console.error(`[GameScript:${script.constructor.name}]`, err),
         );
      }
   }

   private async _runScriptAsync(
      s: GameScript,
      fn: () => void | Promise<void>,
   ): Promise<void> {
      try {
         await fn();
      } catch (err) {
         const name = s.constructor?.name ?? 'unknown';
         console.error(`[Script:${name}]`, err);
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
      this.scriptAPI = null;
      this._scriptApis = new WeakMap<GameScript, GameScriptAPI>();
      this._scriptActions.clear();
      this._laggedMounts = [];
      this._midpointAnchors = [];
      this.clearSfx();
      if (this._splashTexture) {
         this._splashTexture.dispose();
         this._splashTexture = null;
      }
      this.sceneSvc.dispose();
   }
}

type RuntimeSfxParticle = {
   sprite: THREE.Sprite;
   velocity: THREE.Vector3;
   age: number;
   life: number;
   startScale: number;
};

type RuntimeSfxEffect = {
   id: string;
   group: THREE.Group;
   particles: RuntimeSfxParticle[];
   capacity: number;
   activeParticleCount: number;
   loop: boolean;
   durationSec: number;
   spread: number;
   baseSize: number;
   elapsed: number;
};
