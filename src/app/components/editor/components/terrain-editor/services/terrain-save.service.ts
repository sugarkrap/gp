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
import { TerrainGridService } from "./terrain-grid.service";
import { TerrainHistoryService } from "./terrain-history.service";
import { TerrainDecalService } from "./terrain-decal.service";
import { TerrainObjectsService } from "./terrain-objects.service";
import { TerrainSpawnersService } from "./terrain-spawners.service";
import { WaterService } from "../../../../../three/world/water.service";
import { FogService } from "../../../../../three/world/fog.service";
import { CloudService } from "../../../../../three/world/cloud.service";
import { MoonService } from "../../../../../three/world/moon.service";
import type { PlacedObject } from "../terrain.types";

/** Encode a canvas to a PNG Blob (async — avoids the synchronous toDataURL stall). */
function canvasToPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("canvas.toBlob returned null"))),
      "image/png",
    ),
  );
}

@Injectable()
export class TerrainSaveService {
  private readonly sceneService = inject(TerrainSceneService);
  private readonly tilesService = inject(TerrainGridService);
  private readonly historySvc = inject(TerrainHistoryService);
  private readonly decalSvc = inject(TerrainDecalService);
  private readonly objectsService = inject(TerrainObjectsService);
  private readonly spawnersService = inject(TerrainSpawnersService);
  private readonly registry = inject(AssetRegistryService);
  private readonly mapLoader = inject(MapLoaderService);
  private readonly waterSvc = inject(WaterService);
  private readonly fogSvc = inject(FogService);
  private readonly cloudSvc = inject(CloudService);
  private readonly moonSvc = inject(MoonService);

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
    this.waterSvc.enabled.set(map.waterEnabled);
    this.fogSvc.enabled.set(map.fogEnabled);
    this.fogSvc.color.set(map.fogColor);
    this.fogSvc.distance.set(map.fogDistance);
    this.cloudSvc.enabled.set(map.cloudsEnabled);
    this.cloudSvc.coverage.set(map.cloudCoverage);
    this.cloudSvc.density.set(map.cloudDensity);
    this.cloudSvc.speed.set(map.cloudSpeed);
    this.moonSvc.enabled.set(map.moonEnabled);
    this.moonSvc.textureId.set(map.moonTextureId);
    this.moonSvc.elevation.set(map.moonElevation);
    this.moonSvc.azimuth.set(map.moonAzimuth);
    this.moonSvc.lightEnabled.set(map.moonLightEnabled);
    this.moonSvc.lightIntensity.set(map.moonLightIntensity);
    this.moonSvc.lightColor.set(map.moonLightColor);
    this.moonSvc.lightShadow.set(map.moonLightShadow);
    this.moonSvc.bloomEnabled.set(map.moonBloomEnabled);
    this.moonSvc.bloom.set(map.moonBloomStrength);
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

