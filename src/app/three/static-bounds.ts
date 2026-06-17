import * as THREE from "three";
import {
  isBox,
  isCapsule,
  isCylinder,
  isTriangle,
} from "../common/models/bounding-box.model";
import type {
  BoundingBoxData,
  BoundingCapsuleData,
  BoundingCylinderData,
  BoundingTriangleData,
  BoundingShape,
  CollisionFile,
} from "../common/models/bounding-box.model";

/**
 * Oriented bounding box in world space, used by static-obstacle collision.
 *
 * `basis` columns are the OBB's world-space local axes (local +X, +Y, +Z).
 * `basisInv` is the cached transpose — for a rotation matrix it sends a world
 * vector into OBB-local space.
 *
 * Built once per placed object at spawn time from the model's local OBBs +
 * its world matrix; never mutated thereafter (static obstacles).
 */
export class WorldOBB {
  readonly kind = "obb" as const;
  readonly center: THREE.Vector3;
  readonly halfExtents: THREE.Vector3;
  readonly basis: THREE.Matrix3;
  readonly basisInv: THREE.Matrix3;

  constructor(
    center: THREE.Vector3,
    halfExtents: THREE.Vector3,
    basis: THREE.Matrix3,
  ) {
    this.center = center.clone();
    this.halfExtents = halfExtents.clone();
    this.basis = basis.clone();
    this.basisInv = basis.clone().transpose();
  }

  /** World point → OBB-local point. Writes into `out` (and returns it). */
  worldToLocal(p: THREE.Vector3, out = new THREE.Vector3()): THREE.Vector3 {
    return out.copy(p).sub(this.center).applyMatrix3(this.basisInv);
  }

  /** Direction vector in OBB local → world. */
  localDirToWorld(d: THREE.Vector3, out = new THREE.Vector3()): THREE.Vector3 {
    return out.copy(d).applyMatrix3(this.basis);
  }

  /** World-space axis-aligned enclosure (useful for broad-phase culling). */
  toEnclosingAabb(out = new THREE.Box3()): THREE.Box3 {
    out.makeEmpty();
    const corner = new THREE.Vector3();
    const hx = this.halfExtents.x;
    const hy = this.halfExtents.y;
    const hz = this.halfExtents.z;
    for (let i = 0; i < 8; i++) {
      corner.set(
        (i & 1) ? hx : -hx,
        (i & 2) ? hy : -hy,
        (i & 4) ? hz : -hz,
      );
      corner.applyMatrix3(this.basis).add(this.center);
      out.expandByPoint(corner);
    }
    return out;
  }

  /**
   * Maximum world-space Y of the OBB (the highest any corner reaches).
   * Equal to `center.y + Σ |halfExtent_i · localAxis_i.y|`.
   * Used by the FPS controller to treat the top face as a walkable surface.
   */
  topWorldY(): number {
    const e = this.basis.elements;
    return (
      this.center.y +
      Math.abs(this.halfExtents.x * e[1]) +
      Math.abs(this.halfExtents.y * e[4]) +
      Math.abs(this.halfExtents.z * e[7])
    );
  }

  /**
   * True when the world XZ point is within the OBB's XZ footprint.
   * Projects the XZ-only displacement onto the OBB's local X and Z axes;
   * the Y axis is ignored (pure footprint test, no height check).
   */
  containsXZ(worldX: number, worldZ: number): boolean {
    const dx = worldX - this.center.x;
    const dz = worldZ - this.center.z;
    const e = this.basisInv.elements;
    // basisInv row 0 dotted with (dx, 0, dz) → local X; row 2 → local Z
    const localX = e[0] * dx + e[6] * dz;
    const localZ = e[2] * dx + e[8] * dz;
    return (
      Math.abs(localX) <= this.halfExtents.x &&
      Math.abs(localZ) <= this.halfExtents.z
    );
  }
}

/**
 * Capsule (pill) in world space.
 *
 * `p0` and `p1` are the centres of the two cap hemispheres (so the cylindrical
 * segment is the line between them). Tip-to-tip length is
 * `p0.distanceTo(p1) + 2 * radius`.
 */
export class WorldCapsule {
  readonly kind = "capsule" as const;
  readonly p0: THREE.Vector3;
  readonly p1: THREE.Vector3;
  readonly radius: number;

  constructor(p0: THREE.Vector3, p1: THREE.Vector3, radius: number) {
    this.p0 = p0.clone();
    this.p1 = p1.clone();
    this.radius = radius;
  }
}

/**
 * Triangular-prism (wedge / ramp) in world space.
 *
 * The slope convention in **local** space (before world transform):
 *  - Front edge at z = +halfDepth → surface y = −halfHeight (bottom of ramp)
 *  - Back  edge at z = −halfDepth → surface y = +halfHeight (top of ramp)
 * Surface local Y at a given local Z: `surfLocalY = −halfHeight * localZ / halfDepth`
 *
 * Used by the FPS controller solely as a walkable surface (floor height provider).
 * Side faces of the wedge are not wired into the horizontal push resolver.
 */
