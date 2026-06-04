import { Injectable, inject } from "@angular/core";
import * as THREE from "three";
import { ThreeService } from "../app/three/three.service";
import type { SpawnEntry, EntityEntry } from "../app/three/three.service";
import { GameBridgeService } from "./game-bridge.service";
import type {
  SceneObject,
  UI,
  PlayerAPI,
  CameraAPI,
  ProceduralCameraOptions,
  PlayerProps,
  CameraTweenOptions,
  LoadModelOptions,
  TweenOptions,
  AnimateOptions,
  EasingType,
  SettingsTree,
  SettingValue,
} from "./game-api.types";
import type { MountConfig } from "../app/three/controller/fps-controller";

/**
 * Public game API — available to Angular components, game scripts,
 * and exposed on window for dev-console debugging.
 */
@Injectable({ providedIn: "root" })
export class GameApiService {
  private readonly three = inject(ThreeService);
  private readonly bridge = inject(GameBridgeService);

  /**
   * Player avatar / camera control API.
   * Thin alias over `game.set(...)`, kept for back-compat — both accept the
   * same positional and (nested) object forms.
   */
  readonly player: PlayerAPI = {
    set: (
      keyOrProps: keyof PlayerProps | Partial<PlayerProps>,
      value?: string | null,
      rawOptions?: { tween?: CameraTweenOptions | boolean } | boolean,
    ): void => {
      if (typeof keyOrProps === "string") {
        this.set(keyOrProps, value ?? null, rawOptions);
      } else {
        this.set(keyOrProps as SettingsTree);
      }
    },
  } as PlayerAPI;

  private readonly _proceduralCameras = new Map<string, MountConfig>();

  readonly camera: CameraAPI = {
    create: (_name: string): void => {
      // No-op in preload and at runtime; cameras are wired by attachModel/attachBone.
    },

    attachModel: (
      name: string,
      modelName: string,
      options?: ProceduralCameraOptions,
    ): void => {
      const group = this.three.findBone(modelName, modelName) ??
        (() => {
          const entries = this.three.getSpawnEntries();
          return entries.find((e) => e.name === modelName)?.group ?? null;
        })();
      if (!group) {
        throw new Error(
          `[camera.attachModel] Model '${modelName}' not found in the scene.`,
        );
      }
      this._proceduralCameras.set(name, this._buildMountConfig(group, options, false));
    },

    attachBone: (
      name: string,
      bonePath: string,
      options?: ProceduralCameraOptions,
    ): void => {
      const slash = bonePath.indexOf("/");
      if (slash < 0) {
        throw new Error(
          `[camera.attachBone] bonePath must be 'ModelName/BoneName', got: '${bonePath}'`,
        );
      }
      const modelName = bonePath.slice(0, slash);
      const boneName = bonePath.slice(slash + 1);
      const bone = this.three.findBone(modelName, boneName);
      if (!bone) {
        const entries = this.three.getSpawnEntries();
        const modelExists = entries.some((e) => e.name === modelName);
        if (!modelExists) {
          throw new Error(
            `[camera.attachBone] Model '${modelName}' not found in the scene.`,
          );
        }
        throw new Error(
          `[camera.attachBone] Bone '${boneName}' not found in '${modelName}'.`,
        );
      }
      const modelRoot = this.three.findBone(modelName, modelName) ??
        (() => {
          const entries = this.three.getSpawnEntries();
          return entries.find((e) => e.name === modelName)?.group ?? null;
        })();
      if (!modelRoot) {
        throw new Error(
          `[camera.attachBone] Model root '${modelName}' not found in the scene.`,
        );
      }
      this._proceduralCameras.set(name, this._buildMountConfig(modelRoot, options, true, bone));
    },

    destroy: (name: string): void => {
      const config = this._proceduralCameras.get(name);
      if (!config) return;
      // Dismount only if this specific config is currently active.
      if (this.three.isActiveMountConfig(config)) {
        this.three.dismountCamera();
      }
      this._proceduralCameras.delete(name);
    },
  };

