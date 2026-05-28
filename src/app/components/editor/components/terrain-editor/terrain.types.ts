import * as THREE from "three";
import {
  GameObjectType,
  GameObjectCategory,
  GameObjectKind,
} from "../../../../common/models/game-object.model";

export type BrushMode = "raise" | "lower" | "smooth" | "flatten";
export type GizmoMode = "translate" | "rotate" | "scale";

export interface TerrainTile {
  col: number;
  row: number;
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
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
  rimLight: boolean;
  rimColor: string;
  rimIntensity: number;
  rimLightObj?: THREE.PointLight;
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
  rimLightObj?: THREE.PointLight;
}
