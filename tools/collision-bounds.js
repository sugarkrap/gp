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

// ── Minimal matrix math (column-major 4×4, same as glTF/Three.js) ─────────

function mat4Identity() {
  // prettier-ignore
  return [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ];
}

function mat4Multiply(a, b) {
  const out = new Array(16);
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      let v = 0;
      for (let k = 0; k < 4; k++) v += a[row + k * 4] * b[k + col * 4];
      out[row + col * 4] = v;
    }
  }
  return out;
}

/** Build a 4×4 matrix from a glTF node (TRS or matrix). */
function nodeMatrix(node) {
  if (node.matrix) return [...node.matrix];

  const t = node.translation ?? [0, 0, 0];
  const r = node.rotation ?? [0, 0, 0, 1]; // quaternion xyzw
  const s = node.scale ?? [1, 1, 1];

  // Quaternion → rotation matrix
  const [qx, qy, qz, qw] = r;
  const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz;
  const xx = qx * x2, xy = qx * y2, xz = qx * z2;
  const yy = qy * y2, yz = qy * z2, zz = qz * z2;
  const wx = qw * x2, wy = qw * y2, wz = qw * z2;

  // column-major
  return [
    (1 - (yy + zz)) * s[0], (xy + wz)        * s[0], (xz - wy)        * s[0], 0,
    (xy - wz)        * s[1], (1 - (xx + zz)) * s[1], (yz + wx)        * s[1], 0,
    (xz + wy)        * s[2], (yz - wx)        * s[2], (1 - (xx + yy)) * s[2], 0,
    t[0],                    t[1],                    t[2],                    1,
  ];
}

/** Transform a point [x,y,z] by a column-major 4×4 matrix. */
function transformPoint(m, x, y, z) {
  const w = m[3] * x + m[7] * y + m[11] * z + m[15] || 1;
  return [
    (m[0] * x + m[4] * y + m[8]  * z + m[12]) / w,
    (m[1] * x + m[5] * y + m[9]  * z + m[13]) / w,
    (m[2] * x + m[6] * y + m[10] * z + m[14]) / w,
  ];
}

/**
 * Analyze a glTF file and extract mesh bounds.
 * Returns bounding box info for collision detection.
 */
export async function analyzeCollisionBounds(gltfPath) {
  try {
    if (!fs.existsSync(gltfPath)) return null;

    const gltfData = JSON.parse(fs.readFileSync(gltfPath, "utf8"));
    if (!gltfData.meshes || gltfData.meshes.length === 0) return null;

    let minX = Infinity,  minY = Infinity,  minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

    /**
     * Expand the running AABB by transforming all 8 corners of a mesh's
     * local AABB into the accumulated parent transform.
     */
    function expandByMesh(meshIdx, worldMatrix) {
      const mesh = gltfData.meshes[meshIdx];
      if (!mesh?.primitives) return;

      for (const primitive of mesh.primitives) {
        const posIdx = primitive.attributes?.POSITION;
        if (posIdx == null) continue;
        const accessor = gltfData.accessors[posIdx];
        if (!accessor?.min || !accessor?.max) continue;

        const lMin = accessor.min;
        const lMax = accessor.max;

        // Transform all 8 AABB corners through worldMatrix.
        for (let xi = 0; xi < 2; xi++) {
          for (let yi = 0; yi < 2; yi++) {
            for (let zi = 0; zi < 2; zi++) {
              const [wx, wy, wz] = transformPoint(
                worldMatrix,
                xi ? lMax[0] : lMin[0],
                yi ? lMax[1] : lMin[1],
                zi ? lMax[2] : lMin[2],
              );
              if (wx < minX) minX = wx;
              if (wy < minY) minY = wy;
              if (wz < minZ) minZ = wz;
              if (wx > maxX) maxX = wx;
              if (wy > maxY) maxY = wy;
              if (wz > maxZ) maxZ = wz;
            }
          }
        }
      }
    }

    /** Recurse through the node tree, accumulating transforms. */
    function visitNode(nodeIdx, parentMatrix) {
      const node = gltfData.nodes?.[nodeIdx];
      if (!node) return;

      const localMatrix = nodeMatrix(node);
      const worldMatrix = mat4Multiply(parentMatrix, localMatrix);

      if (node.mesh != null) expandByMesh(node.mesh, worldMatrix);
      for (const child of node.children ?? []) visitNode(child, worldMatrix);
    }

    // Walk every scene (usually just one).
    const scenes = gltfData.scenes ?? (gltfData.scene != null ? [gltfData.scenes?.[gltfData.scene]] : []);
    const identity = mat4Identity();

    if (gltfData.scenes) {
      for (const scene of gltfData.scenes) {
        for (const rootIdx of scene.nodes ?? []) visitNode(rootIdx, identity);
      }
    }

    // Fallback: if there were no scene nodes, read all meshes without transforms.
    if (!isFinite(minX) && gltfData.meshes) {
      for (let i = 0; i < gltfData.meshes.length; i++) expandByMesh(i, identity);
    }

    if (!isFinite(minX) || !isFinite(minY) || !isFinite(minZ) ||
        !isFinite(maxX) || !isFinite(maxY) || !isFinite(maxZ)) {
      return null;
    }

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
    const radius = Math.sqrt(size.x ** 2 + size.y ** 2 + size.z ** 2) / 2;

    return {
      bounds: {
        min: { x: minX, y: minY, z: minZ },
        max: { x: maxX, y: maxY, z: maxZ },
      },
      center,
      size,
      boundingBox: {
        center,
        halfExtents: { x: size.x / 2, y: size.y / 2, z: size.z / 2 },
      },
      boundingSphere: { center, radius },
      capsule: {
        center,
        radius: Math.min(size.x, size.z) / 2,
        height: size.y,
      },
    };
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
