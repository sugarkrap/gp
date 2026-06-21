import type { EasingType as _EasingType } from '../app/common/models/prop-animation.model';
import type { ControllerEvent as _ControllerEvent } from '../app/three/controller/controller-event';
import type {
   ModelName as _ModelName,
   AnimationClipsFor as _AnimationClipsFor,
   CameraPath as _CameraPath,
} from './generated-asset-types';

export type { EasingType } from '../app/common/models/prop-animation.model';
export type {
   ControllerEvent,
   ControllerMouseState,
} from '../app/three/controller/controller-event';
export {
   CONTROLLER_EVENT_TYPE,
   PLAYER_ACTION,
} from '../app/three/controller/controller-event';
export type {
   ModelName,
   RegistryClip,
   PropAnimationClipMap,
   AnimationClipsFor,
   CameraPath,
   ModelMountPoints,
   MountPointsFor,
} from './generated-asset-types';
export { ModelIcon } from './generated-asset-types';

/** Options for spawning a runtime splash particle effect. */
export type SfxType = 'splash';

export interface SfxAddOptions {
   /** SFX identifier. Currently supports `'splash'`. */
   type: SfxType;
   /** World position where the effect should spawn. */
   position: [number, number, number] | { x: number; y: number; z: number };
   /**
    * When true, the burst respawns continuously.
    * Defaults to `false` (one-shot SFX).
    */
   loop?: boolean;
   /** Number of particles per burst. Defaults to 14. */
   count?: number;
   /** Effect lifetime in milliseconds. Defaults to 550. */
   duration?: number;
   /** Particle tint. Defaults to a light water-blue. */
   color?: string;
   /** Horizontal spread in world units. Defaults to `size` when omitted. */
   spread?: number;
   /** Overall splash size in world units. Defaults to 0.45. */
   size?: number;
}

/** Optional SFX prewarm settings for reducing runtime hitching. */
export interface SfxPreloadOptions {
   /** Expected particles per splash instance. Defaults to 14. */
   count?: number;
   /** Number of pooled instances to prewarm. Defaults to 1. */
   instances?: number;
}

/** Runtime particle SFX API. Retrieve via `game.sfx`. */
export interface SfxAPI {
   /** Preload assets for an SFX type to avoid first-play hitching. */
   preload(type: SfxType, options?: SfxPreloadOptions): void;
   /** Spawn a runtime SFX instance and return its id. */
   add(options: SfxAddOptions): string;
   /** Remove a running looping effect by id. Returns true if removed. */
   remove(id: string): boolean;
   /** Remove all active effects. */
   clear(): void;
}

/**
 * Interpolation curve for tweens. Matches the easing types used by
 * the prop-animation editor so the same feel is available in scripts.
 */

/** Options for `game.tween()`. */
export interface TweenOptions {
   /** Duration in milliseconds. */
   duration: number;
   /** Interpolation curve. Defaults to `'linear'`. */
   easing?: _EasingType;
}

/** Per-clip bone filtering when `game.animate()` receives an array of clips. */
export interface AnimateBlendEntry {
   /** Glob patterns (e.g. `J_Bip_*_Hand`) of bone names to keep. Wins over `exclude`. */
   include?: string[];
   /** Glob patterns of bone names to strip. Ignored when `include` is provided. */
   exclude?: string[];
   /** Include only upper-body bones (spine → head + arms + fingers). */
   upperBodyAnimation?: boolean;
   /** Include only lower-body bones (hips + legs + feet). */
   lowerBodyAnimation?: boolean;
   /** Include only the right arm + hand + fingers. */
   upperRightAnimation?: boolean;
   /** Include only the left arm + hand + fingers. */
   upperLeftAnimation?: boolean;
   /** Include only the right leg + foot. */
   lowerRightAnimation?: boolean;
   /** Include only the left leg + foot. */
   lowerLeftAnimation?: boolean;
}

/** Options for `game.animate()`. */
export interface AnimateOptions {
   /** Duration in ms for a cross-fade from the current animation. Omit for a hard cut. */
   duration?: number;
   /** Interpolation curve for the transition. Defaults to `'linear'`. */
   easing?: _EasingType;
   /**
    * Whether the clip should loop. Defaults to `true`.
    * Set to `false` for one-shot actions or poses.
    */
   loop?: boolean;
   /**
    * Ensure this animation cannot be interrupted before completing one full cycle.
    * If another `animate()` call arrives during that window, it is deferred and
    * applied immediately after the first cycle completes.
    */
   mustCompleteOnce?: boolean;
   /**
    * Snap straight to the clip with no cross-fade, overriding `duration`/`easing`.
    * Intended for poses, where you want the target stance set instantly.
    */
   immediate?: boolean;
   /**
    * Layer this clip on top of whatever is already playing instead of replacing it.
    * Bones only present in the new clip are driven exclusively by it; bones that
    * appear in multiple playing clips are averaged by the AnimationMixer. This lets
    * e.g. a walk cycle on the legs and a wave on the arm run simultaneously.
    * Calling `animate()` again without `blend` performs a hard cut that clears all layered clips.
    */
   blend?: boolean;
   /**
    * Bone names (or glob patterns) to strip from this clip before it is applied.
    * Tracks for any bone in this list are excluded, so those bones remain driven
    * by whatever was playing before (or hold their default pose).
    *
    * Useful for blending partial animations — e.g. a full-body walk cycle with
    * a separate arm animation layered on top, while keeping hand bones from the
    * walk from overriding a held-item pose:
    *
    * @example
    * // Walk animation, but don't let it move the hand bones.
    * game.animate('Rose FBX', 'Android Walk', {
    *   exclude: ['J_Bip_L_Hand', 'J_Bip_R_Hand'],
    * });
    * // Layer the arm animation on top.
    * game.animate('Rose FBX', 'HoldItem', { blend: true });
    */
   exclude?: string[];
   /**
    * Bone names (or glob patterns) to keep in this clip; all other bones are stripped.
    * When provided, ONLY tracks for bones in this list are applied.
    * Mutually exclusive with `exclude` — if both are given, `include` wins.
    *
    * @example
    * // Animate only the right arm.
    * game.animate('Rose FBX', 'Wave', {
    *   include: ['J_Bip_R_UpperArm', 'J_Bip_R_LowerArm', 'J_Bip_R_Hand'],
    * });
    */
   include?: string[];
   /** Include only upper-body bones (spine → head + arms + fingers). */
   upperBodyAnimation?: boolean;
   /** Include only lower-body bones (hips + legs + feet). */
   lowerBodyAnimation?: boolean;
   /** Include only the right arm + hand + fingers. */
   upperRightAnimation?: boolean;
   /** Include only the left arm + hand + fingers. */
   upperLeftAnimation?: boolean;
   /** Include only the right leg + foot. */
   lowerRightAnimation?: boolean;
   /** Include only the left leg + foot. */
   lowerLeftAnimation?: boolean;
   /**
    * When `clipName` is an array, map each clip name to per-clip bone filters.
    * Global `include`/`exclude`/body-part flags are merged with the per-clip entry
    * (per-clip wins for conflicting keys).
    *
    * @example
    * game.animate('Rose FBX', ['Android Crouch Rest', 'FPS Idle'], {
    *   duration: 400,
    *   blending: {
    *     'Android Crouch Rest': { lowerBodyAnimation: true },
    *     'FPS Idle': { upperBodyAnimation: true },
    *   },
    * });
    */
   blending?: Record<string, AnimateBlendEntry>;
   /**
    * If `true`, skip the call when the exact same clip(s) are already the active
    * target. Useful for idle/blend loops that are triggered every frame or on
    * repeated input events — prevents restarting the animation from the beginning.
    */
   lazyApply?: boolean;
}

