export const ENTITY_TYPES = ["intelligent-cube", "static", "player-spawn"] as const;
export type EntityType = (typeof ENTITY_TYPES)[number];

/** Public projection of a placed spawner (for panels / signals). */
export interface SpawnerInfo {
  id: string;
  name: string;
  entityType: EntityType;
  position: { x: number; y: number; z: number };
  /** Facing direction in radians (Y-axis rotation). */
  rotationY: number;
  rimLight: boolean;
  rimColor: string;
  rimIntensity: number;
}
