import { Injectable, inject } from "@angular/core";
import * as THREE from "three";
import { ThreeService } from "../app/three/three.service";
import type { SpawnEntry, EntityEntry } from "../app/three/three.service";
import { GameBridgeService } from "./game-bridge.service";
import type { SceneObject, UI } from "./game-api.types";

/**
 * Public game API — available to Angular components, game scripts,
 * and exposed on window for dev-console debugging.
 */
@Injectable({ providedIn: "root" })
export class GameApiService {
  private readonly three = inject(ThreeService);
  private readonly bridge = inject(GameBridgeService);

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
   */
  getFacingObject(distance = 2): SceneObject | null {
    const camera = this.three.getCameraRef();
    const entries = this.three.getSpawnEntries();
    const entityEntries = this.three.getEntityEntries();
    if (!camera || (!entries.length && !entityEntries.length)) return null;

    const direction = new THREE.Vector3(0, 0, -1).applyQuaternion(
      camera.quaternion,
    );
    const raycaster = new THREE.Raycaster(
      camera.position,
      direction,
      0.1,
      distance,
    );

    // Collect all collidable meshes from placed objects and entities.
    const meshes: THREE.Mesh[] = [];
    for (const entry of entries) {
      entry.group.traverse((child: THREE.Object3D) => {
        if ((child as THREE.Mesh).isMesh) meshes.push(child as THREE.Mesh);
      });
    }
    for (const entry of entityEntries) {
      entry.group.traverse((child: THREE.Object3D) => {
        if ((child as THREE.Mesh).isMesh) meshes.push(child as THREE.Mesh);
      });
    }

    const hits = raycaster.intersectObjects(meshes, false);
    if (!hits.length) return null;

    const hitObj = hits[0].object;
    // Placed objects are tagged with spawnId; entities with entityId.
    const spawnId = hitObj.userData["spawnId"] as string | undefined;
    if (spawnId) {
      const entry = entries.find((e) => e.id === spawnId);
      if (entry) return this.toSceneObject(entry);
    }
    const entityId = hitObj.userData["entityId"] as string | undefined;
    if (entityId) {
      const entity = entityEntries.find((e) => e.id === entityId);
      if (entity) return this.entityToSceneObject(entity);
    }
    return null;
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
   * Expose the full API on window.gameAPI for dev-console debugging.
   * Called once by ThreeService after game initialisation.
   */
  exposeOnWindow(): void {
    (window as unknown as Record<string, unknown>)["gameAPI"] = {
      getObjectByID: (id: string) => this.getObjectByID(id),
      getObjectByName: (name: string) => this.getObjectByName(name),
      getFacingObject: (distance?: number) => this.getFacingObject(distance),
      output: (event: UI, payload: unknown) => this.output(event, payload),
    };
  }

  // ── helpers ──────────────────────────────────────────────────────────────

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