/**
 * The `game.animate` callable. Can be invoked as a function to play a clip,
 * and also exposes `onEvent` for subscribing to named animation markers.
 *
 * @example
 * game.animate('Rose FBX', 'Rose Idle');
 * game.animate.onEvent('Rose Idle', 'footstep', () => playFootstepSound());
 */
export interface AnimateCallable {
   /** Play a clip on a named model. */
   <M extends _ModelName>(
      modelName: M,
      clipName: _AnimationClipsFor<M> | _AnimationClipsFor<M>[],
      options?: boolean | AnimateOptions,
   ): void;
   /** Play a clip on a prop instance ID or dynamic model name. */
   (
      propId: string,
      clipName: string | string[],
      options?: boolean | AnimateOptions,
   ): void;
   /**
    * Subscribe to a named animation marker. `callback` fires every time the
    * playhead crosses `markerName` during playback of `clipName`. Returns an
    * unsubscribe function.
    *
    * @example
    * const unsub = game.animate.onEvent('Rose Run', 'Footstep L', () => {
    *   game.sfx.add({ type: 'splash', position: [0, 0, 0] });
    * });
    * // later:
    * unsub();
    */
   onEvent(
      clipName: string,
      markerName: string,
      callback: () => void,
   ): () => void;
}

/** A scene object as returned by the game API. */
export interface SceneObject {
   id: string;
   name: string;
   type: string;
   position: { x: number; y: number; z: number };
   rotation: { x: number; y: number; z: number };
   color: string;
}

/** UI event types that game scripts can emit. */
export enum UI {
   CONVERSATION = 'conversation',
   CROSSHAIR = 'crosshair',
   CROUCH = 'crouch',
   LOADING = 'loading',
   INVENTORY = 'inventory',
}

/** Actions sent alongside `UI.INVENTORY` events. */
export enum InventoryAction {
   CHANGE_ITEM = 'change_item',
   EQUIP_LANTERN = 'equip_lantern',
   UNEQUIP_LANTERN = 'unequip_lantern',
}

/** Identifiers for available conversations. */
export enum CONVERSATION {
   DUMMY_CUBE = 'dummy_cube',
}

/** Actions that UI components can send back to game scripts. */
export enum GameInput {
   CLOSE = 'close',
   SELECT = 'select',
}

/** A payload-typed input event sent from UI to game scripts. */
export interface GameInputEvent {
   action: GameInput;
   payload?: unknown;
}

/** A payload-typed output event emitted by a game script. */
export interface GameOutputEvent {
   event: UI;
   payload: unknown;
}

/**
 * Settable player properties.
 *
 * - `'fps.controller.model'` — the name of a scene object whose Y rotation will
 *   track the player's heading every frame (the model "follows" the camera).
 *   Pass `null` to detach.
 * - `'camera'` — a `'ModelName/CameraName'` path that mounts the player camera
 *   into the named prop-camera mount on the named model.
 *   Pass `null` to dismount.
 */
export type PlayerProps = {
   'fps.controller.model': _ModelName | null;
   camera: _CameraPath | null;
};

/**
 * Fluent API for controlling the player avatar and camera.
 *
 * @example
 * // single property
 * game.player.set('fps.controller.model', 'Rose FBX');
 * game.player.set('camera', 'Rose FBX/camera1');
 *
 * @example
 * // batch (applied left to right)
 * game.player.set({ 'fps.controller.model': 'Rose FBX', camera: 'Rose FBX/camera1' });
 */
/**
 * Fine-grained control over which axes are tweened when switching cameras.
 * `position: true` slides the camera from the old location to the new one.
 * `rotation: false` (default) leaves yaw/pitch under player mouse-look control
 * during the transition; `rotation: true` also lerps the view direction.
 */
export interface CameraTweenOptions {
   position?: boolean;
   rotation?: boolean;
   /** Tween duration in milliseconds. Defaults to 500ms when omitted. */
   duration?: number;
}

export interface PlayerAPI {
   set(key: 'fps.controller.model', modelName: _ModelName | null): void;
   /**
    * Switch the active camera.
    * @param tween  `true`  = tween both position and rotation (legacy shorthand).
    *               Object  = fine-grained: `{ position?: boolean, rotation?: boolean }`.
    */
   set(
      key: 'camera',
      path: _CameraPath | null,
      options?: { tween?: CameraTweenOptions | boolean } | boolean,
   ): void;
   set(props: Partial<PlayerProps>): void;
}

/** A value assignable via `game.set(...)`. */
export type SettingValue = string | number | boolean | null | number[];

/**
 * Model-root settings for the `model` block, keyed by `'<Model>'` (no slash).
 *
 * @example
 * game.set({ model: { 'Rose FBX': { scale: [0.5, 0.5, 0.5] } } });
 */
export interface ModelRootSettings {
   /** Per-axis scale applied to the model's root group. */
   scale?: [number, number, number];
}

/**
 * Per-node settings for the `model` block of `game.set(...)`, keyed by
 * `'<Model>/<Node>'`.
 *
 * `visibility` controls camera visibility and shadow casting independently:
 * `{ visible: false, shadow: true }` hides the node from the camera but keeps
 * it casting a shadow (e.g. an FPS head). A bare boolean toggles both.
 *
 * Note: for geometry skinned to a *bone* (no discrete mesh), hiding collapses
 * the bone and the shadow can't be kept — target the head *mesh* instead.
 */
