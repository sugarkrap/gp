import { Injectable, signal, inject, Injector } from "@angular/core";
import * as THREE from "three";
import { Subscription } from "rxjs";
import { MapLoaderService } from "../common/services/map-loader.service";
import type {
  GameScript,
  GameScriptAPI,
  PreloadAPI,
  LoadModelOptions,
} from "../../api/game-api.types";
import { UI } from "../../api/game-api.types";
import { FpsController } from "./controller/fps-controller";
import type { MountConfig } from "./controller/fps-controller";
import { GameBridgeService } from "../../api/game-bridge.service";
import { GameSceneService } from "./game-scene.service";
import { GameWorldService } from "./game-world.service";
import { GameEntitiesService } from "./game-entities.service";
import type { SpawnEntry, EntityEntry } from "./game-entities.service";

export type { SpawnEntry, EntityEntry };

@Injectable({ providedIn: "root" })
export class ThreeService {
  private readonly sceneSvc = inject(GameSceneService);
  private readonly worldSvc = inject(GameWorldService);
  private readonly entitiesSvc = inject(GameEntitiesService);
  private readonly mapLoader = inject(MapLoaderService);
  private readonly injector = inject(Injector);
  private readonly bridge = inject(GameBridgeService);

  readonly fps = signal<number | null>(null);
  readonly loadingProgress = signal<number | null>(null);
  /** True while the player is sitting in a camera mount. */
  readonly isMounted = signal(false);

  private fpsController: FpsController | null = null;
  private readonly scripts: GameScript[] = Object.values(
    import.meta.glob<{ default: new () => GameScript }>(
      "../../gamescripts/*.ts",
      { eager: true },
    ),
  )
    .filter((m) => typeof m.default === "function")
    .map((m) => new m.default());
  private scriptAPI: GameScriptAPI | null = null;
  private scriptFrameToggle = false;
  private prevFrameTime = performance.now();
  private lastTime = performance.now();
  private frames = 0;
  private rafId = 0;
  private _prevCrouching = false;
  private _inputSub: Subscription | null = null;
  /**
   * Optional model whose Y rotation tracks the player heading each frame.
   * Set via `game.set('fps.controller.model', name)`.
   */
  private _followModel: THREE.Group | null = null;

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

  private _debugRaycast = false;
  private _debugArrow: THREE.ArrowHelper | null = null;
  private readonly _debugBox = new THREE.Box3();
  private _debugBoxHelper: THREE.Box3Helper | null = null;

  private readonly _onDocKeyDown = (e: KeyboardEvent): void => {
    if (e.code === "KeyH" && this.fpsController && !this.fpsController.frozen) {
      this._debugRaycast = !this._debugRaycast;
      console.log(`[Debug] Raycast debug ${this._debugRaycast ? "ON" : "OFF"}`);
      if (this._debugRaycast) {
        this._ensureDebugObjects();
      } else {
        this._hideDebugObjects();
      }
      return;
    }
    if (!this.scriptAPI || this.fpsController?.frozen) return;
    for (const s of this.scripts)
      this._runScript(s, () => s.onKeyPressed?.(e.code, this.scriptAPI!));
  };

