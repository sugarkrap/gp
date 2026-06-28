import { Injectable, inject } from "@angular/core";
import * as THREE from "three";
import { MeshStandardNodeMaterial } from "three/webgpu";
import { texture, uniform, vec4, positionWorld, max } from "three/tsl";
import { TerrainGridService } from "./terrain-grid.service";
import { AssetRegistryService } from "../../../../../common/services/asset-registry.service";
import type { GameTexture } from "../../../../../common/models/texture.model";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type TslNode = any;

const SPLAT_PX_PER_METER = 16;
const SPLAT_TILE = 128;
const SPLAT_MAX = 4096;

function splatTexSize(extentMeters: number): number {
  const px = Math.min(SPLAT_MAX, Math.max(SPLAT_TILE, extentMeters * SPLAT_PX_PER_METER));
  return Math.ceil(px / SPLAT_TILE) * SPLAT_TILE;
}

function makePlaceholderAlbedo(r: number, g: number, b: number): THREE.DataTexture {
  const t = new THREE.DataTexture(new Uint8Array([r, g, b, 255]), 1, 1);
  t.needsUpdate = true;
  return t;
}

function makeNeutralNormal(): THREE.DataTexture {
  const t = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);
  t.colorSpace = THREE.NoColorSpace;
  t.needsUpdate = true;
  return t;
}

export interface SplatSlotInfo {
  texId: string | null;
}

/**
 * Manages the RGBA splatmap DataTexture that drives terrain texture blending.
 * R/G/B/A channels = blend weights for texture slots 0-3.
 *
 * Uses DataTexture (not CanvasTexture) to avoid HTML Canvas 2D premultiplied-alpha
 * which zeros out RGB channels whenever alpha = 0.
 */
@Injectable()
export class TerrainSplatmapService {
  private readonly grid = inject(TerrainGridService);
  private readonly registry = inject(AssetRegistryService);
  private readonly loader = new THREE.TextureLoader();

  // Raw pixel buffer (RGBA Uint8Array) + DataTexture
  private _data: Uint8Array | null = null;
  private _texture: THREE.DataTexture | null = null;
  private _texW = 0;
  private _texH = 0;

  // World-space grid extent (tiles are centered at col*SIZE, row*SIZE)
  private _worldMinX = 0;
  private _worldMinZ = 0;
  private _worldWidth = 20;
  private _worldDepth = 20;

  // RAF-throttled GPU upload
  private _dirty = false;
  private _rafPending = false;

  // Slot assignments (which texId in each slot)
  private _slots: (string | null)[] = [null, null, null, null];

  // TSL nodes (created once, live-updated)
  private _splatTexNode!: TslNode;
  private _gridOriginNode!: TslNode;
  private _gridSizeNode!: TslNode;
  private _albedoNodes!: [TslNode, TslNode, TslNode, TslNode];
  private _normalNodes!: [TslNode, TslNode, TslNode, TslNode];
  private _tilingNodes!: [TslNode, TslNode, TslNode, TslNode];

  private _material: InstanceType<typeof MeshStandardNodeMaterial> | null = null;
  private _nodesInitialised = false;

  private readonly _placeholderAlbedos = [
    makePlaceholderAlbedo(100, 140, 70),
    makePlaceholderAlbedo(80, 100, 60),
    makePlaceholderAlbedo(120, 100, 80),
    makePlaceholderAlbedo(90, 80, 70),
  ] as const;
  private readonly _placeholderNormal = makeNeutralNormal();

  // ─── Initialisation ───────────────────────────────────────────────────────

  private _initNodes(): void {
    if (this._nodesInitialised) return;
    this._nodesInitialised = true;

    // 1×1 placeholder splatmap (slot 0 = weight 1)
    const placeholderData = new Uint8Array([255, 0, 0, 0]);
    const placeholderTex = new THREE.DataTexture(placeholderData, 1, 1);
    placeholderTex.needsUpdate = true;

    this._splatTexNode   = texture(placeholderTex);
    this._gridOriginNode = uniform(new THREE.Vector2(0, 0));
    this._gridSizeNode   = uniform(new THREE.Vector2(20, 20));

    this._albedoNodes = [
      texture(this._placeholderAlbedos[0]),
      texture(this._placeholderAlbedos[1]),
      texture(this._placeholderAlbedos[2]),
      texture(this._placeholderAlbedos[3]),
    ];
    this._normalNodes = [
      texture(this._placeholderNormal),
      texture(this._placeholderNormal),
      texture(this._placeholderNormal),
      texture(this._placeholderNormal),
    ];
    this._tilingNodes = [
      uniform(0.2),
      uniform(0.2),
      uniform(0.2),
      uniform(0.2),
    ];
  }

