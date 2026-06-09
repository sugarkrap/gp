import { Injectable, inject, signal, computed } from "@angular/core";
import * as THREE from "three";
import { TerrainSceneService } from "./terrain-scene.service";
import { AssetRegistryService } from "../../../../../common/services/asset-registry.service";
import type { GameTexture } from "../../../../../common/models/texture.model";
import type { TerrainTile } from "../terrain.types";

export interface PlacedObjectRecord {
  id: string;
  defId: string;
  name: string;
  type: string;
  category: string;
  kind: string;
  px: number;
  py: number;
  pz: number;
  rx: number;
  ry: number;
  rz: number;
  sx: number;
  sy: number;
  sz: number;
  color: string;
  textureId: string | null;
  intensity: number;
  lightRange?: number;
  rimLight: boolean;
  rimColor: string;
  rimIntensity: number;
  shadow: boolean;
  shadowColor: string;
  shadowDirection: number;
  shadowOpacity: number;
  shadowDistance: number;
  shadowBaked: boolean;
  shadowBlur: number;
  shadowType?: "simple" | "teardrop";
  shadowAutoDirection?: boolean;
  shadowLightId?: string | null;
  animationId?: string;
  animationClip?: string;
  propCameraId?: string | null;
  propAnimationId?: string;
  fusedAnimationIds?: string[];
  physicsPosition?: boolean;
  physicsRotation?: boolean;
  physicsWeight?: number;
}

export interface PlacedSpawnerRecord {
  id: string;
  name: string;
  entityType: string;
  px: number;
  py: number;
  pz: number;
  ry: number;
  rimLight: boolean;
  rimColor: string;
  rimIntensity: number;
}

@Injectable()
export class TerrainGridService {
  private readonly scene = inject(TerrainSceneService);
  readonly registry = inject(AssetRegistryService);

  readonly SIZE = 20;
  currentSegments = 64;

  tiles = new Map<string, TerrainTile>();
  previewMeshes: THREE.Mesh[] = [];

  private edgeArrows: Array<{
    dir: "left" | "right" | "top" | "bottom";
    mesh: THREE.Mesh;
  }> = [];
  private hoveredArrow: THREE.Mesh | null = null;

  readonly gridMinCol = signal(0);
  readonly gridMaxCol = signal(0);
  readonly gridMinRow = signal(0);
  readonly gridMaxRow = signal(0);
  readonly gridCols = computed(() => this.gridMaxCol() - this.gridMinCol() + 1);
  readonly gridRows = computed(() => this.gridMaxRow() - this.gridMinRow() + 1);

  wireframe = signal(false);
  gridVisible = signal(false);

  private readonly loader = new THREE.TextureLoader();
  private readonly texCache = new Map<string, THREE.Texture>();

  /** Cached flat array of tile meshes for raycasting. Null = rebuild on next use. */
  _tileMeshCache: THREE.Mesh[] | null = null;

  // ─── Tiles ──────────────────────────────────────────────────────────────────

  tileKey(col: number, row: number): string {
    return `${col},${row}`;
  }

  allTiles(): TerrainTile[] {
    return Array.from(this.tiles.values()).sort((a, b) =>
      a.row !== b.row ? a.row - b.row : a.col - b.col,
    );
  }

  getTerrainHeight(x: number, z: number): number {
    const half = this.SIZE / 2;
    const col = Math.floor((x + half) / this.SIZE);
    const row = Math.floor((z + half) / this.SIZE);
    const tile = this.tiles.get(this.tileKey(col, row));
    if (!tile) return 0;

    const pos = tile.mesh.geometry.attributes["position"] as THREE.BufferAttribute;
    const segs = this.currentSegments;
    const step = this.SIZE / segs;
    const lx = x - col * this.SIZE;
    const lz = z - row * this.SIZE;
    const gx = (lx + half) / step;
    const gz = (lz + half) / step;
    const ix = Math.max(0, Math.min(segs - 1, Math.floor(gx)));
    const iz = Math.max(0, Math.min(segs - 1, Math.floor(gz)));
    const fx = Math.max(0, Math.min(1, gx - ix));
    const fz = Math.max(0, Math.min(1, gz - iz));
    const stride = segs + 1;
    const y00 = pos.getY(iz * stride + ix);
    const y10 = pos.getY(iz * stride + ix + 1);
    const y01 = pos.getY((iz + 1) * stride + ix);
    const y11 = pos.getY((iz + 1) * stride + ix + 1);
    return y00 * (1 - fx) * (1 - fz) + y10 * fx * (1 - fz) + y01 * (1 - fx) * fz + y11 * fx * fz;
  }

