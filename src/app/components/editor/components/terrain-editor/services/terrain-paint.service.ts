import { Injectable, inject, signal } from "@angular/core";
import * as THREE from "three";
import { TerrainSceneService } from "./terrain-scene.service";
import { TerrainGridService } from "./terrain-grid.service";
import { TerrainHistoryService } from "./terrain-history.service";
import { TerrainDecalService } from "./terrain-decal.service";
import { TerrainSculptService } from "./terrain-sculpt.service";
import { AssetRegistryService } from "../../../../../common/services/asset-registry.service";
import type { PaintBrushType } from "../terrain.types";

@Injectable()
export class TerrainPaintService {
  private readonly scene = inject(TerrainSceneService);
  private readonly grid = inject(TerrainGridService);
  private readonly history = inject(TerrainHistoryService);
  private readonly decal = inject(TerrainDecalService);
  private readonly sculpt = inject(TerrainSculptService);
  private readonly registry = inject(AssetRegistryService);

  paintBrushType = signal<PaintBrushType>("paint");

  // ─── Vertex Color Painting ───────────────────────────────────────────────────

  paintColors(e: MouseEvent, texId: string): void {
    const tex = this.registry.textures().find((t) => t.id === texId);
    if (!tex || tex.url) return;

    this.scene.setMouse(e);
    this.scene.raycaster.setFromCamera(this.scene.mouse, this.scene.camera);
    const hits = this.scene.raycaster.intersectObjects(this.grid.allTiles().map((t) => t.mesh), false);
    if (!hits.length) return;

    const worldPoint = hits[0].point;
    const [r, g, b] = this.hexToRgb(tex.color);
    const radius = this.sculpt.brushSize();
    const str = this.sculpt.brushStrength();
    const shape = this.sculpt.brushShape();

    for (const tile of this.grid.allTiles()) {
      const localPoint = tile.mesh.worldToLocal(worldPoint.clone());
      const colors = tile.mesh.geometry.attributes["color"] as THREE.BufferAttribute;
      const pos = tile.mesh.geometry.attributes["position"] as THREE.BufferAttribute;
      let touched = false;

      for (let i = 0; i < pos.count; i++) {
        const dx = pos.getX(i) - localPoint.x;
        const dz = pos.getZ(i) - localPoint.z;
        let dist: number;
        let falloff: number;
        if (shape === "square") {
          dist = Math.max(Math.abs(dx), Math.abs(dz));
          if (dist >= radius) continue;
          falloff = (1 - dist / radius) * str;
        } else {
          dist = Math.sqrt(dx * dx + dz * dz);
          if (dist >= radius) continue;
          falloff = Math.pow(1 - dist / radius, 2) * str;
        }
        touched = true;
        colors.setXYZ(
          i,
          colors.getX(i) + (r - colors.getX(i)) * falloff,
          colors.getY(i) + (g - colors.getY(i)) * falloff,
          colors.getZ(i) + (b - colors.getZ(i)) * falloff,
        );
      }
      if (touched) colors.needsUpdate = true;
    }
  }

  eraseAt(e: MouseEvent): void {
    // Erase canvas decal layer first (primary painting system).
    this.decal.eraseDecalAtPoint(e.clientX, e.clientY, this.sculpt.brushSize(), this.sculpt.brushStrength());

    // Also reset vertex colors to white (for color-decal vertex painting).
    this.scene.setMouse(e);
    this.scene.raycaster.setFromCamera(this.scene.mouse, this.scene.camera);
    const hits = this.scene.raycaster.intersectObjects(this.grid.allTiles().map((t) => t.mesh), false);
    if (!hits.length) return;

    const worldPoint = hits[0].point;
    const radius = this.sculpt.brushSize();
    const str = this.sculpt.brushStrength();
    const shape = this.sculpt.brushShape();

    for (const tile of this.grid.allTiles()) {
      const localPoint = tile.mesh.worldToLocal(worldPoint.clone());
      const colors = tile.mesh.geometry.attributes["color"] as THREE.BufferAttribute;
      const pos = tile.mesh.geometry.attributes["position"] as THREE.BufferAttribute;
      let touched = false;

      for (let i = 0; i < pos.count; i++) {
        const dx = pos.getX(i) - localPoint.x;
        const dz = pos.getZ(i) - localPoint.z;
        let dist: number;
        let falloff: number;
        if (shape === "square") {
          dist = Math.max(Math.abs(dx), Math.abs(dz));
          if (dist >= radius) continue;
          falloff = (1 - dist / radius) * str;
        } else {
          dist = Math.sqrt(dx * dx + dz * dz);
          if (dist >= radius) continue;
          falloff = Math.pow(1 - dist / radius, 2) * str;
        }
        touched = true;
        colors.setXYZ(
          i,
          colors.getX(i) + (1 - colors.getX(i)) * falloff,
          colors.getY(i) + (1 - colors.getY(i)) * falloff,
          colors.getZ(i) + (1 - colors.getZ(i)) * falloff,
        );
      }
      if (touched) colors.needsUpdate = true;
    }
  }

