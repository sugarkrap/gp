import { Injectable, inject, signal } from "@angular/core";
import * as THREE from "three";
import { TerrainSceneService } from "./terrain-scene.service";
import { TerrainGridService } from "./terrain-grid.service";
import { TerrainHistoryService } from "./terrain-history.service";
import { TerrainSplatmapService } from "./terrain-splatmap.service";
import { TerrainSculptService } from "./terrain-sculpt.service";
import { AssetRegistryService } from "../../../../../common/services/asset-registry.service";
import type { PaintBrushType } from "../terrain.types";

@Injectable()
export class TerrainPaintService {
  private readonly scene  = inject(TerrainSceneService);
  private readonly grid   = inject(TerrainGridService);
  private readonly history = inject(TerrainHistoryService);
  private readonly splat  = inject(TerrainSplatmapService);
  private readonly sculpt = inject(TerrainSculptService);
  private readonly registry = inject(AssetRegistryService);

  paintBrushType = signal<PaintBrushType>("paint");

  // ─── Splatmap painting ────────────────────────────────────────────────────

  /**
   * Paint texId into the splatmap at the current mouse position.
   * Auto-assigns the texture to a slot if it isn't yet in any slot.
   */
  paintSplat(e: MouseEvent, texId: string): void {
    const tex = this.registry.textures().find((t) => t.id === texId);
    if (!tex) return;

    const worldPt = this._worldPointAt(e);
    if (!worldPt) return;

    const slot = this.splat.getOrAssignSlot(texId);
    if (slot < 0) return; // all 4 slots taken by other textures

    this.splat.paintSplat(
      worldPt.x, worldPt.z,
      slot,
      this.sculpt.brushSize(),
      this.sculpt.brushStrength(),
      this.sculpt.brushShape(),
    );
    this.scene.hasChanges.set(true);
  }

  eraseAt(e: MouseEvent): void {
    const worldPt = this._worldPointAt(e);
    if (!worldPt) return;

    this.splat.eraseSplat(
      worldPt.x, worldPt.z,
      this.sculpt.brushSize(),
      this.sculpt.brushStrength(),
      this.sculpt.brushShape(),
    );
    this.scene.hasChanges.set(true);
  }

  // ─── Fill / Clear ─────────────────────────────────────────────────────────

  fillAll(texId: string): void {
    const slot = this.splat.getOrAssignSlot(texId);
    if (slot < 0) return;
    this.splat.fillWithSlot(slot);
    this.scene.hasChanges.set(true);
  }

  /** Reset all heights to 0 and clear splatmap. Pushes a snapshot. */
  clearTerrain(): void {
    for (const tile of this.grid.allTiles()) {
      const pos = tile.mesh.geometry.attributes["position"] as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) pos.setY(i, 0);
      pos.needsUpdate = true;
      tile.mesh.geometry.computeVertexNormals();
    }
    this.splat.resetToSlot0();
    this.history.pushSnapshot();
    this.scene.hasChanges.set(true);
  }

  // ─── Private ──────────────────────────────────────────────────────────────

  private _worldPointAt(e: MouseEvent): THREE.Vector3 | null {
    this.scene.setMouse(e);
    this.scene.raycaster.setFromCamera(this.scene.mouse, this.scene.camera);
    const hits = this.scene.raycaster.intersectObjects(this.grid.allTiles().map((t) => t.mesh), false);
    return hits.length ? hits[0].point : null;
  }
}