export interface ModelNodeSettings {
   visibility?: { visible?: boolean; shadow?: boolean } | boolean;
}

/**
 * Object form for `game.set({ ... })`.
 *
 * Keys may be full dotted paths (`'fps.controller.model'`) or nested groups
 * whose keys compose with `'.'` — so these are equivalent:
 *
 * ```ts
 * game.set({ 'fps.controller.model': 'Rose FBX', 'fps.controller.crouch.cooldown': 500 });
 * game.set({ 'fps.controller': { model: 'Rose FBX', 'crouch.cooldown': 500 } });
 * ```
 *
 * Known leaf keys: `'fps.controller.model'`, `'camera'`,
 * `'fps.controller.crouch.cooldown'`.
 */
export interface SettingsTree {
   [key: string]: SettingValue | SettingsTree;
}

/** Options for placing a model loaded via `loadModel()` or `PreloadAPI.loadModel()`. */
export interface LoadModelOptions {
   position?: { x: number; y: number; z: number };
   rotation?: { x: number; y: number; z: number };
}

type _SpawnPropNodeOptions = {
   visibility?: { visible: boolean; shadow: boolean };
};

/**
 * Options for `game.prop.spawn()`. Top-level keys `scale`, `position`, and
 * `rotation` control placement; any other string key is treated as a node/bone
 * path relative to the model with per-node overrides.
 */
export interface PropPhysicsOptions {
   /** Simulate gravity and floor bouncing on this prop. */
   position?: boolean;
   /** Allow the prop to roll / tumble based on slope and velocity. */
   rotation?: boolean;
   /**
    * Mass of the prop [0–∞, default 0.5].
    * Heavier props yield less in collisions with lighter ones.
    */
   weight?: number;
}

export type SpawnPropOptions = {
   scale?: [number, number, number];
   position?: { x: number; y: number; z: number };
   rotation?: { x: number; y: number; z: number };
   /** Whether to register collision bounds. Defaults to `true`. */
   collision?: boolean;
   /** Enable physics simulation on this prop (gravity, rolling). */
   physics?: PropPhysicsOptions;
   [nodePath: string]:
      | _SpawnPropNodeOptions
      | [number, number, number]
      | { x: number; y: number; z: number }
      | boolean
      | PropPhysicsOptions
      | undefined;
};

/**
 * Options for mounting one prop onto another model or prop.
 */
export interface PropMountOptions {
   /** Name of a mount point authored in the prop-mounting tool on the target model. */
   targetMountPointName?: string;
   /** Name of a bone on the target model to parent to. */
   targetBoneToMount?: string;
   /**
    * Mount to a virtual anchor at the midpoint of two bones on the target
    * (e.g. `['J_Bip_L_Hand', 'J_Bip_R_Hand']` to carry an item between the
    * hands). The anchor follows the bones each frame and inherits the target
    * model's yaw. Unless `rotation` is given, the prop keeps the world
    * orientation it had when mounted (it turns along with the target).
    * Takes precedence over `targetMountPointName`/`targetBoneToMount`.
    */
   targetBonesMidpoint?: [string, string];
   /** Local position offset applied on top of the mount point / bone origin. */
   position?: [number, number, number] | { x: number; y: number; z: number };
   /** Local rotation offset applied on top of the mount point / bone origin.
    *  - `[x, y, z]` — Euler angles in **degrees**
    *  - `[x, y, z, w]` — quaternion
    *  - `{ x, y, z }` — Euler angles in **radians**
    *  - `{ x, y, z, w }` — quaternion object */
   rotation?:
      | [number, number, number]
      | [number, number, number, number]
      | { x: number; y: number; z: number; w: number }
      | { x: number; y: number; z: number };
   /** Local scale applied to the mounted prop. Defaults to its current scale. */
   scale?: [number, number, number];
   /**
    * Prop-level position/rotation lag: instead of snapping to the bone instantly,
    * the prop lerps toward the mount point each frame.
    * `true` uses the default weight of 0.7. Pass `{ weight }` to customise.
    * weight ∈ [0, 1]: 0 = instant (no lag), 1 = very slow drift.
    */
   lag?: true | { weight?: number };
}

/**
 * API namespace for prop operations at runtime.
 */
export interface PropAPI {
   /**
    * Spawn a new independent instance of a model. Unlike `loadModel`, each call
    * creates a separate object. Returns a `SpawnedProp` with live transform
    * getters and setters; collision bounds are automatically kept in sync.
    * Pass `collision: false` to spawn a purely visual prop with no collision.
    */
   spawn(name: _ModelName, options?: SpawnPropOptions): Promise<SpawnedProp>;
   /**
    * Mount a prop onto another model or prop.
    *
    * Both `propThatWillBeMountedNameOrId` and `targetModelNameOrPropId`
    * resolve against any spawn entry: a `prop.spawn()` ID, a `loadModel()`
    * singleton's display name, or the name of an object placed in the scene
    * via the editor (e.g. `'INTERACTIVE_LAMP'`). Mounting an editor-placed
    * object reparents it in place — no extra spawn is needed, its GPU
    * resources are already resident, and its static collision bounds are
    * suspended while mounted and restored on `unmount()`.
    *
    * If `targetMountPointName` is given, the prop snaps to that mount point.
    * If `targetBoneToMount` is given, the prop parents to that bone.
    * If neither is given, the prop mounts to the target's origin.
    * `position` and `rotation` apply additional local offsets; `scale`
    * defaults to preserving the prop's current scale.
    */
   mountTo(
      propThatWillBeMountedNameOrId: string,
      targetModelNameOrPropId: string,
      options?: PropMountOptions,
   ): void;
   /**
    * Unmount a previously mounted prop and restore it as an independent
    * world-root object with collision bounds re-enabled. Physics props are
    * woken with zeroed velocity, so one released mid-air falls from rest;
    * static props stay where they were released.
    */
   unmount(propThatWillBeUnmountedNameOrId: string): void;
   /**
    * Re-orient a mounted prop relative to its mount parent/anchor.
    * On a lagged mount the change is smoothed by the lag itself, producing a
    * tween toward the new orientation (e.g. `[0, 0, 0]` straightens a held
    * item to face the way its holder faces). Accepts the same rotation
    * formats as `PropMountOptions.rotation`.
    */
   setMountRotation(
      propNameOrId: string,
      rotation:
         | [number, number, number]
         | [number, number, number, number]
         | { x: number; y: number; z: number; w: number }
         | { x: number; y: number; z: number },
   ): void;
   /**
    * Rotate a mounted prop by a delta in the mount parent/anchor's space —
    * `[0, 15, 0]` always turns it about the anchor's vertical axis, whatever
    * its current orientation. Lagged mounts smooth the step. Same rotation
    * formats as `setMountRotation`.
    */
   rotateMount(
      propNameOrId: string,
      rotation:
         | [number, number, number]
         | [number, number, number, number]
         | { x: number; y: number; z: number; w: number }
         | { x: number; y: number; z: number },
   ): void;
   /**
    * Attach a new light under a prop (spawned, `loadModel()` singleton, or
    * editor-placed object — same resolution as `mountTo`). See
    * `SpawnedProp.add('light', ...)` for the pipeline-rebuild caveat.
    */
   addLight(
      propNameOrId: string,
      type: PropLightType,
      options?: PropAddLightOptions,
   ): void;
   /** Tweak a light on a prop by light name (editor-authored or runtime-added). */
   setLight(
      propNameOrId: string,
      lightName: string,
      options: PropLightOptions,
   ): void;
   /** Remove a light from a prop by light name. */
   removeLight(propNameOrId: string, lightName: string): void;
   /**
    * Enable or disable a named water zone on a prop at runtime.
    * `propNameOrId` resolves the same way as other prop API calls (spawn ID,
    * `loadModel()` name, or editor-placed object name).
    * `zoneName` must match a zone authored in the prop-water-zones editor tool.
    */
   setWaterZoneEnabled(propNameOrId: string, zoneName: string, enabled: boolean): void;
   /**
    * Update visual properties of a named water zone on a prop.
    * Pass `zoneName: ''` to target all zones on the prop.
    */
   setWaterZoneColor(propNameOrId: string, zoneName: string, options: PropWaterZoneOptions): void;
}

