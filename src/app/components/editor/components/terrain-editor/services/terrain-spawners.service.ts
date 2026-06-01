import { Injectable, inject, signal } from "@angular/core";
import * as THREE from "three";
import type { SpawnerInfo } from "../../../../../common/models/spawner.model";
import { ENTITY_TYPES } from "../../../../../common/models/spawner.model";
import type { PlacedSpawner } from "../terrain.types";
import { TerrainSceneService } from "./terrain-scene.service";
import type { PlacedSpawnerRecord } from "./terrain-tiles.service";

@Injectable()
export class TerrainSpawnersService {
  private readonly sceneService = inject(TerrainSceneService);

  private get scene(): THREE.Scene {
    return this.sceneService.scene;
  }

  placedSpawners: PlacedSpawner[] = [];
  readonly spawnerList = signal<SpawnerInfo[]>([]);
  readonly selectedSpawnerId = signal<string | null>(null);

  /** Called by ObjectsService to deselect object when a spawner is selected. */
  onSpawnerSelected: (() => void) | null = null;

  buildSpawnerMarker(): { group: THREE.Group; picker: THREE.Mesh } {
    const group = new THREE.Group();

    const box = new THREE.Mesh(
      new THREE.BoxGeometry(0.6, 1.0, 0.6),
      new THREE.MeshBasicMaterial({ color: 0xff6600, wireframe: true }),
    );
    box.position.y = 0.5;
    group.add(box);

    const arrow = new THREE.ArrowHelper(
      new THREE.Vector3(0, 0, -1),
      new THREE.Vector3(0, 1.0, 0),
      1.2,
      0xff6600,
      0.35,
      0.2,
    );
    group.add(arrow);

    const picker = new THREE.Mesh(
      new THREE.SphereGeometry(0.5, 8, 6),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    picker.position.y = 0.5;
    group.add(picker);

    return { group, picker };
  }

  refreshSpawnerList(): void {
    this.spawnerList.set(
      this.placedSpawners.map((s) => ({
        id: s.id,
        name: s.name,
        entityType: s.entityType as (typeof ENTITY_TYPES)[number],
        position: {
          x: s.marker.position.x,
          y: s.marker.position.y,
          z: s.marker.position.z,
        },
        rotationY: s.marker.rotation.y,
        rimLight: s.rimLight,
        rimColor: s.rimColor,
        rimIntensity: s.rimIntensity,
      })),
    );
  }

  tryPickSpawner(mouse: THREE.Vector2, camera: THREE.Camera | undefined, raycaster: THREE.Raycaster): string | null {
    if (!camera) return null;
    raycaster.setFromCamera(mouse, camera);
    const pickers = this.placedSpawners.map((s) => s.picker);
    const hits = raycaster.intersectObjects(pickers, false);
    if (!hits.length) return null;
    const found = this.placedSpawners.find((s) => s.picker === hits[0].object);
    return found?.id ?? null;
  }

  doSpawnSpawner(point: THREE.Vector3): void {
    const id = `spawner-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const { group, picker } = this.buildSpawnerMarker();
    group.position.copy(point);
    this.scene.add(group);
    this.placedSpawners.push({
      id,
      name: `spawner-${this.placedSpawners.length + 1}`,
      entityType: "intelligent-cube",
      marker: group,
      picker,
      rimLight: false,
      rimColor: "#ffffff",
      rimIntensity: 0.8,
    });
    this.refreshSpawnerList();
    this.selectSpawner(id);
    this.sceneService.hasChanges.set(true);
  }

  addSpawner(): void {
    const id = `spawner-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const { group, picker } = this.buildSpawnerMarker();
    group.position.set(0, 0, 0);
    this.scene.add(group);
    this.placedSpawners.push({
      id,
      name: `spawner-${this.placedSpawners.length + 1}`,
      entityType: "intelligent-cube",
      marker: group,
      picker,
      rimLight: false,
      rimColor: "#ffffff",
      rimIntensity: 0.8,
    });
    this.refreshSpawnerList();
    this.selectSpawner(id);
    this.sceneService.hasChanges.set(true);
  }

  selectSpawner(id: string | null): void {
    if (id !== null) this.onSpawnerSelected?.();
    this.selectedSpawnerId.set(id);
  }

  updateSpawnerName(name: string): void {
    const s = this.placedSpawners.find((sp) => sp.id === this.selectedSpawnerId());
    if (!s) return;
    s.name = name;
    this.refreshSpawnerList();
    this.sceneService.hasChanges.set(true);
  }

  updateSpawnerEntityType(type: string): void {
    const s = this.placedSpawners.find((sp) => sp.id === this.selectedSpawnerId());
    if (!s) return;
    s.entityType = type;
    this.refreshSpawnerList();
    this.sceneService.hasChanges.set(true);
  }

  updateSpawnerPosition(axis: "x" | "y" | "z", value: number): void {
    const s = this.placedSpawners.find((sp) => sp.id === this.selectedSpawnerId());
    if (!s) return;
    s.marker.position[axis] = value;
    this.refreshSpawnerList();
    this.sceneService.hasChanges.set(true);
  }

  updateSpawnerRotationY(rad: number): void {
    const s = this.placedSpawners.find((sp) => sp.id === this.selectedSpawnerId());
    if (!s) return;
    s.marker.rotation.y = rad;
    this.refreshSpawnerList();
    this.sceneService.hasChanges.set(true);
  }

  updateSpawnerRimLight(enabled: boolean): void {
    const s = this.placedSpawners.find((sp) => sp.id === this.selectedSpawnerId());
    if (!s) return;
    s.rimLight = enabled;
    if (enabled && !s.rimLightObj) {
      s.rimLightObj = this.buildRimLight(s.rimColor, s.rimIntensity);
      s.marker.add(s.rimLightObj);
    } else if (!enabled && s.rimLightObj) {
      s.marker.remove(s.rimLightObj);
      s.rimLightObj.dispose();
      s.rimLightObj = undefined;
    }
    this.refreshSpawnerList();
    this.sceneService.hasChanges.set(true);
  }

  updateSpawnerRimColor(hex: string): void {
    const s = this.placedSpawners.find((sp) => sp.id === this.selectedSpawnerId());
    if (!s) return;
    s.rimColor = hex;
    if (s.rimLightObj) s.rimLightObj.color.set(hex);
    this.refreshSpawnerList();
    this.sceneService.hasChanges.set(true);
  }

  updateSpawnerRimIntensity(value: number): void {
    const s = this.placedSpawners.find((sp) => sp.id === this.selectedSpawnerId());
    if (!s) return;
    s.rimIntensity = value;
    if (s.rimLightObj) s.rimLightObj.intensity = value;
    this.refreshSpawnerList();
    this.sceneService.hasChanges.set(true);
  }

  deleteSelectedSpawner(detachGizmo: () => void): void {
    const id = this.selectedSpawnerId();
    if (!id) return;
    const idx = this.placedSpawners.findIndex((s) => s.id === id);
    if (idx < 0) return;
    const s = this.placedSpawners[idx];
    this.scene.remove(s.marker);
    s.marker.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (mesh.isMesh) mesh.geometry?.dispose();
    });
    this.placedSpawners.splice(idx, 1);
    this.selectedSpawnerId.set(null);
    detachGizmo();
    this.refreshSpawnerList();
    this.sceneService.hasChanges.set(true);
  }

  captureSnapshot(): PlacedSpawnerRecord[] {
    return this.placedSpawners.map((s) => ({
      id: s.id, name: s.name, entityType: s.entityType,
      px: s.marker.position.x, py: s.marker.position.y, pz: s.marker.position.z,
      ry: s.marker.rotation.y,
      rimLight: s.rimLight, rimColor: s.rimColor, rimIntensity: s.rimIntensity,
    }));
  }

  applyHistorySnapshot(records: PlacedSpawnerRecord[]): void {
    const recordMap = new Map(records.map((r) => [r.id, r]));
    const currentMap = new Map(this.placedSpawners.map((s) => [s.id, s]));

    // Remove spawners not in the snapshot.
    for (const s of this.placedSpawners) {
      if (!recordMap.has(s.id)) {
        this.scene.remove(s.marker);
        s.marker.traverse((child) => {
          if ((child as THREE.Mesh).isMesh) (child as THREE.Mesh).geometry?.dispose();
        });
      }
    }
    this.placedSpawners = this.placedSpawners.filter((s) => recordMap.has(s.id));

    // Update existing spawners.
    for (const s of this.placedSpawners) {
      const r = recordMap.get(s.id)!;
      s.marker.position.set(r.px, r.py, r.pz);
      s.marker.rotation.y = r.ry;
      s.name = r.name; s.entityType = r.entityType;
      s.rimLight = r.rimLight; s.rimColor = r.rimColor; s.rimIntensity = r.rimIntensity;
    }

    // Re-add spawners that existed in snapshot but not current scene.
    for (const r of records) {
      if (currentMap.has(r.id)) continue;
      const { group, picker } = this.buildSpawnerMarker();
      group.position.set(r.px, r.py, r.pz);
      group.rotation.y = r.ry;
      this.scene.add(group);
      this.placedSpawners.push({
        id: r.id, name: r.name, entityType: r.entityType,
        marker: group, picker,
        rimLight: r.rimLight, rimColor: r.rimColor, rimIntensity: r.rimIntensity,
      });
    }

    if (!recordMap.has(this.selectedSpawnerId() ?? "")) {
      this.selectedSpawnerId.set(null);
    }
    this.refreshSpawnerList();
  }

  disposeAllSpawners(): void {
    for (const s of this.placedSpawners) {
      this.scene.remove(s.marker);
      s.marker.traverse((child) => {
        const mesh = child as THREE.Mesh;
        if (mesh.isMesh) mesh.geometry?.dispose();
      });
    }
    this.placedSpawners = [];
    this.selectedSpawnerId.set(null);
    this.refreshSpawnerList();
  }

  private buildRimLight(color: string, intensity: number): THREE.DirectionalLight {
    const light = new THREE.DirectionalLight(new THREE.Color(color), intensity);
    // Sit at the model's middle-bottom (local origin) and aim straight up into it.
    light.position.set(0, 0, 0);
    light.target.position.set(0, 1, 0);
    light.add(light.target);
    return light;
  }
}
