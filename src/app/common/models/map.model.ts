/** One terrain tile with heights and optional per-vertex colours decoded from ZIP. */
export interface ParsedMapTile {
  col: number;
  row: number;
  segments: number;
  size: number;
  /** Y heights per vertex, row-major (matches PlaneGeometry after rotateX). */
  heights: Float32Array;
  /** RGB per vertex [0-1], same count as heights ÷ 3.  Null when absent. */
  colors: Float32Array | null;
  /** Id of the image texture applied as this tile's material map. Null when none. */
  textureId?: string | null;
}

/** One placed-object record from scene.json. */
export interface ParsedMapObject {
  id: string;
  defId: string;
  type: string;
  category: string;
  kind: string;
  /** User-assigned display name for scripting (e.g. "dummyCube"). */
  name: string;
  position: { x: number; y: number; z: number };
  rotation: { x: number; y: number; z: number };
  color: string;
  textureId: string | null;
  /** Applies to light-kind objects. */
  intensity?: number;
  /** Point-light range / "size of action" (THREE.PointLight.distance). 0 = infinite. */
  lightRange?: number;
  rimLight?: boolean;
  rimColor?: string;
  rimIntensity?: number;
  shadow?: boolean;
  shadowColor?: string;
  shadowDirection?: number;
  shadowOpacity?: number;
  shadowDistance?: number;
  shadowBaked?: boolean;
  shadowType?: "simple" | "teardrop" | "shadow-mapping";
  shadowBlur?: number;
  shadowAutoDirection?: boolean;
  shadowLightId?: string | null;
  animationId?: string;
  animationClip?: string;
  /** Id of a prop-tool animation (BoneTrack keyframes) to play on this object. */
  propAnimationId?: string;
  /** Ids of prop clips played together (layered) — "fused" animation. */
  fusedAnimationIds?: string[];
  scale?: { x: number; y: number; z: number };
  /** Physics configuration for this object. When set, the object simulates gravity and floor collision. */
  physic?: { weight: number };
  /** URL to a baked GLB inside the ZIP (runtime only). */
  bakedModelUrl?: string;
  /** URL to the .gltf file, for type === "model". Stored in scene.json for portability. */
  modelUrl?: string;
  /** Physics simulation flags (saved in map data, simulated at runtime). */
  physics?: { position?: boolean; rotation?: boolean; weight?: number };
}

/** One entity spawner record from scene.json. */
export interface ParsedMapSpawner {
  id: string;
  name: string;
  entityType: string;
  position: { x: number; y: number; z: number };
  /** Facing direction in radians (Y-axis rotation). */
  rotationY: number;
  rimLight?: boolean;
  rimColor?: string;
  rimIntensity?: number;
}

/** Full parsed contents of a map ZIP. */
export interface ParsedMap {
  gridMinCol: number;
  gridMaxCol: number;
  gridMinRow: number;
  gridMaxRow: number;
  tileSize: number;
  sourceSegments: number;
  waterEnabled: boolean;
  fogEnabled: boolean;
  fogColor: string;
  fogDistance: number;
  cloudsEnabled: boolean;
  cloudCoverage: number;
  cloudDensity: number;
  cloudSpeed: number;
  moonEnabled: boolean;
  moonTextureId: string | null;
  moonElevation: number;
  moonAzimuth: number;
  moonLightEnabled: boolean;
  moonLightIntensity: number;
  moonLightColor: string;
  moonLightShadow: boolean;
  moonBloomEnabled: boolean;
  moonBloomStrength: number;
  tiles: ParsedMapTile[];
  objects: ParsedMapObject[];
  spawners: ParsedMapSpawner[];
  decals: Array<{
    textureId: string;
    position: { x: number; y: number; z: number };
    rotation: { x: number; y: number; z: number };
    scale: { x: number; y: number; z: number };
  }>;
  /** Legacy single canvas-based decal paint layer. */
  decalLayer?: {
    imageData: string;
    normalImageData?: string;
    roughImageData?: string;
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
  } | null;
  /** Multi-layer canvas decal system. */
  decalLayers?: Array<{
    id: string;
    layerIndex: number;
    imageData: string;
    normalImageData?: string;
    roughImageData?: string;
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
  }>;
  /** Placed road segments (straight, curve, crossroads). */
  roadSegments?: import("./road.model").RoadSegment[];
  /** Map of object id -> blob URL for baked models. Created at load time. */
  bakedModelUrls?: Record<string, string>;
  /**
   * Pre-computed decalMap entries (one per canvas decal layer).
   * Absent in old maps — editor shows "Map data updated" and regenerates on save.
   */
  decalMapEntries?: DecalMapEntry[];
  /** True when the loaded zip was missing decalMap.json (old map). */
  missingDecalMap?: boolean;
}

export interface DecalMapEntry {
  id: string;
  /** World-space center of this canvas layer. */
  position: { x: number; y: number; z: number };
  /** Display layer name (e.g. "Layer 1"). */
  layer: string;
}
