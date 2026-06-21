import { Injectable, inject } from '@angular/core';
import { CameraService } from './services/camera/camera.service';
import { ControllerService } from './services/controller/controller.service';
import { AnimationService } from './services/animation/animation.service';
import { ObjectQueryService } from './services/object-query/object-query.service';
import { TweenService } from './services/tween/tween.service';
import { SceneService } from './services/scene/scene.service';
import { UIEventService } from './services/ui-events/ui-events.service';
import { ThreeService } from '../app/three/three.service';
import type {
   SceneObject,
   UI,
   PlayerAPI,
   CameraAPI,
   PlayerProps,
   CameraTweenOptions,
   LoadModelOptions,
   SpawnPropOptions,
   SpawnedProp,
   PropMountOptions,
   PropLightType,
   PropLightOptions,
   PropAddLightOptions,
   PropAPI,
   PrefabAPI,
   SpawnedPrefab,
   SpawnPrefabOptions,
   TweenOptions,
   AnimateOptions,
   AnimateCallable,
   SettingsTree,
   SettingValue,
   FpsControllerAPI,
   DecalCanvasEntry,
   DecalMapAPI,
   SfxAPI,
   SfxAddOptions,
   LoadedScene,
   ConnectResult,
   PropWaterZoneOptions,
} from './game-api.types';

/**
 * Public game API — available to Angular components, game scripts,
 * and exposed on window for dev-console debugging.
 * Delegates to domain sub-services.
 */
@Injectable({ providedIn: 'root' })
export class GameApiService {
   private readonly cameraSvc = inject(CameraService);
   private readonly controllerSvc = inject(ControllerService);
   private readonly animationSvc = inject(AnimationService);
   private readonly objectQuerySvc = inject(ObjectQueryService);
   private readonly tweenSvc = inject(TweenService);
   private readonly sceneSvc = inject(SceneService);
   private readonly uiEventSvc = inject(UIEventService);
   private readonly threeSvc = inject(ThreeService);

   readonly camera: CameraAPI = this.cameraSvc.api;
   get decalMap(): DecalMapAPI {
      return this.controllerSvc.getDecalMapApi();
   }
   readonly sfx: SfxAPI = {
      preload: (type, options) => this.threeSvc.preloadSfx(type, options),
      add: (options: SfxAddOptions) => this.threeSvc.addSfx(options),
      remove: (id: string) => this.threeSvc.removeSfx(id),
      clear: () => this.threeSvc.clearSfx(),
   };

   readonly player: PlayerAPI = {
      set: (
         keyOrProps: keyof PlayerProps | Partial<PlayerProps>,
         value?: string | null,
         rawOptions?: { tween?: CameraTweenOptions | boolean } | boolean,
      ): void => {
         if (typeof keyOrProps === 'string') {
            this.set(keyOrProps, value ?? null, rawOptions);
         } else {
            this.set(keyOrProps as SettingsTree);
         }
      },
   } as PlayerAPI;

   readonly prop: PropAPI = {
      spawn: (name: string, options?: SpawnPropOptions) =>
         this.spawnProp(name, options),
      mountTo: (propId: string, target: string, options?: PropMountOptions) =>
         this.propMountTo(propId, target, options),
      unmount: (propId: string) => this.propUnmount(propId),
      setMountRotation: (
         propId: string,
         rotation: Parameters<PropAPI['setMountRotation']>[1],
      ) => this.threeSvc.propSetMountRotation(propId, rotation),
      rotateMount: (
         propId: string,
         rotation: Parameters<PropAPI['rotateMount']>[1],
      ) => this.threeSvc.propRotateMount(propId, rotation),
      addLight: (
         propId: string,
         type: PropLightType,
         options?: PropAddLightOptions,
      ) => this.threeSvc.propAddLight(propId, type, options),
      setLight: (propId: string, lightName: string, options: PropLightOptions) =>
         this.threeSvc.propSetLight(propId, lightName, options),
      removeLight: (propId: string, lightName: string) =>
         this.threeSvc.propRemoveLight(propId, lightName),
      setWaterZoneEnabled: (propId: string, zoneName: string, enabled: boolean) =>
         this.threeSvc.propSetWaterZoneEnabled(propId, zoneName, enabled),
      setWaterZoneColor: (propId: string, zoneName: string, options: PropWaterZoneOptions) =>
         this.threeSvc.propSetWaterZoneColor(propId, zoneName, options),
   };

