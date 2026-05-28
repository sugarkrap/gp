import { Injectable, inject, signal, computed } from "@angular/core";
import * as THREE from "three";
import { TerrainSceneService } from "./terrain-scene.service";
import { AssetRegistryService } from "../../../../../common/services/asset-registry.service";
import type { TerrainTile } from "../terrain.types";
import type { BrushMode } from "../terrain.types";

@Injectable()
export class TerrainTilesService {
  private readonly scene = inject(TerrainSceneService);
  private readonly registry = inject(AssetRegistryService);

  readonly SIZE = 20;
  currentSegments = 64;

  tiles = new Map<string, TerrainTile>();
  previewMeshes: THREE.Mesh[] = [];

  private edgeArrows: Array<{ dir: "left" | "right" | "top" | "bottom"; mesh: THREE.Mesh }> = [];

  readonly gridMinCol = signal(0);
  readonly gridMaxCol = signal(0);
  readonly gridMinRow = signal(0);
  readonly gridMaxRow = signal(0);
  readonly gridCols = computed(() => this.gridMaxCol() - this.gridMinCol() + 1);
  readonly gridRows = computed(() => this.gridMaxRow() - this.gridMinRow() + 1);

  brushSize = signal(4);
  brushStrength = signal(0.5);
  brushMode = signal<BrushMode>("raise");
  wireframe = signal(false);

  private snapshots: Map<string, Float32Array>[] = [];
  private snapIdx = signal(-1);
  readonly canUndo = computed(() => this.snapIdx() > 0);
  readonly canRedo = computed(() => this.snapIdx() < this.snapshots.length - 1);

  private readonly loader = new THREE.TextureLoader();
  private readonly texCache = new Map<string, THREE.Texture>();

  // ─── Tiles ───────────────────────────────────────────────────────────────────

  tileKey(col: number, row: number): string {
    return `${col},${row}`;
  }

  allTiles(): TerrainTile[] {
    return Array.from(this.tiles.values()).sort((a, b) =>
      a.row !== b.row ? a.row - b.row : a.col - b.col,
    );
  }

