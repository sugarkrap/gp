import { Injectable, inject } from "@angular/core";
import * as THREE from "three";
import { ThreeService } from "../../../app/three/three.service";
import type { SpawnEntry, EntityEntry } from "../../../app/three/three.service";
import type { SceneObject } from "../../game-api.types";

@Injectable({ providedIn: "root" })
export class ObjectQueryService {
  private readonly three = inject(ThreeService);

  getObjectByID(id: string): SceneObject | null {
    const entry = this.three.getSpawnEntries().find((e) => e.id === id);
    if (entry) return this._toSceneObject(entry);
    const entity = this.three.getEntityEntries().find((e) => e.id === id);
    return entity ? this._entityToSceneObject(entity) : null;
  }

  getObjectByName(name: string): SceneObject | null {
    const entry = this.three.getSpawnEntries().find((e) => e.name === name);
    if (entry) return this._toSceneObject(entry);
    const entity = this.three.getEntityEntries().find((e) => e.name === name);
    return entity ? this._entityToSceneObject(entity) : null;
  }

  /**
   * Raycast forward from the camera and return the first spawned object
   * within `distance` metres, or null if none.
   * Uses cached AABBs (O(n) box tests) instead of triangle intersection.
   */
  getFacingObject(minDistOrMax = 2, maxDist?: number): SceneObject | null {
    const minDist = maxDist !== undefined ? minDistOrMax : 0.1;
    const far     = maxDist !== undefined ? maxDist       : minDistOrMax;
    const camera        = this.three.getCameraRef();
    const entries       = this.three.getSpawnEntries();
    const entityEntries = this.three.getEntityEntries();
    if (!camera || (!entries.length && !entityEntries.length)) return null;

    const followId = this.three.followModelId;
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
    const ray = new THREE.Ray(camera.position, dir);

    const _invMatrix  = new THREE.Matrix4();
    const _localOrigin = new THREE.Vector3();
    const _localDir   = new THREE.Vector3();
    const _localRay   = new THREE.Ray();
    const _localHit   = new THREE.Vector3();
    const _worldHit   = new THREE.Vector3();
    const _center     = new THREE.Vector3();

    let bestDist  = far;
    let bestEntry: SpawnEntry | EntityEntry | null = null;
    let bestIsEntity = false;

    const getInv = (entry: SpawnEntry | EntityEntry): THREE.Matrix4 | null => {
      const m    = entry.group.matrixWorld;
      const hash =
        m.elements[0] + m.elements[5] + m.elements[10] +
        m.elements[12] + m.elements[13] + m.elements[14];
      if (!entry._invMatrixWorld || entry._matrixHash !== hash) {
        entry._invMatrixWorld = new THREE.Matrix4().copy(m).invert();
        entry._matrixHash     = hash;
      }
      return entry._invMatrixWorld;
    };

    for (const entry of entries) {
      const bbox = entry.localBbox;
      if (!bbox || bbox.isEmpty() || (followId && entry.id === followId) || (followId && entry.mountedTo === followId)) continue;

      bbox.getCenter(_center);
      _center.applyMatrix4(entry.group.matrixWorld);
      const radius = bbox.getSize(_worldHit).length() * 0.5;
      if (_center.distanceToSquared(camera.position) > (bestDist + radius) ** 2) continue;

      const inv = getInv(entry);
      if (!inv) continue;
      _localOrigin.copy(ray.origin).applyMatrix4(inv);
      _localDir.copy(ray.direction).transformDirection(inv).normalize();
      _localRay.set(_localOrigin, _localDir);

      if (_localRay.intersectBox(bbox, _localHit)) {
        _worldHit.copy(_localHit).applyMatrix4(entry.group.matrixWorld);
        const d = camera.position.distanceTo(_worldHit);
        if (d >= minDist && d < bestDist) {
          bestDist     = d;
          bestEntry    = entry;
          bestIsEntity = false;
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
        if (d >= minDist && d < bestDist) {
          bestDist     = d;
          bestEntry    = entry;
          bestIsEntity = true;
        }
      }
    }

    if (!bestEntry) return null;
    if (!bestIsEntity) return this._toSceneObject(bestEntry as SpawnEntry);
    return this._entityToSceneObject(bestEntry as EntityEntry);
  }

  private _toSceneObject(entry: SpawnEntry): SceneObject {
    return {
      id:       entry.id,
      name:     entry.name,
      type:     entry.type,
      position: { x: entry.group.position.x, y: entry.group.position.y, z: entry.group.position.z },
      rotation: { x: entry.group.rotation.x, y: entry.group.rotation.y, z: entry.group.rotation.z },
      color:    entry.color,
    };
  }

  private _entityToSceneObject(entry: EntityEntry): SceneObject {
    return {
      id:       entry.id,
      name:     entry.name,
      type:     entry.type,
      position: { x: entry.group.position.x, y: entry.group.position.y, z: entry.group.position.z },
      rotation: { x: entry.group.rotation.x, y: entry.group.rotation.y, z: entry.group.rotation.z },
      color:    "",
    };
  }
}