  /** Look up a spawned object or entity by its unique ID (case-sensitive). */
  getObjectByID(id: string): SceneObject | null {
    const entry = this.three.getSpawnEntries().find((e) => e.id === id);
    if (entry) return this.toSceneObject(entry);
    const entity = this.three.getEntityEntries().find((e) => e.id === id);
    return entity ? this.entityToSceneObject(entity) : null;
  }

  /** Look up a spawned object or entity by its display name (first match). */
  getObjectByName(name: string): SceneObject | null {
    const entry = this.three.getSpawnEntries().find((e) => e.name === name);
    if (entry) return this.toSceneObject(entry);
    const entity = this.three.getEntityEntries().find((e) => e.name === name);
    return entity ? this.entityToSceneObject(entity) : null;
  }

  /**
   * Raycast forward from the camera and return the first spawned object
   * within `distance` metres, or null if none.
   * Uses cached AABBs (O(n) box tests) instead of triangle intersection.
   */
  getFacingObject(distance = 2): SceneObject | null {
    const camera = this.three.getCameraRef();
    const entries = this.three.getSpawnEntries();
    const entityEntries = this.three.getEntityEntries();
    if (!camera || (!entries.length && !entityEntries.length)) return null;

    const followId = this.three.followModelId;
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
    const ray = new THREE.Ray(camera.position, dir);

    const _invMatrix = new THREE.Matrix4();
    const _localOrigin = new THREE.Vector3();
    const _localDir = new THREE.Vector3();
    const _localRay = new THREE.Ray();
    const _localHit = new THREE.Vector3();
    const _worldHit = new THREE.Vector3();
    const _center = new THREE.Vector3();

    let bestDist = distance;
    let bestEntry: SpawnEntry | EntityEntry | null = null;
    let bestIsEntity = false;

    // Helper: get or refresh cached inverse matrix for an entry.
    const getInv = (entry: SpawnEntry | EntityEntry): THREE.Matrix4 | null => {
      const m = entry.group.matrixWorld;
      const hash = m.elements[0] + m.elements[5] + m.elements[10] + m.elements[12] + m.elements[13] + m.elements[14];
      if (!entry._invMatrixWorld || entry._matrixHash !== hash) {
        entry._invMatrixWorld = new THREE.Matrix4().copy(m).invert();
        entry._matrixHash = hash;
      }
      return entry._invMatrixWorld;
    };

    // Test spawn entries against their local-space AABBs.
    // Static entries have a pre-cached inverse; the hash check here is a no-op
    // unless the object has been moved at runtime.
    for (const entry of entries) {
      const bbox = entry.localBbox;
      if (!bbox || bbox.isEmpty() || (followId && entry.id === followId))
        continue;

      // Cheap sphere cull: if the bbox center is farther than distance + radius, skip.
      bbox.getCenter(_center);
      _center.applyMatrix4(entry.group.matrixWorld);
      const radius = bbox.getSize(_worldHit).length() * 0.5;
      if (_center.distanceToSquared(camera.position) > (bestDist + radius) ** 2)
        continue;

      const inv = getInv(entry);
      if (!inv) continue;
      _localOrigin.copy(ray.origin).applyMatrix4(inv);
      _localDir.copy(ray.direction).transformDirection(inv).normalize();
      _localRay.set(_localOrigin, _localDir);

      if (_localRay.intersectBox(bbox, _localHit)) {
        _worldHit.copy(_localHit).applyMatrix4(entry.group.matrixWorld);
        const d = camera.position.distanceTo(_worldHit);
        if (d >= 0.1 && d < bestDist) {
          bestDist = d;
          bestEntry = entry;
          bestIsEntity = false;
        }
      }
    }

    // Entities move every frame — same local-space test with live inverse.
    for (const entry of entityEntries) {
      const bbox = entry.localBbox;
      if (!bbox || bbox.isEmpty()) continue;

      const inv = getInv(entry);
      if (!inv) continue;
      _localOrigin.copy(ray.origin).applyMatrix4(inv);
      _localDir.copy(ray.direction).transformDirection(inv).normalize();
      _localRay.set(_localOrigin, _localDir);

      if (_localRay.intersectBox(bbox, _localHit)) {
        _worldHit.copy(_localHit).applyMatrix4(entry.group.matrixWorld);
        const d = camera.position.distanceTo(_worldHit);
        if (d >= 0.1 && d < bestDist) {
          bestDist = d;
          bestEntry = entry;
          bestIsEntity = true;
        }
      }
    }

    if (!bestEntry) return null;
    if (!bestIsEntity) return this.toSceneObject(bestEntry as SpawnEntry);
    return this.entityToSceneObject(bestEntry as EntityEntry);
  }