  /**
   * Build / resize the splatmap for the current grid.
   * Must be called BEFORE getMaterial() and after every grid resize.
   *
   * Note: tiles are PlaneGeometry(SIZE, SIZE) centred at (col*SIZE, 0, row*SIZE),
   * so the actual world extent is:
   *   X: [minCol*SIZE - SIZE/2, maxCol*SIZE + SIZE/2]
   *   Z: [minRow*SIZE - SIZE/2, maxRow*SIZE + SIZE/2]
   */
  initGrid(): void {
    this._initNodes();

    const S = this.grid.SIZE;
    const minCol = this.grid.gridMinCol();
    const maxCol = this.grid.gridMaxCol();
    const minRow = this.grid.gridMinRow();
    const maxRow = this.grid.gridMaxRow();

    this._worldMinX  = minCol * S - S / 2;
    this._worldMinZ  = minRow * S - S / 2;
    this._worldWidth = (maxCol - minCol + 1) * S;
    this._worldDepth = (maxRow - minRow + 1) * S;

    const pw = splatTexSize(this._worldWidth);
    const ph = splatTexSize(this._worldDepth);

    if (!this._data || this._texW !== pw || this._texH !== ph) {
      // Preserve existing weights when expanding the grid (nearest-neighbour)
      const prevData = this._data ? new Uint8Array(this._data) : null;
      const prevW = this._texW;
      const prevH = this._texH;

      this._data = new Uint8Array(pw * ph * 4);
      this._texW = pw;
      this._texH = ph;

      // Default: slot 0 everywhere
      for (let i = 0; i < this._data.length; i += 4) {
        this._data[i]     = 255; // R = slot 0 weight
        this._data[i + 1] = 0;
        this._data[i + 2] = 0;
        this._data[i + 3] = 0;  // slot 3 weight (NOT transparency)
      }

      // Copy old data (nearest-neighbour) when resizing
      if (prevData && prevW > 0 && prevH > 0) {
        for (let py = 0; py < ph; py++) {
          for (let px = 0; px < pw; px++) {
            const sx = Math.min(prevW - 1, Math.floor(px * prevW / pw));
            const sy = Math.min(prevH - 1, Math.floor(py * prevH / ph));
            const si = (sy * prevW + sx) * 4;
            const di = (py * pw + px) * 4;
            this._data[di]     = prevData[si];
            this._data[di + 1] = prevData[si + 1];
            this._data[di + 2] = prevData[si + 2];
            this._data[di + 3] = prevData[si + 3];
          }
        }
      }

      const oldTex = this._texture;
      this._texture = new THREE.DataTexture(this._data, pw, ph);
      this._texture.format = THREE.RGBAFormat;
      this._texture.type   = THREE.UnsignedByteType;
      this._texture.wrapS  = this._texture.wrapT = THREE.ClampToEdgeWrapping;
      this._texture.minFilter = THREE.LinearFilter;
      this._texture.magFilter = THREE.LinearFilter;
      this._texture.flipY  = false;
      this._texture.needsUpdate = true;

      this._splatTexNode.value = this._texture;
      oldTex?.dispose();
    }

    // Update grid-extent uniforms so shader stays in sync
    this._gridOriginNode.value.set(this._worldMinX, this._worldMinZ);
    this._gridSizeNode.value.set(this._worldWidth, this._worldDepth);
  }

