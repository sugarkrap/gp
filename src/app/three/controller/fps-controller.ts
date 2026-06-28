import * as THREE from 'three';
import type { WorldShape, WorldOBB, WorldRamp } from '../static-bounds';
import {
   CONTROLLER_EVENT_TYPE,
   PLAYER_ACTION,
   type ControllerEvent,
   type ControllerMouseState,
} from './controller-event';

export type {
   ControllerEvent,
   CONTROLLER_EVENT_TYPE,
   PLAYER_ACTION,
} from './controller-event';

/**
 * Describes a camera mount authored in the prop-camera tool.
 * Pass this to `FpsController.mountOn()` to enter the mount.
 */
export interface MountConfig {
   /** Mount's local position in model space [x, y, z]. */
   localPosition: [number, number, number];
   /**
    * Mount's local orientation quaternion [x, y, z, w].
    * The mount "looks" along its local −Z; the extracted Y component (yaw)
    * is used to keep the model's front aligned with the camera direction.
    */
   localQuaternion: [number, number, number, number];
   /**
    * The model's root Object3D. Its `.rotation.y` is driven by the player's
    * yaw so the model always faces the same direction the camera is looking.
    */
   modelRoot: THREE.Object3D;
   /**
    * Optional node that provides the camera mount position. When set, the camera
    * is positioned using this node's world matrix instead of modelRoot. Used for
    * bone attachments where modelRoot is the actual model root (for rotation/movement)
    * but the camera follows a specific bone.
    */
   mountNode?: THREE.Object3D;
   /**
    * When true the mount node (e.g. a bone) is driven by animation, not by the
    * player controller. The controller still drives modelRoot rotation/position
    * and applies gravity. Use for bone cameras where the bone transform is
    * animated but the player should still control the model.
    */
   readonly?: boolean;
}

export interface FpsOptions {
   /** Walk speed in m/s. Default: 5 */
   speed?: number;
   /** Jump impulse in m/s. Default: 6 */
   jumpVelocity?: number;
   /** Gravity in m/s². Default: 15 */
   gravity?: number;
   /** Ground acceleration (snappy↑ / floaty↓). Default: 15 */
   groundAcceleration?: number;
   /** Air acceleration. Default: 2 */
   airAcceleration?: number;
   /** Mouse sensitivity (matches srcoder scale). Default: 3 */
   mouseSensitivity?: number;
   /** Camera eye height above floor. Default: 1.6 */
   eyeHeight?: number;
   /** Camera eye height while crouching. Default: 0.9 */
   crouchEyeHeight?: number;
   /** Speed multiplier while crouching. Default: 0.5 */
   crouchSpeedFactor?: number;
   /** 'hold' = crouch while KeyC held; 'toggle' = KeyC toggles. Default: 'hold' */
   crouchMode?: 'hold' | 'toggle';
   /** Minimum milliseconds between crouch-state changes, to debounce spam.
    *  Default: 0 (no cooldown). */
   crouchCooldown?: number;
}

/**
 * First-person controller ported from the srcoder_fps_controller Godot addon.
 * Attach to a PerspectiveCamera; call update() each frame.
 * Click the canvas to request pointer lock; Escape unlocks.
 */
export class FpsController {
   /** Eye-level world position (same as camera position). */
   readonly position = new THREE.Vector3(0, 2, 0);

   speed: number;
   jumpVelocity: number;
   gravity: number;
   groundAcceleration: number;
   airAcceleration: number;
   mouseSensitivity: number;
   eyeHeight: number;
   crouchEyeHeight: number;
   crouchSpeedFactor: number;
   crouchMode: 'hold' | 'toggle';
   /** Minimum ms between crouch-state changes (0 = no cooldown). */
   crouchCooldown: number;
   /** Player mass for physics prop collisions. Higher = can push heavier props. */
   weight: number;

   private velocity = new THREE.Vector3();
   /**
    * Feet Y of the obstacle top the player is currently standing on, or
    * −Infinity when not on any obstacle.  Updated every frame after the
    * horizontal resolver runs; persisted to the next frame so `onFloor` and
    * jump detection work correctly when standing on a box or ramp.
    */
   private _obstacleFloorY = -Infinity;
   /** Timestamp (performance.now) of the last accepted crouch-state change. */
   private _lastCrouchChange = 0;
   private yaw = 0; // horizontal — applied to full camera
   private pitch = 0; // vertical   — clamped ±1.35 rad (~77°)
   private onFloor = false;
   private _isCrouching = false;
   private _currentEyeHeight: number;

   /** Active mount, or null when free-roaming. */
   private _mount: MountConfig | null = null;
   /** Yaw of the mount in model-local space (extracted from mount quaternion). */
   private _mountLocalYaw = 0;

   frozen = false;
   /** When false, the automatic eye-height camera offset during crouch is suppressed.
    *  Use this when a gamescript wants to control the camera position manually. */
   crouchCameraEnabled = true;
   followYaw = true;
   /** When true, applies `rotation.x = pitch` to modelRoot after yaw, before the camera bone is sampled. */
   followPitch = false;

