import { Vector3, Box3, Sphere } from "three";

/**
 * Collision metadata loader for converted models
 *
 * Loads .collision.json files generated during model conversion.
 * Provides multiple collision shape types: AABB, sphere, capsule.
 */
export class CollisionBoundsLoader {
  /**
   * Load collision bounds for a model
   * @param {string} modelPath - Path to the model (e.g., "models/building_01.gltf")
   * @returns {Promise<CollisionBounds|null>}
   */
  static async loadBounds(modelPath) {
    const collisionPath = modelPath.replace(/\.[^.]+$/, ".collision.json");

    try {
      const response = await fetch(collisionPath);
      if (!response.ok) {
        console.warn(`Collision bounds not found: ${collisionPath}`);
        return null;
      }

      const bounds = await response.json();
      return new CollisionBounds(bounds);
    } catch (err) {
      console.warn(`Could not load collision bounds: ${(err as Error).message}`);
      return null;
    }
  }

  /**
   * Create a Three.js Box3 from collision metadata
   */
  static createBox3(bounds) {
    if (!bounds || !bounds.bounds) return null;
    const box = new Box3();
    const { min, max } = bounds.bounds;
    box.set(new Vector3(min.x, min.y, min.z), new Vector3(max.x, max.y, max.z));
    return box;
  }

  /**
   * Create a Three.js Sphere from collision metadata
   */
  static createSphere(bounds) {
    if (!bounds || !bounds.boundingSphere) return null;
    const { center, radius } = bounds.boundingSphere;
    return new Sphere(new Vector3(center.x, center.y, center.z), radius);
  }
}

/**
 * Represents collision bounds for a model
 */
export class CollisionBounds {
  raw: unknown;
  aabb?: { min: Vector3; max: Vector3 };
  center?: Vector3;
  size?: Vector3;
  sphere?: Sphere;
  halfExtents?: Vector3;
  capsule?: { center: Vector3; radius: number; height: number };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(data: any) {
    this.raw = data;

    // AABB (Axis-aligned bounding box)
    if (data.bounds) {
      this.aabb = {
        min: new Vector3(
          data.bounds.min.x,
          data.bounds.min.y,
          data.bounds.min.z,
        ),
        max: new Vector3(
          data.bounds.max.x,
          data.bounds.max.y,
          data.bounds.max.z,
        ),
      };
    }

    // Center point
    if (data.center) {
      this.center = new Vector3(data.center.x, data.center.y, data.center.z);
    }

    // Size (width, height, depth)
    if (data.size) {
      this.size = new Vector3(data.size.x, data.size.y, data.size.z);
    }

    // Bounding sphere
    if (data.boundingSphere) {
      this.sphere = new Sphere(
        new Vector3(
          data.boundingSphere.center.x,
          data.boundingSphere.center.y,
          data.boundingSphere.center.z,
        ),
        data.boundingSphere.radius,
      );
    }

    // Half-extents for OBB (Oriented bounding box)
    if (data.boundingBox) {
      this.halfExtents = new Vector3(
        data.boundingBox.halfExtents.x,
        data.boundingBox.halfExtents.y,
        data.boundingBox.halfExtents.z,
      );
    }

    // Capsule (cylinder + hemispheres)
    if (data.capsule) {
      this.capsule = {
        center: new Vector3(
          data.capsule.center.x,
          data.capsule.center.y,
          data.capsule.center.z,
        ),
        radius: data.capsule.radius,
        height: data.capsule.height,
      };
    }
  }

  /**
   * Check if a point is inside the AABB
   */
  containsPoint(point) {
    if (!this.aabb) return false;
    return (
      point.x >= this.aabb.min.x &&
      point.x <= this.aabb.max.x &&
      point.y >= this.aabb.min.y &&
      point.y <= this.aabb.max.y &&
      point.z >= this.aabb.min.z &&
      point.z <= this.aabb.max.z
    );
  }

  /**
   * Get distance from a point to the bounds center
   */
  distanceToPoint(point) {
    if (!this.center) return Infinity;
    return this.center.distanceTo(point);
  }

  /**
   * Get the radius of the bounding sphere
   */
  getRadius() {
    return this.sphere?.radius ?? 0;
  }

  /**
   * Create a Three.js Box3 helper
   */
  getBox3() {
    if (!this.aabb) return null;
    const box = new Box3();
    box.set(this.aabb.min, this.aabb.max);
    return box;
  }

  /**
   * Create a Three.js Sphere helper
   */
  getSphere() {
    return this.sphere ?? null;
  }

  /**
   * Check collision with another CollisionBounds (AABB vs AABB)
   */
  intersectsAABB(other) {
    if (!this.aabb || !other.aabb) return false;

    return !(
      this.aabb.max.x < other.aabb.min.x ||
      this.aabb.min.x > other.aabb.max.x ||
      this.aabb.max.y < other.aabb.min.y ||
      this.aabb.min.y > other.aabb.max.y ||
      this.aabb.max.z < other.aabb.min.z ||
      this.aabb.min.z > other.aabb.max.z
    );
  }

  /**
   * Check collision with sphere
   */
  intersectsSphere(sphere) {
    if (!this.aabb) return false;

    // Closest point in AABB to sphere center
    const closestPoint = new Vector3(
      Math.max(this.aabb.min.x, Math.min(sphere.center.x, this.aabb.max.x)),
      Math.max(this.aabb.min.y, Math.min(sphere.center.y, this.aabb.max.y)),
      Math.max(this.aabb.min.z, Math.min(sphere.center.z, this.aabb.max.z)),
    );

    const distance = sphere.center.distanceTo(closestPoint);
    return distance <= sphere.radius;
  }
}