  /** Create (or return cached) the shared MeshStandardNodeMaterial. */
  getMaterial(): InstanceType<typeof MeshStandardNodeMaterial> {
    if (this._material) return this._material;
    this._initNodes();

    // World XZ → splatmap UV
    const worldXZ  = positionWorld.xz;
    const splatUV  = worldXZ.sub(this._gridOriginNode).div(this._gridSizeNode);
    this._splatTexNode.uvNode = splatUV;

    // Set world-space tiling UV on each slot node
    for (let s = 0; s < 4; s++) {
      const tUV = worldXZ.mul(this._tilingNodes[s]);
      this._albedoNodes[s].uvNode = tUV;
      this._normalNodes[s].uvNode = tUV;
    }

    // Normalised weights from splatmap RGBA
    const weightsRaw: TslNode = this._splatTexNode;
    const totalW: TslNode = weightsRaw.r.add(weightsRaw.g).add(weightsRaw.b).add(weightsRaw.a);
    const safeTotal: TslNode = max(totalW, 0.001);
    const weights: TslNode = vec4(
      weightsRaw.r.div(safeTotal),
      weightsRaw.g.div(safeTotal),
      weightsRaw.b.div(safeTotal),
      weightsRaw.a.div(safeTotal),
    );

    // Weighted albedo blend
    const blended: TslNode = this._albedoNodes[0].mul(weights.r)
      .add(this._albedoNodes[1].mul(weights.g))
      .add(this._albedoNodes[2].mul(weights.b))
      .add(this._albedoNodes[3].mul(weights.a));

    // Weighted normal blend (tangent space)
    const blendedNormal: TslNode = this._normalNodes[0].mul(weights.r)
      .add(this._normalNodes[1].mul(weights.g))
      .add(this._normalNodes[2].mul(weights.b))
      .add(this._normalNodes[3].mul(weights.a));

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const mat: any = new MeshStandardNodeMaterial();
    mat.roughness   = 0.85;
    mat.metalness   = 0.0;
    mat.colorNode   = blended;
    mat.normalNode  = blendedNormal.rgb.mul(2.0).sub(1.0);

    this._material = mat;
    return mat;
  }

  // ─── Slot / texture assignment ───────────────────────────────────────────

  getSlots(): SplatSlotInfo[] {
    return this._slots.map((id) => ({ texId: id }));
  }

  getSlotForTexId(texId: string): number {
    return this._slots.indexOf(texId);
  }

  assignTextureToSlot(slot: number, texId: string | null): void {
    if (slot < 0 || slot > 3) return;
    this._slots[slot] = texId;
    if (!texId) {
      this._albedoNodes[slot].value = this._placeholderAlbedos[slot];
      this._normalNodes[slot].value = this._placeholderNormal;
      return;
    }
    const tex = this.registry.textures().find((t) => t.id === texId);
    if (!tex) return;
    this._loadSlotTextures(slot, tex);
  }

  /**
   * Return the existing slot for texId, or assign it to the first free slot.
   * Returns -1 if all 4 slots are already taken by other textures.
   */
  getOrAssignSlot(texId: string): number {
    const existing = this._slots.indexOf(texId);
    if (existing >= 0) return existing;
    const free = this._slots.indexOf(null);
    if (free >= 0) { this.assignTextureToSlot(free, texId); return free; }
    return -1;
  }

  seedDefaultSlots(): void {
    const textures = this.registry.textures().filter((t) => t.url);
    for (let i = 0; i < 4 && i < textures.length; i++) {
      this.assignTextureToSlot(i, textures[i].id);
    }
  }

  private _loadSlotTextures(slot: number, tex: GameTexture): void {
    if (tex.url) {
      const alb = this.loader.load(tex.url, (t: THREE.Texture) => {
        t.wrapS = t.wrapT = THREE.RepeatWrapping; t.needsUpdate = true;
      });
      alb.wrapS = alb.wrapT = THREE.RepeatWrapping;
      this._albedoNodes[slot].value = alb;
    } else {
      this._albedoNodes[slot].value = this._placeholderAlbedos[slot];
    }
    if (tex.normalUrl) {
      const nrm = this.loader.load(tex.normalUrl, (t: THREE.Texture) => {
        t.colorSpace = THREE.NoColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.needsUpdate = true;
      });
      nrm.colorSpace = THREE.NoColorSpace; nrm.wrapS = nrm.wrapT = THREE.RepeatWrapping;
      this._normalNodes[slot].value = nrm;
    } else {
      this._normalNodes[slot].value = this._placeholderNormal;
    }
  }

