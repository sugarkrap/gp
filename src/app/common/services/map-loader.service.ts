import { Injectable } from "@angular/core";
import type {
  ParsedMap,
  ParsedMapTile,
  ParsedMapObject,
  ParsedMapSpawner,
  DecalMapEntry,
} from "../models/map.model";

/** Loads and parses map ZIP files produced by the terrain editor. */
@Injectable({ providedIn: "root" })
export class MapLoaderService {
  /**
   * Fetch a map ZIP from `url`, parse its contents and return a `ParsedMap`.
   * Picks the highest available LOD for each tile.
   *
   * @param onProgress Optional callback receiving a 0–100 percentage.
   *   Steps: fetch (0→20), blob (20→35), zip (35→45), tiles (45→100).
   */
  async load(
    url: string,
    onProgress?: (pct: number) => void,
  ): Promise<ParsedMap> {
    const report = (pct: number) => onProgress?.(Math.round(pct));
    const { default: JSZip } = await import("jszip");

    report(0);
    const response = await fetch(url);
    if (!response.ok)
      throw new Error(`Failed to fetch map: ${url} (${response.status})`);

    // Stream the response body so we can report download progress.
    const contentLength = response.headers.get("Content-Length");
    const total = contentLength ? parseInt(contentLength, 10) : 0;
    let blob: Blob;
    if (total > 0 && response.body) {
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let received = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.length;
        report((received / total) * 20);
      }
      // Merge chunks into a single contiguous buffer for JSZip.
      const merged = new Uint8Array(received);
      let offset = 0;
      for (const c of chunks) {
        merged.set(c, offset);
        offset += c.length;
      }
      blob = new Blob([merged]);
    } else {
      blob = await response.blob();
    }
    report(20);

    const zip = await JSZip.loadAsync(blob);
    report(35);

    // ── map.json ────────────────────────────────────────────────────────────
    const mapJsonStr = await zip.file("map.json")?.async("string");
    if (!mapJsonStr) throw new Error("map.json not found in ZIP");
    const mapJson = JSON.parse(mapJsonStr) as {
      gridMinCol: number;
      gridMaxCol: number;
      gridMinRow: number;
      gridMaxRow: number;
      tileSize: number;
      sourceSegments: number;
      waterEnabled?: boolean;
      fogEnabled?: boolean;
      fogColor?: string;
      fogDistance?: number;
      cloudsEnabled?: boolean;
      cloudCoverage?: number;
      cloudDensity?: number;
      cloudSpeed?: number;
      moonEnabled?: boolean;
      moonTextureId?: string | null;
      moonElevation?: number;
      moonAzimuth?: number;
      moonLightEnabled?: boolean;
      moonLightIntensity?: number;
      moonLightColor?: string;
      moonLightShadow?: boolean;
      moonBloomEnabled?: boolean;
      moonBloomStrength?: number;
      lodLevels: number[];
      tiles: Array<{
        col: number;
        row: number;
        lods: Record<string, string>;
      }>;
    };

    // ── scene.json ──────────────────────────────────────────────────────────
    const sceneJsonStr = await zip.file("scene.json")?.async("string");
    const sceneJson = sceneJsonStr
      ? (JSON.parse(sceneJsonStr) as {
          objects: Record<string, unknown>[];
          spawners?: Record<string, unknown>[];
          decals?: Record<string, unknown>[];
          roadSegments?: import("../models/road.model").RoadSegment[];
          /** Multi-layer (new format). */
          decalLayers?: Array<{
            id: string;
            layerIndex: number;
            imageData?: string;
            normalImageData?: string;
            roughImageData?: string;
            minX: number;
            maxX: number;
            minZ: number;
            maxZ: number;
          }>;
          /** Legacy single-layer (old format). */
          decalLayer?: {
            imageData?: string;
            normalImageData?: string;
            roughImageData?: string;
            minX: number;
            maxX: number;
            minZ: number;
            maxZ: number;
          } | null;
        })
      : null;
    const rawObjects: Record<string, unknown>[] = sceneJson?.objects ?? [];
    const rawSpawners: Record<string, unknown>[] = sceneJson?.spawners ?? [];
    const rawDecals: Record<string, unknown>[] = sceneJson?.decals ?? [];

    const blobUrl = async (name: string): Promise<string | undefined> => {
      const file = zip.file(name);
      return file ? URL.createObjectURL(await file.async("blob")) : undefined;
    };

    // Decal channels: prefer binary PNG files in the zip; fall back to inline
    // base64 in scene.json (legacy maps).
    let decalLayer: ParsedMap["decalLayer"] = null;
    let decalLayers: ParsedMap["decalLayers"];