   readonly prefab: PrefabAPI = {
      create: (nameOrId: string, options?: SpawnPrefabOptions) =>
         this.spawnPrefab(nameOrId, options),
   };

   readonly physics = {
      applyImpulse: (target: string | SpawnedProp, impulse: { x?: number; y?: number; z?: number }) => {
         const id = typeof target === 'string' ? target : target.id;
         this.threeSvc.applyImpulse(id, impulse);
      },
   };

   getObjectByID(id: string): SceneObject | null {
      return this.objectQuerySvc.getObjectByID(id);
   }

   getObjectByName(name: string): SceneObject | null {
      return this.objectQuerySvc.getObjectByName(name);
   }

   getAllPhysicsProps(): import('./game-api.types').PhysicsPropState[] {
      return this.threeSvc.getAllPhysicsProps();
   }

   getFacingObject(minDistOrMax = 2, maxDist?: number): SceneObject | null {
      return this.objectQuerySvc.getFacingObject(minDistOrMax, maxDist);
   }

   get(key: 'fps.controller'): FpsControllerAPI;
   get(key: 'decalMap.canvas'): DecalCanvasEntry[];
   get(key: string): unknown {
      switch (key) {
         case 'fps.controller':
            return this.controllerSvc.getControllerApi(this.objectQuerySvc);
         case 'decalMap.canvas': {
            if (this.controllerSvc.isMissingDecalMap()) {
               throw new Error(
                  '[game.get] Map is missing decalMap.json — re-save the map in the editor first.',
               );
            }
            return this.controllerSvc.getDecalCanvasEntries();
         }
         default:
            throw new Error(`[game.get] Unknown key '${key}'.`);
      }
   }

   output(event: UI, payload: unknown): void {
      this.uiEventSvc.output(event, payload);
   }

   freezeController(): void {
      this.controllerSvc.freeze();
   }
   unfreezeController(): void {
      this.controllerSvc.unfreeze();
   }

   disableCrouchCamera(): void {
      this.controllerSvc.disableCrouchCamera();
   }
   enableCrouchCamera(): void {
      this.controllerSvc.enableCrouchCamera();
   }

   readonly animate: AnimateCallable = Object.assign(
      (
         modelName: string,
         clipName: string | string[],
         options?: boolean | AnimateOptions,
      ): void => {
         this.animationSvc.animate(modelName, clipName, options);
      },
      {
         onEvent: (
            clipName: string,
            markerName: string,
            callback: () => void,
         ): (() => void) => {
            return this.animationSvc.onAnimationEvent(clipName, markerName, callback);
         },
      },
   ) as AnimateCallable;

   async loadModel(
      name: string | string[],
      options?: LoadModelOptions,
   ): Promise<void> {
      return this.animationSvc.loadModel(name, options);
   }

   async spawnProp(
      name: string,
      options?: SpawnPropOptions,
   ): Promise<SpawnedProp> {
      return this.threeSvc.spawnProp(name, options);
   }