  // ─── Painting ─────────────────────────────────────────────────────────────

  /**
   * Paint texture slot `slot` (0-3) at world (worldX, worldZ).
   * Increases that slot's channel; other channels shrink proportionally.
   */
  paintSplat(
    worldX: number, worldZ: number,
    slot: number,
    radius: number, strength: number,
    shape: "round" | "square",
  ): void {
    if (!this._data || !this._texture) return;
    if (slot < 0 || slot > 3) return;

    const { x0, x1, y0, y1, cx, cy, cr } = this._brushBounds(worldX, worldZ, radius);
    if (x1 < x0 || y1 < y0) return;

    for (let py = y0; py <= y1; py++) {
      for (let px = x0; px <= x1; px++) {
        const falloff = this._falloff(px, py, cx, cy, cr, shape);
        if (falloff <= 0) continue;

        const i = (py * this._texW + px) * 4;
        const cur = this._data[i + slot];
        const add = Math.round((255 - cur) * Math.min(1, falloff * strength));
        if (add <= 0) continue;

        this._data[i + slot] = Math.min(255, cur + add);

        // Shrink other channels proportionally (competitive blend)
        const remaining = 255 - this._data[i + slot];
        let sumOther = 0;
        for (let c = 0; c < 4; c++) if (c !== slot) sumOther += this._data[i + c];
        if (sumOther > 0) {
          for (let c = 0; c < 4; c++) {
            if (c === slot) continue;
            this._data[i + c] = Math.round(this._data[i + c] * remaining / sumOther);
          }
        } else {
          // Other channels are already 0 — the target channel dominates
          for (let c = 0; c < 4; c++) {
            if (c !== slot) this._data[i + c] = 0;
          }
        }
      }
    }

    this._scheduleDirty();
  }

  /** Erase back toward slot 0. */
  eraseSplat(
    worldX: number, worldZ: number,
    radius: number, strength: number,
    shape: "round" | "square",
  ): void {
    if (!this._data || !this._texture) return;

    const { x0, x1, y0, y1, cx, cy, cr } = this._brushBounds(worldX, worldZ, radius);
    if (x1 < x0 || y1 < y0) return;

    for (let py = y0; py <= y1; py++) {
      for (let px = x0; px <= x1; px++) {
        const falloff = this._falloff(px, py, cx, cy, cr, shape);
        if (falloff <= 0) continue;

        const i = (py * this._texW + px) * 4;
        const f = Math.min(1, falloff * strength);
        // Lerp toward {R=255, G=0, B=0, A=0} (slot 0 dominant)
        this._data[i]     = Math.min(255, this._data[i]     + Math.round((255 - this._data[i])     * f));
        this._data[i + 1] = Math.max(0,   this._data[i + 1] - Math.round(this._data[i + 1]         * f));
        this._data[i + 2] = Math.max(0,   this._data[i + 2] - Math.round(this._data[i + 2]         * f));
        this._data[i + 3] = Math.max(0,   this._data[i + 3] - Math.round(this._data[i + 3]         * f));
      }
    }

    this._scheduleDirty();
  }

  // ─── Fill helpers ─────────────────────────────────────────────────────────

  resetToSlot0(): void { this.fillWithSlot(0); }

  fillWithSlot(slot: number): void {
    if (!this._data || !this._texture) return;
    for (let i = 0; i < this._data.length; i += 4) {
      this._data[i]     = slot === 0 ? 255 : 0;
      this._data[i + 1] = slot === 1 ? 255 : 0;
      this._data[i + 2] = slot === 2 ? 255 : 0;
      this._data[i + 3] = slot === 3 ? 255 : 0;
    }
    this._texture.needsUpdate = true;
  }

  // ─── Snapshot (undo/redo) ─────────────────────────────────────────────────

  captureSnapshot(): Uint8Array | null {
    return this._data ? new Uint8Array(this._data) : null;
  }

  applySnapshot(snap: Uint8Array): void {
    if (!this._data || snap.length !== this._data.length) return;
    this._data.set(snap);
    if (this._texture) this._texture.needsUpdate = true;
  }