  /** Emit a UI event from a game script to Angular subscribers. */
  output(event: UI, payload: unknown): void {
    this.bridge.emit(event, payload);
  }

  /** Freeze the FPS controller (stops movement, releases pointer lock). */
  freezeController(): void {
    this.three.freezeController();
  }

  /** Restore the FPS controller after a freeze. */
  unfreezeController(): void {
    this.three.unfreezeController();
  }

  /**
   * Set one or more runtime settings: player model, active camera, or a
   * controller tunable.
   *
   * Positional form takes a full dotted key; the object form accepts full
   * dotted keys OR nested groups whose keys compose with '.'.
   *
   * @example
   * game.set('fps.controller.crouch.cooldown', 500);
   * game.set('camera', 'Rose FBX/head', { tween: { position: true } });
   * game.set({
   *   'fps.controller': { model: 'Rose FBX', 'crouch.cooldown': 500 },
   *   camera: 'Rose FBX/head',
   * });
   */
  set(
    keyOrSettings: string | SettingsTree,
    value?: SettingValue | Record<string, boolean>,
    rawOptions?: { tween?: CameraTweenOptions | boolean } | boolean,
  ): void {
    if (typeof keyOrSettings === "string") {
      const { tweenPos, tweenRot, duration } = this._resolveTween(rawOptions);
      this._applySetting(keyOrSettings, (value ?? null) as SettingValue, tweenPos, tweenRot, duration);
      return;
    }
    for (const [key, val] of flattenSettings(keyOrSettings)) {
      this._applySetting(key, val, false, false);
    }
  }

  disableCrouchCamera(): void {
    this.three.disableCrouchCamera();
  }

  enableCrouchCamera(): void {
    this.three.enableCrouchCamera();
  }

  /**
   * Enable or disable a named collision shape on a scene object at runtime.
   * Overrides the default `enabled` value stored in the collision file.
   *
   * @example
   * game.setCollisionEnabled('DoorModel', 'DoorFrame', false); // walk through
   * game.setCollisionEnabled('DoorModel', 'DoorFrame', true);  // restore
   */
  setCollisionEnabled(modelName: string, shapeName: string, enabled: boolean): void {
    if (!this.three.setCollisionEnabled(modelName, shapeName, enabled)) {
      console.warn(
        `[setCollisionEnabled] No shape '${shapeName}' found on model '${modelName}'.`,
      );
    }
  }

