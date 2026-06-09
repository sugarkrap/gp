export type GameObjectCategory = "static" | "particle" | "light" | "camera";

/** What kind of Three.js construct backs the object. */
export type GameObjectKind = "mesh" | "particle" | "light" | "camera";

export type GameObjectType =
  | "cube"
  | "sphere"
  | "particle-basic"
  | "light-point"
  | "light-directional"
  | "camera"
  | "model";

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
  /** URL to the .gltf file, for type === "model". */
  modelUrl?: string;
  /** URL to a preview thumbnail image, for model objects. */
  previewUrl?: string;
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
  /** Point-light range / "size of action" (THREE.PointLight.distance). 0 = infinite. */
  lightRange?: number;
  rimLight: boolean;
  rimColor: string;
  rimIntensity: number;
  shadow: boolean;
  shadowColor: string;
  shadowDirection: number;
  shadowOpacity: number;
  shadowDistance: number;
  shadowBaked?: boolean;
  shadowType?: "simple" | "teardrop";
  shadowBlur: number;
  shadowAutoDirection?: boolean;
  shadowLightId?: string | null;
  /** Selected animation pack ID from the registry. */
  animationId?: string;
  /** Currently-playing animation clip name. */
  animationClip?: string;
  /** Id of a prop-tool animation to play (alternative to a registry pack). */
  propAnimationId?: string;
  /** Ids of prop clips played together (layered) — "fused" animation. */
  fusedAnimationIds?: string[];
  /** Available animation clips on this placed model. */
  modelAnimations?: string[];
  /** Data-URL of the raw shadow canvas, for the debug view in the scene panel. */
  /** Whether the loaded model contains bones / a rig. */
  hasRig?: boolean;
  scale?: { x: number; y: number; z: number };
  /** Physics configuration. When set, the placed object simulates gravity and floor collision. */
  physic?: { weight: number };
  shadowDebugSrc?: string;
  /** If set, this object is part of a prefab instance. */
  prefabInstanceId?: string;
  prefabInstanceName?: string;
}