  buildTileGrid(minCol: number, maxCol: number, minRow: number, maxRow: number): void {
    this.disposeEdgeArrows();
    for (const tile of this.allTiles()) this.disposeTile(tile);
    this.tiles.clear();
    this._tileMeshCache = null;
    this.gridMinCol.set(minCol);
    this.gridMaxCol.set(maxCol);
    this.gridMinRow.set(minRow);
    this.gridMaxRow.set(maxRow);
    for (let row = minRow; row <= maxRow; row++) {
      for (let col = minCol; col <= maxCol; col++) {
        this.tiles.set(this.tileKey(col, row), this.buildTile(col, row));
      }
    }
    if (this.wireframe())
      for (const t of this.allTiles()) t.mesh.material.wireframe = true;
    this.updateEdgeArrows();
  }

  buildTile(col: number, row: number): TerrainTile {
    const { scene } = this.scene;
    const offsetX = col * this.SIZE;
    const offsetZ = row * this.SIZE;
    const segs = this.currentSegments;

    const geo = new THREE.PlaneGeometry(this.SIZE, this.SIZE, segs, segs);
    geo.rotateX(-Math.PI / 2);
    const count = geo.attributes["position"].count;
    const colours = new Float32Array(count * 3).fill(1);
    geo.setAttribute("color", new THREE.BufferAttribute(colours, 3));

    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.85,
      metalness: 0,
      vertexColors: true,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(offsetX, 0, offsetZ);
    mesh.receiveShadow = true;
    mesh.castShadow = true;

    const defTex = this.defaultGroundTexture();
    if (defTex?.url) {
      mat.map = this.getTexture(defTex.url);
      if (defTex.normalUrl) {
        mat.normalMap = this.getTexture(defTex.normalUrl, true);
        mat.normalScale.set(0.5, 0.5);
      }
      if (defTex.roughnessUrl)
        mat.roughnessMap = this.getTexture(defTex.roughnessUrl, true);
      mat.needsUpdate = true;
      mesh.userData["textureId"] = defTex.id;
    }

    scene.add(mesh);

    const grid = new THREE.GridHelper(this.SIZE, segs, 0x334466, 0x223355);
    grid.position.set(offsetX, 0, offsetZ);
    grid.visible = this.gridVisible();
    scene.add(grid);

    return { col, row, mesh, grid };
  }

  disposeTile(tile: TerrainTile): void {
    const { scene } = this.scene;
    scene.remove(tile.mesh);
    tile.mesh.geometry.dispose();
    tile.mesh.material.dispose();
    scene.remove(tile.grid);
    tile.grid.geometry.dispose();
    (tile.grid.material as THREE.Material).dispose();
  }

  /** Expand the grid in one direction. Caller is responsible for pushing a snapshot. */
  expandGrid(dir: "left" | "right" | "top" | "bottom"): void {
    this.disposeEdgeArrows();
    const existingKeys = new Set(this.tiles.keys());
    const addTile = (col: number, row: number) => {
      const tile = this.buildTile(col, row);
      this.tiles.set(this.tileKey(col, row), tile);
      this._tileMeshCache = null;
      this.syncNewTileEdges(tile, existingKeys);
    };
    const buildCol = (col: number) => {
      for (let row = this.gridMinRow(); row <= this.gridMaxRow(); row++) addTile(col, row);
    };
    const buildRow = (row: number) => {
      for (let col = this.gridMinCol(); col <= this.gridMaxCol(); col++) addTile(col, row);
    };

    if (dir === "right") { this.gridMaxCol.update((v) => v + 1); buildCol(this.gridMaxCol()); }
    if (dir === "left") { this.gridMinCol.update((v) => v - 1); buildCol(this.gridMinCol()); }
    if (dir === "bottom") { this.gridMaxRow.update((v) => v + 1); buildRow(this.gridMaxRow()); }
    if (dir === "top") { this.gridMinRow.update((v) => v - 1); buildRow(this.gridMinRow()); }

    if (this.wireframe())
      for (const t of this.allTiles()) t.mesh.material.wireframe = true;
    this.updateEdgeArrows();
    this.scene.hasChanges.set(true);
  }