    if (sceneJson?.decalLayers && sceneJson.decalLayers.length > 0) {
      decalLayers = [];
      for (const dl of sceneJson.decalLayers) {
        const idx = dl.layerIndex;
        const imageData = (await blobUrl(`decal-${idx}-color.png`)) ?? dl.imageData;
        if (!imageData) continue;
        decalLayers.push({
          id: dl.id,
          layerIndex: idx,
          imageData,
          normalImageData: (await blobUrl(`decal-${idx}-normal.png`)) ?? dl.normalImageData,
          roughImageData: (await blobUrl(`decal-${idx}-rough.png`)) ?? dl.roughImageData,
          minX: dl.minX,
          maxX: dl.maxX,
          minZ: dl.minZ,
          maxZ: dl.maxZ,
        });
      }
    } else if (sceneJson?.decalLayer) {
      const dl = sceneJson.decalLayer;
      const imageData = (await blobUrl("decal-color.png")) ?? dl.imageData;
      if (imageData) {
        decalLayer = {
          imageData,
          normalImageData: (await blobUrl("decal-normal.png")) ?? dl.normalImageData,
          roughImageData: (await blobUrl("decal-rough.png")) ?? dl.roughImageData,
          minX: dl.minX,
          maxX: dl.maxX,
          minZ: dl.minZ,
          maxZ: dl.maxZ,
        };
      }
    }
    // Normalise legacy maps: generate id/name if absent.
    const objects: ParsedMapObject[] = rawObjects.map((o) => ({
      id: (o["id"] as string | undefined) ?? crypto.randomUUID(),
      defId: (o["defId"] as string) ?? "",
      type: (o["type"] as string) ?? "cube",
      category: (o["category"] as string) ?? "static",
      kind: (o["kind"] as string) ?? "mesh",
      name:
        (o["name"] as string | undefined) ?? (o["type"] as string) ?? "object",
      position: (o["position"] as ParsedMapObject["position"]) ?? {
        x: 0,
        y: 0,
        z: 0,
      },
      rotation: (o["rotation"] as ParsedMapObject["rotation"]) ?? {
        x: 0,
        y: 0,
        z: 0,
      },
      color: (o["color"] as string) ?? "#ffffff",
      textureId: (o["textureId"] as string | null) ?? null,
      intensity: (o["intensity"] as number | undefined) ?? 1.5,
      lightRange: (o["lightRange"] as number | undefined) ?? 12,
      rimLight: (o["rimLight"] as boolean | undefined) ?? false,
      rimColor: (o["rimColor"] as string | undefined) ?? "#ffffff",
      rimIntensity: (o["rimIntensity"] as number | undefined) ?? 0.8,
      shadow: (o["shadow"] as boolean | undefined) ?? false,
      shadowColor: (o["shadowColor"] as string | undefined) ?? "#000000",
      shadowDirection: (o["shadowDirection"] as number | undefined) ?? 0,
      shadowOpacity: (o["shadowOpacity"] as number | undefined) ?? 0.5,
      shadowDistance: (o["shadowDistance"] as number | undefined) ?? 1.5,
      shadowBaked: (o["shadowBaked"] as boolean | undefined) ?? false,
      shadowBlur: (o["shadowBlur"] as number | undefined) ?? 0,
      animationId: (o["animationId"] as string | undefined) ?? undefined,
      animationClip: (o["animationClip"] as string | undefined) ?? undefined,
      propAnimationId:
        (o["propAnimationId"] as string | undefined) ?? undefined,
      fusedAnimationIds:
        (o["fusedAnimationIds"] as string[] | undefined) ?? undefined,
      scale: (o["scale"] as
        | { x: number; y: number; z: number }
        | undefined) ?? { x: 1, y: 1, z: 1 },
      physics: (o["physics"] as { position?: boolean; rotation?: boolean; weight?: number } | undefined) ?? undefined,
    }));

    report(45);

    // Normalise spawners
    const spawners: ParsedMapSpawner[] = rawSpawners.map((s) => ({
      id: (s["id"] as string | undefined) ?? crypto.randomUUID(),
      name: (s["name"] as string | undefined) ?? "spawner",
      entityType: (s["entityType"] as string | undefined) ?? "intelligent-cube",
      position: (s["position"] as ParsedMapSpawner["position"]) ?? {
        x: 0,
        y: 0,
        z: 0,
      },
      rotationY: (s["rotationY"] as number | undefined) ?? 0,
      rimLight: (s["rimLight"] as boolean | undefined) ?? false,
      rimColor: (s["rimColor"] as string | undefined) ?? "#ffffff",
      rimIntensity: (s["rimIntensity"] as number | undefined) ?? 0.8,
    }));

    // Normalise decals
    const decals = rawDecals.map((d) => ({
      textureId: (d["textureId"] as string) ?? "",
      position: (d["position"] as { x: number; y: number; z: number }) ?? {
        x: 0,
        y: 0,
        z: 0,
      },
      rotation: (d["rotation"] as { x: number; y: number; z: number }) ?? {
        x: 0,
        y: 0,
        z: 0,
      },
      scale: (d["scale"] as { x: number; y: number; z: number }) ?? {
        x: 1,
        y: 1,
        z: 1,
      },
    }));

