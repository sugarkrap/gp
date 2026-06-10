import { Injectable, inject, signal, computed } from "@angular/core";
import * as THREE from "three";
import { TerrainSceneService } from "./terrain-scene.service";
import { TerrainGridService } from "./terrain-grid.service";
import { AssetRegistryService } from "../../../../../common/services/asset-registry.service";

const DEBUG_DECAL_CANVASES = true;

const FLAT_ROUGH = "rgb(217,217,217)";
const TILE_SIZE = 128;
const DECAL_PX_PER_METER = 16;
const MIN_CANVAS = 1024;
const MAX_CANVAS = 4096;

/** Canvas resolution for a layer covering `extentMeters`: ~16 px/m so big maps
 *  don't squeeze into a fixed 2048px budget, rounded to whole dirty-tiles. */
function decalCanvasSize(extentMeters: number): number {
  const px = Math.min(MAX_CANVAS, Math.max(MIN_CANVAS, extentMeters * DECAL_PX_PER_METER));
  return Math.ceil(px / TILE_SIZE) * TILE_SIZE;
}

/** Decals lie on the ground and are viewed at grazing angles — without
 *  anisotropic filtering they blur a few metres out. Three clamps to GPU max. */
const DECAL_ANISOTROPY = 16;

interface DecalTile {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  normalCanvas: HTMLCanvasElement;
  normalCtx: CanvasRenderingContext2D;
  roughCanvas: HTMLCanvasElement;
  roughCtx: CanvasRenderingContext2D;
}

interface CanvasDecalLayer {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  texture: THREE.CanvasTexture;
  normalCanvas: HTMLCanvasElement;
  normalCtx: CanvasRenderingContext2D;
  normalTexture: THREE.CanvasTexture;
  roughCanvas: HTMLCanvasElement;
  roughCtx: CanvasRenderingContext2D;
  roughTexture: THREE.CanvasTexture;
  mesh: THREE.Mesh;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  tiles: Map<string, DecalTile>;
  dirtyTiles: Set<string>;
  rafPending: boolean;
}

export interface DecalLayerRecord {
  imageData: string;
  normalImageData?: string;
  roughImageData?: string;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface DecalLayerSaveRecord extends DecalLayerRecord {
  id: string;
  layerIndex: number;
}

export interface DecalLayerInfo {
  id: string;
  layerIndex: number;
}

interface DecalLayerEntry {
  id: string;
  layerIndex: number;
  data: CanvasDecalLayer;
}

@Injectable()
export class TerrainDecalService {
  private readonly scene = inject(TerrainSceneService);
  private readonly grid = inject(TerrainGridService);
  private readonly registry = inject(AssetRegistryService);

  private readonly _layerEntries = signal<DecalLayerEntry[]>([]);
  readonly activeLayerId = signal<string | null>(null);

  readonly decalLayerInfos = computed<DecalLayerInfo[]>(() =>
    this._layerEntries().map(e => ({ id: e.id, layerIndex: e.layerIndex }))
  );

  /** Returns the active layer's canvas data (null if no active layer). */
  get canvasDecal(): CanvasDecalLayer | null {
    const id = this.activeLayerId();
    if (!id) return null;
    return this._layerEntries().find(e => e.id === id)?.data ?? null;
  }

  private _lastDecalStamp: { x: number; z: number } | null = null;
  private _dabCanvas: HTMLCanvasElement | null = null;
  private _dabCtx: CanvasRenderingContext2D | null = null;
  private _dabCanvasSize = 0;
  private _patternCache = new Map<string, CanvasPattern>();
  private _decalDebugPanels = new Map<string, HTMLDivElement>();
  private readonly _imgCache = new Map<string, HTMLImageElement>();

  // ─── Public API ──────────────────────────────────────────────────────────────

  addDecalLayer(): string {
    const id = `decal-layer-${Date.now()}`;
    const entries = this._layerEntries();
    const maxIdx = entries.reduce((m, e) => Math.max(m, e.layerIndex), -1);
    const layerIndex = maxIdx + 1;
    const data = this._buildCanvasLayer(layerIndex);
    this._layerEntries.update(arr => [...arr, { id, layerIndex, data }]);
    this.activeLayerId.set(id);
    this._appendDebugForLayer(id, data);
    return id;
  }

  deleteDecalLayerById(id: string): void {
    const entry = this._layerEntries().find(e => e.id === id);
    if (!entry) return;
    this._disposeLayerData(entry.data);
    this._removeDebugForLayer(id);
    this._layerEntries.update(arr => arr.filter(e => e.id !== id));
    if (this.activeLayerId() === id) {
      const remaining = this._layerEntries();
      this.activeLayerId.set(remaining.length > 0 ? remaining[remaining.length - 1].id : null);
    }
    this.scene.hasChanges.set(true);
  }