export class WorldRamp {
  readonly kind = "ramp" as const;
  readonly center: THREE.Vector3;
  readonly halfExtents: THREE.Vector3; // [halfWidth, halfHeight, halfDepth]
  readonly basis: THREE.Matrix3;
  readonly basisInv: THREE.Matrix3;

  constructor(
    center: THREE.Vector3,
    halfExtents: THREE.Vector3,
    basis: THREE.Matrix3,
  ) {
    this.center = center.clone();
    this.halfExtents = halfExtents.clone();
    this.basis = basis.clone();
    this.basisInv = basis.clone().transpose();
  }

  /**
   * Returns the world-space surface Y at the given world (X, Z), or
   * `−Infinity` when that XZ position is outside the ramp's footprint.
   *
   * We project the world XZ displacement onto the ramp's local X and Z axes
   * (ignoring Y — an approximation that is exact when the ramp has no roll).
   */
  surfaceWorldYAt(worldX: number, worldZ: number): number {
    const dx = worldX - this.center.x;
    const dz = worldZ - this.center.z;
    const ei = this.basisInv.elements;
    // Local X and Z from the XZ-only displacement (Y component of displacement = 0).
    const localX = ei[0] * dx + ei[6] * dz;
    const localZ = ei[2] * dx + ei[8] * dz;

    const hx = this.halfExtents.x;
    const hh = this.halfExtents.y;
    const hd = this.halfExtents.z;

    if (Math.abs(localX) > hx || Math.abs(localZ) > hd) return -Infinity;

    const surfLocalY = hd > 0 ? -hh * localZ / hd : hh;

    // world Y of surface point = center.y + localX*col0.y + surfLocalY*col1.y + localZ*col2.y
    // basis.elements[1]=col0.y, [4]=col1.y, [7]=col2.y
    const eb = this.basis.elements;
    return this.center.y + localX * eb[1] + surfLocalY * eb[4] + localZ * eb[7];
  }
}

export type WorldShape = WorldOBB | WorldCapsule | WorldRamp;

/** Build a WorldOBB from a model-local OBB and the placed object's world matrix. */
export function worldObbFromLocal(
  b: BoundingBoxData,
  modelMatrix: THREE.Matrix4,
): WorldOBB {
  const t = new THREE.Vector3();
  const r = new THREE.Quaternion();
  const s = new THREE.Vector3();
  modelMatrix.decompose(t, r, s);

  // World center = modelMatrix applied to local centre (handles translation,
  // rotation, *and* scale all together).
  const center = new THREE.Vector3(b.center[0], b.center[1], b.center[2])
    .applyMatrix4(modelMatrix);

  // World orientation = modelRotation ∘ localQuaternion. We assume roughly
  // uniform scale; under non-uniform scale this stays *visually* correct but
  // collision is slightly off along non-aligned axes.
  const localQuat = new THREE.Quaternion(
    b.quaternion[0], b.quaternion[1], b.quaternion[2], b.quaternion[3],
  );
  const worldQuat = r.clone().multiply(localQuat);
  const rotM4 = new THREE.Matrix4().makeRotationFromQuaternion(worldQuat);
  const basis = new THREE.Matrix3().setFromMatrix4(rotM4);

  const halfExtents = new THREE.Vector3(
    b.halfExtents[0] * Math.abs(s.x),
    b.halfExtents[1] * Math.abs(s.y),
    b.halfExtents[2] * Math.abs(s.z),
  );

  return new WorldOBB(center, halfExtents, basis);
}

/** Build a WorldCapsule from a model-local capsule + the placed object's world matrix. */
export function worldCapsuleFromLocal(
  c: BoundingCapsuleData,
  modelMatrix: THREE.Matrix4,
): WorldCapsule {
  const t = new THREE.Vector3();
  const r = new THREE.Quaternion();
  const s = new THREE.Vector3();
  modelMatrix.decompose(t, r, s);

  const localQuat = new THREE.Quaternion(
    c.quaternion[0], c.quaternion[1], c.quaternion[2], c.quaternion[3],
  );
  const worldQuat = r.clone().multiply(localQuat);

  // Capsule's local +Y is its axis; the two cap centres sit at ±height/2 along it.
  // We scale `height` by the model's Y-scale, `radius` by the maximum of X/Z-scale
  // (under non-uniform scale the capsule stays a true capsule — never an ellipsoid).
  const halfH = Math.max(0, c.height) * 0.5 * Math.abs(s.y);
  const radius = Math.max(0, c.radius) * Math.max(Math.abs(s.x), Math.abs(s.z));

  const axis = new THREE.Vector3(0, 1, 0).applyQuaternion(worldQuat);
  const center = new THREE.Vector3(c.center[0], c.center[1], c.center[2])
    .applyMatrix4(modelMatrix);

  const p0 = axis.clone().multiplyScalar(-halfH).add(center);
  const p1 = axis.clone().multiplyScalar( halfH).add(center);
  return new WorldCapsule(p0, p1, radius);
}

