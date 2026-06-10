import { Injectable, inject } from '@angular/core';

export interface DecalCanvasEntry {
   id: string;
   position: import('three').Vector3;
   context: CanvasRenderingContext2D;
   layer: string;
   canvas: HTMLCanvasElement;
   texture: import('three').Texture;
   mesh: import('three').Mesh;
   bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
   /** Call after drawing on `context` to push the changes to the GPU texture. */
   markDirty(): void;
}

import * as THREE from 'three';
import { GameSceneService } from './game-scene.service';
import { AssetRegistryService } from '../common/services/asset-registry.service';
import { GraphicsService } from './world/graphics.service';
import type {
   ParsedMap,
   ParsedMapTile,
   DecalMapEntry,
} from '../common/models/map.model';
import type { GameTexture } from '../common/models/texture.model';
import {
   eraseDecalOnCanvas,
   type DecalBrushHit,
} from '../common/utils/decal-canvas-erase';

export interface DecalApplyResult extends DecalBrushHit {
   context: CanvasRenderingContext2D;
}

@Injectable({ providedIn: 'root' })
export class GameWorldService {
   private readonly sceneSvc = inject(GameSceneService);
   private readonly registry = inject(AssetRegistryService);
   private readonly gfxSvc = inject(GraphicsService);

   private terrainTiles: THREE.Mesh[] = [];
   private mapTilesData: ParsedMapTile[] = [];
   private decalMesh: THREE.Mesh | null = null;
   private readonly texCache = new Map<string, THREE.Texture>();

   /** Canvas contexts for decal layers, keyed by layer id. */
   private _decalCanvasEntries: DecalCanvasEntry[] = [];
   private readonly _programmaticDecals = new Map<string, {
      meshes: THREE.Mesh[];
      texture: THREE.CanvasTexture | null;
   }>();

   getDecalCanvasEntries(): DecalCanvasEntry[] {
      return this._decalCanvasEntries;
   }
   private readonly matMaps = new WeakMap<
      THREE.MeshStandardMaterial,
      { normalMap: THREE.Texture | null; roughnessMap: THREE.Texture | null }
   >();

   constructor() {
      this.gfxSvc.roughnessNormal$.subscribe((on) =>
         this.applyRoughnessNormal(on),
      );
      this.gfxSvc.terrainScale$.subscribe((scale) =>
         this.applyTerrainScale(scale),
      );
   }

   private loadTex(url: string, linear = false): THREE.Texture {
      const key = linear ? url + ':l' : url;
      let t = this.texCache.get(key);
      if (!t) {
         const repeat = 4 * this.gfxSvc.terrainScale();
         t = new THREE.TextureLoader().load(url, (tex: THREE.Texture) => {
            tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
            tex.repeat.set(repeat, repeat);
         });
         t.wrapS = t.wrapT = THREE.RepeatWrapping;
         t.repeat.set(repeat, repeat);
         if (linear) t.colorSpace = THREE.NoColorSpace;
         this.texCache.set(key, t);
      }
      return t;
   }

   /** Same default-ground heuristic the editor uses (Ground034, else first imaged). */
   private defaultGroundTexture(): GameTexture | undefined {
      const textures = this.registry.textures();
      return (
         textures.find((t) => t.id.startsWith('tex-ground034')) ??
         textures.find((t) => !!t.url)
      );
   }

   /** Apply a texture's color + normal + roughness maps onto a tile material. */
   private applyTileTextures(
      mat: THREE.MeshStandardMaterial,
      tex: GameTexture | undefined,
   ): void {
      if (!tex?.url) return;
      mat.map = this.loadTex(tex.url);
      const normalMap = tex.normalUrl
         ? this.loadTex(tex.normalUrl, true)
         : null;
      const roughnessMap = tex.roughnessUrl
         ? this.loadTex(tex.roughnessUrl, true)
         : null;
      if (normalMap) mat.normalScale.set(0.5, 0.5);
      this.matMaps.set(mat, { normalMap, roughnessMap });
      const on = this.gfxSvc.roughnessNormal();
      mat.normalMap = on ? normalMap : null;
      mat.roughnessMap = on ? roughnessMap : null;
   }