  setDecalLayerIndex(id: string, newIndex: number): void {
    const entries = this._layerEntries();
    const target = entries.find(e => e.id === id);
    if (!target) return;
    const displaced = entries.find(e => e.id !== id && e.layerIndex === newIndex);
    const oldIndex = target.layerIndex;
    this._layerEntries.update(arr => arr.map(e => {
      if (e.id === id) return { ...e, layerIndex: newIndex };
      if (displaced && e.id === displaced.id) return { ...e, layerIndex: oldIndex };
      return e;
    }));
    // Update Y positions and renderOrder for affected entries
    const updated = this._layerEntries();
    const updatedTarget = updated.find(e => e.id === id);
    const updatedDisplaced = displaced ? updated.find(e => e.id === displaced.id) : undefined;
    if (updatedTarget) this._updateLayerMeshHeights(updatedTarget);
    if (updatedDisplaced) this._updateLayerMeshHeights(updatedDisplaced);
    this._syncRenderOrders();
    this.scene.hasChanges.set(true);
  }

  paintDecal(e: MouseEvent, texId: string): void {
    this.paintDecalAt(e.clientX, e.clientY, texId);
  }

  paintDecalAt(clientX: number, clientY: number, texId: string): void {
    const tex = this.registry.textures().find((t) => t.id === texId)
      ?? this.registry.decalTextures().find((t) => t.id === texId);
    if (!tex) return;

    this.scene.setMouseCoords(clientX, clientY);
    this.scene.raycaster.setFromCamera(this.scene.mouse, this.scene.camera);
    if (!this.grid._tileMeshCache) {
      this.grid._tileMeshCache = this.grid.allTiles().map((t) => t.mesh);
    }
    const hits = this.scene.raycaster.intersectObjects(this.grid._tileMeshCache, false);
    if (!hits.length) return;

    const worldPt = hits[0].point;
    this._paintDecalAtPoint(worldPt, tex, clientX, clientY);
  }