  // ─── Tile Texture Painting ───────────────────────────────────────────────────

  paintTexture(e: MouseEvent, texId: string): void {
    const tex = this.registry.textures().find((t) => t.id === texId);
    if (!tex || !tex.url) return;

    this.scene.setMouse(e);
    this.scene.raycaster.setFromCamera(this.scene.mouse, this.scene.camera);
    const hits = this.scene.raycaster.intersectObjects(this.grid.allTiles().map((t) => t.mesh), false);
    if (!hits.length) return;

    const hitMesh = hits[0].object as THREE.Mesh;
    const tile = this.grid.allTiles().find((t) => t.mesh === hitMesh);
    if (!tile) return;

    this.grid.applyTileTexture(tile, tex);
    this.scene.hasChanges.set(true);
  }

  // ─── Decal Painting ──────────────────────────────────────────────────────────

  paintDecal(e: MouseEvent, texId: string): void {
    this.decal.paintDecalAtPoint(e.clientX, e.clientY, texId, this.sculpt.brushSize(), this.sculpt.brushStrength());
  }

  paintDecalAt(clientX: number, clientY: number, texId: string): void {
    this.decal.paintDecalAtPoint(clientX, clientY, texId, this.sculpt.brushSize(), this.sculpt.brushStrength());
  }

  resetDecalStroke(): void {
    this.decal.resetDecalStroke();
  }

  preloadTextureImages(texId: string): void {
    this.decal.preloadTextureImages(texId);
  }

  // ─── Fill / Clear ────────────────────────────────────────────────────────────

  fillAll(texId: string): void {
    const tex = this.registry.textures().find((t) => t.id === texId);
    if (!tex) return;
    const isReal = !!tex.url;
    const [r, g, b] = this.hexToRgb(tex.color);
    for (const tile of this.grid.allTiles()) {
      const colors = tile.mesh.geometry.attributes["color"] as THREE.BufferAttribute;
      if (isReal) {
        colors.array.fill(1);
        this.grid.applyTileTexture(tile, tex);
      } else {
        for (let i = 0; i < colors.count; i++) colors.setXYZ(i, r, g, b);
        this.grid.clearTileTexture(tile);
      }
      colors.needsUpdate = true;
    }
    this.scene.hasChanges.set(true);
  }

  /** Reset all heights to 0 and vertex colors to white. Pushes a snapshot. */
  clearTerrain(): void {
    for (const tile of this.grid.allTiles()) {
      const pos = tile.mesh.geometry.attributes["position"] as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) pos.setY(i, 0);
      pos.needsUpdate = true;
      tile.mesh.geometry.computeVertexNormals();
      const colors = tile.mesh.geometry.attributes["color"] as THREE.BufferAttribute;
      if (colors) { colors.array.fill(1); colors.needsUpdate = true; }
    }
    this.history.pushSnapshot();
    this.scene.hasChanges.set(true);
  }

  // ─── Utility ─────────────────────────────────────────────────────────────────

  hexToRgb(hex: string): [number, number, number] {
    const n = parseInt(hex.replace("#", ""), 16);
    return [((n >> 16) & 0xff) / 255, ((n >> 8) & 0xff) / 255, (n & 0xff) / 255];
  }
}