   buildFromTiles(tiles: ParsedMapTile[]): void {
      this.disposeTerrain();
      this.mapTilesData = tiles;

      const defaultTex = this.defaultGroundTexture();

      for (const tile of tiles) {
         const segs = tile.segments;
         const size = tile.size;
         const geo = new THREE.PlaneGeometry(size, size, segs, segs);
         geo.rotateX(-Math.PI / 2);

         const pos = geo.attributes['position'] as THREE.BufferAttribute;
         for (let i = 0; i < pos.count; i++) pos.setY(i, tile.heights[i] ?? 0);
         pos.needsUpdate = true;
         geo.computeVertexNormals();

         if (tile.colors && tile.colors.length === pos.count * 3) {
            geo.setAttribute(
               'color',
               new THREE.BufferAttribute(tile.colors, 3),
            );
         }

         // Per-tile image texture, falling back to the default ground texture.
         let tex = defaultTex;
         if (tile.textureId) {
            const found = this.registry
               .textures()
               .find((t) => t.id === tile.textureId);
            if (found?.url) tex = found;
         }

         const mat = new THREE.MeshStandardMaterial({
            roughness: 0.85,
            metalness: 0,
            vertexColors: !!tile.colors,
         });
         this.applyTileTextures(mat, tex); // color + normal + roughness

         const mesh = new THREE.Mesh(geo, mat);
         mesh.position.set(tile.col * size, 0, tile.row * size);
         mesh.receiveShadow = true;
         mesh.castShadow = true;
         this.sceneSvc.scene.add(mesh);
         this.terrainTiles.push(mesh);
      }
   }

   buildFallbackGround(): void {
      this.disposeTerrain();
      const ground = new THREE.Mesh(
         new THREE.PlaneGeometry(20, 20),
         new THREE.MeshStandardMaterial({ color: 0x222233 }),
      );
      ground.rotation.x = -Math.PI / 2;
      ground.receiveShadow = true;
      this.sceneSvc.scene.add(ground);
      this.terrainTiles.push(ground);
   }

   getFloorHeight(x: number, z: number): number {
      for (const tile of this.mapTilesData) {
         const half = tile.size / 2;
         const cx = tile.col * tile.size;
         const cz = tile.row * tile.size;
         if (x < cx - half || x > cx + half) continue;
         if (z < cz - half || z > cz + half) continue;

         const segs = tile.segments;
         const n = segs + 1;
         const gx = ((x - cx) / tile.size + 0.5) * segs;
         const gz = ((z - cz) / tile.size + 0.5) * segs;
         const x0 = Math.max(0, Math.min(segs - 1, Math.floor(gx)));
         const z0 = Math.max(0, Math.min(segs - 1, Math.floor(gz)));
         const fx = gx - x0;
         const fz = gz - z0;

         const h00 = tile.heights[z0 * n + x0] ?? 0;
         const h10 = tile.heights[z0 * n + (x0 + 1)] ?? 0;
         const h01 = tile.heights[(z0 + 1) * n + x0] ?? 0;
         const h11 = tile.heights[(z0 + 1) * n + (x0 + 1)] ?? 0;

         return (
            h00 * (1 - fx) * (1 - fz) +
            h10 * fx * (1 - fz) +
            h01 * (1 - fx) * fz +
            h11 * fx * fz
         );
      }
      return 0;
   }

