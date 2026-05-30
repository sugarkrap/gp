import { Injectable, inject } from "@angular/core";
import * as THREE from "three";
import { GameSceneService } from "./game-scene.service";
import { AssetRegistryService } from "../common/services/asset-registry.service";
import type { ParsedMapTile } from "../common/models/map.model";

@Injectable({ providedIn: "root" })
export class GameWorldService {
  private readonly sceneSvc = inject(GameSceneService);
  private readonly registry = inject(AssetRegistryService);

  private terrainTiles: THREE.Mesh[] = [];
  private mapTilesData: ParsedMapTile[] = [];
  private readonly texCache = new Map<string, THREE.Texture>();

  private loadTex(url: string): THREE.Texture {
    let t = this.texCache.get(url);
    if (!t) {
      t = new THREE.TextureLoader().load(url, (tex: THREE.Texture) => {
        tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
        tex.repeat.set(4, 4);
      });
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(4, 4);
      this.texCache.set(url, t);
    }
    return t;
  }

  buildFromTiles(tiles: ParsedMapTile[]): void {
    this.disposeTerrain();
    this.mapTilesData = tiles;

    const defaultTex = this.loadTex("/textures/Ground034_1K-JPG/Ground034_1K-JPG_Color.jpg");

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
      let map = defaultTex;
      if (tile.textureId) {
        const tex = this.registry.textures().find((t) => t.id === tile.textureId);
        if (tex?.url) map = this.loadTex(tex.url);
      }

      const mat = new THREE.MeshStandardMaterial({
        map,
        roughness: 0.85,
        metalness: 0,
        vertexColors: !!tile.colors,
      });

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

  disposeTerrain(): void {
    for (const m of this.terrainTiles) {
      this.sceneSvc.scene?.remove(m);
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
    this.terrainTiles = [];
    this.mapTilesData = [];
  }
}
