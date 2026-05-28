import { Injectable, inject, signal } from "@angular/core";
import * as THREE from "three";
import { AssetRegistryService } from "../../../../../common/services/asset-registry.service";
import { MapLoaderService } from "../../../../../common/services/map-loader.service";
import type {
  GameObjectType,
  GameObjectCategory,
  GameObjectKind,
} from "../../../../../common/models/game-object.model";
import { TerrainSceneService } from "./terrain-scene.service";
import { TerrainTilesService } from "./terrain-tiles.service";
import { TerrainObjectsService } from "./terrain-objects.service";
import { TerrainSpawnersService } from "./terrain-spawners.service";

@Injectable()
export class TerrainSaveService {
  private readonly sceneService = inject(TerrainSceneService);
  private readonly tilesService = inject(TerrainTilesService);
  private readonly objectsService = inject(TerrainObjectsService);
  private readonly spawnersService = inject(TerrainSpawnersService);
  private readonly registry = inject(AssetRegistryService);
  private readonly mapLoader = inject(MapLoaderService);

  /** null = hidden, 0–100 = loading overlay visible */
  readonly loadingProgress = signal<number | null>(null);

  async loadMapFromUrl(url: string): Promise<void> {
    this.loadingProgress.set(0);
    try {
      await this._doLoadMap(url);
    } finally {
      this.loadingProgress.set(null);
    }
  }

  private async _doLoadMap(url: string): Promise<void> {
    const map = await this.mapLoader.load(url, (pct) =>
      this.loadingProgress.set(pct),
    );

    this.objectsService.disposeAllPlaced();
    this.spawnersService.disposeAllSpawners();
    this.tilesService.currentSegments = map.sourceSegments;
    this.tilesService.buildTileGrid(
      map.gridMinCol,
      map.gridMaxCol,
      map.gridMinRow,
      map.gridMaxRow,
    );

    for (const tileData of map.tiles) {
      const tile = this.tilesService.tiles.get(
        this.tilesService.tileKey(tileData.col, tileData.row),
      );
      if (!tile) continue;

      const pos = tile.mesh.geometry.attributes[
        "position"
      ] as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) pos.setY(i, tileData.heights[i] ?? 0);
      pos.needsUpdate = true;
      tile.mesh.geometry.computeVertexNormals();

      if (tileData.colors && tileData.colors.length === pos.count * 3) {
        const colAttr = tile.mesh.geometry.attributes[
          "color"
        ] as THREE.BufferAttribute;
        if (colAttr) {
          (colAttr.array as Float32Array).set(tileData.colors);
          colAttr.needsUpdate = true;
        }
      }
    }

