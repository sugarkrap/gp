import { Injectable, inject, signal, computed } from "@angular/core";
import * as THREE from "three";
import { TerrainSceneService } from "./terrain-scene.service";
import { AssetRegistryService } from "../../../../../common/services/asset-registry.service";
import type { GameTexture } from "../../../../../common/models/texture.model";
import type { TerrainTile } from "../terrain.types";
import type { BrushMode } from "../terrain.types";

export interface DecalLayerRecord {
  imageData: string;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface CanvasDecalLayer {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  texture: THREE.CanvasTexture;
  mesh: THREE.Mesh;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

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
  propAnimationId?: string;
  fusedAnimationIds?: string[];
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
export class TerrainTilesService {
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

  private brushRing: THREE.Mesh | null = null;

  readonly gridMinCol = signal(0);
  readonly gridMaxCol = signal(0);
  readonly gridMinRow = signal(0);
  readonly gridMaxRow = signal(0);
  readonly gridCols = computed(() => this.gridMaxCol() - this.gridMinCol() + 1);
  readonly gridRows = computed(() => this.gridMaxRow() - this.gridMinRow() + 1);

  brushSize = signal(4);
  brushStrength = signal(0.5);
  brushMode = signal<BrushMode>("raise");
  decalMode = signal(false);
  wireframe = signal(false);
  gridVisible = signal(false);

  /** Single shared canvas decal layer painted over terrain. */
  canvasDecal: CanvasDecalLayer | null = null;

  private snapshots: TerrainSnapshot[] = [];
  private snapIdx = signal(-1);
  readonly canUndo = computed(() => this.snapIdx() > 0);
  readonly canRedo = computed(() => this.snapIdx() < this.snapshots.length - 1);

  /** Set by the component to capture object/spawner state alongside terrain. */
  snapshotExtras:
    | (() => { objects: PlacedObjectRecord[]; spawners: PlacedSpawnerRecord[] })
    | null = null;
  /** Set by the component to restore object/spawner state when a snapshot is applied. */
  applyExtras:
    | ((objects: PlacedObjectRecord[], spawners: PlacedSpawnerRecord[]) => void)
    | null = null;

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

  /**
   * Sample terrain height at an arbitrary world (x, z).
   * Returns 0 when outside the loaded tile grid.
   */
  getTerrainHeight(x: number, z: number): number {
    const half = this.SIZE / 2;
    const col = Math.floor((x + half) / this.SIZE);
    const row = Math.floor((z + half) / this.SIZE);
    const tile = this.tiles.get(this.tileKey(col, row));
    if (!tile) return 0;

    const pos = tile.mesh.geometry.attributes[
      "position"
    ] as THREE.BufferAttribute;
    const segs = this.currentSegments;
    const step = this.SIZE / segs;

    // Local coords within the tile (plane is centred at origin).
    const lx = x - col * this.SIZE;
    const lz = z - row * this.SIZE;

    // Grid coordinate in [0, segs].
    const gx = (lx + half) / step;
    const gz = (lz + half) / step;

    const ix = Math.max(0, Math.min(segs - 1, Math.floor(gx)));
    const iz = Math.max(0, Math.min(segs - 1, Math.floor(gz)));
    const fx = Math.max(0, Math.min(1, gx - ix));
    const fz = Math.max(0, Math.min(1, gz - iz));

    const stride = segs + 1;
    const h00 = pos.getY(iz * stride + ix);
    const h10 = pos.getY(iz * stride + ix + 1);
    const h01 = pos.getY((iz + 1) * stride + ix);
    const h11 = pos.getY((iz + 1) * stride + ix + 1);

    return (
      (h00 * (1 - fx) + h10 * fx) * (1 - fz) + (h01 * (1 - fx) + h11 * fx) * fz
    );
  }

  buildTileGrid(
    minCol: number,
    maxCol: number,
    minRow: number,
    maxRow: number,
  ): void {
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

  /** The texture used as the default ground map — Ground034 if present, else the first image texture. */
  private defaultGroundTexture(): GameTexture | undefined {
    const textures = this.registry.textures();
    return (
      textures.find((t) => t.id.startsWith("tex-ground034")) ??
      textures.find((t) => !!t.url)
    );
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
      for (let row = this.gridMinRow(); row <= this.gridMaxRow(); row++)
        addTile(col, row);
    };
    const buildRow = (row: number) => {
      for (let col = this.gridMinCol(); col <= this.gridMaxCol(); col++)
        addTile(col, row);
    };

    if (dir === "right") {
      this.gridMaxCol.update((v) => v + 1);
      buildCol(this.gridMaxCol());
    }
    if (dir === "left") {
      this.gridMinCol.update((v) => v - 1);
      buildCol(this.gridMinCol());
    }
    if (dir === "bottom") {
      this.gridMaxRow.update((v) => v + 1);
      buildRow(this.gridMaxRow());
    }
    if (dir === "top") {
      this.gridMinRow.update((v) => v - 1);
      buildRow(this.gridMinRow());
    }

    if (this.wireframe())
      for (const t of this.allTiles()) t.mesh.material.wireframe = true;
    this.pushSnapshot();
    this.updateEdgeArrows();
    this.scene.hasChanges.set(true);
  }

  private syncNewTileEdges(
    tile: TerrainTile,
    existingKeys: ReadonlySet<string>,
  ): void {
    const n = this.currentSegments;
    const pos = tile.mesh.geometry.attributes[
      "position"
    ] as THREE.BufferAttribute;
    let dirty = false;

    const neighborPos = (
      col: number,
      row: number,
    ): THREE.BufferAttribute | null => {
      const key = this.tileKey(col, row);
      if (!existingKeys.has(key)) return null;
      const t = this.tiles.get(key);
      return t
        ? (t.mesh.geometry.attributes["position"] as THREE.BufferAttribute)
        : null;
    };

    const lp = neighborPos(tile.col - 1, tile.row);
    if (lp) {
      for (let i = 0; i <= n; i++)
        pos.setY(i * (n + 1), lp.getY(i * (n + 1) + n));
      dirty = true;
    }
    const rp = neighborPos(tile.col + 1, tile.row);
    if (rp) {
      for (let i = 0; i <= n; i++)
        pos.setY(i * (n + 1) + n, rp.getY(i * (n + 1)));
      dirty = true;
    }
    const tp = neighborPos(tile.col, tile.row - 1);
    if (tp) {
      for (let j = 0; j <= n; j++) pos.setY(j, tp.getY(n * (n + 1) + j));
      dirty = true;
    }
    const bp = neighborPos(tile.col, tile.row + 1);
    if (bp) {
      for (let j = 0; j <= n; j++) pos.setY(n * (n + 1) + j, bp.getY(j));
      dirty = true;
    }

    if (dirty) {
      pos.needsUpdate = true;
      tile.mesh.geometry.computeVertexNormals();
    }
  }

  // ─── Brush ring (3D decal) ───────────────────────────────────────────────────

  /** Show/move a ring on the terrain at `point` with radius matching the brush. */
  showBrushRing(point: THREE.Vector3): void {
    const radius = this.brushSize() * (this.SIZE / this.currentSegments);
    if (!this.brushRing) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0x9b30ff,
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
        depthTest: false, // render on top so it reads like a decal over bumps
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.buildRingGeometry(radius), mat);
      mesh.renderOrder = 999;
      mesh.rotation.x = -Math.PI / 2;
      this.scene.scene.add(mesh);
      this.brushRing = mesh;
      this.brushRing.userData["radius"] = radius;
    } else if (this.brushRing.userData["radius"] !== radius) {
      this.brushRing.geometry.dispose();
      this.brushRing.geometry = this.buildRingGeometry(radius);
      this.brushRing.userData["radius"] = radius;
    }
    this.brushRing.position.set(point.x, point.y + 0.05, point.z);
    this.brushRing.visible = true;
  }