/** Runtime options for `prop.setWaterZoneColor` / `spawnedProp.set('water', ...)`. */
export interface PropWaterZoneOptions {
   /** Hex colour (e.g. `0xff2200`) or CSS colour string. */
   color?: number | string;
   /** Alpha/opacity override (0–1). */
   opacity?: number;
}

/** Runtime light types for prop lights. `'omni'` is an alias of `'point'`. */
export type PropLightType = 'point' | 'omni' | 'directional';

/** Intensity-animation settings for a prop light (the editor's flame flicker). */
export interface PropLightAnimationSettings {
   /** `'flame'` flickers intensity each frame via layered sines; `'none'` stops it. */
   intensityAnimation?: 'none' | 'flame';
   /** Minimum intensity while animated. Default 0. */
   intensityAnimMin?: number;
   /** Maximum intensity while animated. Default: `intensity * 2.5`. */
   intensityAnimMax?: number;
   /** Flicker speed multiplier. Default 1. */
   intensityAnimSpeed?: number;
}

/** Mutable properties of a prop light, used by add/set. */
export interface PropLightOptions extends PropLightAnimationSettings {
   /** Hex color, e.g. `'#ffa348'`. */
   color?: string;
   /**
    * Base intensity. While an intensity animation is active the per-frame
    * value is driven between `intensityAnimMin`/`Max` instead.
    */
   intensity?: number;
   /** Model-local position of the light. */
   position?: [number, number, number];
   /** Point lights only: range in metres (`THREE.PointLight.distance`, 0 = infinite). */
   range?: number;
   /** Directional lights only: aim offset from the light's position. Default `[0, -1, 0]`. */
   targetOffset?: [number, number, number];
}

/** Options for `prop.add('light', ...)` / `game.prop.addLight(...)`. */
export interface PropAddLightOptions extends PropLightOptions {
   /** Unique name used to address the light in set/remove. Default `'Light N'`. */
   name?: string;
}

/**
 * A spawned prop instance returned by `game.prop.spawn()`.
 * Provides live read/write access to its transform and keeps
 * collision bounds in sync with the scene.
 */
export interface SpawnedProp {
   /** Unique instance ID. */
   readonly id: string;
   /** Current world position. */
   readonly position: { x: number; y: number; z: number };
   /** Current Euler rotation in radians. */
   readonly rotation: { x: number; y: number; z: number };
   /**
    * Attach a new light under this prop, addressable by `options.name`
    * (defaults to `'Light N'`). Behaves exactly like a light authored in the
    * editor's prop tool, including the flame intensity animation.
    *
    * NOTE: adding or removing a light changes the scene's lighting state and
    * can rebuild render pipelines across many materials — prefer doing this
    * at load time and tweaking via `set('light', ...)` during gameplay
    * (e.g. drive `intensity` to 0 instead of removing).
    */
   add(key: 'light', type: PropLightType, options?: PropAddLightOptions): void;
   /**
    * Get a mutable canvas context copy of a material's base-color texture (`map`).
    * `materialName` matches the material name authored in the model (e.g. `'sponge'`).
    * Returns `null` when the material or its base-color texture is missing.
    */
   get(key: 'texture', materialName: string): CanvasRenderingContext2D | null;
   /** Update a transform property and rebuild collision bounds. */
   set(key: 'position', value: { x: number; y: number; z: number }): void;
   set(key: 'rotation', value: { x: number; y: number; z: number }): void;
   set(key: 'scale', value: [number, number, number]): void;
   /**
    * Replace a material's base-color texture (`map`) by material name.
    * Accepts a 2D context, canvas, image bitmap, image data, or an existing texture-like object.
    */
   set(
      key: 'texture',
      materialName: string,
      value:
         | CanvasRenderingContext2D
         | HTMLCanvasElement
         | ImageBitmap
         | ImageData
         | { isTexture: true; needsUpdate?: boolean },
   ): void;
   /**
    * Tweak a light on this prop by name — works for lights authored in the
    * editor's prop tool and lights added at runtime via `add('light', ...)`.
    */
   set(key: 'light', lightName: string, options: PropLightOptions): void;
   /** Remove a light from this prop by name. See the pipeline-rebuild note on `add`. */
   remove(key: 'light', lightName: string): void;
   /**
    * Enable or disable a named water zone on this prop at runtime.
    * `zoneName` must match a zone authored in the prop-water-zones editor tool.
    */
   setWaterZoneEnabled(zoneName: string, enabled: boolean): void;
   /** Update visual properties of a named water zone on this prop. Pass `''` to target all zones. */
   set(key: 'water', zoneName: string, options: PropWaterZoneOptions): void;
   /** Shorthand for `game.prop.mountTo(this.id, target, options)`. */
   mountTo(target: string, options?: PropMountOptions): void;
   /** Shorthand for `game.prop.unmount(this.id)`. */
   unmount(): void;
   /** Apply a velocity impulse directly to this prop. Enables position physics if not active. */
   applyImpulse(impulse: { x?: number; y?: number; z?: number }): void;
}