  async init(canvas: HTMLCanvasElement): Promise<void> {
    this.disposeAll();

    await this.sceneSvc.init(canvas);

    this.fpsController = new FpsController(this.sceneSvc.camera, canvas);
    this.fpsController.onEvent = (event) => {
      if (!this.scriptAPI) return;
      for (const s of this.scripts)
        this._runScript(s, () => s.onControllerEvent?.(event, this.scriptAPI!));
    };

    this.loadingProgress.set(0);
    try {
      const map = await this.mapLoader.load("/maps/test.zip", (pct) =>
        this.loadingProgress.set(pct),
      );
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
      await this.entitiesSvc.spawnObjects(map.objects);
      this.entitiesSvc.spawnEntities(map.spawners);
    } catch (err) {
      console.warn(
        "[ThreeService] Could not load default map, using fallback ground.",
        err,
      );
      this.worldSvc.buildFallbackGround();
    } finally {
      this.loadingProgress.set(null);
    }

    document.addEventListener("keydown", this._onDocKeyDown);
    this._inputSub = this.bridge.gameInput$.subscribe((evt) => {
      if (!this.scriptAPI) return;
      for (const s of this.scripts)
        this._runScript(s, () => s.onInputEvent?.(evt.action, this.scriptAPI!));
    });
    this.animate();

    void import("../../api/game-api.service").then(
      async ({ GameApiService }) => {
        const api = this.injector.get(GameApiService);

        // ── Phase 1: dry-run preload() on every script to collect the manifest ──
        const manifest: Array<{ name: string; options?: LoadModelOptions }> =
          [];
        const animManifest: Array<{ modelName: string; clipName: string }> = [];
        const seen = new Set<string>();
        const seenAnim = new Set<string>();
        const preloadAPI: PreloadAPI = {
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
        };
        for (const s of this.scripts) s.preload?.(preloadAPI);

        // ── Phase 2: load all declared models in parallel, tracking progress ────
        if (manifest.length > 0) {
          let done = 0;
          this.loadingProgress.set(0);
          await Promise.all(
            manifest.map(async (entry) => {
              try {
                await this.entitiesSvc.spawnByName(entry.name, entry.options);
              } catch (err) {
                console.error(`[Preload] Failed to load '${entry.name}':`, err);
              }
              this.loadingProgress.set(
                Math.round((++done / manifest.length) * 100),
              );
            }),
          );
          this.loadingProgress.set(null);
        }

        // ── Phase 2.5: load declared animation clips (prop-first, registry fallback) ─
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

        // ── Phase 3: API ready → call onLoad on all scripts ─────────────────────
        this.scriptAPI = api as GameScriptAPI;
        api.exposeOnWindow();
        for (const s of this.scripts) this._runScript(s, () => s.onLoad?.(api));
      },
    );
  }

  getCameraRef(): THREE.PerspectiveCamera {
    return this.sceneSvc.camera;
  }

  getSpawnEntries(): readonly SpawnEntry[] {
    return this.entitiesSvc.spawnEntries;
  }

  getEntityEntries(): readonly EntityEntry[] {
    return this.entitiesSvc.entityEntries;
  }

  /** The spawnId of the current follow model, or null when none is set. */
  get followModelId(): string | null {
    return (
      (this._followModel?.userData["spawnId"] as string | undefined) ?? null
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
    if (this.fpsController) this.fpsController.crouchCooldown = Math.max(0, ms);
  }

  /** Walk speed (FpsOptions.speed). */
  setControllerSpeed(speed: number): void {
    if (this.fpsController) this.fpsController.speed = Math.max(0, speed);
  }

  /** Crouch speed as a fraction of walk speed (FpsOptions.crouchSpeedFactor). */
  setCrouchSpeedFactor(factor: number): void {
    if (this.fpsController) this.fpsController.crouchSpeedFactor = Math.max(0, factor);
  }

  /**
   * Mount the player camera into the named prop-camera on the named model.
   * Returns true on success, false when the mount path is not found.
   */
  mountCamera(modelName: string, cameraName: string, tweenPos = false, tweenRot = false): boolean {
    const mp = this.entitiesSvc.findMountByPath(modelName, cameraName);
    if (!mp || !this.fpsController) return false;

    const config: MountConfig = {
      localPosition: mp.cam.position,
      localQuaternion: mp.cam.quaternion ?? [0, 0, 0, 1],
      modelRoot: mp.modelRoot,
    };

    // When already mounted, preserve the player's current look direction —
    // only the delta between the two mounts' canonical forwards is applied.
    const preserveLook = this.fpsController.isMounted;

    if (tweenPos || tweenRot) {
      const fromPos = this.fpsController.position.clone();
      const fromYaw = this.fpsController.heading;
      const fromPitch = (this.fpsController as unknown as { pitch: number }).pitch;
      this.fpsController.mountOn(config, true); // always preserve look during tween
      this.isMounted.set(true);
      const toYaw = this.fpsController.heading; // = fromYaw + delta (may be 0)
      const toPitch = (this.fpsController as unknown as { pitch: number }).pitch;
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
        modelStartPos: config.modelRoot.getWorldPosition(new THREE.Vector3()),
      };
      // Only restore yaw/pitch if we're tweening rotation; otherwise leave
      // the controller at its new values so mouse-look works immediately.
      if (tweenRot) {
        (this.fpsController as unknown as { yaw: number }).yaw = fromYaw;
        (this.fpsController as unknown as { pitch: number }).pitch = fromPitch;
      }
    } else {
      this.fpsController.mountOn(config, preserveLook);
      this.isMounted.set(true);
    }
    return true;
  }

