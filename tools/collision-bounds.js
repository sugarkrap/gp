#!/usr/bin/env node
/**
 * collision-bounds.js
 *
 * Analyzes glTF models and generates collision bounds metadata.
 * Supports bounding boxes (AABB) and capsules for physics engines.
 *
 * Usage (internal):
 *   const bounds = await analyzeCollisionBounds(gltfPath);
 */

import fs from "fs";

/**
 * Analyze a glTF file and extract mesh bounds
 * Returns bounding box info for collision detection
 */
export async function analyzeCollisionBounds(gltfPath) {
  try {
    // Read glTF file
    if (!fs.existsSync(gltfPath)) {
      return null;
    }

    const gltfData = JSON.parse(fs.readFileSync(gltfPath, "utf8"));

    if (!gltfData.meshes || gltfData.meshes.length === 0) {
      return null;
    }

    // Extract bounds from all mesh primitives
    let minX = Infinity,
      minY = Infinity,
      minZ = Infinity;
    let maxX = -Infinity,
      maxY = -Infinity,
      maxZ = -Infinity;

    for (const mesh of gltfData.meshes) {
      if (!mesh.primitives) continue;

      for (const primitive of mesh.primitives) {
        // Get position accessor
        if (primitive.attributes && primitive.attributes.POSITION !== undefined) {
          const posAccessorIdx = primitive.attributes.POSITION;
          const accessor = gltfData.accessors[posAccessorIdx];

          if (!accessor) continue;

          // Check accessor bounds
          if (accessor.min && accessor.max) {
            minX = Math.min(minX, accessor.min[0] ?? minX);
            minY = Math.min(minY, accessor.min[1] ?? minY);
            minZ = Math.min(minZ, accessor.min[2] ?? minZ);

            maxX = Math.max(maxX, accessor.max[0] ?? maxX);
            maxY = Math.max(maxY, accessor.max[1] ?? maxY);
            maxZ = Math.max(maxZ, accessor.max[2] ?? maxZ);
          }
        }
      }
    }

    // If we found valid bounds, compute collision metadata
    if (
      isFinite(minX) &&
      isFinite(minY) &&
      isFinite(minZ) &&
      isFinite(maxX) &&
      isFinite(maxY) &&
      isFinite(maxZ)
    ) {
      const center = {
        x: (minX + maxX) / 2,
        y: (minY + maxY) / 2,
        z: (minZ + maxZ) / 2,
      };

      const size = {
        x: maxX - minX,
        y: maxY - minY,
        z: maxZ - minZ,
      };

      const radius = Math.sqrt(size.x * size.x + size.y * size.y + size.z * size.z) / 2;

      return {
        bounds: {
          min: { x: minX, y: minY, z: minZ },
          max: { x: maxX, y: maxY, z: maxZ },
        },
        center,
        size,
        boundingBox: {
          center,
          halfExtents: {
            x: size.x / 2,
            y: size.y / 2,
            z: size.z / 2,
          },
        },
        boundingSphere: {
          center,
          radius,
        },
        capsule: {
          center,
          radius: Math.min(size.x, size.z) / 2, // Use smaller horizontal dimension
          height: size.y,
        },
      };
    }

    return null;
  } catch (err) {
    console.warn(`  ⚠ Could not analyze collision bounds: ${err.message}`);
    return null;
  }
}

/**
 * Save collision bounds metadata to a .collision.json file.
 * Merges with any existing file so hand-authored fields like `mounts` survive.
 */
export function saveCollisionMetadata(modelPath, bounds) {
  if (!bounds) return;

  const collisionPath = modelPath.replace(/\.[^.]+$/, ".collision.json");

  try {
    let existing = {};
    if (fs.existsSync(collisionPath)) {
      try { existing = JSON.parse(fs.readFileSync(collisionPath, "utf8")); } catch {}
    }
    // Computed geometry fields overwrite stale values; everything else is preserved.
    const merged = { ...existing, ...bounds };
    fs.writeFileSync(collisionPath, JSON.stringify(merged, null, 2));
    return collisionPath;
  } catch (err) {
    console.warn(`  ⚠ Could not save collision metadata: ${err.message}`);
    return null;
  }
}