/**
 * Options for spawning a prefab instance.
 */
export type SpawnPrefabOptions = {
  position?: { x: number; y: number; z: number };
  rotation?: { x: number; y: number; z: number };
  /** Y-axis rotation in radians (applied on top of rotation.y if both given). */
  rotationY?: number;
  /** Uniform scale or per-axis scale. Defaults to 1. */
  scale?: number | [number, number, number];
  /** Whether to register collision bounds for each prop. Defaults to true. */
  collision?: boolean;
};

/**
 * A live prefab instance returned by `game.prefab.create()`.
 */
export interface SpawnedPrefab {
  /** Unique instance ID for this prefab instance. */
  readonly id: string;
  /** The prefab definition name/id that was used to create this instance. */
  readonly prefabId: string;
  /** Current world-space origin position of the prefab. */
  readonly position: { x: number; y: number; z: number };
  /**
   * Move/rotate/scale the entire prefab as a unit.
   * All constituent props are repositioned relative to the new origin.
   */
  set(key: 'position', value: { x: number; y: number; z: number }): void;
  set(key: 'rotation', value: { x: number; y: number; z: number }): void;
  set(key: 'scale', value: number | [number, number, number]): void;
  /** Despawn all props that belong to this prefab instance. */
  remove(): void;
}

/**
 * API namespace for prefab operations at runtime.
 */
export interface PrefabAPI {
  /**
   * Instantiate a prefab by its name or ID. Fetches the prefab definition from
   * `/api/prefabs`, spawns each constituent prop, and returns a `SpawnedPrefab`
   * handle for moving/removing the whole group.
   *
   * @example
   * const gate = await game.prefab.create('StoneGate', { position: { x: 10, y: 0, z: 5 } });
   * gate.set('position', { x: 12, y: 0, z: 5 });
   * gate.remove();
   */
  create(nameOrId: string, options?: SpawnPrefabOptions): Promise<SpawnedPrefab>;
}

/**
 * Snapshot of a physics-simulated prop returned by `game.getAllPhysicsProps()`.
 * Includes a live `prop` reference so callers can read or write state immediately.
 */
export interface PhysicsPropState {
   id: string;
   name: string;
   position: { x: number; y: number; z: number };
   rotation: { x: number; y: number; z: number };
   /** Direct handle for reading/writing this prop's state. */
   prop: SpawnedProp;
}

/** Resolved value of `game.connectTo()`. */
export interface ConnectResult {
   /** The player ID assigned to this client by the server. */
   playerId: string;
   /** IDs of all players already connected at the moment of joining. */
   players: string[];
}

/**
 * Opaque handle to a loaded scene. Returned by `preload.loadScene()` and
 * `game.loadScene()`. Pass to `game.setScene()` to apply it to the world.
 */
export interface LoadedScene {
   /** @internal */
   readonly _data: unknown;
   readonly path: string;
}

/** Local-space offset for a procedural camera attachment. */
export interface ProceduralCameraOptions {
   /** Local position offset [x, y, z] in metres. Defaults to [0, 0, 0]. */
   position?: [number, number, number];
   /** Local Euler rotation [x, y, z] in degrees. Defaults to [0, 0, 0]. Ignored when `quaternion` is provided. */
   rotation?: [number, number, number];
   /**
    * Local orientation quaternion [x, y, z, w]. When provided, takes precedence over `rotation`.
    * Use this to pass a quaternion directly from a `.collision.json` camera entry.
    */
   quaternion?: [number, number, number, number];
}

/**
 * Procedural camera API — create named cameras at runtime and attach them
 * to models or bones. Use `game.set('camera', name)` to activate.
 */
export interface CameraAPI {
   /**
    * Declare a named camera. Safe to call in `preload()` — no-op there;
    * the camera is fully wired when `attachModel` or `attachBone` is called.
    */
   create(name: string): void;
   /**
    * Attach a camera to a model's root. The camera follows the model;
    * WASD and gravity drive the model each frame.
    *
    * @example
    * game.camera.attachModel('cam', 'Rose FBX', { position: [0, 1.6, 0] });
    */
   attachModel(
      name: string,
      modelName: string,
      options?: ProceduralCameraOptions,
   ): void;
   /**
    * Attach a camera to a specific bone (read-only: the bone is driven by
    * animation, not by the player controller). Player can still mouse-look.
    *
    * @example
    * game.camera.attachBone('cam', 'Rose FBX/J_Bip_C_Head', { position: [0, 0.1, 0] });
    */
   attachBone(
      name: string,
      bonePath: string,
      options?: ProceduralCameraOptions,
   ): void;
   /**
    * Remove a procedural camera. If it is currently active, the player is
    * dismounted first. The config holds no GPU resources so no disposal is
    * needed beyond removing the reference.
    */
   destroy(name: string): void;
}

/**
 * Passed to `GameScript.preload()` — a declarative surface for registering
 * resources needed before `onLoad()` is called. Calls here are recorded, not
 * executed immediately.
 */
export interface PreloadAPI {
   /**
    * Declare a model (or list of models) that must be loaded before `onLoad()`
    * fires. NOTE: this spawns a visible, named singleton instance at
    * `options.position` (default: the world origin) — that named instance is
    * what `game.animate('Name', ...)`, `game.set(...)` and mount targets
    * resolve by name. For props you intend to `game.prop.spawn()` yourself,
    * do NOT declare them here: spawning loads the model through the shared
    * GLTF cache, and declaring it too would leave a stray instance at origin.
    */
   loadModel(name: _ModelName | _ModelName[], options?: LoadModelOptions): void;
   /**
    * Declare an animation clip (or list of clips) that must be loaded and
    * retargeted onto a model before `onLoad()` fires. The model must also be
    * declared with `loadModel()`.
    *
    * @example
    * preload(api) {
    *   game.loadModel('Rose FBX');
    *   game.loadAnimation('Rose FBX', ['Rose Idle', 'Rose Walking', 'Sneaky crouch']);
    * }
    */
   loadAnimation<M extends _ModelName>(
      modelName: M,
      clipName: _AnimationClipsFor<M> | _AnimationClipsFor<M>[],
   ): void;
   /** Declare a named procedural camera. No-op in preload — wire it with attachModel/attachBone in onLoad. */
   camera: Pick<CameraAPI, 'create'>;
   /** Preload particle SFX assets to avoid first-use runtime allocation. */
   sfx: Pick<SfxAPI, 'preload'>;
   /**
    * Start loading a map ZIP file. The returned Promise resolves to a
    * `LoadedScene` handle that can be passed to `game.setScene()` in `onLoad()`.
    * The engine awaits this before calling `onLoad()`.
    */
   loadScene(path: string): Promise<LoadedScene>;
}

