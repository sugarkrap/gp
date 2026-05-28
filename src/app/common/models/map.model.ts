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
  rimLight?: boolean;
  rimColor?: string;
  rimIntensity?: number;
  /** URL to the .gltf file, for type === "model". Stored in scene.json for portability. */
  modelUrl?: string;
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
  tiles: ParsedMapTile[];
  objects: ParsedMapObject[];
  spawners: ParsedMapSpawner[];
}