      // Restore the tile's image-texture map, if one was saved.
      if (tileData.textureId) {
        const tex = this.tilesService.registry
          .textures()
          .find((t) => t.id === tileData.textureId);
        if (tex?.url) this.tilesService.applyTileTexture(tile, tex);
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
        const savedRange = obj.lightRange ?? 12;
        let light: THREE.Light;
        if (obj.type === "light-point") {
          light = new THREE.PointLight(
            lightColor,
            savedIntensity,
            savedRange,
            1.4,
          );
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
        const rimLightObj =
          (obj.rimLight ?? false)
            ? this.buildRimLight(
                obj.rimColor ?? "#ffffff",
                obj.rimIntensity ?? 0.8,
              )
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
          lightRange: savedRange,
          rimLight: obj.rimLight ?? false,
          rimColor: obj.rimColor ?? "#ffffff",
          rimIntensity: obj.rimIntensity ?? 0.8,
          rimLightObj,
          shadow: obj.shadow ?? false,
          shadowColor: obj.shadowColor ?? "#000000",
          shadowDirection: obj.shadowDirection ?? 0,
          shadowOpacity: obj.shadowOpacity ?? 0.5,
          shadowDistance: obj.shadowDistance ?? 1.5,
          shadowType:
            obj.shadowType === "shadow-mapping"
              ? "teardrop"
              : (obj.shadowType as "simple" | "teardrop" | undefined),
          shadowBlur: obj.shadowBlur ?? 0,
          shadowBaked: obj.shadowBaked ?? false,
          shadowAutoDirection: obj.shadowAutoDirection ?? false,
          shadowLightId: obj.shadowLightId ?? null,
          animationId: obj.animationId,
          animationClip: obj.animationClip,
          propAnimationId: obj.propAnimationId,
          fusedAnimationIds: obj.fusedAnimationIds,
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
        const rimLightObj =
          (obj.rimLight ?? false)
            ? this.buildRimLight(
                obj.rimColor ?? "#ffffff",
                obj.rimIntensity ?? 0.8,
              )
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
          shadow: obj.shadow ?? false,
          shadowColor: obj.shadowColor ?? "#000000",
          shadowDirection: obj.shadowDirection ?? 0,
          shadowOpacity: obj.shadowOpacity ?? 0.5,
          shadowDistance: obj.shadowDistance ?? 1.5,
          shadowType:
            obj.shadowType === "shadow-mapping"
              ? "teardrop"
              : (obj.shadowType as "simple" | "teardrop" | undefined),
          shadowBlur: obj.shadowBlur ?? 0,
          shadowBaked: obj.shadowBaked ?? false,
          shadowAutoDirection: obj.shadowAutoDirection ?? false,
          shadowLightId: obj.shadowLightId ?? null,
          animationId: obj.animationId,
          animationClip: obj.animationClip,
          propAnimationId: obj.propAnimationId,
          fusedAnimationIds: obj.fusedAnimationIds,
        };
        this.objectsService.placed.push(placed);
        modelLoadPromises.push(
          this.objectsService.loadGltfIntoPlaced(placed, modelUrl),
        );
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
        mesh.castShadow = obj.shadow ?? false;
        root.add(mesh);
        const rimLightObj =
          (obj.rimLight ?? false)
            ? this.buildRimLight(
                obj.rimColor ?? "#ffffff",
                obj.rimIntensity ?? 0.8,
              )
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
          shadow: obj.shadow ?? false,
          shadowColor: obj.shadowColor ?? "#000000",
          shadowDirection: obj.shadowDirection ?? 0,
          shadowOpacity: obj.shadowOpacity ?? 0.5,
          shadowDistance: obj.shadowDistance ?? 1.5,
          shadowType:
            obj.shadowType === "shadow-mapping"
              ? "teardrop"
              : (obj.shadowType as "simple" | "teardrop" | undefined),
          shadowBlur: obj.shadowBlur ?? 0,
          shadowBaked: obj.shadowBaked ?? false,
          shadowAutoDirection: obj.shadowAutoDirection ?? false,
          shadowLightId: obj.shadowLightId ?? null,
        });
      } else if (obj.kind === "camera") {
        const camColor = new THREE.Color(obj.color ?? "#44ccff");
        const bodyGeo = new THREE.BoxGeometry(0.28, 0.18, 0.36);
        const lensGeo = new THREE.ConeGeometry(0.09, 0.22, 6);
        lensGeo.rotateX(Math.PI / 2);
        lensGeo.translate(0, 0, -0.29);
        const mat = new THREE.MeshBasicMaterial({
          color: camColor,
          transparent: true,
          opacity: 0.85,
          depthTest: false,
        });
        const body = new THREE.Mesh(bodyGeo, mat);
        body.renderOrder = 999;
        const lens = new THREE.Mesh(lensGeo, mat.clone());
        lens.renderOrder = 999;
        root.add(body);
        root.add(lens);
        const picker = new THREE.Mesh(
          new THREE.SphereGeometry(0.25, 12, 8),
          new THREE.MeshBasicMaterial({
            color: camColor,
            wireframe: true,
            transparent: true,
            opacity: 0.5,
          }),
        );
        picker.layers.enable(1);
        root.add(picker);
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
          color: obj.color ?? "#44ccff",
          textureId: null,
          intensity: 1,
          rimLight: false,
          rimColor: "#ffffff",
          rimIntensity: 0.8,
          shadow: false,
          shadowColor: "#000000",
          shadowDirection: 0,
          shadowOpacity: 0.5,
          shadowDistance: 1.5,
          shadowBaked: false,
          shadowBlur: 0,
        });
      }
    }

    await Promise.all(modelLoadPromises);

    // Restore rotation, scale after all models are loaded
    const objMap = new Map(map.objects.map((o) => [o.id, o]));
    for (const p of this.objectsService.placed) {
      const src = objMap.get(p.id);
      if (src) {
        p.root.rotation.set(src.rotation.x, src.rotation.y, src.rotation.z);
        const sc = src.scale ?? { x: 1, y: 1, z: 1 };
        p.root.scale.set(sc.x, sc.y, sc.z);
      }
    }

    if (map.decalLayer) {
      this.decalSvc.loadCanvasDecal(map.decalLayer);
    }
    this.historySvc.resetHistory();
    this.historySvc.pushSnapshot();
    this.objectsService.refreshPlacedList();

    for (const sp of map.spawners) {
      const { group, picker } = this.spawnersService.buildSpawnerMarker();
      group.position.set(sp.position.x, sp.position.y, sp.position.z);
      group.rotation.y = sp.rotationY;
      const rimLightObj =
        (sp.rimLight ?? false)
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
        if (tile.mesh.userData["textureId"])
          payload["textureId"] = tile.mesh.userData["textureId"];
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

    // Bake scaled models into the ZIP and track which ones were baked
    const bakedModelIds = new Set<string>();
    for (const p of this.objectsService.placed) {
      if (p.kind === "mesh" && p.type === "model" && p.modelGroup) {
        const isIdentityScale =
          Math.abs(p.root.scale.x - 1) < 0.001 &&
          Math.abs(p.root.scale.y - 1) < 0.001 &&
          Math.abs(p.root.scale.z - 1) < 0.001;
        if (!isIdentityScale) {
          const bakedGlb = await this.bakeModel(p);
          if (bakedGlb) {
            zip.file(`models/${p.id}.glb`, bakedGlb);
            bakedModelIds.add(p.id);
          }
        }
      }
    }

    const objects = this.objectsService.placed.map((p) => {
      const info = this.objectsService.toInfo(p);
      const def = this.registry.objects().find((o) => o.id === p.defId);
      const wasBaked = bakedModelIds.has(p.id);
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
        scale: wasBaked
          ? { x: 1, y: 1, z: 1 }
          : {
              x: parseFloat((info.scale?.x ?? 1).toFixed(4)),
              y: parseFloat((info.scale?.y ?? 1).toFixed(4)),
              z: parseFloat((info.scale?.z ?? 1).toFixed(4)),
            },
        color: info.color,
        textureId: info.textureId,
        intensity: parseFloat(info.intensity.toFixed(3)),
        lightRange: parseFloat((info.lightRange ?? 12).toFixed(3)),
        rimLight: info.rimLight,
        rimColor: info.rimColor,
        rimIntensity: parseFloat(info.rimIntensity.toFixed(3)),
        shadow: info.shadow,
        shadowColor: info.shadowColor,
        shadowDirection: info.shadowDirection,
        shadowOpacity: parseFloat(info.shadowOpacity.toFixed(3)),
        shadowDistance: parseFloat(info.shadowDistance.toFixed(3)),
        ...(info.shadowType ? { shadowType: info.shadowType } : {}),
        ...(info.shadowAutoDirection != null
          ? { shadowAutoDirection: info.shadowAutoDirection }
          : {}),
        ...(info.shadowLightId != null
          ? { shadowLightId: info.shadowLightId }
          : {}),
        ...(info.shadowBlur
          ? { shadowBlur: parseFloat(info.shadowBlur.toFixed(3)) }
          : {}),
        ...(info.animationId ? { animationId: info.animationId } : {}),
        ...(info.animationClip ? { animationClip: info.animationClip } : {}),
        ...(info.propAnimationId
          ? { propAnimationId: info.propAnimationId }
          : {}),
        ...(info.fusedAnimationIds?.length
          ? { fusedAnimationIds: info.fusedAnimationIds }
          : {}),
        ...(wasBaked
          ? { modelUrl: `models/${p.id}.glb` }
          : def?.modelUrl
            ? { modelUrl: def.modelUrl }
            : {}),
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
          waterEnabled: this.waterSvc.enabled(),
          fogEnabled: this.fogSvc.enabled(),
          fogColor: this.fogSvc.color(),
          fogDistance: this.fogSvc.distance(),
          cloudsEnabled: this.cloudSvc.enabled(),
          cloudCoverage: this.cloudSvc.coverage(),
          cloudDensity: this.cloudSvc.density(),
          cloudSpeed: this.cloudSvc.speed(),
          moonEnabled: this.moonSvc.enabled(),
          moonTextureId: this.moonSvc.textureId(),
          moonElevation: this.moonSvc.elevation(),
          moonAzimuth: this.moonSvc.azimuth(),
          moonLightEnabled: this.moonSvc.lightEnabled(),
          moonLightIntensity: this.moonSvc.lightIntensity(),
          moonLightColor: this.moonSvc.lightColor(),
          moonLightShadow: this.moonSvc.lightShadow(),
          moonBloomEnabled: this.moonSvc.bloomEnabled(),
          moonBloomStrength: this.moonSvc.bloom(),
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

    // Decal channels are saved as binary PNGs (stored, not deflated — they're
    // already compressed) and referenced by bounds only. Embedding them as
    // base64 in scene.json and DEFLATEing that was the bulk of the save cost.
    const decal = this.decalSvc.canvasDecal;
    let decalLayer: { minX: number; maxX: number; minZ: number; maxZ: number } | null =
      null;
    if (decal) {
      decalLayer = {
        minX: decal.minX,
        maxX: decal.maxX,
        minZ: decal.minZ,
        maxZ: decal.maxZ,
      };
      const store = { compression: "STORE" as const };
      zip.file("decal-color.png", await canvasToPng(decal.canvas), store);
      zip.file("decal-normal.png", await canvasToPng(decal.normalCanvas), store);
      zip.file("decal-rough.png", await canvasToPng(decal.roughCanvas), store);
    }
    zip.file("scene.json", JSON.stringify({ objects, spawners, decals: [], decalLayer }, null, 2));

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
        scale: {
          x: parseFloat((info.scale?.x ?? 1).toFixed(4)),
          y: parseFloat((info.scale?.y ?? 1).toFixed(4)),
          z: parseFloat((info.scale?.z ?? 1).toFixed(4)),
        },
        color: info.color,
        textureId: info.textureId,
        intensity: parseFloat(info.intensity.toFixed(3)),
        lightRange: parseFloat((info.lightRange ?? 12).toFixed(3)),
        rimLight: info.rimLight,
        rimColor: info.rimColor,
        rimIntensity: parseFloat(info.rimIntensity.toFixed(3)),
        shadow: info.shadow,
        shadowColor: info.shadowColor,
        shadowDirection: info.shadowDirection,
        shadowOpacity: parseFloat(info.shadowOpacity.toFixed(3)),
        shadowDistance: parseFloat(info.shadowDistance.toFixed(3)),
        ...(info.shadowType ? { shadowType: info.shadowType } : {}),
        ...(info.shadowAutoDirection != null
          ? { shadowAutoDirection: info.shadowAutoDirection }
          : {}),
        ...(info.shadowLightId != null
          ? { shadowLightId: info.shadowLightId }
          : {}),
        ...(info.shadowBlur
          ? { shadowBlur: parseFloat(info.shadowBlur.toFixed(3)) }
          : {}),
        ...(info.animationId ? { animationId: info.animationId } : {}),
        ...(info.animationClip ? { animationClip: info.animationClip } : {}),
        ...(info.propAnimationId
          ? { propAnimationId: info.propAnimationId }
          : {}),
        ...(info.fusedAnimationIds?.length
          ? { fusedAnimationIds: info.fusedAnimationIds }
          : {}),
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
    const decalLayer = this.decalSvc.getCanvasDecalRecord() ?? null;
    this.downloadJson({ objects, spawners, decals: [], decalLayer }, "scene.json");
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

  private async bakeModel(p: PlacedObject): Promise<ArrayBuffer | null> {
    if (!p.modelGroup) return null;

    // Skip baking for skinned meshes or objects with active animations
    let hasSkinnedMesh = false;
    p.modelGroup.traverse((node) => {
      if ((node as THREE.SkinnedMesh).isSkinnedMesh) {
        hasSkinnedMesh = true;
      }
    });
    if (hasSkinnedMesh || p.animationClip) {
      return null;
    }

    // Clone the model
    const baked = p.modelGroup.clone(true);

    // Temporarily set root position to origin so we don't bake position
    const originalPos = p.root.position.clone();
    p.root.position.set(0, 0, 0);
    p.root.updateMatrixWorld(true);

    let bakedRoot: THREE.Group;
    try {
      // Bake world transforms (rotation + scale) into geometry
      bakedRoot = new THREE.Group();
      baked.traverse((node) => {
        if ((node as THREE.Mesh).isMesh) {
          const mesh = node as THREE.Mesh;
          mesh.updateMatrixWorld(true);
          const bakedMesh = mesh.clone();
          bakedMesh.geometry = mesh.geometry.clone();
          bakedMesh.geometry.applyMatrix4(mesh.matrixWorld);
          bakedMesh.position.set(0, 0, 0);
          bakedMesh.rotation.set(0, 0, 0);
          bakedMesh.quaternion.set(0, 0, 0, 1);
          bakedMesh.scale.set(1, 1, 1);
          bakedMesh.updateMatrix();
          bakedRoot.add(bakedMesh);
        }
      });
    } finally {
      // Restore root position
      p.root.position.copy(originalPos);
      p.root.updateMatrixWorld(true);
    }

    try {
      const { GLTFExporter } =
        await import("three/examples/jsm/exporters/GLTFExporter.js");
      const exporter = new GLTFExporter();
      const glb = await exporter.parseAsync(bakedRoot, { binary: true });
      return glb as ArrayBuffer;
    } catch (err) {
      console.warn("[Bake] Failed to export baked model:", err);
      return null;
    }
  }

  private buildRimLight(
    color: string,
    intensity: number,
  ): THREE.DirectionalLight {
    const light = new THREE.DirectionalLight(new THREE.Color(color), intensity);
    // Sit at the model's middle-bottom (local origin) and aim straight up into it.
    light.position.set(0, 0, 0);
    light.target.position.set(0, 1, 0);
    light.add(light.target);
    return light;
  }
}
