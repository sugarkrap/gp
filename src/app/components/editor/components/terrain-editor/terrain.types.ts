import * as THREE from "three";
import {
  GameObjectType,
  GameObjectCategory,
  GameObjectKind,
} from "../../../../common/models/game-object.model";

export type BrushMode = "raise" | "lower" | "smooth" | "flatten";
export type BrushShape = "round" | "square";
// "paint" = splatmap brush, "erase" = erase back to slot 0
export type PaintBrushType = "paint" | "erase";
export type GizmoMode = "translate" | "rotate" | "scale";

export interface TerrainTile {
  col: number;
  row: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  mesh: THREE.Mesh<THREE.BufferGeometry, any>;
  grid: THREE.GridHelper;
}

export interface PlacedObject {
  id: string;
  defId: string;
  type: GameObjectType;
  category: GameObjectCategory;
  kind: GameObjectKind;
  name: string;
  root: THREE.Group;
  picker: THREE.Mesh;
  mesh?: THREE.Mesh;
  light?: THREE.Light;
  particles?: THREE.Points;
  color: string;
  textureId: string | null;
  intensity: number;
  /** Point-light range / "size of action" (THREE.PointLight.distance). 0 = infinite. */
  lightRange?: number;
  rimLight: boolean;
  rimColor: string;
  rimIntensity: number;
  rimLightObj?: THREE.DirectionalLight;
  shadow: boolean;
  shadowColor: string;
  shadowDirection: number;
  shadowOpacity: number;
  shadowDistance: number;
  shadowBaked: boolean;
  shadowType?: "simple" | "teardrop";
  shadowBlur: number;
  shadowAutoDirection?: boolean;
  shadowLightId?: string | null;
  /** Selected animation pack ID from the registry. */
  animationId?: string;
  /** Animation clip currently playing. */
  animationClip?: string;
  /** Id of a prop-tool animation to play (alternative to a registry pack). */
  propAnimationId?: string;
  /** Ids of prop clips played together (layered) — "fused" animation. */
  fusedAnimationIds?: string[];
  /** Names of animation clips found in the loaded glTF. */
  modelAnimations?: string[];
  /** Three.js animation mixer for this placed object. */
  mixer?: THREE.AnimationMixer;
  /** Actual animation clips (not just names) for playback. */
  clips?: THREE.AnimationClip[];
  /** Bounding-box size of the loaded model (for shadow scaling). */
  modelSize?: THREE.Vector3;
  /** Whether the loaded model contains bones / a rig. */
  hasRig?: boolean;
  /** Physics configuration. When set, the placed object simulates gravity and floor collision. */
  physic?: { weight: number };
  /** The actual glTF scene group loaded from the model file. */
  modelGroup?: THREE.Group;
  /** Custom collision-shape meshes (visible + pickable) when the model has a `.collision.json` with user-edited `boxes`. */
  collisionShapes?: THREE.Mesh[];
  /** Live shadow-decal meshes painted below this object (managed by shadow-decal.ts). */
  shadowDecals?: THREE.Mesh[];
  /** Proxy plane used for certain shadow modes (managed by shadow-decal.ts). */
  shadowProxy?: THREE.Mesh;
  /** Physics simulation flags. */
  physics?: { position?: boolean; rotation?: boolean; weight?: number };
  /** If set, this object is part of a prefab instance. */
  prefabInstanceId?: string;
  prefabInstanceName?: string;
}

export interface PlacedSpawner {
  id: string;
  name: string;
  entityType: string;
  /** Three.js group that holds the visual marker + picker mesh. */
  marker: THREE.Group;
  /** Invisible sphere used for raycasting. */
  picker: THREE.Mesh;
  rimLight: boolean;
  rimColor: string;
  rimIntensity: number;
  rimLightObj?: THREE.DirectionalLight;
}