   /** Callback invoked for every controller event. Set by ThreeService. */
   onEvent: ((event: ControllerEvent) => void) | null = null;

   private _currentAction: PLAYER_ACTION = PLAYER_ACTION.IDLE;
   private _currentIsCrouching = false;
   private readonly _mouseButtons = new Set<number>();

   get isCrouching(): boolean {
      return this._isCrouching;
   }

   get isMounted(): boolean {
      return this._mount !== null;
   }

   get activeMount(): MountConfig | null {
      return this._mount;
   }

   /** Current horizontal look angle in radians. Equal to `camera.rotation.y` (YXZ order). */
   get heading(): number {
      return this.yaw;
   }

   /** Current vertical look angle in radians. Positive = looking down. Clamped to ±1.35 rad. */
   get inclination(): number {
      return this.pitch;
   }

   private readonly keys = new Set<string>();
   private readonly mouseDelta = new THREE.Vector2();
   private _locked = false;

   private readonly _onKeyDown: (e: KeyboardEvent) => void;
   private readonly _onKeyUp: (e: KeyboardEvent) => void;
   private readonly _onMouseMove: (e: MouseEvent) => void;
   private readonly _onLockChange: () => void;
   private readonly _onClick: () => void;
   private readonly _onMouseDown: (e: MouseEvent) => void;
   private readonly _onMouseUp: (e: MouseEvent) => void;
   private readonly _onWheel: (e: WheelEvent) => void;

   constructor(
      private readonly camera: THREE.PerspectiveCamera,
      private readonly domElement: HTMLElement,
      options: FpsOptions = {},
   ) {
      this.speed = options.speed ?? 5;
      this.jumpVelocity = options.jumpVelocity ?? 6;
      this.gravity = options.gravity ?? 15;
      this.groundAcceleration = options.groundAcceleration ?? 15;
      this.airAcceleration = options.airAcceleration ?? 2;
      this.mouseSensitivity = options.mouseSensitivity ?? 3;
      this.eyeHeight = options.eyeHeight ?? 1.6;
      this.crouchEyeHeight = options.crouchEyeHeight ?? 0.9;
      this.crouchSpeedFactor = options.crouchSpeedFactor ?? 0.5;
      this.crouchMode = options.crouchMode ?? 'toggle';
      this.crouchCooldown = options.crouchCooldown ?? 0;
      this.weight = 1;
      this._currentEyeHeight = this.eyeHeight;

      this._onKeyDown = (e) => {
         if (
            e.code === 'Tab' &&
            (this._locked || document.pointerLockElement === this.domElement)
         ) {
            e.preventDefault();
            e.stopPropagation();
         }
         this.keys.add(e.code);
         if (
            e.code === 'KeyC' &&
            !this.frozen &&
            this.crouchMode === 'toggle'
         ) {
            this._setCrouching(!this._isCrouching);
         }
         this._fireEvent({
            type: CONTROLLER_EVENT_TYPE.KEY_DOWN,
            key: e.code,
            action: this._currentAction,
            isCrouching: this._currentIsCrouching,
         });
      };
      this._onKeyUp = (e) => {
         if (
            e.code === 'Tab' &&
            (this._locked || document.pointerLockElement === this.domElement)
         ) {
            e.preventDefault();
            e.stopPropagation();
         }
         this.keys.delete(e.code);
         this._fireEvent({
            type: CONTROLLER_EVENT_TYPE.KEY_UP,
            key: e.code,
            action: this._currentAction,
            isCrouching: this._currentIsCrouching,
         });
      };
      this._onMouseMove = (e) => {
         if (this._locked) {
            this.mouseDelta.x += e.movementX;
            this.mouseDelta.y += e.movementY;
         }
      };
      this._onMouseDown = (e) => {
         this._mouseButtons.add(e.button);
         this._fireEvent({
            type: CONTROLLER_EVENT_TYPE.MOUSE_DOWN,
            mouse: this._mouseSnapshot(0, 0),
            action: this._currentAction,
            isCrouching: this._currentIsCrouching,
         });
      };
      this._onMouseUp = (e) => {
         this._mouseButtons.delete(e.button);
         this._fireEvent({
            type: CONTROLLER_EVENT_TYPE.MOUSE_UP,
            mouse: this._mouseSnapshot(0, 0),
            action: this._currentAction,
            isCrouching: this._currentIsCrouching,
         });
      };
      this._onWheel = (e) => {
         this._fireEvent({
            type: CONTROLLER_EVENT_TYPE.MOUSE_WHEEL_SCROLL,
            wheelDelta: { x: e.deltaX, y: e.deltaY, z: e.deltaZ },
            action: this._currentAction,
            isCrouching: this._currentIsCrouching,
         });
      };
      this._onLockChange = () => {
         this._locked = document.pointerLockElement === this.domElement;
      };
      this._onClick = () => {
         if (!this._locked && !this.frozen)
            this.domElement.requestPointerLock();
      };

      document.addEventListener('keydown', this._onKeyDown);
      document.addEventListener('keyup', this._onKeyUp);
      document.addEventListener('mousemove', this._onMouseMove);
      document.addEventListener('pointerlockchange', this._onLockChange);
      this.domElement.addEventListener('click', this._onClick);
      this.domElement.addEventListener('mousedown', this._onMouseDown);
      this.domElement.addEventListener('mouseup', this._onMouseUp);
      this.domElement.addEventListener('wheel', this._onWheel, {
         passive: true,
      });
   }