export interface PhysicsAPI {
   /**
    * Apply a velocity impulse to a physics-enabled prop.
    * Enables position physics on the prop if not already active.
    * `target` can be a prop name, prop ID, or a `SpawnedProp` instance.
    */
   applyImpulse(
      target: string | SpawnedProp,
      impulse: { x?: number; y?: number; z?: number },
   ): void;
}

/** API surface passed to each game script's update() callback. */
export interface GameScriptAPI {
   getObjectByID(id: string): SceneObject | null;
   getObjectByName(name: string): SceneObject | null;
   /** Return every prop in the loaded scene that has physics simulation enabled. */
   getAllPhysicsProps(): PhysicsPropState[];
   getFacingObject(maxDist?: number): SceneObject | null;
   getFacingObject(minDist: number, maxDist: number): SceneObject | null;
   output(event: UI, payload: unknown): void;
   /**
    * Set one or more runtime settings: the player model, the active camera, or
    * a controller tunable. Mirrors `game.player.set` and subsumes it.
    *
    * @example
    * game.set('fps.controller.crouch.cooldown', 500); // min ms between crouch toggles
    * game.set('camera', 'Rose FBX/head', { tween: { position: true } });
    * game.set({
    *   'fps.controller': { model: 'Rose FBX', 'crouch.cooldown': 500 },
    *   camera: 'Rose FBX/head',
    *   model: { 'Rose FBX/J_Bip_C_Head': { visibility: { visible: false, shadow: true } } },
    * });
    */
   set(key: 'fps.controller.model', value: _ModelName | null): void;
   set(
      key: 'camera',
      value: _CameraPath | string | null,
      options?: { tween?: CameraTweenOptions | boolean } | boolean,
   ): void;
   set(
      key: 'camera.fov',
      value: number,
      options?: { tween?: CameraTweenOptions | boolean } | boolean,
   ): void;
   set(key: 'fps.controller.crouch.cooldown', value: number): void;
   set(key: 'fps.controller.speed', value: number): void;
   set(key: 'fps.controller.crouch.speedMultiplier', value: number): void;
   set(key: 'fps.controller.weight', value: number): void;
   set(key: 'fps.controller.followYaw', value: boolean): void;
   set(key: 'fps.controller.followPitch', value: boolean): void;
   set(settings: SettingsTree): void;
   freezeController(): void;
   unfreezeController(): void;
   /** Suppress the automatic camera-Y offset that mirrors the eye-height drop
    *  during crouch. Call this when a mounted script manages camera position
    *  manually (e.g. a cinematic crouch or a ledge-hang animation).
    *  Re-enable with `enableCrouchCamera()`. */
   disableCrouchCamera(): void;
   /** Re-enable the automatic crouch camera offset (default behaviour). */
   enableCrouchCamera(): void;
   /** Control the player avatar and camera mount. */
   player: PlayerAPI;
   /** Create and attach procedural cameras at runtime. */
   camera: CameraAPI;
   /**
    * Async delay. Use with `await` inside an `async` script method.
    *
    * @example
    * async update(api) {
    *   game.player.set('camera', 'intro');
    *   await game.wait(2000);
    *   game.player.set('camera', null);
    * }
    */
   wait(ms: number): Promise<void>;
   /**
    * Dynamically load a model (or list of models) at runtime (after the preload phase).
    * For upfront loading prefer declaring it in `preload()` instead.
    */
   loadModel(
      name: _ModelName | _ModelName[],
      options?: LoadModelOptions,
   ): Promise<void>;
   /** Spawn and mount props at runtime. */
   prop: PropAPI;
   /** Spawn and control prefab instances at runtime. */
   prefab: PrefabAPI;
   /** Physics impulse API. */
   physics: PhysicsAPI;
   /**
    * Play a named animation clip on a spawned model, optionally blending from
    * the current animation.
    *
    * `target` can be a model display name or a prop instance ID returned by
    * `game.prop.spawn()`.
    *
    * - `options` omitted or `false` → hard cut (stops current immediately)
    * - `options: true` → cross-fade with a 300 ms linear transition
    * - `options: { duration, easing? }` → cross-fade with custom curve
    * - `options: { blend: true }` → layer on top of the current clip per-bone
    *
    * Also exposes `game.animate.onEvent(clipName, markerName, callback)` for
    * reacting to named markers placed on keyframes in the animation timeline.
    *
    * @example
    * game.animate('Rose FBX', 'Rose Idle');                              // hard cut
    * game.animate('Rose FBX', 'Rose Run', true);                         // 300ms linear
    * game.animate('Rose FBX', 'Rose Run', { duration: 400, easing: 'bezier' });
    * game.animate('Rose FBX', 'Wave Arm', { blend: true });              // layer on top
    * game.animate('Rose FBX', 'T-Pose', { immediate: true });           // snap, no tween
    * // animate a specific prop instance
    * const prop = await game.prop.spawn('Rose FBX');
    * game.animate(prop.id, 'Rose Idle');
    * // subscribe to a named marker
    * game.animate.onEvent('Rose Run', 'Footstep L', () => console.log('step!'));
    */
   animate: AnimateCallable;
   /**
    * Animate a numeric value from `from` to `to` over `options.duration` ms,
    * calling `onUpdate` every frame with the current interpolated value.
    * Returns a Promise that resolves when the tween completes.
    *
    * Uses the same easing curves as the prop-animation editor.
    *
    * @example
    * // fade in a UI element
    * await game.tween(0, 1, { duration: 400, easing: 'bezier' }, v => setOpacity(v));
    *
    * @example
    * // slide model from y=0 to y=2
    * await game.tween(0, 2, { duration: 600, easing: 'easeOut' }, v => {
    *   const obj = game.getObjectByName('Platform');
    *   if (obj) obj.position.y = v;
    * });
    */
   tween(
      from: number,
      to: number,
      options: TweenOptions,
      onUpdate: (value: number) => void,
   ): Promise<void>;
   /**
    * Enable or disable a named collision shape on a scene object at runtime.
    * Overrides the default enabled state stored in the collision file.
    * `modelName` is the scene object's display name; `shapeName` is the name
    * given to the shape in the bounds editor.
    *
    * @example
    * game.setCollisionEnabled('Gate', 'BarrierWall', false); // open the gate
    */
   setCollisionEnabled(
      modelName: string,
      shapeName: string,
      enabled: boolean,
   ): void;
   /**
    * Load a map ZIP file at runtime. Returns a `LoadedScene` handle.
    * Prefer `preload.loadScene()` for the initial scene — use this for
    * dynamic scene changes after `onLoad()` has fired.
    */
   loadScene(path: string): Promise<LoadedScene>;
   /**
    * Apply a previously loaded scene to the world. Clears the current
    * scene and rebuilds from the loaded map data.
    */
   setScene(scene: LoadedScene): Promise<void>;
   /**
    * Broadcast a named event to all local scripts listening with `onEvent`.
    * If the name starts with `'client:'` and the client is connected to a server,
    * the event is also forwarded to the server over the reliable data channel,
    * where server scripts can listen with `serverApi.onEvent('client:...')`.
    *
    * @example
    * game.emitEvent('door:open', { doorId: 'front' });     // local only
    * game.emitEvent('client:enteredName', 'John');          // local + server
    */
   emitEvent(name: string, data?: unknown): void;
   /**
    * Subscribe to a named event. Returns an unsubscribe function.
    * Prefix rules:
    *   - `'server:*'` — fired when the server broadcasts that event name.
    *   - any other name — fired by local `emitEvent()` calls.
    *
    * @example
    * const unsub = game.onEvent('server:nicknameBroadcast', (name) => {
    *   console.log('server broadcast name:', name);
    * });
    * // later:
    * unsub();
    */
   onEvent<T = unknown>(name: string, handler: (data: T) => void): () => void;
   /**
    * Register an action on the current script namespace.
    *
    * Script namespace is inferred from the script class name (lowercased),
    * e.g. `class Dirt` registers under `'dirt'`.
    *
    * Returns an unregister function.
    *
    * @example
    * game.register('clean', async () => {
    *   const hadDirt = true;
    *   return hadDirt;
    * });
    */
   register<T = unknown>(
      action: string,
      handler: (...args: unknown[]) => T | Promise<T>,
   ): () => void;
   /**
    * Call an action registered by another script.
    *
    * @example
    * const hadDirt = await game.call<boolean>('dirt', 'clean');
    */
   call<T = unknown>(
      namespace: string,
      action: string,
      ...args: unknown[]
   ): Promise<T>;
   /**
    * Open a WebRTC connection to a game server.
    * The server's signaling WebSocket URL, e.g. `'ws://localhost:3002'`.
    * Resolves with the assigned player ID once both data channels are open and ready.
    * If `nickname` is provided it is sent with the connection offer and a
    * `client:enteredName` event is emitted automatically after connecting.
    *
    * @example
    * const { playerId, players } = await game.connectTo('ws://localhost:3002', 'george');
    */
   connectTo(url: string, nickname?: string): Promise<ConnectResult>;
   /** Close the WebRTC connection to the server. */
   disconnect(): void;
   /** True when a WebRTC connection to the server is active. */
   readonly isConnected: boolean;
   /** Live state of the server connection. */
   readonly server: {
      /** IDs of all players currently connected, as broadcast by the server. */
      readonly players: readonly string[];
   };

