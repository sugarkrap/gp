import { Injectable, inject } from "@angular/core";
import * as THREE from "three";
import { GameSceneService } from "./game-scene.service";
import { AssetRegistryService } from "../common/services/asset-registry.service";
import type { ParsedMap, ParsedMapTile } from "../common/models/map.model";
import type { GameTexture } from "../common/models/texture.model";

@Injectable({ providedIn: "root" })
export class GameWorldService {
  private readonly sceneSvc = inject(GameSceneService);
  private readonly registry = inject(AssetRegistryService);

  private terrainTiles: THREE.Mesh[] = [];
  private mapTilesData: ParsedMapTile[] = [];
  private decalMesh: THREE.Mesh | null = null;
  private readonly texCache = new Map<string, THREE.Texture>();

  private loadTex(url: string, linear = false): THREE.Texture {
    const key = linear ? url + ":l" : url;
    let t = this.texCache.get(key);
    if (!t) {
      t = new THREE.TextureLoader().load(url, (tex: THREE.Texture) => {
        tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
        tex.repeat.set(4, 4);
      });
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(4, 4);
      // Normal/roughness maps are linear data, not sRGB color.
      if (linear) t.colorSpace = THREE.NoColorSpace;
      this.texCache.set(key, t);
    }
    return t;
  }

  /** Same default-ground heuristic the editor uses (Ground034, else first imaged). */
  private defaultGroundTexture(): GameTexture | undefined {
    const textures = this.registry.textures();
    return (
      textures.find((t) => t.id.startsWith("tex-ground034")) ??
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
    if (tex.normalUrl) {
      mat.normalMap = this.loadTex(tex.normalUrl, true);
      mat.normalScale.set(0.5, 0.5);
    }
    if (tex.roughnessUrl) mat.roughnessMap = this.loadTex(tex.roughnessUrl, true);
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

      const pos = geo.attributes["position"] as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) pos.setY(i, tile.heights[i] ?? 0);
      pos.needsUpdate = true;
      geo.computeVertexNormals();

      if (tile.colors && tile.colors.length === pos.count * 3) {
        geo.setAttribute("color", new THREE.BufferAttribute(tile.colors, 3));
      }

      // Per-tile image texture, falling back to the default ground texture.
      let tex = defaultTex;
      if (tile.textureId) {
        const found = this.registry.textures().find((t) => t.id === tile.textureId);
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

  displayCanvasDecal(layer: ParsedMap["decalLayer"]): void {
    this.clearDecalMesh();
    if (!layer) return;

    const { imageData, normalImageData, roughImageData, minX, maxX, minZ, maxZ } =
      layer;

    // Color + (optional) normal & roughness, mirroring the editor's decal material.
    const mat = new THREE.MeshStandardMaterial({
      map: this.canvasTextureFromDataURL(imageData, THREE.SRGBColorSpace),
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      roughness: 0.85,
      metalness: 0,
    });
    if (normalImageData) {
      mat.normalMap = this.canvasTextureFromDataURL(
        normalImageData,
        THREE.NoColorSpace,
      );
      mat.normalScale.set(1.5, 1.5);
    }
    if (roughImageData) {
      mat.roughnessMap = this.canvasTextureFromDataURL(
        roughImageData,
        THREE.NoColorSpace,
      );
      mat.roughness = 1; // let the roughnessMap drive gloss directly
    }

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
    const pos = geo.attributes["position"] as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      pos.setY(i, this.getFloorHeight(pos.getX(i) + cx, pos.getZ(i) + cz) + 0.02);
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

  /** Build a 2048² CanvasTexture from a base64 PNG, uploading once it decodes. */
  private canvasTextureFromDataURL(
    dataUrl: string,
    colorSpace: THREE.ColorSpace,
  ): THREE.CanvasTexture {
    const canvas = document.createElement("canvas");
    canvas.width = 2048;
    canvas.height = 2048;
    const ctx = canvas.getContext("2d")!;
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = colorSpace;
    const img = new Image();
    img.onload = () => {
      ctx.drawImage(img, 0, 0);
      tex.needsUpdate = true;
    };
    img.src = dataUrl;
    return tex;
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