  /** Full decal dab. brushSize and brushStrength are passed by the paint service. */
  paintDecalAtPoint(
    clientX: number,
    clientY: number,
    texId: string,
    brushSizeSegments: number,
    brushStrength: number,
  ): void {
    const tex = this.registry.textures().find((t) => t.id === texId)
      ?? this.registry.decalTextures().find((t) => t.id === texId);
    if (!tex) return;

    this.scene.setMouseCoords(clientX, clientY);
    this.scene.raycaster.setFromCamera(this.scene.mouse, this.scene.camera);
    if (!this.grid._tileMeshCache) {
      this.grid._tileMeshCache = this.grid.allTiles().map((t) => t.mesh);
    }
    const hits = this.scene.raycaster.intersectObjects(this.grid._tileMeshCache, false);
    if (!hits.length) return;

    const worldPt = hits[0].point;
    const worldRadius = brushSizeSegments * (this.grid.SIZE / this.grid.currentSegments);

    if (this._lastDecalStamp) {
      const ddx = worldPt.x - this._lastDecalStamp.x;
      const ddz = worldPt.z - this._lastDecalStamp.z;
      if (ddx * ddx + ddz * ddz < (worldRadius * 0.33) ** 2) return;
    }
    this._lastDecalStamp = { x: worldPt.x, z: worldPt.z };

    const layer = this._getActiveLayerData();
    if (!layer) return;

    const { canvas: bigCanvas, minX, maxX, minZ, maxZ } = layer;
    const W = bigCanvas.width;
    const H = bigCanvas.height;

    const cx = ((worldPt.x - minX) / (maxX - minX)) * W;
    const cy = ((worldPt.z - minZ) / (maxZ - minZ)) * H;
    const rx = (worldRadius / (maxX - minX)) * W;
    const ry = (worldRadius / (maxZ - minZ)) * H;
    const r = Math.max(rx, ry);
    const str = brushStrength;

    const tilesAcrossX = Math.ceil(W / TILE_SIZE);
    const tilesAcrossY = Math.ceil(H / TILE_SIZE);
    const minCol = Math.max(0, Math.floor((cx - r) / TILE_SIZE));
    const maxCol = Math.min(tilesAcrossX - 1, Math.floor((cx + r) / TILE_SIZE));
    const minRow = Math.max(0, Math.floor((cy - r) / TILE_SIZE));
    const maxRow = Math.min(tilesAcrossY - 1, Math.floor((cy + r) / TILE_SIZE));
    if (minCol > maxCol || minRow > maxRow) return;

    const dabSize = Math.ceil(r * 2);
    if (!this._dabCanvas || this._dabCanvasSize !== dabSize) {
      if (!this._dabCanvas) {
        this._dabCanvas = document.createElement("canvas");
        this._dabCtx = this._dabCanvas.getContext("2d")!;
      }
      this._dabCanvas.width = dabSize;
      this._dabCanvas.height = dabSize;
      this._dabCanvasSize = dabSize;
      this._patternCache.clear();
    }
    const dabCtx = this._dabCtx!;

    const stampDabOntoTile = (
      sourceImg: HTMLImageElement | null,
      flatColor: string | null,
      tileCtx: CanvasRenderingContext2D,
      tileCx: number,
      tileCy: number,
    ) => {
      dabCtx.clearRect(0, 0, dabSize, dabSize);
      dabCtx.globalCompositeOperation = "source-over";

      if (sourceImg && sourceImg.complete && sourceImg.naturalWidth > 0) {
        if (tex.isDecal) {
          // Stamp the decal image once at a random rotation, scaled to brush size.
          dabCtx.save();
          dabCtx.translate(r, r);
          dabCtx.rotate(Math.random() * Math.PI * 2);
          dabCtx.drawImage(sourceImg, -r, -r, dabSize, dabSize);
          dabCtx.restore();
        } else {
          const texWorldSize = this.grid.SIZE / 4;
          const texPixelSize = (texWorldSize / (maxX - minX)) * W;
          const scale = texPixelSize / sourceImg.naturalWidth;
          let pattern = this._patternCache.get(sourceImg.src);
          if (!pattern) {
            pattern = dabCtx.createPattern(sourceImg, "repeat")!;
            if (pattern) this._patternCache.set(sourceImg.src, pattern);
          }
          if (pattern) {
            const ox = ((cx - r) % texPixelSize + texPixelSize) % texPixelSize;
            const oy = ((cy - r) % texPixelSize + texPixelSize) % texPixelSize;
            pattern.setTransform(new DOMMatrix([scale, 0, 0, scale, -ox, -oy]));
            dabCtx.fillStyle = pattern;
            dabCtx.fillRect(0, 0, dabSize, dabSize);
          }
        }
      } else if (flatColor) {
        dabCtx.fillStyle = flatColor;
        dabCtx.fillRect(0, 0, dabSize, dabSize);
      }

      if (!tex.isDecal) {
        const grad = dabCtx.createRadialGradient(r, r, 0, r, r, r);
        grad.addColorStop(0, `rgba(0,0,0,${str})`);
        grad.addColorStop(0.6, `rgba(0,0,0,${str * 0.4})`);
        grad.addColorStop(1, "rgba(0,0,0,0)");
        dabCtx.globalCompositeOperation = "destination-in";
        dabCtx.fillStyle = grad;
        dabCtx.fillRect(0, 0, dabSize, dabSize);
      }

      tileCtx.drawImage(this._dabCanvas!, Math.round(tileCx - r), Math.round(tileCy - r));
    };

    const activeEntry = this._getActiveEntry();
    if (!activeEntry) return;

    for (let col = minCol; col <= maxCol; col++) {
      for (let row = minRow; row <= maxRow; row++) {
        const tile = this._getOrCreateDecalTile(activeEntry, col, row);
        const tileCx = cx - col * TILE_SIZE;
        const tileCy = cy - row * TILE_SIZE;
        const key = `${col},${row}`;

        if (tex.url) {
          const img = this.getOrLoadImage(tex.url);
          if (img.complete && img.naturalWidth > 0) stampDabOntoTile(img, null, tile.ctx, tileCx, tileCy);
          if (tex.normalUrl) {
            const nImg = this.getOrLoadImage(tex.normalUrl);
            stampDabOntoTile(nImg.complete && nImg.naturalWidth > 0 ? nImg : null, "rgb(128,128,255)", tile.normalCtx, tileCx, tileCy);
          } else {
            stampDabOntoTile(null, "rgb(128,128,255)", tile.normalCtx, tileCx, tileCy);
          }
          if (tex.roughnessUrl) {
            const rImg = this.getOrLoadImage(tex.roughnessUrl);
            stampDabOntoTile(rImg.complete && rImg.naturalWidth > 0 ? rImg : null, FLAT_ROUGH, tile.roughCtx, tileCx, tileCy);
          } else {
            stampDabOntoTile(null, FLAT_ROUGH, tile.roughCtx, tileCx, tileCy);
          }
        } else {
          const [cr, cg, cb] = this._hexToRgb(tex.color);
          const grad = tile.ctx.createRadialGradient(tileCx, tileCy, 0, tileCx, tileCy, r);
          grad.addColorStop(0, `rgba(${Math.round(cr * 255)},${Math.round(cg * 255)},${Math.round(cb * 255)},${str})`);
          grad.addColorStop(1, `rgba(${Math.round(cr * 255)},${Math.round(cg * 255)},${Math.round(cb * 255)},0)`);
          tile.ctx.fillStyle = grad;
          tile.ctx.beginPath();
          tile.ctx.arc(tileCx, tileCy, r, 0, Math.PI * 2);
          tile.ctx.fill();
          stampDabOntoTile(null, "rgb(128,128,255)", tile.normalCtx, tileCx, tileCy);
          stampDabOntoTile(null, FLAT_ROUGH, tile.roughCtx, tileCx, tileCy);
        }

        layer.dirtyTiles.add(key);
      }
    }

    this._scheduleRecompose(activeEntry);
    this.scene.hasChanges.set(true);
  }

