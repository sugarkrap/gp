export type GameObjectCategory = "static" | "particle" | "light";

/** What kind of Three.js construct backs the object. */
export type GameObjectKind = "mesh" | "particle" | "light";

export type GameObjectType =
  | "cube"
  | "sphere"
  | "particle-basic"
  | "light-point"
  | "light-directional";

/** A spawnable object definition stored in the registry. */
export interface GameObject {
  id: string;
  name: string;
  type: GameObjectType;
  category: GameObjectCategory;
  subcategory?: string;
  kind: GameObjectKind;
  defaultColor?: string;
  textureId?: string;
}

/** Snapshot of a placed object instance, suitable for property editing. */
export interface PlacedObjectInfo {
  id: string;
  defId: string;
  type: GameObjectType;
  category: GameObjectCategory;
  kind: GameObjectKind;
  name: string;
  position: { x: number; y: number; z: number };
  rotation: { x: number; y: number; z: number }; // radians
  color: string; // hex
  textureId: string | null;
  intensity: number;
  rimLight: boolean;
  rimColor: string;
  rimIntensity: number;
}
