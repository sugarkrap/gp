import { Injectable, inject } from "@angular/core";
import * as THREE from "three";
import { ThreeService } from "../app/three/three.service";
import type { SpawnEntry, EntityEntry } from "../app/three/three.service";
import { GameBridgeService } from "./game-bridge.service";
import type {
  SceneObject,
  UI,
  PlayerAPI,
  PlayerProps,
  CameraTweenOptions,
  LoadModelOptions,
  TweenOptions,
  EasingType,
} from "./game-api.types";

/**
 * Public game API — available to Angular components, game scripts,
 * and exposed on window for dev-console debugging.
 */
@Injectable({ providedIn: "root" })
export class GameApiService {
  private readonly three = inject(ThreeService);
  private readonly bridge = inject(GameBridgeService);

  /** Player avatar / camera control API. */
  readonly player: PlayerAPI = {
    set: (
      keyOrProps: keyof PlayerProps | Partial<PlayerProps>,
      value?: string | null,
      rawOptions?: { tween?: CameraTweenOptions | boolean } | boolean,
    ): void => {
      if (typeof keyOrProps === "string") {
        // Normalise the third argument into tweenPos / tweenRot booleans.
        let tweenPos = false;
        let tweenRot = false;
        if (rawOptions === true) {
          tweenPos = tweenRot = true;
        } else if (rawOptions && typeof rawOptions === "object") {
          const t = rawOptions.tween;
          if (t === true) {
            tweenPos = tweenRot = true;
          } else if (t && typeof t === "object") {
            tweenPos = t.position ?? false;
            tweenRot = t.rotation ?? false;
          }
        }
        this._applyPlayerProp(keyOrProps, value ?? null, tweenPos, tweenRot);
      } else {
        for (const [k, v] of Object.entries(keyOrProps) as [
          keyof PlayerProps,
          string | null,
        ][]) {
          this._applyPlayerProp(k, v ?? null, false, false);
        }
      }
    },
  } as PlayerAPI;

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
    const tmpPt = new THREE.Vector3();

    let bestDist = distance;
    let bestEntry: SpawnEntry | EntityEntry | null = null;
    let bestIsEntity = false;

    // Test spawn entries against their cached AABBs — O(n) box tests, no triangle math.
    for (const entry of entries) {
      const bbox = entry.group.userData["bbox"] as THREE.Box3 | undefined;
      if (
        !(followId && entry.id === followId) &&
        bbox &&
        !bbox.isEmpty() &&
        ray.intersectBox(bbox, tmpPt)
      ) {
        const d = camera.position.distanceTo(tmpPt);
        if (d >= 0.1 && d < bestDist) {
          bestDist = d;
          bestEntry = entry;
          bestIsEntity = false;
        }
      }
    }
    // Entities move every frame — compute their AABB on the fly (simple procedural geometry).
    for (const entry of entityEntries) {
      const bbox = new THREE.Box3().setFromObject(entry.group);
      if (ray.intersectBox(bbox, tmpPt)) {
        const d = camera.position.distanceTo(tmpPt);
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

  disableCrouchCamera(): void {
    this.three.disableCrouchCamera();
  }

  enableCrouchCamera(): void {
    this.three.enableCrouchCamera();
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
    transition?: boolean | TweenOptions,
  ): void {
    this.three.playAnimation(modelName, clipName, transition);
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

  /** Expose the full API on window.gameAPI for dev-console debugging. */
  exposeOnWindow(): void {
    (window as unknown as Record<string, unknown>)["gameAPI"] = {
      getObjectByID: (id: string) => this.getObjectByID(id),
      getObjectByName: (name: string) => this.getObjectByName(name),
      getFacingObject: (distance?: number) => this.getFacingObject(distance),
      output: (event: UI, payload: unknown) => this.output(event, payload),
      player: this.player,
      wait: (ms: number) => this.wait(ms),
      loadModel: (name: string, options?: LoadModelOptions) =>
        this.loadModel(name, options),
      animate: (
        modelName: string,
        clipName: string,
        transition?: boolean | TweenOptions,
      ) => this.animate(modelName, clipName, transition),
      tween: (
        from: number,
        to: number,
        options: TweenOptions,
        onUpdate: (v: number) => void,
      ) => this.tween(from, to, options, onUpdate),
      debugCollision: () => this.three.debugCollision(),
    };
  }

  // ── helpers ──────────────────────────────────────────────────────────────

  /** Apply a single `PlayerProps` key/value pair. Throws on any bad key or reference. */
  private _applyPlayerProp(
    key: string,
    value: string | null,
    tweenPos = false,
    tweenRot = false,
  ): void {
    if (key !== "fps.controller.model" && key !== "camera") {
      throw new Error(
        `[player.set] Unknown property '${key}'. Valid properties: 'fps.controller.model', 'camera'.`,
      );
    }
    if (key === "fps.controller.model") {
      this.three.setFollowModel(value);
    } else if (key === "camera") {
      if (!value) {
        this.three.dismountCamera();
        return;
      }
      const slash = value.indexOf("/");
      if (slash < 0) {
        // No slash → standalone scene camera (placed via Spawn→Camera tool)
        if (!this.three.teleportToSceneCamera(value, tweenPos, tweenRot)) {
          throw new Error(
            `[player.set] Scene camera '${value}' not found. Place a Camera object with this name in the editor (Spawn → Camera).`,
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
          throw new Error(
            `[player.set] Model '${modelName}' not found in the scene.`,
          );
        }
        throw new Error(
          `[player.set] Camera mount '${camName}' not found on model '${modelName}'. Use the Prop Camera tool to add mounts.`,
        );
      }
    }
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
