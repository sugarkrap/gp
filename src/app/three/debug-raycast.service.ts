import { Injectable, inject } from "@angular/core";
import * as THREE from "three";
import { GameSceneService } from "./game-scene.service";
import { GameEntitiesService } from "./game-entities.service";
import type { SpawnEntry, EntityEntry } from "./game-entities.service";
import type { FpsController } from "./controller/fps-controller";

/**
 * Developer raycast/collision debug overlay (toggled with the H key). Draws the
 * camera-forward ray and highlights the object the crosshair would pick, and
 * logs collision-bound diagnostics. Extracted from ThreeService.
 */
@Injectable({ providedIn: "root" })
export class DebugRaycastService {
  private readonly sceneSvc = inject(GameSceneService);
  private readonly entitiesSvc = inject(GameEntitiesService);

  private _enabled = false;
  private _arrow: THREE.ArrowHelper | null = null;
  private readonly _box = new THREE.Box3();
  private _boxHelper: THREE.Box3Helper | null = null;

  get enabled(): boolean {
    return this._enabled;
  }

  /** Flip the overlay on/off; returns the new state. */
  toggle(): boolean {
    this._enabled = !this._enabled;
    if (this._enabled) this._ensureObjects();
    else this._hideObjects();
    return this._enabled;
  }

  /** Per-frame update; call only while `enabled`. */
  update(followModelId: string | null): void {
    const camera = this.sceneSvc.camera;
    const distance = 2;
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);

    if (this._arrow) {
      this._arrow.position.copy(camera.position);
      this._arrow.setDirection(dir);
    }

    // Replicate getFacingObject logic to find the matched entry.
    const entries = this.entitiesSvc.spawnEntries;
    const entityEntries = this.entitiesSvc.entityEntries;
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
      if (!bbox || bbox.isEmpty() || (followModelId && entry.id === followModelId) || (followModelId && entry.mountedTo === followModelId))
        continue;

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

    if (bestEntry && this._boxHelper) {
      const bbox = bestEntry.localBbox!;
      this._box.copy(bbox).applyMatrix4(bestEntry.group.matrixWorld);
      this._boxHelper.updateMatrixWorld();
      this._boxHelper.visible = true;
    } else if (this._boxHelper) {
      this._boxHelper.visible = false;
    }
  }

  /** Log collision-bound diagnostics against the player position. */
  logCollision(controller: FpsController | null): void {
    const bounds = this.entitiesSvc.staticBounds;
    const fmt = (v: number): number => +v.toFixed(2);
    const playerPos = controller?.position ?? new THREE.Vector3();
    const feetY = playerPos.y - (controller?.eyeHeight ?? 1.6);
    const headY = playerPos.y + 0.2;
    const r = 0.3;
    console.group("[DebugCollision]");
    console.log("Player pos:", playerPos.toArray().map(fmt));
    console.log("Frozen:", controller?.frozen, " | Mounted:", controller?.isMounted);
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

  private _ensureObjects(): void {
    if (!this._arrow) {
      this._arrow = new THREE.ArrowHelper(
        new THREE.Vector3(0, 0, -1),
        new THREE.Vector3(),
        2,
        0x00ff00,
        0.3,
        0.15,
      );
      this._arrow.frustumCulled = false;
      this.sceneSvc.scene.add(this._arrow);
    }
    if (!this._boxHelper) {
      this._boxHelper = new THREE.Box3Helper(this._box, 0xffff00);
      this._boxHelper.frustumCulled = false;
      (this._boxHelper.material as THREE.LineBasicMaterial).depthTest = false;
      this._boxHelper.renderOrder = 999;
      this.sceneSvc.scene.add(this._boxHelper);
    }
    this._arrow.visible = true;
    this._boxHelper.visible = false;
  }

  private _hideObjects(): void {
    if (this._arrow) this._arrow.visible = false;
    if (this._boxHelper) this._boxHelper.visible = false;
  }
}
