/**
 * A named, horizontal-plane water zone authored in the prop-water-zones tool.
 *
 * Represents a flat rectangular surface (e.g. water inside a bucket or tank)
 * in model-local space. The `enabled` flag is the authored default; the game
 * API can toggle it at runtime without touching the saved definition.
 */
/** Shape of the horizontal water-surface plane. */
export type WaterZoneShape = 'rectangle' | 'circle';

export interface PropWaterZone {
  /** Stable id (uuid) — survives renames so selection sticks across saves. */
  id: string;
  /** Display name used in the editor list and for gamescript targeting. */
  name: string;
  /** Whether the zone is active (water present). Default: true. */
  enabled: boolean;
  /** Centre of the plane in model-local space. */
  position: [number, number, number];
  /**
   * [width, depth] of the plane in model-local units.
   * For circles, width and depth act as the X/Z diameters
   * (equal values produce a true circle; unequal give an ellipse).
   */
  size: [number, number];
  /** Rotation around the local Y axis in radians. */
  rotation: number;
  /** Shape of the water surface plane. Default: 'rectangle'. */
  shape: WaterZoneShape;
}
