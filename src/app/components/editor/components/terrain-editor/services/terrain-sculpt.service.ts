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

  /**
   * When a decal-group texture is active, this holds its outline points
   * (normalized −1…1 in X/Y). The brush ring is rendered as this polygon.
   * Null = use normal round/square shape.
   */
  decalOutlinePoints: THREE.Vector2[] | null = null;

  // ─── Brush Ring ──────────────────────────────────────────────────────────────

  showBrushRing(point: THREE.Vector3): void {
    const radius = this.brushSize() * (this.grid.SIZE / this.grid.currentSegments);
    const shape = this.brushShape();
    const outlineKey = this.decalOutlinePoints ? `decal-${this.decalOutlinePoints.length}` : "";
    const geoKey = `${radius}-${shape}-${outlineKey}`;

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

    // Custom decal polygon outline.
    if (this.decalOutlinePoints && this.decalOutlinePoints.length >= 3) {
      const pts = this.decalOutlinePoints;
      const outer = new THREE.Shape();
      outer.moveTo(pts[0].x * radius, pts[0].y * radius);
      for (let i = 1; i < pts.length; i++) outer.lineTo(pts[i].x * radius, pts[i].y * radius);
      outer.closePath();
      const inner = new THREE.Path();
      inner.moveTo(pts[0].x * (radius - thickness), pts[0].y * (radius - thickness));
      for (let i = 1; i < pts.length; i++) inner.lineTo(pts[i].x * (radius - thickness), pts[i].y * (radius - thickness));
      inner.closePath();
      outer.holes.push(inner);
      return new THREE.ShapeGeometry(outer);
    }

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

  /**
   * Extract a normalized polygon outline from the non-transparent region of a
   * decal image URL. Points are in [-1,1] space. Simplified to ~16 points max.
   */
  async loadDecalOutline(imageUrl: string): Promise<void> {
    try {
      const img = new Image();
      img.crossOrigin = "anonymous";
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error("Failed to load decal image"));
        img.src = imageUrl;
      });

      const SIZE = 64;
      const canvas = document.createElement("canvas");
      canvas.width = SIZE; canvas.height = SIZE;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(img, 0, 0, SIZE, SIZE);
      const data = ctx.getImageData(0, 0, SIZE, SIZE).data;

      // Find bounding box of non-transparent pixels.
      let minX = SIZE, maxX = 0, minY = SIZE, maxY = 0;
      for (let y = 0; y < SIZE; y++) {
        for (let x = 0; x < SIZE; x++) {
          const a = data[(y * SIZE + x) * 4 + 3];
          if (a > 16) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }

      if (minX > maxX || minY > maxY) { this.decalOutlinePoints = null; return; }

      // Build a convex-hull-like polygon by sampling the boundary at 16 angles.
      const N = 16;
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      const pts: THREE.Vector2[] = [];
      for (let i = 0; i < N; i++) {
        const angle = (i / N) * Math.PI * 2;
        const dx = Math.cos(angle);
        const dy = Math.sin(angle);
        // Walk outward from center to find the farthest opaque pixel in this direction.
        let bestR = 0;
        const maxR = Math.max(SIZE, SIZE);
        for (let r = 1; r < maxR; r++) {
          const px = Math.round(cx + dx * r);
          const py = Math.round(cy + dy * r);
          if (px < 0 || px >= SIZE || py < 0 || py >= SIZE) break;
          const a = data[(py * SIZE + px) * 4 + 3];
          if (a > 16) bestR = r;
        }
        if (bestR > 0) {
          // Normalize to [-1, 1] based on the max half-extent.
          const halfW = (maxX - minX) / 2 + 1;
          const halfH = (maxY - minY) / 2 + 1;
          const half = Math.max(halfW, halfH);
          pts.push(new THREE.Vector2((dx * bestR) / half, (dy * bestR) / half));
        } else {
          // Fall back to the bounding circle at this angle.
          pts.push(new THREE.Vector2(dx, dy));
        }
      }
      this.decalOutlinePoints = pts;
      // Invalidate brush ring so it redraws with new shape.
      if (this.brushRing) {
        this.brushRing.userData["geoKey"] = "";
      }
    } catch {
      this.decalOutlinePoints = null;
    }
  }

  clearDecalOutline(): void {
    this.decalOutlinePoints = null;
    if (this.brushRing) this.brushRing.userData["geoKey"] = "";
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
