import { Injectable, inject, signal } from "@angular/core";
import * as THREE from "three";
import { TerrainSceneService } from "./terrain-scene.service";
import { TerrainGridService } from "./terrain-grid.service";
import { TerrainDecalService } from "./terrain-decal.service";
import type { BrushMode, BrushShape } from "../terrain.types";

@Injectable()
export class TerrainSculptService {
  private readonly scene = inject(TerrainSceneService);
  private readonly grid = inject(TerrainGridService);
  private readonly decal = inject(TerrainDecalService);

  brushSize = signal(4);
  brushStrength = signal(0.5);
  brushMode = signal<BrushMode>("raise");
  brushShape = signal<BrushShape>("round");

  private brushRing: THREE.Mesh | null = null;

  // ─── Brush Ring ──────────────────────────────────────────────────────────────

  showBrushRing(point: THREE.Vector3): void {
    const radius = this.brushSize() * (this.grid.SIZE / this.grid.currentSegments);
    const shape = this.brushShape();
    const geoKey = `${radius}-${shape}`;

    if (!this.brushRing) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0x9b30ff, transparent: true, opacity: 0.9,
        side: THREE.DoubleSide, depthTest: false, depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.buildBrushCursorGeometry(radius, shape), mat);
      mesh.renderOrder = 999;
      mesh.rotation.x = -Math.PI / 2;
      this.scene.scene.add(mesh);
      this.brushRing = mesh;
      this.brushRing.userData["geoKey"] = geoKey;
    } else if (this.brushRing.userData["geoKey"] !== geoKey) {
      this.brushRing.geometry.dispose();
      this.brushRing.geometry = this.buildBrushCursorGeometry(radius, shape);
      this.brushRing.userData["geoKey"] = geoKey;
    }
    this.brushRing.position.set(point.x, point.y + 0.05, point.z);
    this.brushRing.visible = true;
  }

  hideBrushRing(): void {
    if (this.brushRing) this.brushRing.visible = false;
  }

  private buildBrushCursorGeometry(radius: number, shape: BrushShape): THREE.BufferGeometry {
    const thickness = Math.max(0.08, radius * 0.04);
    if (shape === "square") {
      const s = new THREE.Shape();
      s.moveTo(-radius, -radius); s.lineTo(radius, -radius); s.lineTo(radius, radius); s.lineTo(-radius, radius); s.lineTo(-radius, -radius);
      const hole = new THREE.Path();
      const inner = radius - thickness;
      hole.moveTo(-inner, -inner); hole.lineTo(inner, -inner); hole.lineTo(inner, inner); hole.lineTo(-inner, inner); hole.lineTo(-inner, -inner);
      s.holes.push(hole);
      return new THREE.ShapeGeometry(s);
    }
    return new THREE.RingGeometry(radius - thickness, radius, 48);
  }

  // ─── Sculpt ──────────────────────────────────────────────────────────────────

  sculpt(e: MouseEvent): void {
    this.scene.setMouse(e);
    this.scene.raycaster.setFromCamera(this.scene.mouse, this.scene.camera);
    const hits = this.scene.raycaster.intersectObjects(this.grid.allTiles().map((t) => t.mesh), false);
    if (!hits.length) return;

    const worldPoint = hits[0].point;
    const radius = this.brushSize();
    const str = this.brushStrength();
    const mode = this.brushMode();
    const shape = this.brushShape();

    const touchedKeys = new Set<string>();

    for (const tile of this.grid.allTiles()) {
      const localPoint = tile.mesh.worldToLocal(worldPoint.clone());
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
          falloff = 1 - dist / radius;
        } else {
          dist = Math.sqrt(dx * dx + dz * dz);
          if (dist >= radius) continue;
          falloff = Math.pow(1 - dist / radius, 2);
        }
        touched = true;
        const y = pos.getY(i);
        if (mode === "raise") pos.setY(i, y + str * falloff * 0.08);
        else if (mode === "lower") pos.setY(i, y - str * falloff * 0.08);
        else if (mode === "smooth") pos.setY(i, y * (1 - falloff * str * 0.08));
        else if (mode === "flatten") pos.setY(i, y + (localPoint.y - y) * falloff * str * 0.4);
      }
      if (touched) {
        pos.needsUpdate = true;
        tile.mesh.geometry.computeVertexNormals();
        touchedKeys.add(this.grid.tileKey(tile.col, tile.row));
      }
    }

    // Smooth normals across tile seams so lighting is continuous.
    if (touchedKeys.size > 0) this.grid.syncBoundaryNormals(touchedKeys);

    this.decal.updateDecalMeshHeights();
  }

  // ─── Disposal ────────────────────────────────────────────────────────────────

  dispose(): void {
    if (this.brushRing) {
      this.scene.scene.remove(this.brushRing);
      this.brushRing.geometry.dispose();
      (this.brushRing.material as THREE.Material).dispose();
      this.brushRing = null;
    }
  }
}