/**
 * Build a WorldOBB approximation from a model-local flat cylinder + world matrix.
 * Half-extents = [radius, height/2, radius] — no curved-surface push resolution.
 */
export function worldObbFromCylinder(
  c: BoundingCylinderData,
  modelMatrix: THREE.Matrix4,
): WorldOBB {
  const t = new THREE.Vector3();
  const r = new THREE.Quaternion();
  const s = new THREE.Vector3();
  modelMatrix.decompose(t, r, s);

  const center = new THREE.Vector3(c.center[0], c.center[1], c.center[2])
    .applyMatrix4(modelMatrix);

  const localQuat = new THREE.Quaternion(
    c.quaternion[0], c.quaternion[1], c.quaternion[2], c.quaternion[3],
  );
  const worldQuat = r.clone().multiply(localQuat);
  const rotM4 = new THREE.Matrix4().makeRotationFromQuaternion(worldQuat);
  const basis = new THREE.Matrix3().setFromMatrix4(rotM4);

  const xzScale = Math.max(Math.abs(s.x), Math.abs(s.z));
  const halfExtents = new THREE.Vector3(
    Math.max(0, c.radius) * xzScale,
    Math.max(0, c.height * 0.5) * Math.abs(s.y),
    Math.max(0, c.radius) * xzScale,
  );

  return new WorldOBB(center, halfExtents, basis);
}

/** Build a WorldRamp from a model-local triangle/wedge + the placed object's world matrix. */
export function worldRampFromLocal(
  tri: BoundingTriangleData,
  modelMatrix: THREE.Matrix4,
): WorldRamp {
  const t = new THREE.Vector3();
  const r = new THREE.Quaternion();
  const s = new THREE.Vector3();
  modelMatrix.decompose(t, r, s);

  const center = new THREE.Vector3(tri.center[0], tri.center[1], tri.center[2])
    .applyMatrix4(modelMatrix);

  const localQuat = new THREE.Quaternion(
    tri.quaternion[0], tri.quaternion[1], tri.quaternion[2], tri.quaternion[3],
  );
  const worldQuat = r.clone().multiply(localQuat);
  const rotM4 = new THREE.Matrix4().makeRotationFromQuaternion(worldQuat);
  const basis = new THREE.Matrix3().setFromMatrix4(rotM4);

  const halfExtents = new THREE.Vector3(
    tri.halfExtents[0] * Math.abs(s.x),
    tri.halfExtents[1] * Math.abs(s.y),
    tri.halfExtents[2] * Math.abs(s.z),
  );

  return new WorldRamp(center, halfExtents, basis);
}

/**
 * Build the WorldShape list for a placed object from its `.collision.json` data.
 *
 * Precedence: the user-edited `boxes[]` wins when present; otherwise we fall
 * back to the auto-generated `bounds` AABB (treated as a single axis-aligned
 * OBB in local space). An empty array is returned when neither exists.
 *
 * Shapes with `enabled === false` are omitted; the runtime default is enabled.
 */
export function worldShapesFromCollision(
  data: CollisionFile | null,
  modelMatrix: THREE.Matrix4,
): WorldShape[] {
  if (!data) return [];

  const shapes = data.boxes;
  if (Array.isArray(shapes) && shapes.length > 0) {
    const out: WorldShape[] = [];
    for (const s of shapes as BoundingShape[]) {
      if (s.enabled === false) continue;
      if (isCapsule(s)) out.push(worldCapsuleFromLocal(s, modelMatrix));
      else if (isCylinder(s)) out.push(worldObbFromCylinder(s, modelMatrix));
      else if (isBox(s)) out.push(worldObbFromLocal(s, modelMatrix));
      else if (isTriangle(s)) out.push(worldRampFromLocal(s, modelMatrix));
    }
    return out;
  }

  if (data.bounds) {
    const min = data.bounds.min;
    const max = data.bounds.max;
    const legacy: BoundingBoxData = {
      type: "box",
      id: "auto",
      center: [
        (min.x + max.x) / 2,
        (min.y + max.y) / 2,
        (min.z + max.z) / 2,
      ],
      halfExtents: [
        Math.max(0, (max.x - min.x) / 2),
        Math.max(0, (max.y - min.y) / 2),
        Math.max(0, (max.z - min.z) / 2),
      ],
      quaternion: [0, 0, 0, 1],
    };
    return [worldObbFromLocal(legacy, modelMatrix)];
  }

  return [];
}

// Compatibility alias for callers still importing the old name.
export const worldObbsFromCollision = worldShapesFromCollision;
