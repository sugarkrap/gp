import * as THREE from "three";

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
  crouchMode?: "hold" | "toggle";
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
  crouchMode: "hold" | "toggle";

  private velocity = new THREE.Vector3();
  private yaw = 0; // horizontal — applied to full camera
  private pitch = 0; // vertical   — clamped ±1.35 rad (~77°)
  private onFloor = false;
  private _isCrouching = false;
  private _currentEyeHeight: number;

  frozen = false;

  get isCrouching(): boolean {
    return this._isCrouching;
  }

  private readonly keys = new Set<string>();
  private readonly mouseDelta = new THREE.Vector2();
  private _locked = false;

  private readonly _onKeyDown: (e: KeyboardEvent) => void;
  private readonly _onKeyUp: (e: KeyboardEvent) => void;
  private readonly _onMouseMove: (e: MouseEvent) => void;
  private readonly _onLockChange: () => void;
  private readonly _onClick: () => void;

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
    this.crouchMode = options.crouchMode ?? "toggle";
    this._currentEyeHeight = this.eyeHeight;

    this._onKeyDown = (e) => {
      this.keys.add(e.code);
      if (e.code === "KeyC" && !this.frozen && this.crouchMode === "toggle") {
        this._isCrouching = !this._isCrouching;
      }
    };
    this._onKeyUp = (e) => this.keys.delete(e.code);
    this._onMouseMove = (e) => {
      if (this._locked) {
        this.mouseDelta.x += e.movementX;
        this.mouseDelta.y += e.movementY;
      }
    };
    this._onLockChange = () => {
      this._locked = document.pointerLockElement === this.domElement;
    };
    this._onClick = () => {
      if (!this._locked && !this.frozen) this.domElement.requestPointerLock();
    };

    document.addEventListener("keydown", this._onKeyDown);
    document.addEventListener("keyup", this._onKeyUp);
    document.addEventListener("mousemove", this._onMouseMove);
    document.addEventListener("pointerlockchange", this._onLockChange);
    this.domElement.addEventListener("click", this._onClick);
  }

  get isLocked(): boolean {
    return this._locked;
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
   * Call once per frame.
   * @param delta            Time since last frame in seconds.
   * @param getFloorHeight   Returns terrain Y at a given (x, z). Return 0 if unknown.
   * @param obstacles        World-space Box3s to collide against (static objects).
   */
  update(
    delta: number,
    getFloorHeight: (x: number, z: number) => number,
    obstacles: readonly THREE.Box3[] = [],
  ): void {
    // ── Mouse look ──────────────────────────────────────────────────────────
    if (this._locked && !this.frozen) {
      const sens = this.mouseSensitivity / 1000;
      this.yaw -= this.mouseDelta.x * sens;
      this.pitch -= this.mouseDelta.y * sens;
      this.pitch = Math.max(-1.35, Math.min(1.35, this.pitch));
    }
    this.mouseDelta.set(0, 0);

    // ── Crouch ───────────────────────────────────────────────────────────────
    if (!this.frozen && this.crouchMode === "hold") {
      this._isCrouching = this.keys.has("KeyC");
    }
    const targetEyeHeight = this._isCrouching
      ? this.crouchEyeHeight
      : this.eyeHeight;
    this._currentEyeHeight +=
      (targetEyeHeight - this._currentEyeHeight) * Math.min(1, delta * 10);

    // ── Floor detection ──────────────────────────────────────────────────────
    const floorY = getFloorHeight(this.position.x, this.position.z);
    const groundLevel = floorY + this._currentEyeHeight;
    this.onFloor = this.position.y <= groundLevel + 0.05;

    // ── Gravity & floor clamp ────────────────────────────────────────────────
    if (this.onFloor) {
      if (this.velocity.y < 0) this.velocity.y = 0;
      this.position.y = groundLevel;
    } else {
      this.velocity.y -= this.gravity * delta;
    }

    // ── Jump ─────────────────────────────────────────────────────────────────
    if (this.keys.has("Space") && this.onFloor && !this.frozen) {
      this.velocity.y = this.jumpVelocity;
      this.onFloor = false;
    }

    // ── Horizontal movement ──────────────────────────────────────────────────
    // Only move when pointer is locked (same as the Godot addon — no ghost movement)
    let inputX = 0,
      inputZ = 0;
    if (this._locked && !this.frozen) {
      if (this.keys.has("KeyW") || this.keys.has("ArrowUp")) inputZ -= 1;
      if (this.keys.has("KeyS") || this.keys.has("ArrowDown")) inputZ += 1;
      if (this.keys.has("KeyA") || this.keys.has("ArrowLeft")) inputX -= 1;
      if (this.keys.has("KeyD") || this.keys.has("ArrowRight")) inputX += 1;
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
    const accel = this.onFloor ? this.groundAcceleration : this.airAcceleration;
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
    if (obstacles.length > 0) this.resolveObstacles(obstacles);

    // ── Apply to camera (YXZ order: yaw first, then pitch) ──────────────────
    this.camera.position.copy(this.position);
    this.camera.rotation.set(this.pitch, this.yaw, 0, "YXZ");
  }

  private resolveObstacles(obstacles: readonly THREE.Box3[]): void {
    const r = 0.3; // player horizontal radius
    const feetY = this.position.y - this._currentEyeHeight;
    const headY = this.position.y + 0.2;

    for (const box of obstacles) {
      // Skip if player is fully above or below this box.
      if (feetY >= box.max.y || headY <= box.min.y) continue;

      // Treat the player as a point expanded by r on XZ (Minkowski sum).
      const px = this.position.x;
      const pz = this.position.z;
      const exMin = box.min.x - r;
      const exMax = box.max.x + r;
      const ezMin = box.min.z - r;
      const ezMax = box.max.z + r;

      if (px <= exMin || px >= exMax || pz <= ezMin || pz >= ezMax) continue;

      // Find the axis with the shallowest penetration and push out along it.
      const dLeft  = px - exMin; // depth if we push in -X
      const dRight = exMax - px; // depth if we push in +X
      const dBack  = pz - ezMin; // depth if we push in -Z
      const dFront = ezMax - pz; // depth if we push in +Z

      const min = Math.min(dLeft, dRight, dBack, dFront);
      if (min === dLeft)  { this.position.x -= dLeft;  this.velocity.x = 0; }
      else if (min === dRight) { this.position.x += dRight; this.velocity.x = 0; }
      else if (min === dBack)  { this.position.z -= dBack;  this.velocity.z = 0; }
      else                     { this.position.z += dFront; this.velocity.z = 0; }
    }
  }

  /** Remove all event listeners and release pointer lock. */
  dispose(): void {
    document.removeEventListener("keydown", this._onKeyDown);
    document.removeEventListener("keyup", this._onKeyUp);
    document.removeEventListener("mousemove", this._onMouseMove);
    document.removeEventListener("pointerlockchange", this._onLockChange);
    this.domElement.removeEventListener("click", this._onClick);
    if (document.pointerLockElement === this.domElement)
      document.exitPointerLock();
  }
}

/** Equivalent of Godot's move_toward(). */
function moveTo(current: number, target: number, step: number): number {
  const diff = target - current;
  if (Math.abs(diff) <= step) return target;
  return current + Math.sign(diff) * step;
}