   /**
    * Retrieve a runtime sub-system by key.
    *
    * - `'fps.controller'` — returns the `FpsControllerAPI` singleton.
    * - `'decalMap.canvas'` — returns an array of canvas entries (one per painted
    *   decal layer). Throws if the map was saved without `decalMap.json`.
    */
   get(key: 'fps.controller'): FpsControllerAPI;
   get(key: 'decalMap.canvas'): DecalCanvasEntry[];
   get(key: string): unknown;
   /** FPS-view decal erase brush. */
   decalMap: DecalMapAPI;
   /** Runtime particle SFX controls. */
   sfx: SfxAPI;
}

/**
 * Canvas context entry returned by `game.get('decalMap.canvas')`.
 * One entry per canvas decal layer painted in the editor.
 */
export interface DecalCanvasEntry {
   id: string;
   position: { x: number; y: number; z: number };
   context: CanvasRenderingContext2D;
   layer: string;
   bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
   /** Call after drawing on `context` to push the changes to the GPU texture. */
   markDirty(): void;
}

/**
 * A single canvas hit returned by `game.decalMap.apply()`.
 * Coordinates are in canvas pixel space for the hit context.
 */
export interface DecalApplyResult {
   context: CanvasRenderingContext2D;
   x: number;
   y: number;
   radius: number;
}

/** World-space terrain hit returned alongside `game.decalMap.apply()` hits. */
export interface DecalHitPosition {
   x: number;
   y: number;
   z: number;
}

/**
 * Singleton API exposed by the FPS controller.
 * Retrieve with `game.get('fps.controller')`.
 */
export interface FpsControllerAPI {
   /** Read a live property from the FPS camera. */
   get(key: 'position'): { x: number; y: number; z: number };
   /** Ground-level model position (eye position minus eye height). */
   get(key: 'model.position'): { x: number; y: number; z: number };
   /** Alias for `model.position` — the ground-level body position. */
   get(key: 'body.position'): { x: number; y: number; z: number };
   /** Body Euler rotation in radians (`{x, y, z}`). Only the Y axis changes. */
   get(key: 'body.rotation'): { x: number; y: number; z: number };
   get(key: 'quaternion'): { x: number; y: number; z: number; w: number };
   get(key: string): unknown;
   /** Raycast forward from the camera; return first object within `maxDist` metres. */
   getFacingObject(maxDist?: number): SceneObject | null;
   /** Same but only count hits between `minDist` and `maxDist` metres. */
   getFacingObject(minDist: number, maxDist: number): SceneObject | null;
   /**
    * Raycast forward from the camera against the terrain; return every canvas
    * decal layer whose bounds contain the hit point, within `maxDist` metres.
    */
   getFacingDecalContext(maxDist?: number): DecalCanvasEntry[];
   /** Same but only count terrain hits between `minDist` and `maxDist` metres. */
   getFacingDecalContext(minDist: number, maxDist: number): DecalCanvasEntry[];
}

