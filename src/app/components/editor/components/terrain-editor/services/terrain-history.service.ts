import { Injectable, inject, signal, computed } from "@angular/core";
import * as THREE from "three";
import { TerrainGridService } from "./terrain-grid.service";
import type { PlacedObjectRecord, PlacedSpawnerRecord } from "./terrain-grid.service";

interface TerrainSnapshot {
  heights: Map<string, Float32Array>;
  colors: Map<string, Float32Array>;
  minCol: number;
  maxCol: number;
  minRow: number;
  maxRow: number;
  objects: PlacedObjectRecord[];
  spawners: PlacedSpawnerRecord[];
}

@Injectable()
export class TerrainHistoryService {
  private readonly grid = inject(TerrainGridService);

  private snapshots: TerrainSnapshot[] = [];
  private snapIdx = signal(-1);
  readonly canUndo = computed(() => this.snapIdx() > 0);
  readonly canRedo = computed(() => this.snapIdx() < this.snapshots.length - 1);

  /** Set by the component to capture object/spawner state alongside terrain. */
  snapshotExtras: (() => { objects: PlacedObjectRecord[]; spawners: PlacedSpawnerRecord[] }) | null = null;
  /** Set by the component to restore object/spawner state when a snapshot is applied. */
  applyExtras: ((objects: PlacedObjectRecord[], spawners: PlacedSpawnerRecord[]) => void) | null = null;

  pushSnapshot(): void {
    const heights = new Map<string, Float32Array>();
    const colors = new Map<string, Float32Array>();
    for (const tile of this.grid.allTiles()) {
      const key = this.grid.tileKey(tile.col, tile.row);
      const pos = tile.mesh.geometry.attributes["position"] as THREE.BufferAttribute;
      heights.set(key, new Float32Array(pos.array as Float32Array));
      const col = tile.mesh.geometry.attributes["color"] as THREE.BufferAttribute | undefined;
      if (col) colors.set(key, new Float32Array(col.array as Float32Array));
    }
    const extras = this.snapshotExtras?.() ?? { objects: [], spawners: [] };
    const snap: TerrainSnapshot = {
      heights, colors,
      minCol: this.grid.gridMinCol(), maxCol: this.grid.gridMaxCol(),
      minRow: this.grid.gridMinRow(), maxRow: this.grid.gridMaxRow(),
      ...extras,
    };
    const cut = this.snapIdx() + 1;
    this.snapshots = this.snapshots.slice(0, cut);
    this.snapshots.push(snap);
    if (this.snapshots.length > 60) this.snapshots.shift();
    this.snapIdx.set(this.snapshots.length - 1);
  }

  applySnapshot(snap: TerrainSnapshot): void {
    if (
      snap.minCol !== this.grid.gridMinCol() || snap.maxCol !== this.grid.gridMaxCol() ||
      snap.minRow !== this.grid.gridMinRow() || snap.maxRow !== this.grid.gridMaxRow()
    ) {
      this.grid.buildTileGrid(snap.minCol, snap.maxCol, snap.minRow, snap.maxRow);
    }
    const touchedKeys = new Set<string>();
    for (const tile of this.grid.allTiles()) {
      const key = this.grid.tileKey(tile.col, tile.row);
      const heights = snap.heights.get(key);
      if (heights) {
        const pos = tile.mesh.geometry.attributes["position"] as THREE.BufferAttribute;
        (pos.array as Float32Array).set(heights);
        pos.needsUpdate = true;
        tile.mesh.geometry.computeVertexNormals();
        touchedKeys.add(key);
      }
      const colors = snap.colors.get(key);
      if (colors) {
        const col = tile.mesh.geometry.attributes["color"] as THREE.BufferAttribute | undefined;
        if (col && col.array.length === colors.length) {
          (col.array as Float32Array).set(colors);
          col.needsUpdate = true;
        }
      }
    }
    if (touchedKeys.size > 0) this.grid.syncBoundaryNormals(touchedKeys);
    this.applyExtras?.(snap.objects, snap.spawners);
  }

  undo(): void {
    if (!this.canUndo()) return;
    this.snapIdx.update((i) => i - 1);
    this.applySnapshot(this.snapshots[this.snapIdx()]);
  }

  redo(): void {
    if (!this.canRedo()) return;
    this.snapIdx.update((i) => i + 1);
    this.applySnapshot(this.snapshots[this.snapIdx()]);
  }

  resetHistory(): void {
    this.snapshots = [];
    this.snapIdx.set(-1);
  }
}