    // Restore placed objects
    const modelLoadPromises: Promise<void>[] = [];
    for (const obj of map.objects) {
      const def = this.registry.objects().find((o) => o.id === obj.defId);
      if (!def) continue;

      const root = new THREE.Group();
      root.position.set(obj.position.x, obj.position.y, obj.position.z);
      root.rotation.set(obj.rotation.x, obj.rotation.y, obj.rotation.z);

      if (obj.kind === "light") {
        const lightColor = new THREE.Color(obj.color);
        const savedIntensity = obj.intensity ?? 1.5;
        let light: THREE.Light;
        if (obj.type === "light-point") {
          light = new THREE.PointLight(lightColor, savedIntensity, 12, 1.4);
          (light as THREE.Object3D).position.y = 1.2;
        } else {
          const dl = new THREE.DirectionalLight(lightColor, savedIntensity);
          dl.position.set(0, 3, 0);
          dl.target.position.set(0, 0, 0);
          root.add(dl.target);
          light = dl;
        }
        root.add(light);
        const picker = new THREE.Mesh(
          new THREE.SphereGeometry(0.25, 12, 8),
          new THREE.MeshBasicMaterial({
            color: lightColor,
            wireframe: true,
            transparent: true,
            opacity: 0.9,
          }),
        );
        picker.position.copy((light as THREE.Object3D).position);
        root.add(picker);
        const rimLightObj = (obj.rimLight ?? false)
          ? this.buildRimLight(obj.rimColor ?? "#ffffff", obj.rimIntensity ?? 0.8)
          : undefined;
        if (rimLightObj) root.add(rimLightObj);
        this.sceneService.scene.add(root);
        this.objectsService.placed.push({
          id: obj.id,
          defId: obj.defId,
          type: obj.type as GameObjectType,
          category: obj.category as GameObjectCategory,
          kind: obj.kind as GameObjectKind,
          name: obj.name,
          root,
          picker,
          light,
          color: obj.color,
          textureId: obj.textureId,
          intensity: savedIntensity,
          rimLight: obj.rimLight ?? false,
          rimColor: obj.rimColor ?? "#ffffff",
          rimIntensity: obj.rimIntensity ?? 0.8,
          rimLightObj,
        });
      } else if (obj.kind === "mesh" && obj.type === "model") {
        const modelUrl = obj.modelUrl ?? def.modelUrl;
        if (!modelUrl) continue;
        const picker = new THREE.Mesh(
          new THREE.BoxGeometry(1, 1, 1),
          new THREE.MeshBasicMaterial({
            color: 0x888888,
            wireframe: true,
            transparent: true,
            opacity: 0.4,
          }),
        );
        picker.position.y = 0.5;
        root.add(picker);
        const rimLightObj = (obj.rimLight ?? false)
          ? this.buildRimLight(obj.rimColor ?? "#ffffff", obj.rimIntensity ?? 0.8)
          : undefined;
        if (rimLightObj) root.add(rimLightObj);
        this.sceneService.scene.add(root);
        const placed = {
          id: obj.id,
          defId: obj.defId,
          type: obj.type as GameObjectType,
          category: obj.category as GameObjectCategory,
          kind: obj.kind as GameObjectKind,
          name: obj.name,
          root,
          picker,
          mesh: picker,
          color: obj.color,
          textureId: null as string | null,
          intensity: 1.5,
          rimLight: obj.rimLight ?? false,
          rimColor: obj.rimColor ?? "#ffffff",
          rimIntensity: obj.rimIntensity ?? 0.8,
          rimLightObj,
        };
        this.objectsService.placed.push(placed);
        modelLoadPromises.push(this.objectsService.loadGltfIntoPlaced(placed, modelUrl));
      } else if (obj.kind === "mesh") {
        const size = 0.6;
        const geo =
          obj.type === "cube"
            ? new THREE.BoxGeometry(size, size, size)
            : new THREE.SphereGeometry(size / 2, 16, 16);
        const mat = new THREE.MeshStandardMaterial({
          color: new THREE.Color(obj.color),
          roughness: 0.5,
        });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.position.y = size / 2;
        mesh.castShadow = true;
        root.add(mesh);
        const rimLightObj = (obj.rimLight ?? false)
          ? this.buildRimLight(obj.rimColor ?? "#ffffff", obj.rimIntensity ?? 0.8)
          : undefined;
        if (rimLightObj) root.add(rimLightObj);
        this.sceneService.scene.add(root);
        this.objectsService.placed.push({
          id: obj.id,
          defId: obj.defId,
          type: obj.type as GameObjectType,
          category: obj.category as GameObjectCategory,
          kind: obj.kind as GameObjectKind,
          name: obj.name,
          root,
          picker: mesh,
          mesh,
          color: obj.color,
          textureId: obj.textureId,
          intensity: 1.5,
          rimLight: obj.rimLight ?? false,
          rimColor: obj.rimColor ?? "#ffffff",
          rimIntensity: obj.rimIntensity ?? 0.8,
          rimLightObj,
        });
      }
    }

    await Promise.all(modelLoadPromises);

    this.tilesService.resetHistory();
    this.tilesService.pushSnapshot();
    this.objectsService.refreshPlacedList();