   async spawnPrefab(
      nameOrId: string,
      options?: SpawnPrefabOptions,
   ): Promise<SpawnedPrefab> {
      const r = await fetch('/api/prefabs');
      const data = (await r.json()) as {
         prefabs: Array<{
            id: string;
            name: string;
            objects: Array<{
               defId: string;
               position: [number, number, number];
               rotation: [number, number, number];
               scale: [number, number, number];
            }>;
         }>;
      };
      const prefab = data.prefabs.find((p) => p.id === nameOrId || p.name === nameOrId);
      if (!prefab) throw new Error(`[game.prefab.create] Prefab "${nameOrId}" not found.`);

      const originPos = options?.position ?? { x: 0, y: 0, z: 0 };
      const originRotY = (options?.rotation?.y ?? 0) + (options?.rotationY ?? 0);
      const scaleVal = options?.scale ?? 1;
      const scaleTuple: [number, number, number] = typeof scaleVal === 'number'
         ? [scaleVal, scaleVal, scaleVal]
         : scaleVal;
      const withCollision = options?.collision !== false;
      const cos = Math.cos(originRotY);
      const sin = Math.sin(originRotY);

      const instanceId = `pfb-inst-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const spawnedProps: SpawnedProp[] = [];
      let currentPos = { ...originPos };

      for (const pObj of prefab.objects) {
         const [ox, oy, oz] = pObj.position;
         const wx = originPos.x + cos * ox - sin * oz;
         const wy = originPos.y + oy;
         const wz = originPos.z + sin * ox + cos * oz;
         const objRotY = (pObj.rotation[1] * Math.PI) / 180 + originRotY;

         const prop = await this.threeSvc.spawnProp(pObj.defId, {
            position: { x: wx, y: wy, z: wz },
            rotation: { x: (pObj.rotation[0] * Math.PI) / 180, y: objRotY, z: (pObj.rotation[2] * Math.PI) / 180 },
            scale: [pObj.scale[0] * scaleTuple[0], pObj.scale[1] * scaleTuple[1], pObj.scale[2] * scaleTuple[2]],
            collision: withCollision,
         });
         spawnedProps.push(prop);
      }

      const threeSvcRef = this.threeSvc;
      const instance: SpawnedPrefab = {
         id: instanceId,
         prefabId: prefab.id,
         get position() { return { ...currentPos }; },
         set(key: 'position' | 'rotation' | 'scale', value: unknown): void {
            if (key === 'position') {
               const newPos = value as { x: number; y: number; z: number };
               const dx = newPos.x - currentPos.x;
               const dy = newPos.y - currentPos.y;
               const dz = newPos.z - currentPos.z;
               currentPos = { ...newPos };
               for (const p of spawnedProps) {
                  p.set('position', { x: p.position.x + dx, y: p.position.y + dy, z: p.position.z + dz });
               }
            } else if (key === 'rotation') {
               for (const p of spawnedProps) {
                  p.set('rotation', value as { x: number; y: number; z: number });
               }
            } else if (key === 'scale') {
               const sv = value as number | [number, number, number];
               const st: [number, number, number] = typeof sv === 'number' ? [sv, sv, sv] : sv;
               for (const p of spawnedProps) {
                  p.set('scale', st);
               }
            }
         },
         remove() {
            for (const p of spawnedProps) {
               threeSvcRef.despawnProp(p.id);
            }
            spawnedProps.length = 0;
         },
      };

      return instance;
   }

   propMountTo(
      propThatWillBeMountedNameOrId: string,
      targetModelNameOrPropId: string,
      options?: PropMountOptions,
   ): void {
      this.threeSvc.propMountTo(
         propThatWillBeMountedNameOrId,
         targetModelNameOrPropId,
         options,
      );
   }

   propUnmount(propThatWillBeUnmountedNameOrId: string): void {
      this.threeSvc.propUnmount(propThatWillBeUnmountedNameOrId);
   }

   wait(ms: number): Promise<void> {
      return this.tweenSvc.wait(ms);
   }

   tween(
      from: number,
      to: number,
      options: TweenOptions,
      onUpdate: (value: number) => void,
   ): Promise<void> {
      return this.tweenSvc.tween(from, to, options, onUpdate);
   }

   setCollisionEnabled(
      modelName: string,
      shapeName: string,
      enabled: boolean,
   ): void {
      if (!this.sceneSvc.setCollisionEnabled(modelName, shapeName, enabled)) {
         console.warn(
            `[setCollisionEnabled] No shape '${shapeName}' found on model '${modelName}'.`,
         );
      }
   }

   async loadScene(path: string): Promise<LoadedScene> {
      return this.threeSvc.loadSceneFromPath(path);
   }

   async setScene(scene: LoadedScene): Promise<void> {
      return this.threeSvc.applyScene(scene);
   }

   emitEvent(name: string, data?: unknown): void {
      this.threeSvc.emitEvent(name, data);
   }

   onEvent(name: string, handler: (data: unknown) => void): () => void {
      return this.threeSvc.onEvent(name, handler);
   }

   register<T = unknown>(
      action: string,
      handler: (...args: unknown[]) => T | Promise<T>,
   ): () => void {
      // Global namespace is mostly for debug-console use.
      // Script runtime calls are namespaced via ThreeService's per-script proxy.
      return this.threeSvc.registerScriptAction('global', action, handler);
   }

   call<T = unknown>(
      namespace: string,
      action: string,
      ...args: unknown[]
   ): Promise<T> {
      return this.threeSvc.callScriptAction<T>(namespace, action, ...args);
   }

   async connectTo(url: string, nickname?: string): Promise<ConnectResult> {
      const result = await this.threeSvc.connectTo(url, nickname);
      if (nickname) this.emitEvent('client:enteredName', nickname);
      return result;
   }

   disconnect(): void {
      this.threeSvc.disconnect();
   }

   get isConnected(): boolean {
      return this.threeSvc.isConnected;
   }

   private _serverState: { readonly players: readonly string[] } | null = null;
   get server(): { readonly players: readonly string[] } {
      if (!this._serverState) {
         const svc = this.threeSvc;
         this._serverState = {
            get players(): readonly string[] {
               return svc.getServerPlayers();
            },
         };
      }
      return this._serverState;
   }

   /**
    * Set one or more runtime settings.
    * Positional form takes a full dotted key; object form accepts dotted keys or
    * nested groups whose keys compose with '.'.
    *
    * @example
    * game.set('fps.controller.crouch.cooldown', 500);
    * game.set('camera', 'Rose FBX/head', { tween: { position: true } });
    * game.set({ 'fps.controller': { model: 'Rose FBX', 'crouch.cooldown': 500 } });
    */
   set(
      keyOrSettings: string | SettingsTree,
      value?: SettingValue | Record<string, boolean>,
      rawOptions?: { tween?: CameraTweenOptions | boolean } | boolean,
   ): void {
      if (typeof keyOrSettings === 'string') {
         const { tweenPos, tweenRot, duration } =
            this.cameraSvc.resolveTween(rawOptions);
         this._applySetting(
            keyOrSettings,
            (value ?? null) as SettingValue,
            tweenPos,
            tweenRot,
            duration,
         );
         return;
      }
      for (const [key, val] of flattenSettings(keyOrSettings)) {
         this._applySetting(key, val, false, false);
      }
   }

   /** Expose the full API on window.game for dev-console debugging. */
   exposeOnWindow(): void {
      (window as unknown as Record<string, unknown>)['game'] = {
         getObjectByID: (id: string) => this.getObjectByID(id),
         getObjectByName: (name: string) => this.getObjectByName(name),
         getFacingObject: (minDistOrMax?: number, maxDist?: number) =>
            this.getFacingObject(minDistOrMax ?? 2, maxDist),
         get: (key: string) => this.get(key),
         output: (event: UI, payload: unknown) => this.output(event, payload),
         set: (
            keyOrSettings: string | SettingsTree,
            value?: SettingValue,
            options?: { tween?: CameraTweenOptions | boolean } | boolean,
         ) => this.set(keyOrSettings, value, options),
         player: this.player,
         camera: this.camera,
         wait: (ms: number) => this.wait(ms),
         loadModel: (name: string, options?: LoadModelOptions) =>
            this.loadModel(name, options),
         prop: {
            spawn: (name: string, options?: SpawnPropOptions) =>
               this.spawnProp(name, options),
            mountTo: (
               propId: string,
               target: string,
               options?: PropMountOptions,
            ) => this.propMountTo(propId, target, options),
            unmount: (propId: string) => this.propUnmount(propId),
            setMountRotation: (
               propId: string,
               rotation: Parameters<PropAPI['setMountRotation']>[1],
            ) => this.threeSvc.propSetMountRotation(propId, rotation),
            rotateMount: (
               propId: string,
               rotation: Parameters<PropAPI['rotateMount']>[1],
            ) => this.threeSvc.propRotateMount(propId, rotation),
            addLight: (
               propId: string,
               type: PropLightType,
               options?: PropAddLightOptions,
            ) => this.threeSvc.propAddLight(propId, type, options),
            setLight: (
               propId: string,
               lightName: string,
               options: PropLightOptions,
            ) => this.threeSvc.propSetLight(propId, lightName, options),
            removeLight: (propId: string, lightName: string) =>
               this.threeSvc.propRemoveLight(propId, lightName),
            setWaterZoneEnabled: (propId: string, zoneName: string, enabled: boolean) =>
               this.threeSvc.propSetWaterZoneEnabled(propId, zoneName, enabled),
            setWaterZoneColor: (propId: string, zoneName: string, options: PropWaterZoneOptions) =>
               this.threeSvc.propSetWaterZoneColor(propId, zoneName, options),
         },
         prefab: {
            create: (nameOrId: string, options?: SpawnPrefabOptions) =>
               this.spawnPrefab(nameOrId, options),
         },
         physics: {
            applyImpulse: (target: string | SpawnedProp, impulse: { x?: number; y?: number; z?: number }) => {
               const id = typeof target === 'string' ? target : target.id;
               this.threeSvc.applyImpulse(id, impulse);
            },
         },
         animate: (
            modelName: string,
            clipName: string | string[],
            options?: boolean | AnimateOptions,
         ) => this.animate(modelName, clipName, options),
         tween: (
            from: number,
            to: number,
            options: TweenOptions,
            onUpdate: (v: number) => void,
         ) => this.tween(from, to, options, onUpdate),
         setCollisionEnabled: (
            modelName: string,
            shapeName: string,
            enabled: boolean,
         ) => this.setCollisionEnabled(modelName, shapeName, enabled),
         decalMap: this.decalMap,
         sfx: this.sfx,
         loadScene: (path: string) => this.loadScene(path),
         setScene: (scene: LoadedScene) => this.setScene(scene),
         emitEvent: (name: string, data?: unknown) =>
            this.emitEvent(name, data),
         onEvent: (name: string, handler: (data: unknown) => void) =>
            this.onEvent(name, handler),
         register: (action: string, handler: (...args: unknown[]) => unknown) =>
            this.register(action, handler),
         call: (namespace: string, action: string, ...args: unknown[]) =>
            this.call(namespace, action, ...args),
         connectTo: (url: string, nickname?: string) =>
            this.connectTo(url, nickname),
         disconnect: () => this.disconnect(),
         server: this.server,
      };
      // isConnected must be a live getter so it reflects the current connection state.
      Object.defineProperty(
         (window as unknown as Record<string, unknown>)['game'],
         'isConnected',
         { get: () => this.isConnected, enumerable: true },
      );
   }

   // ── private routing ───────────────────────────────────────────────────────

   private _applySetting(
      key: string,
      value: SettingValue,
      tweenPos = false,
      tweenRot = false,
      duration = 500,
   ): void {
      switch (key) {
         case 'fps.controller.model':
         case 'fps.controller.spawnAt':
         case 'fps.controller.crouch.cooldown':
         case 'fps.controller.speed':
         case 'fps.controller.crouch.speedMultiplier':
         case 'fps.controller.weight':
         case 'fps.controller.followYaw':
         case 'fps.controller.followPitch':
            this.controllerSvc.apply(key, value);
            break;
         case 'camera':
            this.cameraSvc.apply(
               this._asStringOrNull(key, value),
               tweenPos,
               tweenRot,
            );
            break;
         case 'camera.fov':
            this.cameraSvc.applyFov(value, tweenPos || tweenRot, duration);
            break;
         case 'model':
            if (!value || typeof value !== 'object' || Array.isArray(value)) {
               throw new Error(
                  `[set] 'model' expects an object keyed by node path.`,
               );
            }
            this.sceneSvc.applyModelSettings(value as Record<string, unknown>);
            break;
         default:
            throw new Error(
               `[set] Unknown setting '${key}'. Known: 'fps.controller.model', 'fps.controller.spawnAt', ` +
                  `'fps.controller.speed', 'fps.controller.weight', 'fps.controller.crouch.cooldown', 'fps.controller.crouch.speedMultiplier', 'fps.controller.followYaw', 'fps.controller.followPitch', ` +
                  `'camera', 'camera.fov', 'model'.`,
            );
      }
   }

   private _asStringOrNull(key: string, value: SettingValue): string | null {
      if (value === null || typeof value === 'string') return value;
      throw new Error(`[set] '${key}' expects a string or null, got: ${value}`);
   }
}

/**
 * Flatten a (possibly nested) settings object into dotted-key/value pairs.
 */
function flattenSettings(
   tree: SettingsTree,
   prefix = '',
): Array<[string, SettingValue]> {
   const out: Array<[string, SettingValue]> = [];
   for (const [k, v] of Object.entries(tree)) {
      const key = prefix ? `${prefix}.${k}` : k;
      if (key === 'model') {
         out.push([key, v as SettingValue]);
         continue;
      }
      if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
         out.push(...flattenSettings(v, key));
      } else {
         out.push([key, v as SettingValue]);
      }
   }
   return out;
}
