/**
 * Author-defined collision shapes for a model.
 *
 * Stored per-model inside `.collision.json` as `boxes: BoundingShape[]`. The
 * field is still called `boxes` for back-compat with the original box-only
 * format — records without a `type` field are treated as `"box"` shapes.
 *
 * All coordinates live in the model's *local* space; the runtime composes them
 * with each placed object's world matrix at spawn time.
 *
 * The auto-generated AABB (`bounds` / `boundingBox` fields in the same file)
 * stays untouched as a fallback for models the user never edits: when the
 * `boxes` array is absent, the runtime falls back to that single AABB.
 */

interface BoundingShapeBase {
  /** Stable id (uuid) — survives renames so the selection sticks across saves. */
  id: string;
  /** Display name used in the editor list and for gamescript targeting. */
  name?: string;
  /** Centre in model-local space. */
  center: [number, number, number];
  /** Orientation quaternion (x, y, z, w). Identity = world-axis-aligned. */
  quaternion: [number, number, number, number];
  /**
   * Default enabled state for the physics engine. Absent means `true`.
   * Can be overridden at runtime with `game.setCollisionEnabled(...)`.
   */
  enabled?: boolean;
}

/** Oriented bounding box. Half-extents are along the shape's *local* axes. */
export interface BoundingBoxData extends BoundingShapeBase {
  type?: "box"; // optional for legacy records
  halfExtents: [number, number, number];
}

/**
 * Capsule (pill): a cylinder of length `height` capped by two hemispheres.
 * The capsule's axis is the shape's local +Y; total length tip-to-tip is
 * `height + 2*radius`.
 */
export interface BoundingCapsuleData extends BoundingShapeBase {
  type: "capsule";
  radius: number;
  /** Distance between the two cap centres (i.e. cylinder segment length). */
  height: number;
}

/**
 * Triangular-prism (wedge/ramp) shape for authoring stair and slope collision.
 *
 * The prism lies in local space with:
 *  - full base rectangle at y = −halfExtents[1]
 *  - back edge raised to y = +halfExtents[1] at z = −halfExtents[2]
 *  - front-bottom edge at y = −halfExtents[1], z = +halfExtents[2]
 *
 * Collision response for slopes is NOT yet wired into the FPS controller;
 * this shape is saved and loaded but currently acts as a visual guide only.
 */
export interface BoundingTriangleData extends BoundingShapeBase {
  type: "triangle";
  /** Half-extents [halfWidth, halfHeight, halfDepth] of the enclosing box. */
  halfExtents: [number, number, number];
}

/**
 * Flat cylinder (disc/puck): a cylinder without hemispherical caps.
 * The cylinder's axis is the shape's local +Y; total height tip-to-tip is `height`.
 * At runtime this is approximated as an axis-aligned OBB with half-extents
 * [radius, height/2, radius] (no curved-surface push resolution).
 */
export interface BoundingCylinderData extends BoundingShapeBase {
  type: "cylinder";
  radius: number;
  height: number;
}

export type BoundingShape =
  | BoundingBoxData
  | BoundingCapsuleData
  | BoundingTriangleData
  | BoundingCylinderData;

/** Narrow a record to a capsule (handles legacy entries that lack `type`). */
export function isCapsule(s: BoundingShape): s is BoundingCapsuleData {
  return s.type === "capsule";
}

/** Narrow a record to a box (treats `type` absent or `"box"` as a box). */
export function isBox(s: BoundingShape): s is BoundingBoxData {
  return s.type === undefined || s.type === "box";
}

/** Narrow a record to a triangle/ramp wedge. */
export function isTriangle(s: BoundingShape): s is BoundingTriangleData {
  return s.type === "triangle";
}

/** Narrow a record to a flat cylinder. */
export function isCylinder(s: BoundingShape): s is BoundingCylinderData {
  return s.type === "cylinder";
}

/**
 * Shape of the on-disk `.collision.json` after we've extended it.
 *
 * Legacy auto-generated fields (`bounds`, `boundingBox`, `boundingSphere`,
 * `capsule`, …) are untouched by edits, so older readers keep working. The
 * editor only adds/updates `boxes` (which despite the name now holds any
 * shape, see {@link BoundingShape}).
 */
export interface CollisionFile {
  bounds?: {
    min: { x: number; y: number; z: number };
    max: { x: number; y: number; z: number };
  };
  center?: { x: number; y: number; z: number };
  size?: { x: number; y: number; z: number };
  boundingBox?: {
    center: { x: number; y: number; z: number };
    halfExtents: { x: number; y: number; z: number };
  };
  boundingSphere?: {
    center: { x: number; y: number; z: number };
    radius: number;
  };
  capsule?: {
    center: { x: number; y: number; z: number };
    radius: number;
    height: number;
  };
  /** User-defined shapes (boxes and/or capsules). Supersedes `bounds` at runtime. */
  boxes?: BoundingShape[];
  /** Named camera positions in model-local space, authored in the prop-camera tool. */
  cameras?: PropCamera[];
  /** Named mount anchors in model-local space, authored in the prop-mounting tool. */
  mounts?: PropMount[];
  /** Named lights authored in the prop-lighting tool. */
  lights?: import("./prop-light.model").PropLight[];
  /** Named water-surface zones authored in the prop-water-zones tool. */
  waterZones?: import("./water-zone.model").PropWaterZone[];
}

/** A named camera mount authored in the prop-camera tool. Position and orientation are model-local. */
export interface PropCamera {
  id: string;
  name: string;
  /** Model-local position [x, y, z]. */
  position: [number, number, number];
  /**
   * Model-local orientation quaternion [x, y, z, w].
   * The camera "looks" along its local −Z axis; +Z is the back of the mount.
   * The FPS controller should align the model so that its front (−Z) matches
   * this direction when the player occupies this camera.
   * Defaults to identity [0, 0, 0, 1] when absent (legacy records).
   */
  quaternion?: [number, number, number, number];
}

/** A named anchor mount authored in the prop-mounting tool. Position and orientation are model-local. */
export interface PropMount {
  id: string;
  name: string;
  /** Optional bone name this mount is relative to (runtime parenting). */
  boneName?: string;
  /** Model-local position [x, y, z]. */
  position: [number, number, number];
  /**
   * Model-local orientation quaternion [x, y, z, w].
   * Defaults to identity [0, 0, 0, 1] when absent.
   */
  quaternion?: [number, number, number, number];
}