  private syncNewTileEdges(tile: TerrainTile, existingKeys: ReadonlySet<string>): void {
    const n = this.currentSegments;
    const pos = tile.mesh.geometry.attributes["position"] as THREE.BufferAttribute;
    let dirty = false;

    const neighborPos = (col: number, row: number): THREE.BufferAttribute | null => {
      const key = this.tileKey(col, row);
      if (!existingKeys.has(key)) return null;
      const t = this.tiles.get(key);
      return t ? (t.mesh.geometry.attributes["position"] as THREE.BufferAttribute) : null;
    };

    const lp = neighborPos(tile.col - 1, tile.row);
    if (lp) { for (let i = 0; i <= n; i++) pos.setY(i * (n + 1), lp.getY(i * (n + 1) + n)); dirty = true; }
    const rp = neighborPos(tile.col + 1, tile.row);
    if (rp) { for (let i = 0; i <= n; i++) pos.setY(i * (n + 1) + n, rp.getY(i * (n + 1))); dirty = true; }
    const tp = neighborPos(tile.col, tile.row - 1);
    if (tp) { for (let j = 0; j <= n; j++) pos.setY(j, tp.getY(n * (n + 1) + j)); dirty = true; }
    const bp = neighborPos(tile.col, tile.row + 1);
    if (bp) { for (let j = 0; j <= n; j++) pos.setY(n * (n + 1) + j, bp.getY(j)); dirty = true; }

    if (dirty) { pos.needsUpdate = true; tile.mesh.geometry.computeVertexNormals(); }
  }

  // ─── Edge Arrows ─────────────────────────────────────────────────────────────

  updateEdgeArrows(): void {
    this.disposeEdgeArrows();
    const S = this.SIZE;
    const midX = ((this.gridMinCol() + this.gridMaxCol()) / 2) * S;
    const midZ = ((this.gridMinRow() + this.gridMaxRow()) / 2) * S;
    const gap = S * 0.7;

    const shape = new THREE.Shape();
    shape.moveTo(2.2, 0); shape.lineTo(-1.4, 2.0); shape.lineTo(-0.7, 0); shape.lineTo(-1.4, -2.0); shape.closePath();

    const mat = new THREE.MeshBasicMaterial({ color: 0x4ade80, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false });
    const configs: Array<{ dir: "left" | "right" | "top" | "bottom"; x: number; z: number; rotY: number }> = [
      { dir: "right", x: this.gridMaxCol() * S + gap, z: midZ, rotY: 0 },
      { dir: "left", x: this.gridMinCol() * S - gap, z: midZ, rotY: Math.PI },
      { dir: "bottom", x: midX, z: this.gridMaxRow() * S + gap, rotY: -Math.PI / 2 },
      { dir: "top", x: midX, z: this.gridMinRow() * S - gap, rotY: Math.PI / 2 },
    ];

    for (const cfg of configs) {
      const geo = new THREE.ShapeGeometry(shape);
      geo.rotateX(-Math.PI / 2);
      const mesh = new THREE.Mesh(geo, mat.clone());
      mesh.position.set(cfg.x, 0.5, cfg.z);
      mesh.rotation.y = cfg.rotY;
      this.scene.scene.add(mesh);
      this.edgeArrows.push({ dir: cfg.dir, mesh });
    }
  }

  disposeEdgeArrows(): void {
    for (const a of this.edgeArrows) {
      this.scene.scene.remove(a.mesh);
      a.mesh.geometry.dispose();
      (a.mesh.material as THREE.Material).dispose();
    }
    this.edgeArrows = [];
  }

  updateArrowHover(e: MouseEvent): THREE.Vector3 | null {
    if (!this.edgeArrows.length) { this.clearArrowHover(); return null; }
    this.scene.setMouse(e);
    this.scene.raycaster.setFromCamera(this.scene.mouse, this.scene.camera);
    const hits = this.scene.raycaster.intersectObjects(this.edgeArrows.map((a) => a.mesh), false);
    const mesh = hits.length ? (hits[0].object as THREE.Mesh) : null;

    if (mesh === this.hoveredArrow) return mesh ? mesh.getWorldPosition(new THREE.Vector3()) : null;
    this.clearArrowHover();
    if (mesh) {
      this.hoveredArrow = mesh;
      (mesh.material as THREE.MeshBasicMaterial).opacity = 1;
      (mesh.material as THREE.MeshBasicMaterial).color.set(0x86efac);
      mesh.scale.setScalar(1.25);
      return mesh.getWorldPosition(new THREE.Vector3());
    }
    return null;
  }

  clearArrowHover(): void {
    if (!this.hoveredArrow) return;
    (this.hoveredArrow.material as THREE.MeshBasicMaterial).opacity = 0.9;
    (this.hoveredArrow.material as THREE.MeshBasicMaterial).color.set(0x4ade80);
    this.hoveredArrow.scale.setScalar(1);
    this.hoveredArrow = null;
  }