  buildTileGrid(minCol: number, maxCol: number, minRow: number, maxRow: number): void {
    this.disposeEdgeArrows();
    for (const tile of this.allTiles()) this.disposeTile(tile);
    this.tiles.clear();
    this.gridMinCol.set(minCol);
    this.gridMaxCol.set(maxCol);
    this.gridMinRow.set(minRow);
    this.gridMaxRow.set(maxRow);
    for (let row = minRow; row <= maxRow; row++) {
      for (let col = minCol; col <= maxCol; col++) {
        this.tiles.set(this.tileKey(col, row), this.buildTile(col, row));
      }
    }
    if (this.wireframe()) for (const t of this.allTiles()) t.mesh.material.wireframe = true;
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

    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0, vertexColors: true });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(offsetX, 0, offsetZ);
    mesh.receiveShadow = true;
    mesh.castShadow = true;

    const defTex = this.registry.textures().find((t) => t.id === "tex-ground034");
    if (defTex?.url) {
      mat.map = this.getTexture(defTex.url);
      if (defTex.normalUrl) {
        mat.normalMap = this.getTexture(defTex.normalUrl, true);
        mat.normalScale.set(0.5, 0.5);
      }
      if (defTex.roughnessUrl) mat.roughnessMap = this.getTexture(defTex.roughnessUrl, true);
      mat.needsUpdate = true;
    }

    scene.add(mesh);

    const grid = new THREE.GridHelper(this.SIZE, segs, 0x334466, 0x223355);
    grid.position.set(offsetX, 0, offsetZ);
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

  expandGrid(dir: "left" | "right" | "top" | "bottom"): void {
    this.disposeEdgeArrows();
    const existingKeys = new Set(this.tiles.keys());
    const addTile = (col: number, row: number) => {
      const tile = this.buildTile(col, row);
      this.tiles.set(this.tileKey(col, row), tile);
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

    if (this.wireframe()) for (const t of this.allTiles()) t.mesh.material.wireframe = true;
    this.snapshots = [];
    this.snapIdx.set(-1);
    this.pushSnapshot();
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

  private updateEdgeArrows(): void {
    this.disposeEdgeArrows();
    const S = this.SIZE;
    const midX = ((this.gridMinCol() + this.gridMaxCol()) / 2) * S;
    const midZ = ((this.gridMinRow() + this.gridMaxRow()) / 2) * S;
    const gap = S * 0.7;

    const shape = new THREE.Shape();
    shape.moveTo(2.2, 0);
    shape.lineTo(-1.4, 2.0);
    shape.lineTo(-0.7, 0);
    shape.lineTo(-1.4, -2.0);
    shape.closePath();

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

  tryPickArrow(e: MouseEvent): boolean {
    if (!this.edgeArrows.length) return false;
    this.scene.setMouse(e);
    this.scene.raycaster.setFromCamera(this.scene.mouse, this.scene.camera);
    const hits = this.scene.raycaster.intersectObjects(this.edgeArrows.map((a) => a.mesh), false);
    if (!hits.length) return false;
    const arrow = this.edgeArrows.find((a) => a.mesh === hits[0].object);
    if (!arrow) return false;
    this.expandGrid(arrow.dir);
    return true;
  }

  // ─── History ─────────────────────────────────────────────────────────────────

  pushSnapshot(): void {
    const snap = new Map<string, Float32Array>();
    for (const tile of this.allTiles()) {
      const pos = tile.mesh.geometry.attributes["position"] as THREE.BufferAttribute;
      snap.set(this.tileKey(tile.col, tile.row), new Float32Array(pos.array as Float32Array));
    }
    const cut = this.snapIdx() + 1;
    this.snapshots = this.snapshots.slice(0, cut);
    this.snapshots.push(snap);
    if (this.snapshots.length > 60) this.snapshots.shift();
    this.snapIdx.set(this.snapshots.length - 1);
  }

  applySnapshot(snap: Map<string, Float32Array>): void {
    for (const tile of this.allTiles()) {
      const heights = snap.get(this.tileKey(tile.col, tile.row));
      if (!heights) continue;
      const pos = tile.mesh.geometry.attributes["position"] as THREE.BufferAttribute;
      (pos.array as Float32Array).set(heights);
      pos.needsUpdate = true;
      tile.mesh.geometry.computeVertexNormals();
    }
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

  // ─── Sculpt ──────────────────────────────────────────────────────────────────

  sculpt(e: MouseEvent): void {
    this.scene.setMouse(e);
    this.scene.raycaster.setFromCamera(this.scene.mouse, this.scene.camera);
    const hits = this.scene.raycaster.intersectObjects(this.allTiles().map((t) => t.mesh), false);
    if (!hits.length) return;

    const worldPoint = hits[0].point;
    const radius = this.brushSize();
    const str = this.brushStrength();
    const mode = this.brushMode();

    for (const tile of this.allTiles()) {
      const localPoint = tile.mesh.worldToLocal(worldPoint.clone());
      const pos = tile.mesh.geometry.attributes["position"] as THREE.BufferAttribute;
      let touched = false;

      for (let i = 0; i < pos.count; i++) {
        const dx = pos.getX(i) - localPoint.x;
        const dz = pos.getZ(i) - localPoint.z;
        const dist = Math.sqrt(dx * dx + dz * dz);
        if (dist >= radius) continue;
        touched = true;
        const falloff = Math.pow(1 - dist / radius, 2);
        const y = pos.getY(i);
        if (mode === "raise") pos.setY(i, y + str * falloff * 0.08);
        else if (mode === "lower") pos.setY(i, y - str * falloff * 0.08);
        else if (mode === "smooth") pos.setY(i, y * (1 - falloff * str * 0.08));
        else if (mode === "flatten") pos.setY(i, y + (localPoint.y - y) * falloff * str * 0.4);
      }
      if (touched) { pos.needsUpdate = true; tile.mesh.geometry.computeVertexNormals(); }
    }
  }

  // ─── Paint ───────────────────────────────────────────────────────────────────

  paintColors(e: MouseEvent, texId: string): void {
    const tex = this.registry.textures().find((t) => t.id === texId);
    if (!tex) return;

    this.scene.setMouse(e);
    this.scene.raycaster.setFromCamera(this.scene.mouse, this.scene.camera);
    const hits = this.scene.raycaster.intersectObjects(this.allTiles().map((t) => t.mesh), false);
    if (!hits.length) return;

    const worldPoint = hits[0].point;
    const [r, g, b] = this.hexToRgb(tex.color);
    const radius = this.brushSize();
    const str = this.brushStrength();

    for (const tile of this.allTiles()) {
      const localPoint = tile.mesh.worldToLocal(worldPoint.clone());
      const colors = tile.mesh.geometry.attributes["color"] as THREE.BufferAttribute;
      const pos = tile.mesh.geometry.attributes["position"] as THREE.BufferAttribute;
      let touched = false;

      for (let i = 0; i < pos.count; i++) {
        const dx = pos.getX(i) - localPoint.x;
        const dz = pos.getZ(i) - localPoint.z;
        const dist = Math.sqrt(dx * dx + dz * dz);
        if (dist >= radius) continue;
        touched = true;
        const falloff = Math.pow(1 - dist / radius, 2) * str;
        colors.setXYZ(i,
          colors.getX(i) + (r - colors.getX(i)) * falloff,
          colors.getY(i) + (g - colors.getY(i)) * falloff,
          colors.getZ(i) + (b - colors.getZ(i)) * falloff,
        );
      }
      if (touched) colors.needsUpdate = true;
    }
  }

  fillAll(texId: string): void {
    const tex = this.registry.textures().find((t) => t.id === texId);
    if (!tex) return;
    const isReal = !!tex.url;
    const [r, g, b] = this.hexToRgb(tex.color);
    for (const tile of this.allTiles()) {
      const colors = tile.mesh.geometry.attributes["color"] as THREE.BufferAttribute;
      if (isReal) {
        colors.array.fill(1);
        tile.mesh.material.map = this.getTexture(tex.url!);
        tile.mesh.material.normalMap = tex.normalUrl ? this.getTexture(tex.normalUrl, true) : null;
        if (tex.normalUrl) tile.mesh.material.normalScale.set(0.5, 0.5);
        tile.mesh.material.roughnessMap = tex.roughnessUrl ? this.getTexture(tex.roughnessUrl, true) : null;
      } else {
        for (let i = 0; i < colors.count; i++) colors.setXYZ(i, r, g, b);
        tile.mesh.material.map = null;
        tile.mesh.material.normalMap = null;
        tile.mesh.material.roughnessMap = null;
      }
      colors.needsUpdate = true;
      tile.mesh.material.needsUpdate = true;
    }
    this.pushSnapshot();
    this.scene.hasChanges.set(true);
  }

  clearTerrain(): void {
    for (const tile of this.allTiles()) {
      const pos = tile.mesh.geometry.attributes["position"] as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) pos.setY(i, 0);
      pos.needsUpdate = true;
      tile.mesh.geometry.computeVertexNormals();
      const colors = tile.mesh.geometry.attributes["color"] as THREE.BufferAttribute;
      if (colors) { colors.array.fill(1); colors.needsUpdate = true; }
    }
    this.pushSnapshot();
    this.scene.hasChanges.set(true);
  }

  toggleWireframe(): void {
    const next = !this.wireframe();
    this.wireframe.set(next);
    for (const tile of this.allTiles()) tile.mesh.material.wireframe = next;
  }

  // ─── Preview LOD ─────────────────────────────────────────────────────────────

  setPreviewLod(seg: number | null): void {
    for (const m of this.previewMeshes) {
      this.scene.scene.remove(m);
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
    this.previewMeshes = [];

    const allTiles = this.allTiles();
    if (seg === null || seg === this.currentSegments) {
      for (const tile of allTiles) { tile.mesh.visible = true; tile.grid.visible = true; }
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

      const mat = new THREE.MeshStandardMaterial({ color: 0x5a8f45, roughness: 0.9, flatShading: true });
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
    for (let row = 0; row <= dstSeg; row++) {
      for (let col = 0; col <= dstSeg; col++) {
        const srcRow = Math.round(row * step);
        const srcCol = Math.round(col * step);
        out[row * (dstSeg + 1) + col] = src[srcRow * (srcSeg + 1) + srcCol];
      }
    }
    return out;
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────────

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

  hexToRgb(hex: string): [number, number, number] {
    const n = parseInt(hex.replace("#", ""), 16);
    return [((n >> 16) & 0xff) / 255, ((n >> 8) & 0xff) / 255, (n & 0xff) / 255];
  }

  disposeAll(): void {
    this.disposeEdgeArrows();
    for (const tile of this.allTiles()) this.disposeTile(tile);
    this.tiles.clear();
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