  eraseDecalAtPoint(
    clientX: number,
    clientY: number,
    brushSizeSegments: number,
    brushStrength: number,
  ): void {
    const activeEntry = this._getActiveEntry();
    if (!activeEntry) return;
    const layer = activeEntry.data;

    this.scene.setMouseCoords(clientX, clientY);
    this.scene.raycaster.setFromCamera(this.scene.mouse, this.scene.camera);
    if (!this.grid._tileMeshCache) {
      this.grid._tileMeshCache = this.grid.allTiles().map((t) => t.mesh);
    }
    const hits = this.scene.raycaster.intersectObjects(this.grid._tileMeshCache, false);
    if (!hits.length) return;

    const worldPt = hits[0].point;
    const worldRadius = brushSizeSegments * (this.grid.SIZE / this.grid.currentSegments);
    const { minX, maxX, minZ, maxZ } = layer;
    const W = layer.canvas.width;
    const H = layer.canvas.height;

    const cx = ((worldPt.x - minX) / (maxX - minX)) * W;
    const cy = ((worldPt.z - minZ) / (maxZ - minZ)) * H;
    const rx = (worldRadius / (maxX - minX)) * W;
    const ry = (worldRadius / (maxZ - minZ)) * H;
    const r = Math.max(rx, ry);

    const tilesAcrossX = Math.ceil(W / TILE_SIZE);
    const tilesAcrossY = Math.ceil(H / TILE_SIZE);
    const minCol = Math.max(0, Math.floor((cx - r) / TILE_SIZE));
    const maxCol = Math.min(tilesAcrossX - 1, Math.floor((cx + r) / TILE_SIZE));
    const minRow = Math.max(0, Math.floor((cy - r) / TILE_SIZE));
    const maxRow = Math.min(tilesAcrossY - 1, Math.floor((cy + r) / TILE_SIZE));
    if (minCol > maxCol || minRow > maxRow) return;

    const eraseOnTile = (ctx: CanvasRenderingContext2D, tileCx: number, tileCy: number): void => {
      const grad = ctx.createRadialGradient(tileCx, tileCy, 0, tileCx, tileCy, r);
      grad.addColorStop(0, `rgba(0,0,0,${brushStrength})`);
      grad.addColorStop(0.6, `rgba(0,0,0,${brushStrength * 0.4})`);
      grad.addColorStop(1, "rgba(0,0,0,0)");
      ctx.globalCompositeOperation = "destination-out";
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(tileCx, tileCy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalCompositeOperation = "source-over";
    };

    for (let col = minCol; col <= maxCol; col++) {
      for (let row = minRow; row <= maxRow; row++) {
        const tile = this._getOrCreateDecalTile(activeEntry, col, row);
        const tileCx = cx - col * TILE_SIZE;
        const tileCy = cy - row * TILE_SIZE;
        eraseOnTile(tile.ctx, tileCx, tileCy);
        eraseOnTile(tile.normalCtx, tileCx, tileCy);
        eraseOnTile(tile.roughCtx, tileCx, tileCy);
        layer.dirtyTiles.add(`${col},${row}`);
      }
    }

    this._scheduleRecompose(activeEntry);
    this.scene.hasChanges.set(true);
  }

  updateDecalMeshHeights(): void {
    for (const entry of this._layerEntries()) {
      this._updateLayerMeshHeights(entry);
    }
  }

  resetDecalStroke(): void {
    this._lastDecalStamp = null;
  }

  /** Returns records for all layers (for saving). */
  getCanvasDecalRecords(): DecalLayerSaveRecord[] {
    const results: DecalLayerSaveRecord[] = [];
    for (const entry of this._layerEntries()) {
      this._recomposeLayerData(entry.data);
      const { canvas, normalCanvas, roughCanvas, minX, maxX, minZ, maxZ } = entry.data;
      results.push({
        id: entry.id,
        layerIndex: entry.layerIndex,
        imageData: canvas.toDataURL("image/png"),
        normalImageData: normalCanvas.toDataURL("image/png"),
        roughImageData: roughCanvas.toDataURL("image/png"),
        minX, maxX, minZ, maxZ,
      });
    }
    return results;
  }

  /** Legacy single-layer record (used by saveScene JSON download). */
  getCanvasDecalRecord(): DecalLayerRecord | null {
    const active = this.canvasDecal;
    if (!active) return null;
    this._recomposeLayerData(active);
    const { canvas, normalCanvas, roughCanvas, minX, maxX, minZ, maxZ } = active;
    return {
      imageData: canvas.toDataURL("image/png"),
      normalImageData: normalCanvas.toDataURL("image/png"),
      roughImageData: roughCanvas.toDataURL("image/png"),
      minX, maxX, minZ, maxZ,
    };
  }

  loadCanvasDecal(record: DecalLayerRecord): void {
    this.clearCanvasDecal();
    const id = `decal-layer-${Date.now()}`;
    const data = this._buildCanvasLayerFromRecord(record, 0);
    this._layerEntries.update(() => [{ id, layerIndex: 0, data }]);
    this.activeLayerId.set(id);
    this._appendDebugForLayer(id, data);
  }

  loadCanvasDecalLayers(records: DecalLayerSaveRecord[]): void {
    this.clearCanvasDecal();
    const entries: DecalLayerEntry[] = [];
    for (const rec of records) {
      const data = this._buildCanvasLayerFromRecord(rec, rec.layerIndex);
      entries.push({ id: rec.id, layerIndex: rec.layerIndex, data });
    }
    // Sort by layerIndex so last entry is the highest layer
    entries.sort((a, b) => a.layerIndex - b.layerIndex);
    this._layerEntries.set(entries);
    if (entries.length > 0) {
      this.activeLayerId.set(entries[entries.length - 1].id);
    }
    for (const entry of entries) {
      this._appendDebugForLayer(entry.id, entry.data);
    }
  }

  clearCanvasDecal(): void {
    for (const entry of this._layerEntries()) {
      this._disposeLayerData(entry.data);
      this._removeDebugForLayer(entry.id);
    }
    this._layerEntries.set([]);
    this.activeLayerId.set(null);
    this._patternCache.clear();
    this._dabCanvas = null; this._dabCtx = null; this._dabCanvasSize = 0;
  }

  preloadTextureImages(texId: string): void {
    const tex = this.registry.textures().find((t) => t.id === texId)
      ?? this.registry.decalTextures().find((t) => t.id === texId);
    if (!tex) return;
    if (tex.url) this.getOrLoadImage(tex.url);
    if (tex.normalUrl) this.getOrLoadImage(tex.normalUrl);
    if (tex.roughnessUrl) this.getOrLoadImage(tex.roughnessUrl);
  }

  dispose(): void {
    this.clearCanvasDecal();
    for (const img of this._imgCache.values()) img.src = "";
    this._imgCache.clear();
  }

  // ─── Internal ────────────────────────────────────────────────────────────────

  private _getActiveEntry(): DecalLayerEntry | null {
    const id = this.activeLayerId();
    if (!id) return null;
    return this._layerEntries().find(e => e.id === id) ?? null;
  }

  private _getActiveLayerData(): CanvasDecalLayer | null {
    return this._getActiveEntry()?.data ?? null;
  }

  /** Legacy shim for paintDecalAt (no brush size). */
  private _paintDecalAtPoint(worldPt: THREE.Vector3, tex: { id: string; url?: string; color: string; normalUrl?: string; roughnessUrl?: string }, _clientX: number, _clientY: number): void {
    void worldPt; void tex;
  }

  private _buildCanvasLayer(layerIndex: number): CanvasDecalLayer {
    const S = this.grid.SIZE;
    const minX = this.grid.gridMinCol() * S - S / 2;
    const maxX = this.grid.gridMaxCol() * S + S / 2;
    const minZ = this.grid.gridMinRow() * S - S / 2;
    const maxZ = this.grid.gridMaxRow() * S + S / 2;

    return this._createCanvasLayerGeometry(minX, maxX, minZ, maxZ, layerIndex);
  }

  private _buildCanvasLayerFromRecord(record: { minX: number; maxX: number; minZ: number; maxZ: number; imageData?: string; normalImageData?: string; roughImageData?: string }, layerIndex: number): CanvasDecalLayer {
    const { minX, maxX, minZ, maxZ } = record;
    const size = decalCanvasSize(Math.max(maxX - minX, maxZ - minZ));

    const canvas = document.createElement("canvas");
    canvas.width = size; canvas.height = size;
    const ctx = canvas.getContext("2d")!;
    const texture = new THREE.CanvasTexture(canvas);
    texture.anisotropy = DECAL_ANISOTROPY;
    if (record.imageData) {
      const img = new Image();
      // Stretch to the canvas: records saved at the old fixed 2048 may differ.
      img.onload = () => { ctx.drawImage(img, 0, 0, size, size); texture.needsUpdate = true; };
      img.src = record.imageData;
    }

    const normalCanvas = document.createElement("canvas");
    normalCanvas.width = size; normalCanvas.height = size;
    const normalCtx = normalCanvas.getContext("2d")!;
    normalCtx.fillStyle = "rgb(128,128,255)"; normalCtx.fillRect(0, 0, size, size);
    const normalTexture = new THREE.CanvasTexture(normalCanvas);
    normalTexture.colorSpace = THREE.NoColorSpace;
    normalTexture.anisotropy = DECAL_ANISOTROPY;
    if (record.normalImageData) {
      const nImg = new Image();
      nImg.onload = () => { normalCtx.drawImage(nImg, 0, 0, size, size); normalTexture.needsUpdate = true; };
      nImg.src = record.normalImageData;
    }

    const roughCanvas = document.createElement("canvas");
    roughCanvas.width = size; roughCanvas.height = size;
    const roughCtx = roughCanvas.getContext("2d")!;
    roughCtx.fillStyle = FLAT_ROUGH; roughCtx.fillRect(0, 0, size, size);
    const roughTexture = new THREE.CanvasTexture(roughCanvas);
    roughTexture.colorSpace = THREE.NoColorSpace;
    roughTexture.anisotropy = DECAL_ANISOTROPY;
    if (record.roughImageData) {
      const rImg = new Image();
      rImg.onload = () => { roughCtx.drawImage(rImg, 0, 0, size, size); roughTexture.needsUpdate = true; };
      rImg.src = record.roughImageData;
    }

    const W = maxX - minX;
    const H = maxZ - minZ;
    const segsX = Math.round((maxX - minX) / this.grid.SIZE) * this.grid.currentSegments;
    const segsZ = Math.round((maxZ - minZ) / this.grid.SIZE) * this.grid.currentSegments;
    const geo = new THREE.PlaneGeometry(W, H, segsX, segsZ);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshStandardMaterial({
      map: texture, normalMap: normalTexture, normalScale: new THREE.Vector2(1.5, 1.5),
      roughnessMap: roughTexture, transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, roughness: 1, metalness: 0,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set((minX + maxX) / 2, 0, (minZ + maxZ) / 2);
    mesh.renderOrder = layerIndex + 1;
    mesh.receiveShadow = true;
    this.scene.scene.add(mesh);

    const layer: CanvasDecalLayer = {
      canvas, ctx, texture, normalCanvas, normalCtx, normalTexture,
      roughCanvas, roughCtx, roughTexture, mesh, minX, maxX, minZ, maxZ,
      tiles: new Map(), dirtyTiles: new Set(), rafPending: false,
    };
    this._updateLayerMeshHeightsFromData(layer, layerIndex);
    return layer;
  }

  private _createCanvasLayerGeometry(minX: number, maxX: number, minZ: number, maxZ: number, layerIndex: number): CanvasDecalLayer {
    const size = decalCanvasSize(Math.max(maxX - minX, maxZ - minZ));

    const canvas = document.createElement("canvas");
    canvas.width = size; canvas.height = size;
    const ctx = canvas.getContext("2d")!;
    const texture = new THREE.CanvasTexture(canvas);
    texture.anisotropy = DECAL_ANISOTROPY;

    const normalCanvas = document.createElement("canvas");
    normalCanvas.width = size; normalCanvas.height = size;
    const normalCtx = normalCanvas.getContext("2d")!;
    normalCtx.fillStyle = "rgb(128,128,255)"; normalCtx.fillRect(0, 0, size, size);
    const normalTexture = new THREE.CanvasTexture(normalCanvas);
    normalTexture.colorSpace = THREE.NoColorSpace;
    normalTexture.anisotropy = DECAL_ANISOTROPY;

    const roughCanvas = document.createElement("canvas");
    roughCanvas.width = size; roughCanvas.height = size;
    const roughCtx = roughCanvas.getContext("2d")!;
    roughCtx.fillStyle = FLAT_ROUGH; roughCtx.fillRect(0, 0, size, size);
    const roughTexture = new THREE.CanvasTexture(roughCanvas);
    roughTexture.colorSpace = THREE.NoColorSpace;
    roughTexture.anisotropy = DECAL_ANISOTROPY;

    const W = maxX - minX;
    const H = maxZ - minZ;
    const segsX = this.grid.gridCols() * this.grid.currentSegments;
    const segsZ = this.grid.gridRows() * this.grid.currentSegments;
    const geo = new THREE.PlaneGeometry(W, H, segsX, segsZ);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshStandardMaterial({
      map: texture, normalMap: normalTexture, normalScale: new THREE.Vector2(1.5, 1.5),
      roughnessMap: roughTexture, transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, roughness: 1, metalness: 0,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set((minX + maxX) / 2, 0, (minZ + maxZ) / 2);
    mesh.renderOrder = layerIndex + 1;
    mesh.receiveShadow = true;
    this.scene.scene.add(mesh);

    const layer: CanvasDecalLayer = {
      canvas, ctx, texture, normalCanvas, normalCtx, normalTexture,
      roughCanvas, roughCtx, roughTexture, mesh, minX, maxX, minZ, maxZ,
      tiles: new Map(), dirtyTiles: new Set(), rafPending: false,
    };
    this._updateLayerMeshHeightsFromData(layer, layerIndex);
    return layer;
  }

  private _updateLayerMeshHeightsFromData(layer: CanvasDecalLayer, layerIndex: number): void {
    const { mesh, minX, maxX, minZ, maxZ } = layer;
    const pos = mesh.geometry.attributes["position"] as THREE.BufferAttribute;
    const cx = (minX + maxX) / 2;
    const cz = (minZ + maxZ) / 2;
    const yOffset = 0.001;
    for (let i = 0; i < pos.count; i++) {
      const worldX = pos.getX(i) + cx;
      const worldZ = pos.getZ(i) + cz;
      pos.setY(i, this.grid.getTerrainHeight(worldX, worldZ) + yOffset);
    }
    pos.needsUpdate = true;
  }

  private _updateLayerMeshHeights(entry: DecalLayerEntry): void {
    this._updateLayerMeshHeightsFromData(entry.data, entry.layerIndex);
  }

  private _syncRenderOrders(): void {
    for (const entry of this._layerEntries()) {
      entry.data.mesh.renderOrder = entry.layerIndex + 1;
    }
  }

  /** Kept for external callers (terrain sculpt) — updates all layer meshes. */
  getOrCreateCanvasDecal(): CanvasDecalLayer | null {
    return this._getActiveLayerData();
  }

  private _getOrCreateDecalTile(entry: DecalLayerEntry, col: number, row: number): DecalTile {
    const layer = entry.data;
    const key = `${col},${row}`;
    const existing = layer.tiles.get(key);
    if (existing) return existing;

    const c = document.createElement("canvas"); c.width = TILE_SIZE; c.height = TILE_SIZE;
    const ctx = c.getContext("2d")!;
    const nc = document.createElement("canvas"); nc.width = TILE_SIZE; nc.height = TILE_SIZE;
    const nctx = nc.getContext("2d")!;
    nctx.fillStyle = "rgb(128,128,255)"; nctx.fillRect(0, 0, TILE_SIZE, TILE_SIZE);
    const rc = document.createElement("canvas"); rc.width = TILE_SIZE; rc.height = TILE_SIZE;
    const rctx = rc.getContext("2d")!;
    rctx.fillStyle = FLAT_ROUGH; rctx.fillRect(0, 0, TILE_SIZE, TILE_SIZE);

    const bx = col * TILE_SIZE;
    const by = row * TILE_SIZE;
    ctx.drawImage(layer.canvas, bx, by, TILE_SIZE, TILE_SIZE, 0, 0, TILE_SIZE, TILE_SIZE);
    nctx.drawImage(layer.normalCanvas, bx, by, TILE_SIZE, TILE_SIZE, 0, 0, TILE_SIZE, TILE_SIZE);
    rctx.drawImage(layer.roughCanvas, bx, by, TILE_SIZE, TILE_SIZE, 0, 0, TILE_SIZE, TILE_SIZE);

    const tile: DecalTile = { canvas: c, ctx, normalCanvas: nc, normalCtx: nctx, roughCanvas: rc, roughCtx: rctx };
    layer.tiles.set(key, tile);
    return tile;
  }

  private _recomposeLayerData(layer: CanvasDecalLayer): void {
    if (layer.rafPending) layer.rafPending = false;
    if (layer.dirtyTiles.size === 0) return;

    for (const key of layer.dirtyTiles) {
      const tile = layer.tiles.get(key);
      if (!tile) continue;
      const [col, row] = key.split(",").map(Number);
      const bx = col * TILE_SIZE;
      const by = row * TILE_SIZE;
      layer.ctx.clearRect(bx, by, TILE_SIZE, TILE_SIZE);
      layer.ctx.drawImage(tile.canvas, bx, by);
      layer.normalCtx.clearRect(bx, by, TILE_SIZE, TILE_SIZE);
      layer.normalCtx.drawImage(tile.normalCanvas, bx, by);
      layer.roughCtx.clearRect(bx, by, TILE_SIZE, TILE_SIZE);
      layer.roughCtx.drawImage(tile.roughCanvas, bx, by);
    }
    layer.dirtyTiles.clear();
    layer.texture.needsUpdate = true;
    layer.normalTexture.needsUpdate = true;
    layer.roughTexture.needsUpdate = true;
  }

  private _scheduleRecompose(entry: DecalLayerEntry): void {
    const layer = entry.data;
    if (layer.rafPending) return;
    layer.rafPending = true;
    requestAnimationFrame(() => this._recomposeLayerData(layer));
  }

  private _disposeLayerData(data: CanvasDecalLayer): void {
    this.scene.scene.remove(data.mesh);
    data.mesh.geometry.dispose();
    (data.mesh.material as THREE.Material).dispose();
    data.texture.dispose();
    data.normalTexture.dispose();
    data.roughTexture.dispose();
  }

  private _appendDebugForLayer(id: string, data: CanvasDecalLayer): void {
    if (!DEBUG_DECAL_CANVASES) return;
    this._removeDebugForLayer(id);
    const sidebar = document.querySelector(".floating-toolbar");
    const panel = document.createElement("div");
    panel.style.cssText = sidebar
      ? "display:flex;flex-direction:column;gap:6px;margin-top:10px;padding-top:8px;border-top:1px solid #888;font:10px/1.4 monospace;color:#444;"
      : "position:fixed;left:8px;bottom:8px;z-index:9999;display:flex;flex-direction:column;gap:6px;padding:6px;background:rgba(0,0,0,0.65);border:1px solid #555;border-radius:4px;font:10px/1.4 monospace;color:#ddd;pointer-events:none;";

    const cell = (label: string, c: HTMLCanvasElement): HTMLDivElement => {
      const wrap = document.createElement("div");
      wrap.style.cssText = "display:flex;flex-direction:column;align-items:center;gap:2px;";
      const cap = document.createElement("span"); cap.textContent = label;
      c.style.cssText = "width:100%;aspect-ratio:1/1;height:auto;image-rendering:pixelated;border:1px solid #888;" +
        "background-image:linear-gradient(45deg,#333 25%,transparent 25%),linear-gradient(-45deg,#333 25%,transparent 25%)," +
        "linear-gradient(45deg,transparent 75%,#333 75%),linear-gradient(-45deg,transparent 75%,#333 75%);" +
        "background-size:16px 16px;background-position:0 0,0 8px,8px -8px,-8px 0;";
      wrap.append(cap, c);
      return wrap;
    };

    panel.append(
      cell("decal · color", data.canvas),
      cell("decal · normal", data.normalCanvas),
      cell("decal · gloss", data.roughCanvas),
    );
    (sidebar ?? document.body).appendChild(panel);
    this._decalDebugPanels.set(id, panel);
  }

  private _removeDebugForLayer(id: string): void {
    const panel = this._decalDebugPanels.get(id);
    if (panel) {
      panel.remove();
      this._decalDebugPanels.delete(id);
    }
  }

  getOrLoadImage(url: string): HTMLImageElement {
    let img = this._imgCache.get(url);
    if (!img) {
      img = new Image(); img.crossOrigin = "anonymous"; img.src = url;
      this._imgCache.set(url, img);
    }
    return img;
  }

  private _hexToRgb(hex: string): [number, number, number] {
    const n = parseInt(hex.replace("#", ""), 16);
    return [((n >> 16) & 0xff) / 255, ((n >> 8) & 0xff) / 255, (n & 0xff) / 255];
  }
}