/**
 * Decal map API — apply FPS-view brush strokes that erase painted decals
 * from a named canvas layer.
 * Retrieve via `game.decalMap`.
 */
export interface DecalMapAPI {
   /** Return all decal canvas entries across every layer. */
   get(key: 'context'): DecalCanvasEntry[];
   /**
    * Return every canvas decal entry whose layer name matches `layerName`.
    * Each entry carries `context`, `markDirty()`, `bounds`, and `position`.
    *
    * @example
    * for (const entry of game.decalMap.get('Layer 1')) {
    *   entry.context.clearRect(0, 0, entry.canvas.width, entry.canvas.height);
    *   entry.markDirty();
    * }
    */
   get(layerName: string): DecalCanvasEntry[];
   /** Return the world positions of all canvas entries matching `layerName`. */
   get(layerName: string, key: 'position'): { x: number; y: number; z: number }[];
   /**
    * Create a programmatic decal overlay at the given world position.
    * Finds every canvas entry whose XZ bounds contain the position and clones
    * its terrain-conforming geometry to build the overlay mesh.
    *
    * `linkedLayer` shares the named layer's live GPU texture so erases
    * propagate automatically — no need to call `set(name, 'texture', ...)`.
    * `tint` applies a CSS rgba color effect via material emissive/color split.
    */
   create(name: string, options: {
      position: [number, number, number];
      /** Layer whose live CanvasTexture to share (stays in sync with erases). */
      linkedLayer?: string;
      /** CSS rgba color to tint, e.g. 'rgba(255,255,255,0.85)'. */
      tint?: string;
   }): void;
   /**
    * Draw an image onto every canvas entry matching `layerName` whose bounds
    * contain the given world position. Handles world→canvas coordinate
    * conversion internally. Returns the hit list (same shape as `apply`).
    */
   paint(
      layerName: string,
      image: HTMLImageElement,
      options: {
         position: { x: number; z: number };
         radius: number;
         rotation?: number;
         composite?: string;
      },
   ): DecalApplyResult[];
   /** Set the canvas texture for a programmatic decal (uploaded to GPU once). */
   set(name: string, key: 'texture', value: HTMLCanvasElement): void;
   /** Set the opacity (0–1) of a programmatic decal's material. */
   set(name: string, key: 'opacity', value: number): void;
   /**
    * Cast a ray from `brush.position` in the forward direction of `brush.quaternion`,
    * intersect the terrain, and erase a circular area of `size` world-units radius
    * at strength `strength` (0–1) on every canvas decal layer matching `layerName`.
    *
    * Returns a tuple `[hits, hitPosition]` where:
    * - `hits`: every modified canvas hit (`x`, `y`, `radius` in canvas pixel space)
    * - `hitPosition`: world-space terrain impact point, or `null` when nothing was hit
    *
    * @example
    * const ctrl = game.get('fps.controller');
    * game.decalMap.apply('Layer 1', {
    *   position: ctrl.get('position'),
    *   quaternion: ctrl.get('quaternion'),
    * }, { strength: 1, size: 3 });
    */
   apply(
      layerName: string,
      brush: {
         position: { x: number; y: number; z: number };
         quaternion: { x: number; y: number; z: number; w: number };
      },
      options?: { strength?: number; size?: number; distanceLimit?: number },
   ): [DecalApplyResult[], DecalHitPosition | null];
   /**
    * Tween a color overlay onto nearby decal canvases for a single layer.
    *
    * The overlay is blended onto each affected canvas over `duration` ms.
    * Useful for effects like temporarily greying out nearby dirt.
    *
    * @example
    * const ctrl = game.get('fps.controller');
    * game.decalMap.overlay('Layer 2', 'rgba(128, 128, 128, 0.5)', {
    *   position: ctrl.get('body.position'),
    *   distance: 5,
    *   duration: 1000,
    *   frameSkip: 1,
    * });
    */
   overlay(
      layerName: string,
      color: string,
      options: {
         position: { x: number; y: number; z: number };
         distance?: number;
         duration?: number;
         /** Skip N animation frames between redraws (e.g. 1 = redraw every other frame). */
         frameSkip?: number;
      },
   ): void;
}

/** Interface every game script must implement. */
export interface GameScript {
   /**
    * When true, this script's `preload()` and `onLoad()` run before all
    * other scripts. Use for scene loaders that must complete first.
    */
   priority?: boolean;
   /**
    * When true, this script is skipped entirely — `preload()`, `onLoad()`, and
    * `update()` are never called.
    */
   disabled?: boolean;
   /**
    * Declare resources needed before the game starts. Called once synchronously
    * as a dry-run — calls to `game.loadModel()` here are recorded, not executed.
    * The engine loads everything in parallel and tracks progress before `onLoad()` fires.
    */
   preload?(api: PreloadAPI): void | Promise<void>;
   /**
    * Called once after the map AND all preloaded resources are fully ready.
    * Use this for one-time setup: mounting cameras, setting follow-models, etc.
    * May be async — the engine will not block on the returned Promise.
    */
   onLoad?(api: GameScriptAPI): void | Promise<void>;
   /** Called every other frame (~30 Hz). May be async — the engine will not block on the returned Promise. */
   update(api: GameScriptAPI): void | Promise<void>;
   /** Called by ThreeService on keydown, only when the FPS controller is active (not frozen). */
   onKeyPressed?(key: string, api: GameScriptAPI): void | Promise<void>;
   /** Called by ThreeService when a UI component sends an input event (e.g. conversation close). */
   onInputEvent?(action: GameInput, api: GameScriptAPI): void | Promise<void>;
   /**
    * Called on every controller event: key presses, mouse input, and player
    * action transitions (idle → walking, walking → jumping, etc.).
    *
    * @example
    * onControllerEvent(api, event) {
    *   if (event.type === CONTROLLER_EVENT_TYPE.ACTION_CHANGE) {
    *     if (event.action === PLAYER_ACTION.WALKING)
    *       game.animate('Rose FBX', 'Rose Walk', { duration: 200, easing: 'bezier' });
    *     if (event.action === PLAYER_ACTION.IDLE)
    *       game.animate('Rose FBX', 'Rose Idle', { duration: 300, easing: 'bezier' });
    *   }
    * }
    */
   onControllerEvent?(
      event: _ControllerEvent,
      api: GameScriptAPI,
   ): void | Promise<void>;
}