    for (const sp of map.spawners) {
      const { group, picker } = this.spawnersService.buildSpawnerMarker();
      group.position.set(sp.position.x, sp.position.y, sp.position.z);
      group.rotation.y = sp.rotationY;
      const rimLightObj = (sp.rimLight ?? false)
        ? this.buildRimLight(sp.rimColor ?? "#ffffff", sp.rimIntensity ?? 0.8)
        : undefined;
      if (rimLightObj) group.add(rimLightObj);
      this.sceneService.scene.add(group);
      this.spawnersService.placedSpawners.push({
        id: sp.id,
        name: sp.name,
        entityType: sp.entityType,
        marker: group,
        picker,
        rimLight: sp.rimLight ?? false,
        rimColor: sp.rimColor ?? "#ffffff",
        rimIntensity: sp.rimIntensity ?? 0.8,
        rimLightObj,
      });
    }
    this.spawnersService.refreshSpawnerList();

    this.sceneService.hasChanges.set(false);
  }

  async saveMesh(mapName: string): Promise<void> {
    const { default: JSZip } = await import("jszip");
    const zip = new JSZip();
    const srcSeg = this.tilesService.currentSegments;
    const SIZE = this.tilesService.SIZE;

    const lods: number[] = [];
    for (const seg of [256, 128, 64, 32, 16]) {
      if (seg <= srcSeg && srcSeg % seg === 0) lods.push(seg);
    }

    const mapTiles: object[] = [];
    for (const tile of this.tilesService.allTiles()) {
      const pos = tile.mesh.geometry.attributes[
        "position"
      ] as THREE.BufferAttribute;
      const src = new Float32Array(pos.count);
      for (let i = 0; i < pos.count; i++) src[i] = pos.getY(i);

      const colAttr = tile.mesh.geometry.attributes["color"] as
        | THREE.BufferAttribute
        | undefined;
      const srcColors = colAttr
        ? this.float32ToBase64(new Float32Array(colAttr.array as Float32Array))
        : null;

      const lodFiles: Record<string, string> = {};
      for (const seg of lods) {
        const heights =
          seg === srcSeg ? src : this.downsampleHeights(src, srcSeg, seg);
        const filename = `terrain_${tile.col}_${tile.row}_${seg}.json`;
        const payload: Record<string, unknown> = {
          col: tile.col,
          row: tile.row,
          segments: seg,
          size: SIZE,
          format: "float32-base64",
          heights: this.float32ToBase64(heights),
        };
        if (seg === srcSeg && srcColors) payload["colors"] = srcColors;
        zip.file(filename, JSON.stringify(payload));
        lodFiles[seg] = filename;
      }

      mapTiles.push({
        col: tile.col,
        row: tile.row,
        worldX: parseFloat(tile.mesh.position.x.toFixed(3)),
        worldZ: parseFloat(tile.mesh.position.z.toFixed(3)),
        lods: lodFiles,
      });
    }

    const objects = this.objectsService.placed.map((p) => {
      const info = this.objectsService.toInfo(p);
      const def = this.registry.objects().find((o) => o.id === p.defId);
      return {
        id: info.id,
        defId: info.defId,
        type: info.type,
        category: info.category,
        kind: info.kind,
        name: info.name,
        position: {
          x: parseFloat(info.position.x.toFixed(3)),
          y: parseFloat(info.position.y.toFixed(3)),
          z: parseFloat(info.position.z.toFixed(3)),
        },
        rotation: {
          x: parseFloat(info.rotation.x.toFixed(4)),
          y: parseFloat(info.rotation.y.toFixed(4)),
          z: parseFloat(info.rotation.z.toFixed(4)),
        },
        color: info.color,
        textureId: info.textureId,
        intensity: parseFloat(info.intensity.toFixed(3)),
        rimLight: info.rimLight,
        rimColor: info.rimColor,
        rimIntensity: parseFloat(info.rimIntensity.toFixed(3)),
        ...(def?.modelUrl ? { modelUrl: def.modelUrl } : {}),
      };
    });

    zip.file(
      "map.json",
      JSON.stringify(
        {
          gridMinCol: this.tilesService.gridMinCol(),
          gridMaxCol: this.tilesService.gridMaxCol(),
          gridMinRow: this.tilesService.gridMinRow(),
          gridMaxRow: this.tilesService.gridMaxRow(),
          tileSize: SIZE,
          sourceSegments: srcSeg,
          lodLevels: lods,
          tiles: mapTiles,
        },
        null,
        2,
      ),
    );

    const spawners = this.spawnersService.placedSpawners.map((s) => ({
      id: s.id,
      name: s.name,
      entityType: s.entityType,
      position: {
        x: parseFloat(s.marker.position.x.toFixed(3)),
        y: parseFloat(s.marker.position.y.toFixed(3)),
        z: parseFloat(s.marker.position.z.toFixed(3)),
      },
      rotationY: parseFloat(s.marker.rotation.y.toFixed(4)),
      rimLight: s.rimLight,
      rimColor: s.rimColor,
      rimIntensity: parseFloat(s.rimIntensity.toFixed(3)),
    }));

    zip.file("scene.json", JSON.stringify({ objects, spawners }, null, 2));

    const buffer = await zip.generateAsync({
      type: "arraybuffer",
      compression: "DEFLATE",
      compressionOptions: { level: 6 },
    });

    const res = await fetch(`/api/maps/${encodeURIComponent(mapName)}`, {
      method: "POST",
      headers: { "Content-Type": "application/zip" },
      body: buffer,
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: res.statusText }));
      throw new Error(`Save failed: ${(err as { error: string }).error}`);
    }

    this.sceneService.hasChanges.set(false);
  }

  saveScene(): void {
    const objects = this.objectsService.placed.map((p) => {
      const info = this.objectsService.toInfo(p);
      const def = this.registry.objects().find((o) => o.id === p.defId);
      return {
        id: info.id,
        defId: info.defId,
        type: info.type,
        category: info.category,
        kind: info.kind,
        name: info.name,
        position: {
          x: parseFloat(info.position.x.toFixed(3)),
          y: parseFloat(info.position.y.toFixed(3)),
          z: parseFloat(info.position.z.toFixed(3)),
        },
        rotation: {
          x: parseFloat(info.rotation.x.toFixed(4)),
          y: parseFloat(info.rotation.y.toFixed(4)),
          z: parseFloat(info.rotation.z.toFixed(4)),
        },
        color: info.color,
        textureId: info.textureId,
        intensity: parseFloat(info.intensity.toFixed(3)),
        rimLight: info.rimLight,
        rimColor: info.rimColor,
        rimIntensity: parseFloat(info.rimIntensity.toFixed(3)),
        ...(def?.modelUrl ? { modelUrl: def.modelUrl } : {}),
      };
    });
    const spawners = this.spawnersService.placedSpawners.map((s) => ({
      id: s.id,
      name: s.name,
      entityType: s.entityType,
      position: {
        x: parseFloat(s.marker.position.x.toFixed(3)),
        y: parseFloat(s.marker.position.y.toFixed(3)),
        z: parseFloat(s.marker.position.z.toFixed(3)),
      },
      rotationY: parseFloat(s.marker.rotation.y.toFixed(4)),
      rimLight: s.rimLight,
      rimColor: s.rimColor,
      rimIntensity: parseFloat(s.rimIntensity.toFixed(3)),
    }));
    this.downloadJson({ objects, spawners }, "scene.json");
  }

  private downloadJson(data: unknown, filename: string): void {
    const blob = new Blob([JSON.stringify(data, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  private downsampleHeights(
    src: Float32Array,
    srcSeg: number,
    tgtSeg: number,
  ): Float32Array {
    const stride = srcSeg / tgtSeg;
    const srcStride = srcSeg + 1;
    const tgtStride = tgtSeg + 1;
    const out = new Float32Array(tgtStride * tgtStride);
    for (let j = 0; j <= tgtSeg; j++) {
      for (let i = 0; i <= tgtSeg; i++) {
        out[j * tgtStride + i] = src[j * stride * srcStride + i * stride];
      }
    }
    return out;
  }

  private float32ToBase64(arr: Float32Array): string {
    const uint8 = new Uint8Array(arr.buffer);
    let binary = "";
    for (let i = 0; i < uint8.length; i++)
      binary += String.fromCharCode(uint8[i]);
    return btoa(binary);
  }

  private buildRimLight(color: string, intensity: number): THREE.PointLight {
    const light = new THREE.PointLight(new THREE.Color(color), intensity, 8, 2);
    light.position.set(0, 1.2, 0);
    return light;
  }
}
