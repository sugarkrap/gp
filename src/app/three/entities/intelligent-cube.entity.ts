import * as THREE from "three";

export class IntelligentCubeEntity {
  readonly group: THREE.Group;
  readonly isStatic = false as const;
  private readonly _spawnPos: THREE.Vector3;

  private _state: "walking" | "stopped" = "walking";
  /** Seconds remaining until the current state ends. */
  private _timer = 0;
  /** Normalised XZ movement direction. */
  private _dir = new THREE.Vector3();

  private readonly SPEED = 0.7; // m/s
  private readonly WANDER_RADIUS = 6; // m from spawn before steering back
  private readonly COLLISION_RADIUS = 0.55; // m push against player
  /** Half-size of the cube mesh. */
  private static readonly CUBE_HALF = 0.3;

  constructor(spawnPos: THREE.Vector3) {
    this._spawnPos = spawnPos.clone();
    this.group = new THREE.Group();
    this.group.position.copy(spawnPos);

    // Body
    const bodyGeo = new THREE.BoxGeometry(0.6, 0.6, 0.6);
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0x22aaff });
    const body = new THREE.Mesh(bodyGeo, bodyMat);
    body.position.y = 0.3;
    this.group.add(body);

    // Eyes (two small black boxes on the front face)
    const eyeGeo = new THREE.BoxGeometry(0.1, 0.1, 0.05);
    const eyeMat = new THREE.MeshStandardMaterial({ color: 0x000000 });
    for (const x of [-0.12, 0.12]) {
      const eye = new THREE.Mesh(eyeGeo, eyeMat);
      eye.position.set(x, 0.38, 0.33);
      this.group.add(eye);
    }

    // Pick a random initial direction and walking duration
    this._pickNewDir();
  }

  /**
   * Tick the entity.
   * @param delta      Frame delta in seconds.
   * @param getFloor   Returns terrain Y for a given (x, z).
   * @param playerPos  Mutable player position; pushed away if too close.
   */
  update(
    delta: number,
    getFloor: (x: number, z: number) => number,
    playerPos: THREE.Vector3,
  ): void {
    this._timer -= delta;

    const pos = this.group.position;

    if (this._state === "walking") {
      // Soft drift: 0.5% chance each frame to nudge direction
      if (Math.random() < 0.005) {
        this._nudgeDir();
      }

      // Steer back if too far from spawn
      const dx = pos.x - this._spawnPos.x;
      const dz = pos.z - this._spawnPos.z;
      const distSq = dx * dx + dz * dz;
      if (distSq > this.WANDER_RADIUS * this.WANDER_RADIUS) {
        // Blend current dir towards spawn
        const toSpawn = new THREE.Vector3(
          this._spawnPos.x - pos.x,
          0,
          this._spawnPos.z - pos.z,
        ).normalize();
        this._dir.lerp(toSpawn, 0.04).normalize();
      }

      pos.x += this._dir.x * this.SPEED * delta;
      pos.z += this._dir.z * this.SPEED * delta;

      // Face movement direction
      const angle = Math.atan2(this._dir.x, this._dir.z);
      this.group.rotation.y = angle;

      if (this._timer <= 0) {
        this._state = "stopped";
        this._timer = 1.5 + Math.random() * 3; // pause 1.5–4.5 s
      }
    } else {
      // Stopped
      if (this._timer <= 0) {
        this._pickNewDir();
        this._state = "walking";
        this._timer = 3 + Math.random() * 5; // walk 3–8 s
      }
    }

    // Snap to terrain floor
    pos.y = getFloor(pos.x, pos.z);

    // Collide with player — push player sideways
    const pdx = playerPos.x - pos.x;
    const pdz = playerPos.z - pos.z;
    const pDistSq = pdx * pdx + pdz * pdz;
    if (
      pDistSq < this.COLLISION_RADIUS * this.COLLISION_RADIUS &&
      pDistSq > 0
    ) {
      const pDist = Math.sqrt(pDistSq);
      const push = this.COLLISION_RADIUS - pDist;
      playerPos.x += (pdx / pDist) * push;
      playerPos.z += (pdz / pDist) * push;
    }
  }

  /** Dispose Three.js resources. */
  dispose(): void {
    this.group.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (mesh.isMesh) {
        mesh.geometry?.dispose();
        if (Array.isArray(mesh.material)) {
          mesh.material.forEach((m) => m.dispose());
        } else {
          (mesh.material as THREE.Material)?.dispose();
        }
      }
    });
  }

  // ─── Private ─────────────────────────────────────────────────────────────

  private _pickNewDir(): void {
    const angle = Math.random() * Math.PI * 2;
    this._dir.set(Math.sin(angle), 0, Math.cos(angle));
  }

  private _nudgeDir(): void {
    const angle =
      Math.atan2(this._dir.x, this._dir.z) + (Math.random() - 0.5) * 0.6;
    this._dir.set(Math.sin(angle), 0, Math.cos(angle));
  }
}
