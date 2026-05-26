import * as THREE from "three";

/** A spawner entity that has no behaviour — it places a visible object that never moves. */
export class StaticEntity {
  readonly group: THREE.Group;
  readonly isStatic = true as const;

  private static readonly COLLISION_RADIUS = 0.55;

  constructor(spawnPos: THREE.Vector3) {
    this.group = new THREE.Group();
    this.group.position.copy(spawnPos);

    const body = new THREE.Mesh(
      new THREE.BoxGeometry(0.6, 0.6, 0.6),
      new THREE.MeshStandardMaterial({ color: 0x888899, roughness: 0.8 }),
    );
    body.position.y = 0.3;
    body.castShadow = true;
    body.receiveShadow = true;
    this.group.add(body);
  }

  /**
   * No movement — only pushes the player away if they overlap.
   */
  update(
    _delta: number,
    _getFloor: (x: number, z: number) => number,
    playerPos: THREE.Vector3,
  ): void {
    const pos = this.group.position;
    const pdx = playerPos.x - pos.x;
    const pdz = playerPos.z - pos.z;
    const pDistSq = pdx * pdx + pdz * pdz;
    if (
      pDistSq < StaticEntity.COLLISION_RADIUS * StaticEntity.COLLISION_RADIUS &&
      pDistSq > 0
    ) {
      const pDist = Math.sqrt(pDistSq);
      const push = StaticEntity.COLLISION_RADIUS - pDist;
      playerPos.x += (pdx / pDist) * push;
      playerPos.z += (pdz / pDist) * push;
    }
  }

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
}