   get isLocked(): boolean {
      return this._locked;
   }

   /**
    * The ground-level body position: model root when mounted, eye position
    * when free-roaming. Use this for entity collision/push logic so it always
    * operates at the character's feet, not the camera.
    */
   get bodyPosition(): THREE.Vector3 {
      return this._mount ? this._mount.modelRoot.position : this.position;
   }

   /**
    * The body's Y rotation in radians: model root rotation when mounted,
    * camera yaw (heading) when free-roaming.
    */
   get bodyRotation(): number {
      return this._mount ? this._mount.modelRoot.rotation.y : this.yaw;
   }

   freeze(): void {
      this.frozen = true;
      if (document.pointerLockElement === this.domElement)
         document.exitPointerLock();
   }

   unfreeze(): void {
      this.frozen = false;
      this.domElement.requestPointerLock();
   }

   /**
    * Enter a camera mount on a model (e.g. a vehicle seat).
    *
    * @param config       Mount description from the prop-camera tool.
    * @param preserveLook When **true** (mount-to-mount switch) the current
    *   yaw/pitch are kept; only the *delta* between the old and new mount's
    *   canonical forward is added.  When **false** (initial mount from free
    *   FPS) the camera snaps to the mount's natural forward and pitch resets.
    */
   mountOn(config: MountConfig, preserveLook = false): void {
      // Extract the yaw component from the mount's local quaternion.
      // q = [x, y, z, w]; for a pure Y rotation: y = sin(θ/2), w = cos(θ/2).
      const [, qy, , qw] = config.localQuaternion;
      const newMountLocalYaw = 2 * Math.atan2(qy, qw);

      if (config.readonly) {
         // Bone camera: drive _mountLocalYaw from the quaternion so the model
         // stays aligned. On first mount snap yaw/pitch like a regular mount;
         // on camera switches keep the player's current look direction.
         if (!preserveLook) {
            this.yaw = config.modelRoot.rotation.y + newMountLocalYaw;
            this.pitch = 0;
         }
         this._mountLocalYaw = newMountLocalYaw;
      } else if (preserveLook) {
         // Compute the canonical forward of the previous and next mount and
         // rotate the player's current look by the difference.  If the two
         // cameras face the same way the delta is zero and yaw is untouched.
         const oldCanonical = this._mount
            ? this._mount.modelRoot.rotation.y + this._mountLocalYaw
            : this.yaw; // not mounted → old canonical equals current yaw (delta = newCanonical − yaw)
         const newCanonical = config.modelRoot.rotation.y + newMountLocalYaw;
         // Wrap to [−π, π] so we always take the shortest arc.
         let delta =
            ((newCanonical - oldCanonical + Math.PI) % (2 * Math.PI)) - Math.PI;
         if (delta < -Math.PI) delta += 2 * Math.PI;
         this.yaw += delta;
         // pitch is intentionally preserved
         this._mountLocalYaw = newMountLocalYaw;
      } else {
         // Initial mount from free FPS: snap camera to the mount's canonical forward.
         this.yaw = config.modelRoot.rotation.y + newMountLocalYaw;
         this.pitch = 0;
         this._mountLocalYaw = newMountLocalYaw;
      }

      this._mount = config;
      // Kill any lingering movement velocity.
      this.velocity.set(0, 0, 0);
   }

   /**
    * Compute the world-space position of a mount point, accounting for
    * a given target yaw (so the model is oriented correctly before sampling).
    * Used by ThreeService to calculate a lerp target position.
    */
   computeMountWorldPos(
      config: MountConfig,
      targetYaw: number,
      targetMountLocalYaw: number,
   ): THREE.Vector3 {
      const savedRotY = config.modelRoot.rotation.y;
      config.modelRoot.rotation.y = targetYaw - targetMountLocalYaw;
      config.modelRoot.updateWorldMatrix(true, false);
      const pos = new THREE.Vector3(
         config.localPosition[0],
         config.localPosition[1],
         config.localPosition[2],
      ).applyMatrix4(config.modelRoot.matrixWorld);
      // Restore model rotation (it will be driven properly each frame once active).
      config.modelRoot.rotation.y = savedRotY;
      config.modelRoot.updateWorldMatrix(true, false);
      return pos;
   }

   /** Leave the current mount and return to free-roaming FPS movement. */
   mountOff(): void {
      this._mount = null;
   }