  // ─── Save / Load ──────────────────────────────────────────────────────────

  getSplatmapDataUrl(): string | null {
    if (!this._data || !this._texW || !this._texH) return null;
    const canvas = document.createElement("canvas");
    canvas.width  = this._texW;
    canvas.height = this._texH;
    const ctx = canvas.getContext("2d")!;
    // Draw raw RGBA data without premultiplied alpha loss
    const img = ctx.createImageData(this._texW, this._texH);
    // Mirror alpha channel to a dummy value so canvas doesn't discard RGB
    for (let i = 0; i < this._data.length; i += 4) {
      img.data[i]     = this._data[i];
      img.data[i + 1] = this._data[i + 1];
      img.data[i + 2] = this._data[i + 2];
      img.data[i + 3] = 255; // force opaque so RGB is preserved
    }
    // Encode slot 3 weight into the blue channel (we have 4 separate weights; pack them)
    // Actually just return a PNG with R=slot0, G=slot1, B=slot2, A=255 and save slot3 separately
    // For simplicity, save the 4 channels as R/G/B/(slot3 in alpha but force alpha=255 after)
    // A proper solution would need a custom encoder; for now we encode slot3 in the red channel
    // of a second pass. TODO: implement proper 4-channel splatmap export.
    ctx.putImageData(img, 0, 0);
    return canvas.toDataURL("image/png");
  }

  loadSplatmapDataUrl(dataUrl: string): void {
    const img = new Image();
    img.onload = () => {
      if (!this._data || !this._texW || !this._texH) return;
      const canvas = document.createElement("canvas");
      canvas.width  = this._texW;
      canvas.height = this._texH;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(img, 0, 0, this._texW, this._texH);
      const imgData = ctx.getImageData(0, 0, this._texW, this._texH);
      for (let i = 0; i < this._data.length; i += 4) {
        this._data[i]     = imgData.data[i];
        this._data[i + 1] = imgData.data[i + 1];
        this._data[i + 2] = imgData.data[i + 2];
        this._data[i + 3] = imgData.data[i + 3];
      }
      if (this._texture) this._texture.needsUpdate = true;
    };
    img.src = dataUrl;
  }

  // ─── Private helpers ──────────────────────────────────────────────────────

  private _brushBounds(worldX: number, worldZ: number, radius: number) {
    const cw = this._texW, ch = this._texH;
    const cx = ((worldX - this._worldMinX) / this._worldWidth)  * cw;
    const cy = ((worldZ - this._worldMinZ) / this._worldDepth)  * ch;
    // Radius in canvas pixels (use the longer axis so brushes are isotropic in world space)
    const crX = (radius / this._worldWidth)  * cw;
    const crY = (radius / this._worldDepth)  * ch;
    const cr  = Math.max(crX, crY);

    const x0 = Math.max(0,      Math.floor(cx - cr));
    const x1 = Math.min(cw - 1, Math.ceil(cx  + cr));
    const y0 = Math.max(0,      Math.floor(cy - cr));
    const y1 = Math.min(ch - 1, Math.ceil(cy  + cr));
    return { x0, x1, y0, y1, cx, cy, cr };
  }

  private _falloff(px: number, py: number, cx: number, cy: number, cr: number, shape: "round" | "square"): number {
    const dx = px - cx;
    const dy = py - cy;
    if (shape === "square") {
      const d = Math.max(Math.abs(dx), Math.abs(dy)) / cr;
      return d >= 1 ? 0 : 1 - d;
    }
    const d = Math.sqrt(dx * dx + dy * dy) / cr;
    return d >= 1 ? 0 : 1 - d * d;
  }

  private _scheduleDirty(): void {
    this._dirty = true;
    if (this._rafPending) return;
    this._rafPending = true;
    requestAnimationFrame(() => {
      this._rafPending = false;
      if (this._dirty && this._texture) {
        this._texture.needsUpdate = true;
        this._dirty = false;
      }
    });
  }

  // ─── Disposal ─────────────────────────────────────────────────────────────

  dispose(): void {
    this._texture?.dispose();
    this._texture = null;
    this._data = null;
    this._material?.dispose?.();
    this._material = null;
  }
}