   displayCanvasDecal(layer: ParsedMap['decalLayer']): void {
      this.clearDecalMesh();
      if (!layer) return;

      const {
         imageData,
         normalImageData,
         roughImageData,
         minX,
         maxX,
         minZ,
         maxZ,
      } = layer;

      // Color + (optional) normal & roughness, mirroring the editor's decal material.
      const decalScale = this.gfxSvc.decalScale();
      const mat = new THREE.MeshStandardMaterial({
         map: this.canvasTextureFromDataURL(
            imageData,
            THREE.SRGBColorSpace,
            decalScale,
         ),
         transparent: true,
         depthWrite: false,
         polygonOffset: true,
         polygonOffsetFactor: -2,
         roughness: 0.85,
         metalness: 0,
      });
      const normalMap = normalImageData
         ? this.canvasTextureFromDataURL(
              normalImageData,
              THREE.NoColorSpace,
              decalScale,
           )
         : null;
      const roughnessMap = roughImageData
         ? this.canvasTextureFromDataURL(
              roughImageData,
              THREE.NoColorSpace,
              decalScale,
           )
         : null;
      if (normalMap) mat.normalScale.set(1.5, 1.5);
      if (roughnessMap) mat.roughness = 1;
      this.matMaps.set(mat, { normalMap, roughnessMap });
      const on = this.gfxSvc.roughnessNormal();
      mat.normalMap = on ? normalMap : null;
      mat.roughnessMap = on ? roughnessMap : null;

      // Subdivide and conform the decal to the terrain heightmap so it hugs the
      // surface instead of floating as a flat plane. Density tracks the tiles'
      // tessellation (capped to keep the vertex count sane on big maps).
      const W = maxX - minX;
      const H = maxZ - minZ;
      const t0 = this.mapTilesData[0];
      const density = t0 ? t0.segments / t0.size : 1;
      const segsX = Math.max(1, Math.min(256, Math.round(W * density)));
      const segsZ = Math.max(1, Math.min(256, Math.round(H * density)));
      const geo = new THREE.PlaneGeometry(W, H, segsX, segsZ);
      geo.rotateX(-Math.PI / 2);

      const cx = (minX + maxX) / 2;
      const cz = (minZ + maxZ) / 2;
      const pos = geo.attributes['position'] as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
         pos.setY(
            i,
            this.getFloorHeight(pos.getX(i) + cx, pos.getZ(i) + cz) + 0.001,
         );
      }
      pos.needsUpdate = true;
      geo.computeVertexNormals();

      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(cx, 0, cz);
      mesh.renderOrder = 1;
      mesh.receiveShadow = true;
      this.sceneSvc.scene.add(mesh);
      this.decalMesh = mesh;
   }

   private applyRoughnessNormal(on: boolean): void {
      for (const mesh of this.terrainTiles) {
         this.toggleMaps(mesh.material as THREE.MeshStandardMaterial, on);
      }
      if (this.decalMesh) {
         this.toggleMaps(
            this.decalMesh.material as THREE.MeshStandardMaterial,
            on,
         );
      }
      for (const entry of this._decalCanvasEntries) {
         this.toggleMaps(entry.mesh.material as THREE.MeshStandardMaterial, on);
      }
   }

   private toggleMaps(mat: THREE.MeshStandardMaterial, on: boolean): void {
      const backup = this.matMaps.get(mat);
      if (!backup) return;
      mat.normalMap = on ? backup.normalMap : null;
      mat.roughnessMap = on ? backup.roughnessMap : null;
      mat.needsUpdate = true;
   }

   private applyTerrainScale(scale: number): void {
      const repeat = 4 * scale;
      for (const tex of this.texCache.values()) {
         tex.repeat.set(repeat, repeat);
         tex.needsUpdate = true;
      }
   }

   /** Max anisotropic filtering: ground decals are viewed at grazing angles,
    *  where the default (1) mip filtering smears them into a blur. */
   private decalAnisotropy(): number {
      return this.sceneSvc.renderer?.getMaxAnisotropy?.() ?? 8;
   }

   /** Build a texture from a base64 PNG, uploading once it decodes.
    *  The image is only attached after decoding, at its final size: the WebGPU
    *  backend allocates the GPU texture on first upload and later updates must
    *  match that size, so resizing a live canvas would leave the texture stuck
    *  on the placeholder. Until decode it renders as three's 1×1 default. */
   private canvasTextureFromDataURL(
      dataUrl: string,
      colorSpace: THREE.ColorSpace,
      scale = 1,
   ): THREE.Texture {
      const tex = new THREE.Texture();
      tex.colorSpace = colorSpace;
      tex.anisotropy = this.decalAnisotropy();
      const img = new Image();
      img.onload = () => {
         if (scale !== 1) {
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
            canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
            const ctx = canvas.getContext('2d')!;
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            tex.image = canvas;
         } else {
            tex.image = img;
         }
         tex.needsUpdate = true;
      };
      img.src = dataUrl;
      return tex;
   }

   /**
    * Load all canvas decal layers from the map and build runtime canvas contexts.
    * Entries are accessible via getDecalCanvasEntries() for game.get('decalMap.canvas').
    */
   displayCanvasDecalLayers(
      layers: ParsedMap['decalLayers'],
      entries: DecalMapEntry[],
   ): void {
      for (const pd of this._programmaticDecals.values()) {
         for (const m of pd.meshes) {
            m.geometry.dispose();
            (m.material as THREE.Material).dispose();
            m.parent?.remove(m);
         }
         pd.texture?.dispose();
      }
      this._programmaticDecals.clear();
      this._decalCanvasEntries = [];
      if (!layers || layers.length === 0) return;

      const decalScale = this.gfxSvc.decalScale();
      const dim = Math.round(2048 * decalScale);

      for (const dl of layers) {
         const entryMeta = entries.find((e) => e.id === dl.id) ?? {
            id: dl.id,
            position: {
               x: (dl.minX + dl.maxX) / 2,
               y: 0,
               z: (dl.minZ + dl.maxZ) / 2,
            },
            layer: `Layer ${dl.layerIndex + 1}`,
         };

         const canvas = document.createElement('canvas');
         canvas.width = dim;
         canvas.height = dim;
         const ctx = canvas.getContext('2d')!;

         const tex = new THREE.Texture();
         tex.colorSpace = THREE.SRGBColorSpace;
         tex.anisotropy = this.decalAnisotropy();
         if (dl.imageData) {
            // Attach the canvas only once it has its final size (see
            // canvasTextureFromDataURL): the GPU texture is allocated on first
            // upload and a later canvas resize would break every update.
            const img = new Image();
            img.onload = () => {
               // Adopt the saved PNG's resolution (× quality scale) so maps
               // painted at higher resolutions aren't resampled down to 2048.
               const w = Math.max(1, Math.round(img.naturalWidth * decalScale));
               const h = Math.max(1, Math.round(img.naturalHeight * decalScale));
               if (canvas.width !== w || canvas.height !== h) {
                  canvas.width = w;
                  canvas.height = h;
               }
               ctx.drawImage(img, 0, 0, w, h);
               tex.image = canvas;
               tex.needsUpdate = true;
            };
            img.src = dl.imageData;
         } else {
            tex.image = canvas;
            tex.needsUpdate = true;
         }

         // Build terrain-conforming decal mesh for this layer.
         const { minX, maxX, minZ, maxZ } = dl;
         const W = maxX - minX;
         const H = maxZ - minZ;
         const t0 = this.mapTilesData[0];
         const density = t0 ? t0.segments / t0.size : 1;
         const segsX = Math.max(1, Math.min(256, Math.round(W * density)));
         const segsZ = Math.max(1, Math.min(256, Math.round(H * density)));
         const geo = new THREE.PlaneGeometry(W, H, segsX, segsZ);
         geo.rotateX(-Math.PI / 2);
         const cx = (minX + maxX) / 2;
         const cz = (minZ + maxZ) / 2;
         const posAttr = geo.attributes['position'] as THREE.BufferAttribute;
         for (let i = 0; i < posAttr.count; i++) {
            posAttr.setY(
               i,
               this.getFloorHeight(posAttr.getX(i) + cx, posAttr.getZ(i) + cz) +
                  0.001,
            );
         }
         posAttr.needsUpdate = true;

         const mat = new THREE.MeshStandardMaterial({
            map: tex,
            transparent: true,
            depthWrite: false,
            polygonOffset: true,
            polygonOffsetFactor: -2 - dl.layerIndex,
            roughness: 0.85,
            metalness: 0,
         });
         // Normal + roughness, mirroring the single-layer decal material.
         const normalMap = dl.normalImageData
            ? this.canvasTextureFromDataURL(
                 dl.normalImageData,
                 THREE.NoColorSpace,
                 decalScale,
              )
            : null;
         const roughnessMap = dl.roughImageData
            ? this.canvasTextureFromDataURL(
                 dl.roughImageData,
                 THREE.NoColorSpace,
                 decalScale,
              )
            : null;
         if (normalMap) mat.normalScale.set(1.5, 1.5);
         if (roughnessMap) mat.roughness = 1;
         this.matMaps.set(mat, { normalMap, roughnessMap });
         const rnOn = this.gfxSvc.roughnessNormal();
         mat.normalMap = rnOn ? normalMap : null;
         mat.roughnessMap = rnOn ? roughnessMap : null;

         const mesh = new THREE.Mesh(geo, mat);
         mesh.position.set(cx, 0, cz);
         mesh.renderOrder = dl.layerIndex + 1;
         mesh.receiveShadow = true;
         this.sceneSvc.scene.add(mesh);

         this._decalCanvasEntries.push({
            id: entryMeta.id,
            position: new THREE.Vector3(
               entryMeta.position.x,
               entryMeta.position.y,
               entryMeta.position.z,
            ),
            context: ctx,
            layer: entryMeta.layer,
            canvas,
            texture: tex,
            mesh,
            bounds: {
               minX: dl.minX,
               maxX: dl.maxX,
               minZ: dl.minZ,
               maxZ: dl.maxZ,
            },
            markDirty(): void {
               tex.needsUpdate = true;
            },
         });
      }
   }

   raycastTerrain(
      origin: THREE.Vector3,
      direction: THREE.Vector3,
   ): THREE.Vector3 | null {
      const raycaster = new THREE.Raycaster(
         origin,
         direction.clone().normalize(),
      );
      const hits = raycaster.intersectObjects(this.terrainTiles, false);
      return hits.length ? hits[0].point.clone() : null;
   }

   eraseDecalLayer(
      layerName: string,
      worldX: number,
      worldZ: number,
      worldRadius: number,
      strength: number,
   ): DecalApplyResult[] {
      const used: DecalApplyResult[] = [];
      for (const entry of this._decalCanvasEntries) {
         if (entry.layer !== layerName) continue;
         const {
            bounds: { minX, maxX, minZ, maxZ },
            context,
            canvas,
            texture,
         } = entry;
         const hit = eraseDecalOnCanvas(
            context,
            canvas.width,
            canvas.height,
            worldX,
            worldZ,
            minX,
            maxX,
            minZ,
            maxZ,
            worldRadius,
            strength,
         );
         if (hit) {
            texture.needsUpdate = true;
            used.push({
               context,
               x: hit.x,
               y: hit.y,
               radius: hit.radius,
            });
         }
      }
      return used;
   }

   createProgrammaticDecal(
      name: string,
      position: [number, number, number],
      linkedLayer?: string,
      tint?: string,
   ): void {
      const existing = this._programmaticDecals.get(name);
      if (existing) {
         for (const m of existing.meshes) {
            m.geometry.dispose();
            (m.material as THREE.Material).dispose();
            m.parent?.remove(m);
         }
         existing.texture?.dispose();
      }

      const [px, , pz] = position;
      const matches = this._decalCanvasEntries.filter(
         (e) => px >= e.bounds.minX && px <= e.bounds.maxX && pz >= e.bounds.minZ && pz <= e.bounds.maxZ,
      );

      const meshes: THREE.Mesh[] = [];
      const linked = linkedLayer
         ? this._decalCanvasEntries.filter(
              (e) => e.layer === linkedLayer && px >= e.bounds.minX && px <= e.bounds.maxX && pz >= e.bounds.minZ && pz <= e.bounds.maxZ,
           )
         : [];

      const toClone = linked.length > 0 ? linked : matches;
      for (const entry of toClone) {
         const geo = entry.mesh.geometry.clone();
         const posAttr = geo.attributes['position'] as THREE.BufferAttribute;
         for (let j = 0; j < posAttr.count; j++) {
            posAttr.setY(j, posAttr.getY(j) + 0.001);
         }
         posAttr.needsUpdate = true;

         const src = entry.mesh.material as THREE.MeshStandardMaterial;
         const mat = new THREE.MeshStandardMaterial({
            map: entry.texture,
            transparent: true,
            opacity: 0,
            depthWrite: false,
            polygonOffset: true,
            polygonOffsetFactor: src.polygonOffsetFactor - 1,
            roughness: src.roughness,
            metalness: src.metalness,
         });

         if (tint) this._applyTint(mat, tint);

         const mesh = new THREE.Mesh(geo, mat);
         mesh.position.copy(entry.mesh.position);
         mesh.renderOrder = entry.mesh.renderOrder + 1;
         mesh.receiveShadow = true;
         this.sceneSvc.scene.add(mesh);
         meshes.push(mesh);
      }

      this._programmaticDecals.set(name, { meshes, texture: null });
   }

   private _applyTint(mat: THREE.MeshStandardMaterial, color: string): void {
      const m = color.match(/rgba?\(\s*(\d+\.?\d*)\s*,\s*(\d+\.?\d*)\s*,\s*(\d+\.?\d*)(?:\s*,\s*(\d+\.?\d*))?\s*\)/);
      if (!m) return;
      const r = Number(m[1]) / 255;
      const g = Number(m[2]) / 255;
      const b = Number(m[3]) / 255;
      const a = m[4] !== undefined ? Number(m[4]) : 1;
      mat.color.setRGB(r * (1 - a), g * (1 - a), b * (1 - a));
      mat.emissive.setRGB(r * a, g * a, b * a);
      mat.emissiveIntensity = 1;
   }

   paintDecalLayer(
      layerName: string,
      image: HTMLImageElement,
      worldX: number,
      worldZ: number,
      worldRadius: number,
      rotation: number,
      composite: GlobalCompositeOperation,
   ): DecalApplyResult[] {
      const painted: DecalApplyResult[] = [];
      for (const entry of this._decalCanvasEntries) {
         if (entry.layer !== layerName) continue;
         const { minX, maxX, minZ, maxZ } = entry.bounds;
         if (worldX < minX || worldX > maxX || worldZ < minZ || worldZ > maxZ) continue;

         const { width, height } = entry.context.canvas;
         const spanX = maxX - minX;
         const spanZ = maxZ - minZ;
         const cx = ((worldX - minX) / spanX) * width;
         const cy = ((worldZ - minZ) / spanZ) * height;
         const radiusPx = (worldRadius / spanX) * width;
         const sizePx = radiusPx * 2;

         const ctx = entry.context;
         ctx.save();
         ctx.translate(cx, cy);
         ctx.rotate(rotation);
         ctx.globalCompositeOperation = composite;
         ctx.drawImage(image, -sizePx / 2, -sizePx / 2, sizePx, sizePx);
         ctx.restore();
         ctx.globalCompositeOperation = 'source-over';

         entry.texture.needsUpdate = true;
         painted.push({ context: ctx, x: cx, y: cy, radius: radiusPx });
      }
      return painted;
   }

   setProgrammaticDecalTexture(name: string, canvas: HTMLCanvasElement): void {
      const entry = this._programmaticDecals.get(name);
      if (!entry) return;
      entry.texture?.dispose();
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = this.decalAnisotropy();
      tex.needsUpdate = true;
      entry.texture = tex;
      for (const mesh of entry.meshes) {
         const mat = mesh.material as THREE.MeshStandardMaterial;
         mat.map = tex;
         mat.needsUpdate = true;
      }
   }

   setProgrammaticDecalOpacity(name: string, opacity: number): void {
      const entry = this._programmaticDecals.get(name);
      if (!entry) return;
      for (const mesh of entry.meshes) {
         (mesh.material as THREE.MeshStandardMaterial).opacity = opacity;
      }
   }

   private clearDecalMesh(): void {
      if (!this.decalMesh) return;
      this.sceneSvc.scene?.remove(this.decalMesh);
      this.decalMesh.geometry.dispose();
      const mat = this.decalMesh.material as THREE.MeshStandardMaterial;
      mat.map?.dispose();
      mat.normalMap?.dispose();
      mat.roughnessMap?.dispose();
      mat.dispose();
      this.decalMesh = null;
   }

   disposeTerrain(): void {
      this.clearDecalMesh();
      for (const m of this.terrainTiles) {
         this.sceneSvc.scene?.remove(m);
         m.geometry.dispose();
         (m.material as THREE.Material).dispose();
      }
      this.terrainTiles = [];
      this.mapTilesData = [];
   }
}