   /**
    * Teleport the player to a world position and set initial look direction.
    * @param worldPos   Target world position for the camera.
    * @param yaw        Horizontal look angle in radians (rotation around Y).
    * @param pitch      Vertical look angle in radians (rotation around X, clamped).
    */
   teleportTo(worldPos: THREE.Vector3, yaw: number, pitch: number): void {
      this._mount = null; // dismount if mounted
      this.position.copy(worldPos);
      this.yaw = yaw;
      this.pitch = Math.max(
         -Math.PI / 2 + 0.01,
         Math.min(Math.PI / 2 - 0.01, pitch),
      );
      this.velocity.set(0, 0, 0);
   }

   /**
    * Call once per frame.
    * @param delta            Time since last frame in seconds.
    * @param getFloorHeight   Returns terrain Y at a given (x, z). Return 0 if unknown.
    * @param obstacles        World-space OBBs to collide against (static objects).
    */
   update(
      delta: number,
      getFloorHeight: (x: number, z: number) => number,
      obstacles: readonly WorldShape[] = [],
   ): void {
      // Delegate to mount path when sitting in a prop camera mount.
      if (this._mount) {
         this._updateMounted(delta, getFloorHeight, obstacles);
         return;
      }

      // ── Mouse look ──────────────────────────────────────────────────────────
      if (this._locked && !this.frozen) {
         const sens = this.mouseSensitivity / 1000;
         this.yaw -= this.mouseDelta.x * sens;
         this.pitch -= this.mouseDelta.y * sens;
         this.pitch = Math.max(-1.35, Math.min(1.35, this.pitch));
      }
      this.mouseDelta.set(0, 0);

      // ── Crouch ───────────────────────────────────────────────────────────────
      if (!this.frozen && this.crouchMode === 'hold') {
         this._setCrouching(this.keys.has('KeyC'));
      }
      const targetEyeHeight = this._isCrouching
         ? this.crouchEyeHeight
         : this.eyeHeight;
      this._currentEyeHeight +=
         (targetEyeHeight - this._currentEyeHeight) * Math.min(1, delta * 10);

      // ── Floor detection (terrain + previously-detected obstacle top) ─────────
      const terrainFloorY = getFloorHeight(this.position.x, this.position.z);
      // Use the obstacle floor from the end of the previous frame so that jump
      // detection works the frame after landing.
      const combinedFloorY =
         this._obstacleFloorY > terrainFloorY
            ? this._obstacleFloorY
            : terrainFloorY;
      const groundLevel = combinedFloorY + this._currentEyeHeight;
      this.onFloor = this.position.y <= groundLevel + 0.05;

      // ── Gravity & floor clamp ────────────────────────────────────────────────
      if (this.onFloor) {
         if (this.velocity.y < 0) this.velocity.y = 0;
         this.position.y = groundLevel;
      } else {
         this.velocity.y -= this.gravity * delta;
      }

      // ── Jump ─────────────────────────────────────────────────────────────────
      if (this.keys.has('Space') && this.onFloor && !this.frozen) {
         this.velocity.y = this.jumpVelocity;
         this.onFloor = false;
         this._obstacleFloorY = -Infinity; // leaving the surface
      }

      // ── Horizontal movement ──────────────────────────────────────────────────
      // Only move when pointer is locked (same as the Godot addon — no ghost movement)
      let inputX = 0,
         inputZ = 0;
      if (this._locked && !this.frozen) {
         if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) inputZ -= 1;
         if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) inputZ += 1;
         if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) inputX -= 1;
         if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) inputX += 1;
      }

      // Normalise diagonal
      const inputLen = Math.sqrt(inputX * inputX + inputZ * inputZ);
      if (inputLen > 1) {
         inputX /= inputLen;
         inputZ /= inputLen;
      }

      // Rotate input by player yaw using the R_y rotation matrix applied to XZ:
      //   dirX =  inputX·cos(yaw) + inputZ·sin(yaw)
      //   dirZ = -inputX·sin(yaw) + inputZ·cos(yaw)
      const sy = Math.sin(this.yaw);
      const cy = Math.cos(this.yaw);
      const dirX = inputX * cy + inputZ * sy;
      const dirZ = -inputX * sy + inputZ * cy;

      // Godot-style move_toward with ground/air acceleration
      const accel = this.onFloor
         ? this.groundAcceleration
         : this.airAcceleration;
      const effectiveSpeed =
         this.speed * (this._isCrouching ? this.crouchSpeedFactor : 1);
      const step = effectiveSpeed * accel * delta;
      this.velocity.x = moveTo(this.velocity.x, dirX * effectiveSpeed, step);
      this.velocity.z = moveTo(this.velocity.z, dirZ * effectiveSpeed, step);

      // ── Integrate position ────────────────────────────────────────────────────
      this.position.x += this.velocity.x * delta;
      this.position.y += this.velocity.y * delta;
      this.position.z += this.velocity.z * delta;

      // ── Object collision ──────────────────────────────────────────────────────
      if (obstacles.length > 0) {
         const feetY = this.position.y - this._currentEyeHeight;
         const headY = this.position.y + 0.2;
         this.resolveObstacles(this.position, feetY, headY, obstacles);
         // Post-resolve: snap player onto obstacle tops (box standing + ramp climbing).
         this._updateObstacleFloor(
            this.position,
            this._currentEyeHeight,
            obstacles,
         );
      } else {
         this._obstacleFloorY = -Infinity;
      }

      // ── Apply to camera (YXZ order: yaw first, then pitch) ──────────────────
      this.camera.position.copy(this.position);
      this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');

      // ── MOUSE_MOVE event (fired once per frame when mouse moved) ─────────────
      if (this.mouseDelta.x !== 0 || this.mouseDelta.y !== 0) {
         this._fireEvent({
            type: CONTROLLER_EVENT_TYPE.MOUSE_MOVE,
            mouse: this._mouseSnapshot(this.mouseDelta.x, this.mouseDelta.y),
            action: this._currentAction,
            isCrouching: this._currentIsCrouching,
         });
      }

      // ── ACTION_CHANGE ─────────────────────────────────────────────────────────
      this._checkActionChange();
   }

   /**
    * Per-frame update while the player is sitting in a camera mount.
    *
    * Mouse look accumulates yaw/pitch (same as free FPS). The model's Y
    * rotation is derived from the camera yaw minus the mount's local yaw
    * offset, so the model front always faces the camera forward direction.
    * WASD moves the modelRoot in world space so the camera follows the bone.
    * The camera is positioned at the mount's world-space location.
    */
   private _updateMounted(
      delta: number,
      getFloorHeight: (x: number, z: number) => number,
      obstacles: readonly WorldShape[],
   ): void {
      const m = this._mount!;

      // Mouse look (same logic as free FPS, pitch/yaw clamped as usual).
      if (this._locked && !this.frozen) {
         const sens = this.mouseSensitivity / 1000;
         this.yaw -= this.mouseDelta.x * sens;
         this.pitch -= this.mouseDelta.y * sens;
         this.pitch = Math.max(-1.35, Math.min(1.35, this.pitch));
      }
      this.mouseDelta.set(0, 0);

      // ── Crouch (mirrors free-FPS logic) ──────────────────────────────────────
      if (!this.frozen && this.crouchMode === 'hold') {
         this._setCrouching(this.keys.has('KeyC'));
      }
      const targetEyeHeight = this._isCrouching
         ? this.crouchEyeHeight
         : this.eyeHeight;
      this._currentEyeHeight +=
         (targetEyeHeight - this._currentEyeHeight) * Math.min(1, delta * 10);

      // Drive the model's Y rotation: front (−Z) aligns with camera forward.
      // yaw = modelRot.y + mountLocalYaw  →  modelRot.y = yaw − mountLocalYaw
      // For bone attachments, add the bone's animated local yaw so the model
      // compensates for the bone's current pose.
      let effectiveMountLocalYaw = this._mountLocalYaw;
      if (m.mountNode) {
         const bq = m.mountNode.quaternion;
         const boneYaw = 2 * Math.atan2(bq.y, bq.w);
         effectiveMountLocalYaw += boneYaw;
      }
      // The armature's internal yaw offset must come AFTER pitch, not before.
      // Ry(yaw) * Rx(pitch) * Ry(-offset) keeps arms stationary in camera-space
      // as pitch changes, whereas folding the offset into the yaw term first
      // (old approach) caused pitch to appear as a barrel roll from FP view.
      const { _tmpQY: qY, _tmpQX: qX, _tmpQOff: qOff, _axisY, _axisX } = FpsController;
      const modelYaw = this.followYaw ? this.yaw : 0;
      qY.setFromAxisAngle(_axisY, modelYaw);
      qX.setFromAxisAngle(_axisX, this.followPitch ? this.pitch : 0);
      qOff.setFromAxisAngle(_axisY, -effectiveMountLocalYaw);
      m.modelRoot.quaternion.multiplyQuaternions(qY, qX).multiply(qOff);

      // ── WASD movement: move the modelRoot so the camera follows the bone ──
      let inputX = 0,
         inputZ = 0;
      if (this._locked && !this.frozen) {
         if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) inputZ -= 1;
         if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) inputZ += 1;
         if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) inputX -= 1;
         if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) inputX += 1;
         const inputLen = Math.sqrt(inputX * inputX + inputZ * inputZ);
         if (inputLen > 1) {
            inputX /= inputLen;
            inputZ /= inputLen;
         }
      }
      const sy = Math.sin(this.yaw);
      const cy = Math.cos(this.yaw);
      const effectiveMountSpeed =
         this.speed * (this._isCrouching ? this.crouchSpeedFactor : 1);
      // Write back to velocity so _computeAction() can detect WALKING.
      this.velocity.x = (inputX * cy + inputZ * sy) * effectiveMountSpeed;
      this.velocity.z = (-inputX * sy + inputZ * cy) * effectiveMountSpeed;
      m.modelRoot.position.x += this.velocity.x * delta;
      m.modelRoot.position.z += this.velocity.z * delta;

      // ── Gravity, floor detection & jump ──────────────────────────────────────
      const terrainFloorY = getFloorHeight(
         m.modelRoot.position.x,
         m.modelRoot.position.z,
      );
      const combinedFloorYM =
         this._obstacleFloorY > terrainFloorY
            ? this._obstacleFloorY
            : terrainFloorY;
      this.onFloor = m.modelRoot.position.y <= combinedFloorYM + 0.05;
      if (this.onFloor) {
         if (this.velocity.y < 0) this.velocity.y = 0;
         m.modelRoot.position.y = combinedFloorYM;
      } else {
         this.velocity.y -= this.gravity * delta;
      }
      if (this.keys.has('Space') && this.onFloor && !this.frozen) {
         this.velocity.y = this.jumpVelocity;
         this.onFloor = false;
         this._obstacleFloorY = -Infinity;
      }
      m.modelRoot.position.y += this.velocity.y * delta;

      // ── Obstacle collision against the model's capsule (feet = modelRoot.y) ─
      if (obstacles.length > 0) {
         const feetY = m.modelRoot.position.y;
         const headY = m.modelRoot.position.y + this.eyeHeight;
         this.resolveObstacles(m.modelRoot.position, feetY, headY, obstacles);
         // Re-clamp to terrain floor after XZ push.
         const floorAfter = getFloorHeight(
            m.modelRoot.position.x,
            m.modelRoot.position.z,
         );
         if (m.modelRoot.position.y < floorAfter) {
            m.modelRoot.position.y = floorAfter;
            if (this.velocity.y < 0) this.velocity.y = 0;
         }
         // Post-resolve: snap onto obstacle tops (feet = modelRoot.y in mounted path).
         this._updateObstacleFloor(m.modelRoot.position, 0, obstacles);
      } else {
         this._obstacleFloorY = -Infinity;
      }

      // Recompute the mount node's world matrix so the camera position is
      // up-to-date after we changed rotation and position.
      const mountNode = m.mountNode ?? m.modelRoot;
      mountNode.updateWorldMatrix(true, false);

      // Place the camera at the mount's world position, offset downward while
      // crouching so the camera mirrors the free-FPS eye-height behaviour.
      const mountWorld = FpsController._tmpMountPos.set(
         m.localPosition[0],
         m.localPosition[1],
         m.localPosition[2],
      );
      mountWorld.applyMatrix4(mountNode.matrixWorld);
      if (this.crouchCameraEnabled) {
         mountWorld.y -= this.eyeHeight - this._currentEyeHeight; // 0 when standing, −0.7 when crouched
      }
      this.position.copy(mountWorld);
      this.camera.position.copy(mountWorld);
      this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');

      // ── MOUSE_MOVE event ──────────────────────────────────────────────────────
      if (this.mouseDelta.x !== 0 || this.mouseDelta.y !== 0) {
         this._fireEvent({
            type: CONTROLLER_EVENT_TYPE.MOUSE_MOVE,
            mouse: this._mouseSnapshot(this.mouseDelta.x, this.mouseDelta.y),
            action: this._currentAction,
            isCrouching: this._currentIsCrouching,
         });
      }

      // ── ACTION_CHANGE ─────────────────────────────────────────────────────────
      this._checkActionChange();
   }

   private static readonly _tmpLocal = new THREE.Vector3();
   private static readonly _tmpMountPos = new THREE.Vector3();
   private static readonly _tmpUp = new THREE.Vector3();
   private static readonly _tmpQY = new THREE.Quaternion();
   private static readonly _tmpQX = new THREE.Quaternion();
   private static readonly _tmpQOff = new THREE.Quaternion();
   private static readonly _axisY = new THREE.Vector3(0, 1, 0);
   private static readonly _axisX = new THREE.Vector3(1, 0, 0);
   private static readonly _tmpFeet = new THREE.Vector3();
   private static readonly _tmpHead = new THREE.Vector3();
   private static readonly _tmpPush = new THREE.Vector3();
   private static readonly _tmpPushDir = new THREE.Vector3();
   private static readonly _tmpP0 = new THREE.Vector3();
   private static readonly _tmpP1 = new THREE.Vector3();
   private static readonly _tmpClosest = new THREE.Vector3();
   private static readonly _tmpAB = new THREE.Vector3();

   /**
    * Sample the highest obstacle surface beneath the player, update
    * `_obstacleFloorY`, and snap `pos.y` up if feet penetrated below it.
    *
    * @param pos        Position vector to potentially snap (eye pos or model feet pos).
    * @param eyeOffset  Vertical distance from `pos.y` to feet (0 when pos IS feet).
    * @param obstacles  Active world shapes.
    */
   private _updateObstacleFloor(
      pos: THREE.Vector3,
      eyeOffset: number,
      obstacles: readonly WorldShape[],
   ): void {
      const feetY = pos.y - eyeOffset;
      const surfY = this._getObstacleFloorAt(pos.x, pos.z, obstacles);

      if (surfY === -Infinity) {
         this._obstacleFloorY = -Infinity;
         return;
      }

      // Snap only when feet are within the snap band: up to 0.35 m above the
      // surface (on-floor tolerance) or up to 0.4 m below it (max step-up).
      // The lower bound prevents snapping the player to the top of a tall object
      // that was skipped by the lateral resolver (Y ranges don't overlap).
      if (feetY <= surfY + 0.35 && feetY >= surfY - 0.4) {
         if (feetY < surfY) {
            pos.y = surfY + eyeOffset;
            if (this.velocity.y < 0) this.velocity.y = 0;
            this.onFloor = true;
         }
         this._obstacleFloorY = surfY;
      } else {
         this._obstacleFloorY = -Infinity;
      }
   }

   /**
    * Return the highest obstacle surface Y at the given world XZ, or −Infinity
    * if no obstacle's footprint covers that point.
    *
    * Checks OBB tops and ramp surfaces; capsules have no flat top.
    */
   private _getObstacleFloorAt(
      worldX: number,
      worldZ: number,
      obstacles: readonly WorldShape[],
   ): number {
      let best = -Infinity;
      for (const obs of obstacles) {
         if (obs.kind === 'obb') {
            const obb = obs as WorldOBB;
            if (obb.containsXZ(worldX, worldZ)) {
               const top = obb.topWorldY();
               if (top > best) best = top;
            }
         } else if (obs.kind === 'ramp') {
            const ramp = obs as WorldRamp;
            const surf = ramp.surfaceWorldYAt(worldX, worldZ);
            if (surf > best) best = surf;
         }
      }
      return best;
   }

   /**
    * Resolve a position vector against each obstacle shape (OBB or capsule).
    * Mutates `pos` directly (and `this.velocity` for bounce-cancelling).
    *
    * Ramp shapes are intentionally skipped here — they act as walkable surfaces
    * via `_updateObstacleFloor`, not as lateral push-out obstacles.
    *
    * @param pos    The reference position to push out (eye pos for free-FPS,
    *               model feet pos when mounted).
    * @param feetY  World Y of the bottom of the player capsule.
    * @param headY  World Y of the top of the player capsule.
    */
   private resolveObstacles(
      pos: THREE.Vector3,
      feetY: number,
      headY: number,
      obstacles: readonly WorldShape[],
   ): void {
      const r = 0.3; // player horizontal radius

      const local = FpsController._tmpLocal;
      const localUp = FpsController._tmpUp;
      const feet = FpsController._tmpFeet;
      const head = FpsController._tmpHead;
      const pushLocal = FpsController._tmpPush;
      const pushDir = FpsController._tmpPushDir;

      for (const obs of obstacles) {
         if (obs.kind === 'ramp') continue; // ramps are floor surfaces, not lateral obstacles
         if (obs.kind === 'capsule') {
            this.resolveCapsule(pos, obs, r, feetY, headY);
            continue;
         }

         // ── OBB path ───────────────────────────────────────────────────────────
         const obb = obs;
         const hx = obb.halfExtents.x;
         const hy = obb.halfExtents.y;
         const hz = obb.halfExtents.z;

         const e = obb.basis.elements;
         localUp.set(e[3], e[4], e[5]);
         feet.set(pos.x, feetY, pos.z).sub(obb.center);
         head.set(pos.x, headY, pos.z).sub(obb.center);
         const lFeetY = feet.dot(localUp);
         const lHeadY = head.dot(localUp);
         const lMinY = Math.min(lFeetY, lHeadY);
         const lMaxY = Math.max(lFeetY, lHeadY);
         if (lMaxY <= -hy || lMinY >= hy) continue;

         obb.worldToLocal(pos, local);

         const exMinX = -hx - r;
         const exMaxX = hx + r;
         const exMinZ = -hz - r;
         const exMaxZ = hz + r;

         if (
            local.x <= exMinX ||
            local.x >= exMaxX ||
            local.z <= exMinZ ||
            local.z >= exMaxZ
         )
            continue;

         const dLeft = local.x - exMinX;
         const dRight = exMaxX - local.x;
         const dBack = local.z - exMinZ;
         const dFront = exMaxZ - local.z;

         const minD = Math.min(dLeft, dRight, dBack, dFront);
         pushLocal.set(0, 0, 0);
         if (minD === dLeft) pushLocal.x = -dLeft;
         else if (minD === dRight) pushLocal.x = dRight;
         else if (minD === dBack) pushLocal.z = -dBack;
         else pushLocal.z = dFront;

         obb.localDirToWorld(pushLocal, pushDir);
         pos.add(pushDir);

         const lenSq = pushDir.lengthSq();
         if (lenSq > 1e-8) {
            const inv = 1 / Math.sqrt(lenSq);
            pushDir.multiplyScalar(inv);
            const vAlong = this.velocity.dot(pushDir);
            if (vAlong < 0) this.velocity.addScaledVector(pushDir, -vAlong);
         }
      }
   }

   private resolveCapsule(
      pos: THREE.Vector3,
      cap: import('../static-bounds').WorldCapsule,
      r: number,
      feetY: number,
      headY: number,
   ): void {
      const p0 = FpsController._tmpP0.copy(cap.p0);
      const p1 = FpsController._tmpP1.copy(cap.p1);
      const closest = FpsController._tmpClosest;
      const ab = FpsController._tmpAB.subVectors(p1, p0);

      // Conservative vertical-overlap test.
      const capMinY = Math.min(p0.y, p1.y) - cap.radius;
      const capMaxY = Math.max(p0.y, p1.y) + cap.radius;
      if (headY <= capMinY || feetY >= capMaxY) return;

      // Closest point on segment to player centre.
      const abLenSq = ab.lengthSq();
      let t = 0;
      if (abLenSq > 1e-12) {
         const ap = FpsController._tmpLocal.subVectors(pos, p0);
         t = Math.max(0, Math.min(1, ap.dot(ab) / abLenSq));
      }
      closest.copy(p0).addScaledVector(ab, t);

      const dx = pos.x - closest.x;
      const dy = pos.y - closest.y;
      const dz = pos.z - closest.z;
      const minDist = cap.radius + r;

      // Full 3D distance check (capsule is a true 3D shape).
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (dist >= minDist) return;

      const pushDir = FpsController._tmpPushDir;
      if (dist < 1e-8) {
         // Player is exactly on the capsule axis — push out sideways.
         pushDir.set(ab.y, -ab.x, 0).normalize();
      } else {
         pushDir.set(dx / dist, dy / dist, dz / dist);
      }

      const penetration = minDist - dist;
      pos.addScaledVector(pushDir, penetration);

      // Zero velocity along push direction.
      const vAlong = this.velocity.dot(pushDir);
      if (vAlong < 0) this.velocity.addScaledVector(pushDir, -vAlong);
   }

   /** Remove all event listeners and release pointer lock. */
   dispose(): void {
      document.removeEventListener('keydown', this._onKeyDown);
      document.removeEventListener('keyup', this._onKeyUp);
      document.removeEventListener('mousemove', this._onMouseMove);
      document.removeEventListener('pointerlockchange', this._onLockChange);
      this.domElement.removeEventListener('click', this._onClick);
      this.domElement.removeEventListener('mousedown', this._onMouseDown);
      this.domElement.removeEventListener('mouseup', this._onMouseUp);
      this.domElement.removeEventListener('wheel', this._onWheel);
      if (document.pointerLockElement === this.domElement)
         document.exitPointerLock();
   }

   // ── Private helpers ────────────────────────────────────────────────────────

   private _fireEvent(event: ControllerEvent): void {
      this.onEvent?.(event);
   }

   private _mouseSnapshot(dx: number, dy: number): ControllerMouseState {
      return { x: dx, y: dy, press: [...this._mouseButtons] };
   }

   /**
    * Change crouch state while honouring `crouchCooldown`: a change requested
    * less than `crouchCooldown` ms after the last accepted one is ignored.
    * Prevents crouch-spam from thrashing the pose/camera. A 0 cooldown applies
    * the change immediately.
    */
   private _setCrouching(value: boolean): void {
      if (value === this._isCrouching) return;
      const now = performance.now();
      if (
         this.crouchCooldown > 0 &&
         now - this._lastCrouchChange < this.crouchCooldown
      ) {
         return; // still cooling down
      }
      this._isCrouching = value;
      this._lastCrouchChange = now;
   }

   private _computeAction(): PLAYER_ACTION {
      if (!this.onFloor) {
         return this.velocity.y > 0
            ? PLAYER_ACTION.JUMPING
            : PLAYER_ACTION.FALLING;
      }
      const moving =
         Math.abs(this.velocity.x) > 0.1 || Math.abs(this.velocity.z) > 0.1;
      if (moving) return PLAYER_ACTION.WALKING;
      return this._isCrouching ? PLAYER_ACTION.CROUCHING : PLAYER_ACTION.IDLE;
   }

   private _checkActionChange(): void {
      const next = this._computeAction();
      const crouching = this._isCrouching;
      if (
         next !== this._currentAction ||
         crouching !== this._currentIsCrouching
      ) {
         this._currentAction = next;
         this._currentIsCrouching = crouching;
         this._fireEvent({
            type: CONTROLLER_EVENT_TYPE.ACTION_CHANGE,
            action: next,
            isCrouching: crouching,
         });
      }
   }
}

/** Equivalent of Godot's move_toward(). */
function moveTo(current: number, target: number, step: number): number {
   const diff = target - current;
   if (Math.abs(diff) <= step) return target;
   return current + Math.sign(diff) * step;
}