  /** Async delay — use with `await` in an async script method. */
  wait(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /** Dynamically load a model from the asset registry into the live scene. */
  async loadModel(
    name: string | string[],
    options?: LoadModelOptions,
  ): Promise<void> {
    const names = Array.isArray(name) ? name : [name];
    await Promise.all(names.map((n) => this.three.loadModel(n, options)));
  }

  /** Play a named animation clip on a spawned model. */
  animate(
    modelName: string,
    clipName: string,
    options?: boolean | AnimateOptions,
  ): void {
    this.three.playAnimation(modelName, clipName, options);
  }

  /** Tween a number from `from` to `to` over `options.duration` ms. */
  tween(
    from: number,
    to: number,
    options: TweenOptions,
    onUpdate: (value: number) => void,
  ): Promise<void> {
    return new Promise<void>((resolve) => {
      const start = performance.now();
      const { duration, easing = "linear" } = options;
      const tick = (now: number): void => {
        const t = Math.min((now - start) / duration, 1);
        onUpdate(from + (to - from) * tweenEase(easing, t));
        if (t < 1) requestAnimationFrame(tick);
        else resolve();
      };
      requestAnimationFrame(tick);
    });
  }

  /** Expose the full API on window.game for dev-console debugging. */
  exposeOnWindow(): void {
    (window as unknown as Record<string, unknown>)["game"] = {
      getObjectByID: (id: string) => this.getObjectByID(id),
      getObjectByName: (name: string) => this.getObjectByName(name),
      getFacingObject: (distance?: number) => this.getFacingObject(distance),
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
      animate: (
        modelName: string,
        clipName: string,
        options?: boolean | AnimateOptions,
      ) => this.animate(modelName, clipName, options),
      tween: (
        from: number,
        to: number,
        options: TweenOptions,
        onUpdate: (v: number) => void,
      ) => this.tween(from, to, options, onUpdate),
      debugCollision: () => this.three.debugCollision(),
      setCollisionEnabled: (
        modelName: string,
        shapeName: string,
        enabled: boolean,
      ) => this.setCollisionEnabled(modelName, shapeName, enabled),
    };
  }

  // ── helpers ──────────────────────────────────────────────────────────────

  /** Route a single flattened setting key/value pair. Throws on bad key/value/reference. */
  private _applySetting(
    key: string,
    value: SettingValue,
    tweenPos = false,
    tweenRot = false,
    duration = 500,
  ): void {
    switch (key) {
      case "fps.controller.model":
        this.three.setFollowModel(this._asStringOrNull(key, value));
        break;
      case "fps.controller.spawnAt": {
        const spawnerName = this._asStringOrNull(key, value);
        if (spawnerName && !this.three.teleportToSpawner(spawnerName)) {
          throw new Error(
            `[set] Spawner '${spawnerName}' not found in the scene.`,
          );
        }
        break;
      }
      case "camera":
        this._applyCamera(this._asStringOrNull(key, value), tweenPos, tweenRot);
        break;
      case "fps.controller.crouch.cooldown":
        if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
          throw new Error(
            `[set] '${key}' expects a non-negative number (ms), got: ${value}`,
          );
        }
        this.three.setCrouchCooldown(value);
        break;
      case "fps.controller.speed":
        this.three.setControllerSpeed(this._asNonNegNumber(key, value));
        break;
      case "fps.controller.crouch.speedMultiplier":
        this.three.setCrouchSpeedFactor(this._asNonNegNumber(key, value));
        break;
      case "camera.fov": {
        const fov = this._asNonNegNumber(key, value);
        if (fov < 1 || fov > 179) {
          throw new Error(`[set] 'camera.fov' must be between 1 and 179, got: ${fov}`);
        }
        this.three.setFov(fov, (tweenPos || tweenRot) ? duration : 0);
        break;
      }
      case "model": {
        if (!value || typeof value !== "object" || Array.isArray(value)) {
          throw new Error(`[set] 'model' expects an object keyed by node path.`);
        }
        this._applyModelSettings(value as Record<string, unknown>);
        break;
      }
      default:
        throw new Error(
          `[set] Unknown setting '${key}'. Known: 'fps.controller.model', 'fps.controller.spawnAt', 'fps.controller.speed', 'fps.controller.crouch.cooldown', 'fps.controller.crouch.speedMultiplier', 'camera', 'camera.fov', 'model'.`,
        );
    }
  }