    // ── Tile data ────────────────────────────────────────────────────────────
    const tiles: ParsedMapTile[] = [];
    const tileCount = mapJson.tiles.length || 1;
    for (let ti = 0; ti < mapJson.tiles.length; ti++) {
      const tileMeta = mapJson.tiles[ti];
      report(45 + (ti / tileCount) * 55);
      // Use the highest available LOD (first in lodLevels which is sorted desc)
      const bestSeg = mapJson.lodLevels[0] ?? mapJson.sourceSegments;
      const filename =
        tileMeta.lods[bestSeg] ?? Object.values(tileMeta.lods)[0];
      if (!filename) continue;

      const tileJsonStr = await zip.file(filename)?.async("string");
      if (!tileJsonStr) continue;
      const tileJson = JSON.parse(tileJsonStr) as {
        col: number;
        row: number;
        segments: number;
        size: number;
        format: string;
        heights: string;
        colors?: string;
        textureId?: string;
      };

      tiles.push({
        col: tileJson.col,
        row: tileJson.row,
        segments: tileJson.segments,
        size: tileJson.size,
        heights: this.base64ToFloat32(tileJson.heights),
        colors: tileJson.colors ? this.base64ToFloat32(tileJson.colors) : null,
        textureId: tileJson.textureId ?? null,
      });
    }

    report(100);

    // ── decalMap.json ────────────────────────────────────────────────────────
    const decalMapJsonStr = await zip.file("decalMap.json")?.async("string");
    let decalMapEntries: DecalMapEntry[] | undefined;
    let missingDecalMap = false;
    if (decalMapJsonStr) {
      decalMapEntries = JSON.parse(decalMapJsonStr) as DecalMapEntry[];
    } else {
      missingDecalMap = true;
    }

    // For maps saved with the old bake-on-scale system: extract baked GLBs and
    // replace modelUrl with a blob URL so the correct pre-scaled mesh loads.
    const bakedModelUrls: Record<string, string> = {};
    for (const obj of objects) {
      if (obj.kind === "mesh" && obj.type === "model") {
        const bakedFile = zip.file(`models/${obj.id}.glb`);
        if (bakedFile) {
          try {
            const blob = await bakedFile.async("blob");
            const blobUrl = URL.createObjectURL(blob);
            bakedModelUrls[obj.id] = blobUrl;
            obj.modelUrl = blobUrl;
          } catch {
            // ignore
          }
        }
      }
    }

    return {
      gridMinCol: mapJson.gridMinCol,
      gridMaxCol: mapJson.gridMaxCol,
      gridMinRow: mapJson.gridMinRow,
      gridMaxRow: mapJson.gridMaxRow,
      tileSize: mapJson.tileSize,
      sourceSegments: mapJson.sourceSegments,
      waterEnabled: mapJson.waterEnabled ?? true,
      fogEnabled: mapJson.fogEnabled ?? false,
      fogColor: mapJson.fogColor ?? '#b0c8e0',
      fogDistance: mapJson.fogDistance ?? 200,
      cloudsEnabled: mapJson.cloudsEnabled ?? false,
      cloudCoverage: mapJson.cloudCoverage ?? 0.4,
      cloudDensity: mapJson.cloudDensity ?? 0.4,
      cloudSpeed: mapJson.cloudSpeed ?? 0.0001,
      moonEnabled: mapJson.moonEnabled ?? false,
      moonTextureId: mapJson.moonTextureId ?? "tex-moon",
      moonElevation: mapJson.moonElevation ?? 30,
      moonAzimuth: mapJson.moonAzimuth ?? 180,
      moonLightEnabled: mapJson.moonLightEnabled ?? false,
      moonLightIntensity: mapJson.moonLightIntensity ?? 1.0,
      moonLightColor: mapJson.moonLightColor ?? "#9bb0ff",
      moonLightShadow: mapJson.moonLightShadow ?? false,
      moonBloomEnabled: mapJson.moonBloomEnabled ?? false,
      moonBloomStrength: mapJson.moonBloomStrength ?? 0.5,
      tiles,
      objects,
      spawners,
      decals,
      decalLayer,
      decalLayers,
      roadSegments: (sceneJson?.roadSegments ?? []).map((s) => ({
        ...s,
        styleId: (s as { styleId?: string }).styleId ?? "generated",
      })),
      bakedModelUrls,
      decalMapEntries,
      missingDecalMap,
    };
  }

  private base64ToFloat32(b64: string): Float32Array {
    const binary = atob(b64);
    const uint8 = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) uint8[i] = binary.charCodeAt(i);
    return new Float32Array(uint8.buffer);
  }
}