  /** Load a model from the asset registry by name into the live scene. */
  async loadModel(name: string, options?: LoadModelOptions): Promise<void> {
    await this.entitiesSvc.spawnByName(name, options);
  }

  /** Play a named animation clip on a spawned model. */
  playAnimation(
    modelName: string,
    clipName: string,
    options?:
      | boolean
      | { duration?: number; easing?: string; blend?: boolean; immediate?: boolean },
  ): void {
    this.entitiesSvc.playAnimation(modelName, clipName, options as never);
  }

  /** Dismount the player camera and return to free-roaming FPS. */
  dismountCamera(): void {
    this.fpsController?.mountOff();
    this.isMounted.set(false);
  }

  /**
   * Teleport the player to a standalone scene camera (placed via Spawn→Camera).
   * Sets the player's position and look direction to the camera's world transform.
   * Returns `false` if the camera is not found.
   */
  teleportToSceneCamera(name: string, tweenPos = false, tweenRot = false): boolean {
    const sc = this.entitiesSvc.findSceneCamera(name);
    if (!sc || !this.fpsController) return false;
    if (tweenPos || tweenRot) {
      const fromPos = this.fpsController.position.clone();
      const fromYaw = this.fpsController.heading;
      const fromPitch = (this.fpsController as unknown as { pitch: number }).pitch;
      this.fpsController.mountOff();
      this.isMounted.set(false);
      const euler = new THREE.Euler().setFromQuaternion(sc.quaternion, "YXZ");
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
        (this.fpsController as unknown as { pitch: number }).pitch = fromPitch;
      }
    } else {
      // Dismount if currently mounted
      this.fpsController.mountOff();
      this.isMounted.set(false);
      // Extract yaw and pitch from the scene camera quaternion
      const euler = new THREE.Euler().setFromQuaternion(sc.quaternion, "YXZ");
      this.fpsController.teleportTo(sc.position, euler.y, euler.x);
    }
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
   * Toggle visibility of named meshes/bones.
   *
   * Keys can be either:
   * - Plain node names (e.g. `'J_Bip_C_Head'`) — applied to every model.
   * - Scoped paths (`'ModelName/NodeName'`) — applied only to that model.
   *
   * Scoped keys take precedence over plain keys.
   */
  /**
   * Set a model node's camera visibility and shadow casting independently.
   *
   * - `visible`            → normal rendering.
   * - `!visible && shadow` → invisible to the camera but still casts a shadow
   *   (material `colorWrite`/`depthWrite` off; mesh stays in the shadow pass).
   * - `!visible && !shadow` → fully hidden.
   *
   * For a renderable mesh (or a node with child meshes) all three states work.
   * For a *bone* whose geometry is skinned to it (no child mesh), the node is
   * collapsed via scale to hide it — which also drops its shadow, so `shadow`
   * can't be preserved there (target the head *mesh* instead).
   */
  setModelNodeVisibility(
    modelName: string,
    nodeName: string,
    visible: boolean,
    shadow: boolean,
  ): void {
    const group = this.entitiesSvc.findGroupByName(modelName);
    if (!group) {
      console.warn(`[set] model '${modelName}' not found in the scene.`);
      return;
    }
    const node = group.getObjectByName(nodeName);
    if (!node) {
      console.warn(`[set] node '${nodeName}' not found on '${modelName}'.`);
      return;
    }

    const meshes: THREE.Mesh[] = [];
    node.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
    });

    if (meshes.length > 0) {
      for (const mesh of meshes) this._applyMeshVisibility(mesh, visible, shadow);
    } else if ((node as THREE.Bone).isBone) {
      // Skinned to the bone — find the mesh(es) predominantly weighted to this
      // bone's subtree (e.g. a separate "Face" mesh) and toggle them directly,
      // which keeps the colorWrite shadow-only path working. If the geometry is
      // one shared body+head mesh, no head mesh is isolatable → collapse the
      // bone to hide (and the shadow can't be kept there).
      const headMeshes = this._meshesForBone(group, nodeName, node as THREE.Bone);
      if (headMeshes.length > 0) {
        node.scale.setScalar(1); // undo any legacy collapse
        for (const mesh of headMeshes) {
          this._applyMeshVisibility(mesh, visible, shadow);
        }
      } else {
        node.scale.setScalar(visible ? 1 : 0);
        if (!visible && shadow) {
          console.warn(
            `[set] '${modelName}/${nodeName}' is a skinned bone with no ` +
              `isolatable mesh; hiding it also removes its shadow.`,
          );
        }
      }
    } else {
      node.visible = visible;
    }
  }

  /** Cache of bone → skinned meshes it dominates (keyed by group uuid + node). */
  private readonly _headMeshCache = new Map<string, THREE.SkinnedMesh[]>();

  /**
   * Skinned meshes whose vertex weights are MAJORITY-bound to `bone` or its
   * descendant bones — i.e. meshes that "belong" to that bone (a head/face/hair
   * mesh for the head bone). Used so hiding a bone can target a discrete mesh
   * (preserving shadows) rather than collapsing the bone.
   */
  private _meshesForBone(
    group: THREE.Object3D,
    nodeName: string,
    bone: THREE.Bone,
  ): THREE.SkinnedMesh[] {
    const cacheKey = `${group.uuid}/${nodeName}`;
    const cached = this._headMeshCache.get(cacheKey);
    if (cached) return cached;

    const subtree = new Set<THREE.Object3D>();
    bone.traverse((o) => {
      if ((o as THREE.Bone).isBone) subtree.add(o);
    });

    const result: THREE.SkinnedMesh[] = [];
    group.traverse((o) => {
      const sm = o as THREE.SkinnedMesh;
      if (!sm.isSkinnedMesh || !sm.skeleton) return;
      const si = sm.geometry.getAttribute("skinIndex");
      const sw = sm.geometry.getAttribute("skinWeight");
      if (!si || !sw) return;
      const bones = sm.skeleton.bones;
      let total = 0;
      let inSubtree = 0;
      for (let v = 0; v < si.count; v++) {
        for (let k = 0; k < 4; k++) {
          const w = sw.getComponent(v, k);
          if (w <= 0.0001) continue;
          total += w;
          if (subtree.has(bones[si.getComponent(v, k)])) inSubtree += w;
        }
      }
      if (total > 0 && inSubtree / total > 0.5) result.push(sm);
    });

    this._headMeshCache.set(cacheKey, result);
    if (result.length) {
      console.info(
        `[set] '${nodeName}' → mesh(es): ${result
          .map((m) => m.name || "(unnamed)")
          .join(", ")}`,
      );
    }
    return result;
  }

  private _applyMeshVisibility(
    mesh: THREE.Mesh,
    visible: boolean,
    shadow: boolean,
  ): void {
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    if (visible) {
      mesh.visible = true;
      mesh.castShadow = true;
      for (const m of mats) {
        m.colorWrite = true;
        m.depthWrite = true;
      }
    } else if (shadow) {
      // Invisible to the camera (no color, no depth occlusion) but still drawn
      // into the shadow map (which uses a depth material, ignoring these flags).
      mesh.visible = true;
      mesh.castShadow = true;
      for (const m of mats) {
        m.colorWrite = false;
        m.depthWrite = false;
      }
    } else {
      mesh.visible = false;
    }
  }

  debugCollision(): void {
    const ctrl = this.fpsController;
    const bounds = this.entitiesSvc.staticBounds;
    const fmt = (v: number) => +v.toFixed(2);
    const playerPos = ctrl?.position ?? new THREE.Vector3();
    const feetY = playerPos.y - (ctrl?.eyeHeight ?? 1.6);
    const headY = playerPos.y + 0.2;
    const r = 0.3;
    console.group("[DebugCollision]");
    console.log("Player pos:", playerPos.toArray().map(fmt));
    console.log("Frozen:", ctrl?.frozen, " | Mounted:", ctrl?.isMounted);
    console.log("Static bounds count:", bounds.length);
    bounds.forEach((b, i) => {
      if (b.kind === "obb") {
        const localPos = new THREE.Vector3();
        b.worldToLocal(playerPos, localPos);
        const hx = b.halfExtents.x + r,
          hz = b.halfExtents.z + r,
          hy = b.halfExtents.y;
        const inside =
          Math.abs(localPos.x) < hx &&
          Math.abs(localPos.z) < hz &&
          feetY < b.center.y + hy &&
          headY > b.center.y - hy;
        if (inside)
          console.warn(
            `  [${i}] OBB OVERLAPS PLAYER center:`,
            b.center.toArray().map(fmt),
            "half:",
            b.halfExtents.toArray().map(fmt),
          );
        else
          console.log(
            `  [${i}] OBB ok  center:`,
            b.center.toArray().map(fmt),
            "half:",
            b.halfExtents.toArray().map(fmt),
          );
      } else {
        console.log(`  [${i}] capsule  p0:`, b.p0.toArray().map(fmt));
      }
    });
    console.groupEnd();
  }

  private animate(): void {
    this.rafId = requestAnimationFrame(this.animate.bind(this));

    const now = performance.now();
    const delta = Math.min((now - this.prevFrameTime) / 1000, 0.1);
    this.prevFrameTime = now;

    this.fpsController?.update(
      delta,
      (x, z) => this.worldSvc.getFloorHeight(x, z),
      this.entitiesSvc.staticBounds,
    );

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

    this.entitiesSvc.updateAnimations(delta);
    this.entitiesSvc.separate(0.7);

    const crouching = this.fpsController?.isCrouching ?? false;
    if (crouching !== this._prevCrouching) {
      this._prevCrouching = crouching;
      this.bridge.emit(UI.CROUCH, crouching);
    }

    this.scriptFrameToggle = !this.scriptFrameToggle;
    if (this.scriptFrameToggle && this.scriptAPI) {
      for (const s of this.scripts)
        this._runScript(s, () => s.update(this.scriptAPI!));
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
        const lerpedPos = new THREE.Vector3().lerpVectors(fromPos, targetPos, e);
        this.sceneSvc.camera.position.copy(lerpedPos);
        this.fpsController.position.copy(lerpedPos);
      }

      if (tw.tweenRotation) {
        // Lock yaw/pitch to the lerped values, overriding mouse look.
        const lerpedYaw = tw.fromYaw + (tw.toYaw - tw.fromYaw) * e;
        const lerpedPitch = tw.fromPitch + (tw.toPitch - tw.fromPitch) * e;
        (this.fpsController as unknown as { yaw: number }).yaw = lerpedYaw;
        (this.fpsController as unknown as { pitch: number }).pitch = lerpedPitch;
        this.sceneSvc.camera.rotation.set(lerpedPitch, lerpedYaw, 0, "YXZ");
      }

      if (t >= 1) this._cameraTween = null;
    }

    if (this._debugRaycast) {
      this._updateDebugRaycast();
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

  private _ensureDebugObjects(): void {
    if (!this._debugArrow) {
      this._debugArrow = new THREE.ArrowHelper(
        new THREE.Vector3(0, 0, -1),
        new THREE.Vector3(),
        2,
        0x00ff00,
        0.3,
        0.15,
      );
      this._debugArrow.frustumCulled = false;
      this.sceneSvc.scene.add(this._debugArrow);
    }
    if (!this._debugBoxHelper) {
      this._debugBoxHelper = new THREE.Box3Helper(this._debugBox, 0xffff00);
      this._debugBoxHelper.frustumCulled = false;
      (this._debugBoxHelper.material as THREE.LineBasicMaterial).depthTest = false;
      this._debugBoxHelper.renderOrder = 999;
      this.sceneSvc.scene.add(this._debugBoxHelper);
    }
    this._debugArrow.visible = true;
    this._debugBoxHelper.visible = false;
  }

  private _hideDebugObjects(): void {
    if (this._debugArrow) this._debugArrow.visible = false;
    if (this._debugBoxHelper) this._debugBoxHelper.visible = false;
  }

  private _updateDebugRaycast(): void {
    const camera = this.sceneSvc.camera;
    const distance = 2;
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);

    // Update arrow
    if (this._debugArrow) {
      this._debugArrow.position.copy(camera.position);
      this._debugArrow.setDirection(dir);
    }

    // Replicate getFacingObject logic to find the matched entry
    const entries = this.entitiesSvc.spawnEntries;
    const entityEntries = this.entitiesSvc.entityEntries;
    const followId = this.followModelId;
    const ray = new THREE.Ray(camera.position, dir);

    const _localOrigin = new THREE.Vector3();
    const _localDir = new THREE.Vector3();
    const _localRay = new THREE.Ray();
    const _localHit = new THREE.Vector3();
    const _worldHit = new THREE.Vector3();
    const _center = new THREE.Vector3();

    let bestDist = distance;
    let bestEntry: SpawnEntry | EntityEntry | null = null;

    const getInv = (entry: SpawnEntry | EntityEntry): THREE.Matrix4 | null => {
      const m = entry.group.matrixWorld;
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
      return entry._invMatrixWorld;
    };

    for (const entry of entries) {
      const bbox = entry.localBbox;
      if (!bbox || bbox.isEmpty() || (followId && entry.id === followId))
        continue;

      bbox.getCenter(_center);
      _center.applyMatrix4(entry.group.matrixWorld);
      const radius = bbox.getSize(_worldHit).length() * 0.5;
      if (
        _center.distanceToSquared(camera.position) >
        (bestDist + radius) ** 2
      )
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
        }
      }
    }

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
        }
      }
    }

    if (bestEntry && this._debugBoxHelper) {
      const bbox = bestEntry.localBbox!;
      this._debugBox.copy(bbox).applyMatrix4(bestEntry.group.matrixWorld);
      this._debugBoxHelper.updateMatrixWorld();
      this._debugBoxHelper.visible = true;
    } else if (this._debugBoxHelper) {
      this._debugBoxHelper.visible = false;
    }
  }

  private disposeAll(): void {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    document.removeEventListener("keydown", this._onDocKeyDown);
    this._inputSub?.unsubscribe();
    this._inputSub = null;
    this.fpsController?.dispose();
    this.fpsController = null;
    this.worldSvc.disposeTerrain();
    this.entitiesSvc.dispose();
    this.scriptAPI = null;
    this.sceneSvc.dispose();
  }
}