  /**
   * Apply a `model` settings map.
   * - Model-level key `'<Model>'`: supports `{ scale: [x, y, z] }`.
   * - Node-level key `'<Model>/<Node>'`: supports `{ visibility: ... }`.
   *
   * @example
   * game.set({ model: { 'Rose FBX': { scale: [0.5, 0.5, 0.5] }, 'Rose FBX/J_Bip_C_Head': { visibility: false } } });
   */
  private _applyModelSettings(model: Record<string, unknown>): void {
    for (const [nodePath, cfg] of Object.entries(model)) {
      const slash = nodePath.indexOf("/");

      // ── Model-level settings (no slash) ───────────────────────────────────
      if (slash < 0) {
        const modelName = nodePath;
        const settings = cfg as Record<string, unknown> | null;
        if (settings?.["scale"] !== undefined) {
          const s = settings["scale"];
          if (!Array.isArray(s) || s.length !== 3 || s.some((v) => typeof v !== "number")) {
            throw new Error(`[set] model '${modelName}' scale must be [x, y, z] numbers.`);
          }
          if (!this.three.setModelScale(modelName, s[0] as number, s[1] as number, s[2] as number)) {
            throw new Error(`[set] Model '${modelName}' not found in the scene.`);
          }
        }
        continue;
      }

      const modelName = nodePath.slice(0, slash);
      const nodeName = nodePath.slice(slash + 1);

      // Normalise `visibility` to { visible, shadow }.
      const vis =
        typeof cfg === "boolean"
          ? cfg
          : ((cfg as { visibility?: unknown } | null)?.visibility ?? undefined);
      let visible = true;
      let shadow = true;
      if (typeof vis === "boolean") {
        visible = vis;
        shadow = vis;
      } else if (vis && typeof vis === "object") {
        const v = vis as { visible?: boolean; shadow?: boolean };
        visible = v.visible ?? true;
        shadow = v.shadow ?? visible; // default: shadow follows visibility
      }
      this.three.setModelNodeVisibility(modelName, nodeName, visible, shadow);
    }
  }