  /** Returns true and triggers expandGrid if an arrow was clicked. Caller pushes snapshot. */
  tryPickArrow(e: MouseEvent): "left" | "right" | "top" | "bottom" | null {
    if (!this.edgeArrows.length) return null;
    this.scene.setMouse(e);
    this.scene.raycaster.setFromCamera(this.scene.mouse, this.scene.camera);
    const hits = this.scene.raycaster.intersectObjects(this.edgeArrows.map((a) => a.mesh), false);
    if (!hits.length) return null;
    const arrow = this.edgeArrows.find((a) => a.mesh === hits[0].object);
    return arrow ? arrow.dir : null;
  }

  // ─── LOD Preview ─────────────────────────────────────────────────────────────

  setPreviewLod(seg: number | null): void {
    for (const m of this.previewMeshes) {
      this.scene.scene.remove(m);
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
    this.previewMeshes = [];

    const allTiles = this.allTiles();
    if (seg === null || seg === this.currentSegments) {
      for (const tile of allTiles) {
        tile.mesh.visible = true;
        tile.grid.visible = this.gridVisible();
      }
      if (seg === null) return;
    }
    if (seg === null) return;

    for (const tile of allTiles) {
      const pos = tile.mesh.geometry.attributes["position"] as THREE.BufferAttribute;
      const src = new Float32Array(pos.count);
      for (let i = 0; i < pos.count; i++) src[i] = pos.getY(i);
      const heights = seg === this.currentSegments ? src : this.downsampleHeights(src, this.currentSegments, seg);

      const geo = new THREE.PlaneGeometry(this.SIZE, this.SIZE, seg, seg);
      geo.rotateX(-Math.PI / 2);
      const ppos = geo.attributes["position"] as THREE.BufferAttribute;
      for (let i = 0; i < ppos.count; i++) ppos.setY(i, heights[i]);
      ppos.needsUpdate = true;
      geo.computeVertexNormals();

      const srcColors = tile.mesh.geometry.attributes["color"] as THREE.BufferAttribute;
      const hasColors = !!srcColors;
      if (srcColors) {
        const colors = seg === this.currentSegments ? new Float32Array(srcColors.array) : this.downsampleColors(srcColors, this.currentSegments, seg);
        geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
      }

      const srcMat = tile.mesh.material;
      const mat = new THREE.MeshStandardMaterial({
        color: srcMat.color.clone(), roughness: srcMat.roughness, metalness: srcMat.metalness,
        map: srcMat.map, normalMap: srcMat.normalMap, roughnessMap: srcMat.roughnessMap,
        vertexColors: hasColors, wireframe: srcMat.wireframe,
      });
      if (srcMat.normalMap) mat.normalScale.copy(srcMat.normalScale);
      const preview = new THREE.Mesh(geo, mat);
      preview.position.copy(tile.mesh.position);
      preview.receiveShadow = true;
      this.scene.scene.add(preview);
      this.previewMeshes.push(preview);
      tile.mesh.visible = false;
      tile.grid.visible = false;
    }
  }

  downsampleHeights(src: Float32Array, srcSeg: number, dstSeg: number): Float32Array {
    const step = srcSeg / dstSeg;
    const out = new Float32Array((dstSeg + 1) * (dstSeg + 1));
    for (let row = 0; row <= dstSeg; row++)
      for (let col = 0; col <= dstSeg; col++)
        out[row * (dstSeg + 1) + col] = src[Math.round(row * step) * (srcSeg + 1) + Math.round(col * step)];
    return out;
  }

  downsampleColors(src: THREE.BufferAttribute, srcSeg: number, dstSeg: number): Float32Array {
    const step = srcSeg / dstSeg;
    const out = new Float32Array((dstSeg + 1) * (dstSeg + 1) * 3);
    for (let row = 0; row <= dstSeg; row++) {
      for (let col = 0; col <= dstSeg; col++) {
        const srcIdx = (Math.round(row * step) * (srcSeg + 1) + Math.round(col * step)) * 3;
        const dstIdx = (row * (dstSeg + 1) + col) * 3;
        out[dstIdx] = src.array[srcIdx];
        out[dstIdx + 1] = src.array[srcIdx + 1];
        out[dstIdx + 2] = src.array[srcIdx + 2];
      }
    }
    return out;
  }

  // ─── Viewport Toggles ────────────────────────────────────────────────────────

  toggleWireframe(): void {
    const next = !this.wireframe();
    this.wireframe.set(next);
    for (const tile of this.allTiles()) tile.mesh.material.wireframe = next;
  }

  toggleGrid(): void {
    const next = !this.gridVisible();
    this.gridVisible.set(next);
    for (const tile of this.allTiles()) tile.grid.visible = next;
  }

  // ─── Texture helpers ─────────────────────────────────────────────────────────

  private defaultGroundTexture(): GameTexture | undefined {
    const textures = this.registry.textures();
    return textures.find((t) => t.id.startsWith("tex-ground034")) ?? textures.find((t) => !!t.url);
  }

  getTexture(url: string, linear = false): THREE.Texture {
    const key = linear ? url + ":l" : url;
    let tex = this.texCache.get(key);
    if (!tex) {
      tex = this.loader.load(url);
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(4, 4);
      if (linear) tex.colorSpace = THREE.NoColorSpace;
      this.texCache.set(key, tex);
    }
    return tex;
  }

  applyTileTexture(tile: TerrainTile, tex: { id: string; url?: string; normalUrl?: string; roughnessUrl?: string }): void {
    if (!tex.url) return;
    tile.mesh.material.map = this.getTexture(tex.url);
    tile.mesh.material.normalMap = tex.normalUrl ? this.getTexture(tex.normalUrl, true) : null;
    if (tex.normalUrl) tile.mesh.material.normalScale.set(0.5, 0.5);
    tile.mesh.material.roughnessMap = tex.roughnessUrl ? this.getTexture(tex.roughnessUrl, true) : null;
    tile.mesh.material.needsUpdate = true;
    tile.mesh.userData["textureId"] = tex.id;
  }

  clearTileTexture(tile: TerrainTile): void {
    tile.mesh.material.map = null;
    tile.mesh.material.normalMap = null;
    tile.mesh.material.roughnessMap = null;
    tile.mesh.material.needsUpdate = true;
    delete tile.mesh.userData["textureId"];
  }

  // ─── Normal sync ─────────────────────────────────────────────────────────────

  /**
   * After sculpting, the shared edge vertices of adjacent tiles have normals
   * computed independently from only their own tile's faces. This averages the
   * normals across each seam so lighting is continuous across tile boundaries.
   *
   * Call this once after all tiles have already had computeVertexNormals() run.
   */
  syncBoundaryNormals(touchedKeys: ReadonlySet<string>): void {
    const n = this.currentSegments;
    const stride = n + 1;

    const syncEdge = (
      normA: THREE.BufferAttribute,
      normB: THREE.BufferAttribute,
      idxA: number,
      idxB: number,
    ) => {
      const ax = normA.getX(idxA), ay = normA.getY(idxA), az = normA.getZ(idxA);
      const bx = normB.getX(idxB), by = normB.getY(idxB), bz = normB.getZ(idxB);
      // Average and re-normalise.
      let ex = ax + bx, ey = ay + by, ez = az + bz;
      const len = Math.sqrt(ex * ex + ey * ey + ez * ez) || 1;
      ex /= len; ey /= len; ez /= len;
      normA.setXYZ(idxA, ex, ey, ez);
      normB.setXYZ(idxB, ex, ey, ez);
    };

    for (const key of touchedKeys) {
      const [col, row] = key.split(",").map(Number);
      const tileA = this.tiles.get(key);
      if (!tileA) continue;
      const normA = tileA.mesh.geometry.attributes["normal"] as THREE.BufferAttribute | undefined;
      if (!normA) continue;

      // Right seam: col n of tileA ↔ col 0 of right neighbour.
      const tileR = this.tiles.get(this.tileKey(col + 1, row));
      if (tileR) {
        const normR = tileR.mesh.geometry.attributes["normal"] as THREE.BufferAttribute | undefined;
        if (normR) {
          for (let i = 0; i <= n; i++) syncEdge(normA, normR, i * stride + n, i * stride);
          normR.needsUpdate = true;
        }
      }

      // Bottom seam: row n of tileA ↔ row 0 of bottom neighbour.
      const tileD = this.tiles.get(this.tileKey(col, row + 1));
      if (tileD) {
        const normD = tileD.mesh.geometry.attributes["normal"] as THREE.BufferAttribute | undefined;
        if (normD) {
          for (let j = 0; j <= n; j++) syncEdge(normA, normD, n * stride + j, j);
          normD.needsUpdate = true;
        }
      }

      normA.needsUpdate = true;
    }
  }

  // ─── Disposal ────────────────────────────────────────────────────────────────

  dispose(): void {
    this.disposeEdgeArrows();
    for (const tile of this.allTiles()) this.disposeTile(tile);
    this.tiles.clear();
    this._tileMeshCache = null;
    for (const m of this.previewMeshes) {
      this.scene.scene.remove(m);
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
    this.previewMeshes = [];
    for (const t of this.texCache.values()) t.dispose();
    this.texCache.clear();
  }
}