  hideBrushRing(): void {
    if (this.brushRing) this.brushRing.visible = false;
  }

  private buildRingGeometry(radius: number): THREE.RingGeometry {
    const thickness = Math.max(0.08, radius * 0.04);
    return new THREE.RingGeometry(radius - thickness, radius, 48);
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

    const mat = new THREE.MeshBasicMaterial({
      color: 0x4ade80,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    const configs: Array<{
      dir: "left" | "right" | "top" | "bottom";
      x: number;
      z: number;
      rotY: number;
    }> = [
      { dir: "right", x: this.gridMaxCol() * S + gap, z: midZ, rotY: 0 },
      { dir: "left", x: this.gridMinCol() * S - gap, z: midZ, rotY: Math.PI },
      {
        dir: "bottom",
        x: midX,
        z: this.gridMaxRow() * S + gap,
        rotY: -Math.PI / 2,
      },
      {
        dir: "top",
        x: midX,
        z: this.gridMinRow() * S - gap,
        rotY: Math.PI / 2,
      },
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

  private hoveredArrow: THREE.Mesh | null = null;

  /**
   * Highlight the arrow under the cursor and return its world position (for a
   * tooltip), or null if none is hovered.
   */
  updateArrowHover(e: MouseEvent): THREE.Vector3 | null {
    if (!this.edgeArrows.length) {
      this.clearArrowHover();
      return null;
    }
    this.scene.setMouse(e);
    this.scene.raycaster.setFromCamera(this.scene.mouse, this.scene.camera);
    const hits = this.scene.raycaster.intersectObjects(
      this.edgeArrows.map((a) => a.mesh),
      false,
    );
    const mesh = hits.length ? (hits[0].object as THREE.Mesh) : null;

    if (mesh === this.hoveredArrow) {
      return mesh ? mesh.getWorldPosition(new THREE.Vector3()) : null;
    }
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

  tryPickArrow(e: MouseEvent): boolean {
    if (!this.edgeArrows.length) return false;
    this.scene.setMouse(e);
    this.scene.raycaster.setFromCamera(this.scene.mouse, this.scene.camera);
    const hits = this.scene.raycaster.intersectObjects(
      this.edgeArrows.map((a) => a.mesh),
      false,
    );
    if (!hits.length) return false;
    const arrow = this.edgeArrows.find((a) => a.mesh === hits[0].object);
    if (!arrow) return false;
    this.expandGrid(arrow.dir);
    return true;
  }

  // ─── History ─────────────────────────────────────────────────────────────────

  pushSnapshot(): void {
    const heights = new Map<string, Float32Array>();
    const colors = new Map<string, Float32Array>();
    for (const tile of this.allTiles()) {
      const key = this.tileKey(tile.col, tile.row);
      const pos = tile.mesh.geometry.attributes[
        "position"
      ] as THREE.BufferAttribute;
      heights.set(key, new Float32Array(pos.array as Float32Array));
      const col = tile.mesh.geometry.attributes["color"] as
        | THREE.BufferAttribute
        | undefined;
      if (col) colors.set(key, new Float32Array(col.array as Float32Array));
    }
    const extras = this.snapshotExtras?.() ?? { objects: [], spawners: [] };
    const snap: TerrainSnapshot = {
      heights,
      colors,
      minCol: this.gridMinCol(),
      maxCol: this.gridMaxCol(),
      minRow: this.gridMinRow(),
      maxRow: this.gridMaxRow(),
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
      snap.minCol !== this.gridMinCol() ||
      snap.maxCol !== this.gridMaxCol() ||
      snap.minRow !== this.gridMinRow() ||
      snap.maxRow !== this.gridMaxRow()
    ) {
      this.buildTileGrid(snap.minCol, snap.maxCol, snap.minRow, snap.maxRow);
    }
    for (const tile of this.allTiles()) {
      const key = this.tileKey(tile.col, tile.row);
      const heights = snap.heights.get(key);
      if (heights) {
        const pos = tile.mesh.geometry.attributes[
          "position"
        ] as THREE.BufferAttribute;
        (pos.array as Float32Array).set(heights);
        pos.needsUpdate = true;
        tile.mesh.geometry.computeVertexNormals();
      }
      const colors = snap.colors.get(key);
      if (colors) {
        const col = tile.mesh.geometry.attributes["color"] as
          | THREE.BufferAttribute
          | undefined;
        if (col && col.array.length === colors.length) {
          (col.array as Float32Array).set(colors);
          col.needsUpdate = true;
        }
      }
    }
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

  // ─── Sculpt ──────────────────────────────────────────────────────────────────

  sculpt(e: MouseEvent): void {
    this.scene.setMouse(e);
    this.scene.raycaster.setFromCamera(this.scene.mouse, this.scene.camera);
    const hits = this.scene.raycaster.intersectObjects(
      this.allTiles().map((t) => t.mesh),
      false,
    );
    if (!hits.length) return;

    const worldPoint = hits[0].point;
    const radius = this.brushSize();
    const str = this.brushStrength();
    const mode = this.brushMode();

    for (const tile of this.allTiles()) {
      const localPoint = tile.mesh.worldToLocal(worldPoint.clone());
      const pos = tile.mesh.geometry.attributes[
        "position"
      ] as THREE.BufferAttribute;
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
        else if (mode === "flatten")
          pos.setY(i, y + (localPoint.y - y) * falloff * str * 0.4);
      }
      if (touched) {
        pos.needsUpdate = true;
        tile.mesh.geometry.computeVertexNormals();
      }
    }
    this.updateDecalMeshHeights();
  }

  // ─── Paint ───────────────────────────────────────────────────────────────────

  /** Vertex-color painting for solid-color swatches only. Image textures use paintDecal. */
  paintColors(e: MouseEvent, texId: string): void {
    const tex = this.registry.textures().find((t) => t.id === texId);
    if (!tex || tex.url) return; // image textures are handled by paintDecal

    this.scene.setMouse(e);
    this.scene.raycaster.setFromCamera(this.scene.mouse, this.scene.camera);
    const hits = this.scene.raycaster.intersectObjects(
      this.allTiles().map((t) => t.mesh),
      false,
    );
    if (!hits.length) return;

    const worldPoint = hits[0].point;
    const [r, g, b] = this.hexToRgb(tex.color);
    const radius = this.brushSize();
    const str = this.brushStrength();

    for (const tile of this.allTiles()) {
      const localPoint = tile.mesh.worldToLocal(worldPoint.clone());
      const colors = tile.mesh.geometry.attributes[
        "color"
      ] as THREE.BufferAttribute;
      const pos = tile.mesh.geometry.attributes[
        "position"
      ] as THREE.BufferAttribute;
      let touched = false;

      for (let i = 0; i < pos.count; i++) {
        const dx = pos.getX(i) - localPoint.x;
        const dz = pos.getZ(i) - localPoint.z;
        const dist = Math.sqrt(dx * dx + dz * dz);
        if (dist >= radius) continue;
        touched = true;
        const falloff = Math.pow(1 - dist / radius, 2) * str;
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

  paintDecal(e: MouseEvent, texId: string): void {
    const tex = this.registry.textures().find((t) => t.id === texId);
    if (!tex) return;

    this.scene.setMouse(e);
    this.scene.raycaster.setFromCamera(this.scene.mouse, this.scene.camera);
    const hits = this.scene.raycaster.intersectObjects(
      this.allTiles().map((t) => t.mesh),
      false,
    );
    if (!hits.length) return;

    const worldPt = hits[0].point;
    const layer = this.getOrCreateCanvasDecal();
    const { canvas, ctx, texture, minX, maxX, minZ, maxZ } = layer;
    const W = canvas.width;
    const H = canvas.height;

    // V has NO inversion: Three.js CanvasTexture has flipY=true by default,
    // which already maps canvas-top→UV-bottom. Inverting here would double-flip.
    const u = (worldPt.x - minX) / (maxX - minX);
    const v = (worldPt.z - minZ) / (maxZ - minZ);
    const cx = u * W;
    const cy = v * H;

    const worldRadius = this.brushSize() * (this.SIZE / this.currentSegments);
    const rx = (worldRadius / (maxX - minX)) * W;
    const ry = (worldRadius / (maxZ - minZ)) * H;
    const r = Math.max(rx, ry);
    const str = this.brushStrength();

    if (tex.url) {
      const img = this.getOrLoadImage(tex.url);
      if (img.complete && img.naturalWidth > 0) {
        // Paint to a temp dab canvas so we can apply a smooth radial fade,
        // avoiding the hard-edged circle stamp look.
        const texWorldSize = this.SIZE / 4;
        const texPixelSize = (texWorldSize / (maxX - minX)) * W;
        const scale = texPixelSize / img.naturalWidth;

        const dabSize = Math.ceil(r * 2);
        const dab = document.createElement("canvas");
        dab.width = dabSize;
        dab.height = dabSize;
        const dabCtx = dab.getContext("2d")!;

        // Tile the texture, offsetting so it aligns with the main canvas
        // position (seamless across overlapping strokes).
        const pattern = dabCtx.createPattern(img, "repeat");
        if (pattern) {
          const ox = ((cx - r) % texPixelSize + texPixelSize) % texPixelSize;
          const oy = ((cy - r) % texPixelSize + texPixelSize) % texPixelSize;
          pattern.setTransform(new DOMMatrix([scale, 0, 0, scale, -ox, -oy]));
          dabCtx.fillStyle = pattern;
          dabCtx.fillRect(0, 0, dabSize, dabSize);

          // Knock out edges: radial gradient mask via destination-in.
          const grad = dabCtx.createRadialGradient(r, r, 0, r, r, r);
          grad.addColorStop(0, `rgba(0,0,0,${str})`);
          grad.addColorStop(0.6, `rgba(0,0,0,${str * 0.4})`);
          grad.addColorStop(1, "rgba(0,0,0,0)");
          dabCtx.globalCompositeOperation = "destination-in";
          dabCtx.fillStyle = grad;
          dabCtx.fillRect(0, 0, dabSize, dabSize);

          ctx.drawImage(dab, Math.round(cx - r), Math.round(cy - r));
        }
      }
    } else {
      const [cr, cg, cb] = this.hexToRgb(tex.color);
      const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      grad.addColorStop(0, `rgba(${Math.round(cr * 255)},${Math.round(cg * 255)},${Math.round(cb * 255)},${str})`);
      grad.addColorStop(1, `rgba(${Math.round(cr * 255)},${Math.round(cg * 255)},${Math.round(cb * 255)},0)`);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
    }

    texture.needsUpdate = true;
    this.scene.hasChanges.set(true);
  }

  updateDecalMeshHeights(): void {
    if (!this.canvasDecal) return;
    const { mesh, minX, maxX, minZ, maxZ } = this.canvasDecal;
    const pos = mesh.geometry.attributes["position"] as THREE.BufferAttribute;
    const cx = (minX + maxX) / 2;
    const cz = (minZ + maxZ) / 2;
    for (let i = 0; i < pos.count; i++) {
      const worldX = pos.getX(i) + cx;
      const worldZ = pos.getZ(i) + cz;
      pos.setY(i, this.getTerrainHeight(worldX, worldZ) + 0.02);
    }
    pos.needsUpdate = true;
    mesh.geometry.computeVertexNormals();
  }

  private getOrCreateCanvasDecal(): CanvasDecalLayer {
    if (this.canvasDecal) return this.canvasDecal;

    const S = this.SIZE;
    const minX = this.gridMinCol() * S - S / 2;
    const maxX = this.gridMaxCol() * S + S / 2;
    const minZ = this.gridMinRow() * S - S / 2;
    const maxZ = this.gridMaxRow() * S + S / 2;

    const canvas = document.createElement("canvas");
    canvas.width = 2048;
    canvas.height = 2048;
    const ctx = canvas.getContext("2d")!;

    const texture = new THREE.CanvasTexture(canvas);
    const W = maxX - minX;
    const H = maxZ - minZ;
    const segsX = this.gridCols() * this.currentSegments;
    const segsZ = this.gridRows() * this.currentSegments;
    const geo = new THREE.PlaneGeometry(W, H, segsX, segsZ);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshStandardMaterial({
      map: texture,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      roughness: 0.85,
      metalness: 0,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set((minX + maxX) / 2, 0, (minZ + maxZ) / 2);
    mesh.renderOrder = 1;
    this.scene.scene.add(mesh);

    this.canvasDecal = { canvas, ctx, texture, mesh, minX, maxX, minZ, maxZ };
    this.updateDecalMeshHeights();
    return this.canvasDecal;
  }

  getCanvasDecalRecord(): DecalLayerRecord | null {
    if (!this.canvasDecal) return null;
    const { canvas, minX, maxX, minZ, maxZ } = this.canvasDecal;
    return { imageData: canvas.toDataURL("image/png"), minX, maxX, minZ, maxZ };
  }

  loadCanvasDecal(record: DecalLayerRecord): void {
    this.clearCanvasDecal();
    const { imageData, minX, maxX, minZ, maxZ } = record;

    const canvas = document.createElement("canvas");
    canvas.width = 2048;
    canvas.height = 2048;
    const ctx = canvas.getContext("2d")!;

    const img = new Image();
    img.onload = () => {
      ctx.drawImage(img, 0, 0);
      if (this.canvasDecal) this.canvasDecal.texture.needsUpdate = true;
    };
    img.src = imageData;

    const texture = new THREE.CanvasTexture(canvas);
    const W = maxX - minX;
    const H = maxZ - minZ;
    const segsX = Math.round((maxX - minX) / this.SIZE) * this.currentSegments;
    const segsZ = Math.round((maxZ - minZ) / this.SIZE) * this.currentSegments;
    const geo = new THREE.PlaneGeometry(W, H, segsX, segsZ);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshStandardMaterial({
      map: texture,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      roughness: 0.85,
      metalness: 0,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set((minX + maxX) / 2, 0, (minZ + maxZ) / 2);
    mesh.renderOrder = 1;
    this.scene.scene.add(mesh);

    this.canvasDecal = { canvas, ctx, texture, mesh, minX, maxX, minZ, maxZ };
    this.updateDecalMeshHeights();
  }

  clearCanvasDecal(): void {
    if (!this.canvasDecal) return;
    this.scene.scene.remove(this.canvasDecal.mesh);
    this.canvasDecal.mesh.geometry.dispose();
    (this.canvasDecal.mesh.material as THREE.Material).dispose();
    this.canvasDecal.texture.dispose();
    this.canvasDecal = null;
  }

  private readonly _imgCache = new Map<string, HTMLImageElement>();

  private getOrLoadImage(url: string): HTMLImageElement {
    let img = this._imgCache.get(url);
    if (!img) {
      img = new Image();
      img.crossOrigin = "anonymous";
      img.src = url;
      this._imgCache.set(url, img);
    }
    return img;
  }

  fillAll(texId: string): void {
    const tex = this.registry.textures().find((t) => t.id === texId);
    if (!tex) return;
    const isReal = !!tex.url;
    const [r, g, b] = this.hexToRgb(tex.color);
    for (const tile of this.allTiles()) {
      const colors = tile.mesh.geometry.attributes[
        "color"
      ] as THREE.BufferAttribute;
      if (isReal) {
        colors.array.fill(1);
        this.applyTileTexture(tile, tex);
      } else {
        for (let i = 0; i < colors.count; i++) colors.setXYZ(i, r, g, b);
        this.clearTileTexture(tile);
      }
      colors.needsUpdate = true;
    }
    this.scene.hasChanges.set(true);
  }

  /** Apply an image texture (color/normal/roughness) to a tile and record its id. */
  applyTileTexture(
    tile: TerrainTile,
    tex: {
      id: string;
      url?: string;
      normalUrl?: string;
      roughnessUrl?: string;
    },
  ): void {
    if (!tex.url) return;
    tile.mesh.material.map = this.getTexture(tex.url);
    tile.mesh.material.normalMap = tex.normalUrl
      ? this.getTexture(tex.normalUrl, true)
      : null;
    if (tex.normalUrl) tile.mesh.material.normalScale.set(0.5, 0.5);
    tile.mesh.material.roughnessMap = tex.roughnessUrl
      ? this.getTexture(tex.roughnessUrl, true)
      : null;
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

  clearTerrain(): void {
    for (const tile of this.allTiles()) {
      const pos = tile.mesh.geometry.attributes[
        "position"
      ] as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) pos.setY(i, 0);
      pos.needsUpdate = true;
      tile.mesh.geometry.computeVertexNormals();
      const colors = tile.mesh.geometry.attributes[
        "color"
      ] as THREE.BufferAttribute;
      if (colors) {
        colors.array.fill(1);
        colors.needsUpdate = true;
      }
    }
    this.pushSnapshot();
    this.scene.hasChanges.set(true);
  }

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
      for (const tile of allTiles) {
        tile.mesh.visible = true;
        tile.grid.visible = this.gridVisible();
      }
      if (seg === null) return;
    }
    if (seg === null) return;

    for (const tile of allTiles) {
      const pos = tile.mesh.geometry.attributes[
        "position"
      ] as THREE.BufferAttribute;
      const src = new Float32Array(pos.count);
      for (let i = 0; i < pos.count; i++) src[i] = pos.getY(i);
      const heights =
        seg === this.currentSegments
          ? src
          : this.downsampleHeights(src, this.currentSegments, seg);

      const geo = new THREE.PlaneGeometry(this.SIZE, this.SIZE, seg, seg);
      geo.rotateX(-Math.PI / 2);
      const ppos = geo.attributes["position"] as THREE.BufferAttribute;
      for (let i = 0; i < ppos.count; i++) ppos.setY(i, heights[i]);
      ppos.needsUpdate = true;
      geo.computeVertexNormals();

      // Copy vertex colors from original geometry (downsampled if segment count differs)
      const srcColors = tile.mesh.geometry.attributes[
        "color"
      ] as THREE.BufferAttribute;
      const hasColors = !!srcColors;
      if (srcColors) {
        const colors =
          seg === this.currentSegments
            ? new Float32Array(srcColors.array)
            : this.downsampleColors(srcColors, this.currentSegments, seg);
        geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
      }

      // Explicitly carry over the source material's texture maps so the preview
      // looks identical to the tile (clone alone can drop maps / mismatch flags).
      const srcMat = tile.mesh.material;
      const mat = new THREE.MeshStandardMaterial({
        color: srcMat.color.clone(),
        roughness: srcMat.roughness,
        metalness: srcMat.metalness,
        map: srcMat.map,
        normalMap: srcMat.normalMap,
        roughnessMap: srcMat.roughnessMap,
        vertexColors: hasColors,
        wireframe: srcMat.wireframe,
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

  downsampleHeights(
    src: Float32Array,
    srcSeg: number,
    dstSeg: number,
  ): Float32Array {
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

  downsampleColors(
    src: THREE.BufferAttribute,
    srcSeg: number,
    dstSeg: number,
  ): Float32Array {
    const step = srcSeg / dstSeg;
    const out = new Float32Array((dstSeg + 1) * (dstSeg + 1) * 3);
    for (let row = 0; row <= dstSeg; row++) {
      for (let col = 0; col <= dstSeg; col++) {
        const srcRow = Math.round(row * step);
        const srcCol = Math.round(col * step);
        const srcIdx = (srcRow * (srcSeg + 1) + srcCol) * 3;
        const dstIdx = (row * (dstSeg + 1) + col) * 3;
        out[dstIdx] = src.array[srcIdx];
        out[dstIdx + 1] = src.array[srcIdx + 1];
        out[dstIdx + 2] = src.array[srcIdx + 2];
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
    return [
      ((n >> 16) & 0xff) / 255,
      ((n >> 8) & 0xff) / 255,
      (n & 0xff) / 255,
    ];
  }

  disposeAll(): void {
    this.disposeEdgeArrows();
    if (this.brushRing) {
      this.scene.scene.remove(this.brushRing);
      this.brushRing.geometry.dispose();
      (this.brushRing.material as THREE.Material).dispose();
      this.brushRing = null;
    }
    for (const tile of this.allTiles()) this.disposeTile(tile);
    this.tiles.clear();
    for (const m of this.previewMeshes) {
      this.scene.scene.remove(m);
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
    this.previewMeshes = [];
    this.clearCanvasDecal();
    for (const t of this.texCache.values()) t.dispose();
    this.texCache.clear();
    for (const img of this._imgCache.values()) img.src = "";
    this._imgCache.clear();
  }
}