  private _asNonNegNumber(key: string, value: SettingValue): number {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      throw new Error(
        `[set] '${key}' expects a non-negative number, got: ${value}`,
      );
    }
    return value;
  }

  /** Mount/teleport the active camera. `null` dismounts. */
  private _applyCamera(
    value: string | null,
    tweenPos: boolean,
    tweenRot: boolean,
  ): void {
    if (!value) {
      this.three.dismountCamera();
      return;
    }

    // Procedural camera (no slash, registered via game.camera.attachModel/attachBone).
    const procConfig = this._proceduralCameras.get(value);
    if (procConfig) {
      this.three.mountCameraFromConfig(procConfig, tweenPos, tweenRot);
      return;
    }

    const slash = value.indexOf("/");
    if (slash < 0) {
      // No slash → standalone scene camera (placed via Spawn→Camera tool)
      if (!this.three.teleportToSceneCamera(value, tweenPos, tweenRot)) {
        throw new Error(
          `[set] Camera '${value}' not found as a procedural camera or scene camera.`,
        );
      }
      return;
    }
    const modelName = value.slice(0, slash);
    const camName = value.slice(slash + 1);
    if (!this.three.mountCamera(modelName, camName, tweenPos, tweenRot)) {
      const knownModel = this.three
        .getSpawnEntries()
        .some((e) => e.name === modelName);
      if (!knownModel) {
        throw new Error(`[set] Model '${modelName}' not found in the scene.`);
      }
      throw new Error(
        `[set] Camera mount '${camName}' not found on model '${modelName}'. Use the Prop Camera tool to add mounts.`,
      );
    }
  }

  private _buildMountConfig(
    root: THREE.Object3D,
    options: ProceduralCameraOptions | undefined,
    readonly: boolean,
    mountNode?: THREE.Object3D,
  ): MountConfig {
    const pos = options?.position ?? [0, 0, 0];
    let localQ: [number, number, number, number];
    if (options?.quaternion) {
      localQ = options.quaternion;
    } else {
      const rot = options?.rotation ?? [0, 0, 0];
      const euler = new THREE.Euler(
        THREE.MathUtils.degToRad(rot[0]),
        THREE.MathUtils.degToRad(rot[1]),
        THREE.MathUtils.degToRad(rot[2]),
        "XYZ",
      );
      const q = new THREE.Quaternion().setFromEuler(euler);
      localQ = [q.x, q.y, q.z, q.w];
    }
    return {
      localPosition: pos,
      localQuaternion: localQ,
      modelRoot: root,
      mountNode,
      readonly,
    };
  }

  /** Normalise the optional tween argument into position/rotation booleans and an optional duration. */
  private _resolveTween(
    rawOptions?: { tween?: CameraTweenOptions | boolean } | boolean,
  ): { tweenPos: boolean; tweenRot: boolean; duration: number } {
    if (rawOptions === true) return { tweenPos: true, tweenRot: true, duration: 500 };
    if (rawOptions && typeof rawOptions === "object") {
      const t = rawOptions.tween;
      if (t === true) return { tweenPos: true, tweenRot: true, duration: 500 };
      if (t && typeof t === "object") {
        return {
          tweenPos: t.position ?? false,
          tweenRot: t.rotation ?? false,
          duration: t.duration ?? 500,
        };
      }
    }
    return { tweenPos: false, tweenRot: false, duration: 500 };
  }

  private _asStringOrNull(key: string, value: SettingValue): string | null {
    if (value === null || typeof value === "string") return value;
    throw new Error(`[set] '${key}' expects a string or null, got: ${value}`);
  }

  private toSceneObject(entry: SpawnEntry): SceneObject {
    return {
      id: entry.id,
      name: entry.name,
      type: entry.type,
      position: {
        x: entry.group.position.x,
        y: entry.group.position.y,
        z: entry.group.position.z,
      },
      rotation: {
        x: entry.group.rotation.x,
        y: entry.group.rotation.y,
        z: entry.group.rotation.z,
      },
      color: entry.color,
    };
  }

  private entityToSceneObject(entry: EntityEntry): SceneObject {
    return {
      id: entry.id,
      name: entry.name,
      type: entry.type,
      position: {
        x: entry.group.position.x,
        y: entry.group.position.y,
        z: entry.group.position.z,
      },
      rotation: {
        x: entry.group.rotation.x,
        y: entry.group.rotation.y,
        z: entry.group.rotation.z,
      },
      color: "",
    };
  }
}

/**
 * Flatten a (possibly nested) settings object into dotted-key/value pairs.
 * Nested plain objects compose their keys with '.'; everything else is a leaf.
 *
 * `{ 'fps.controller': { model: 'X', 'crouch.cooldown': 500 } }`
 *   → `[['fps.controller.model', 'X'], ['fps.controller.crouch.cooldown', 500]]`
 */
function flattenSettings(
  tree: SettingsTree,
  prefix = "",
): Array<[string, SettingValue]> {
  const out: Array<[string, SettingValue]> = [];
  for (const [k, v] of Object.entries(tree)) {
    const key = prefix ? `${prefix}.${k}` : k;
    // `model` is a leaf: its value is a per-node settings map, not flattened
    // (node paths contain "/" and nest their own { visibility } objects).
    if (key === "model") {
      out.push([key, v as SettingValue]);
      continue;
    }
    if (v !== null && typeof v === "object" && !Array.isArray(v)) {
      out.push(...flattenSettings(v, key));
    } else {
      out.push([key, v as SettingValue]);
    }
  }
  return out;
}

/** Easing function matching the prop-animation editor curves. */
function tweenEase(type: EasingType, t: number): number {
  switch (type) {
    case "easeIn":
      return t * t;
    case "easeOut":
      return 1 - (1 - t) * (1 - t);
    case "bezier":
      return t * t * (3 - 2 * t); // smoothstep
    default:
      return t; // linear
  }
}
