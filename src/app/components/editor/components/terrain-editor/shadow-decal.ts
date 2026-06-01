import * as THREE from "three";
import { DecalGeometry } from "three/examples/jsm/geometries/DecalGeometry.js";
import type { PlacedObject } from "./terrain.types";

// ── Internal types ────────────────────────────────────────────────────────────

interface ShadowContent {
  tex: THREE.CanvasTexture;
  rawCanvas: HTMLCanvasElement;
  cx: number;
  cz: number;
  halfW: number;
  halfD: number;
}

// ── Texture builder ───────────────────────────────────────────────────────────

/**
 * Build a teardrop/oval shadow canvas.
 * The shadow is a soft oval centered near the object's foot, optionally
 * offset and elongated in the shadow cast direction.
 */
function buildTeardropCanvas(
  p: PlacedObject,
  worldPos: THREE.Vector3,
  groundY: number,
  lightDir?: THREE.Vector3,
): ShadowContent {
  const baseSize = p.modelSize ? Math.max(p.modelSize.x, p.modelSize.z) : 1;
  const distMult = p.shadowDistance ?? 1;
  const blur = p.shadowBlur ?? 0;

  // How far the shadow extends from the object in the cast direction
  const stretch = (p.modelSize?.y ?? 2) * distMult * 0.55;

  // Cast direction in XZ (shadow goes opposite to light source)
  let castX = 0;
  let castZ = 0;
  if (lightDir && Math.abs(lightDir.y) > 0.01) {
    // Project lightDir onto ground — shadow is cast OPPOSITE to light's XZ component
    castX = -lightDir.x / Math.abs(lightDir.y);
    castZ = -lightDir.z / Math.abs(lightDir.y);
    // Clamp stretch to reasonable length
    const len = Math.sqrt(castX * castX + castZ * castZ);
    if (len > 2) {
      castX /= len / 2;
      castZ /= len / 2;
    }
  }

  // World-space bounds of the shadow oval + tail
  const footHalf = baseSize * 0.55;
  const tailX = castX * stretch;
  const tailZ = castZ * stretch;

  // Bounding box of the teardrop
  const minX = Math.min(-footHalf, tailX - footHalf * 0.3) - 0.1;
  const maxX = Math.max(footHalf, tailX + footHalf * 0.3) + 0.1;
  const minZ = Math.min(-footHalf, tailZ - footHalf * 0.3) - 0.1;
  const maxZ = Math.max(footHalf, tailZ + footHalf * 0.3) + 0.1;

  const cx = worldPos.x + (minX + maxX) / 2;
  const cz = worldPos.z + (minZ + maxZ) / 2;
  const halfW = (maxX - minX) / 2;
  const halfD = (maxZ - minZ) / 2;

  // Canvas: map world coords relative to bounding box → [0,res]
  const res = 256;
  const toU = (dx: number) => ((dx - minX) / (maxX - minX)) * res;
  const toV = (dz: number) => ((dz - minZ) / (maxZ - minZ)) * res;

  // Transparent canvas — only the shadow shapes have alpha > 0
  const raw = document.createElement("canvas");
  raw.width = res;
  raw.height = res;
  const ctx = raw.getContext("2d")!;
  // intentionally no background fill — stays transparent

  // ── Foot oval ──────────────────────────────────────────────────────────────
  const footU = toU(0);
  const footV = toV(0);
  const footRU = (footHalf / (maxX - minX)) * res;
  const footRV = (footHalf / (maxZ - minZ)) * res;

  const footGrad = ctx.createRadialGradient(
    footU,
    footV,
    0,
    footU,
    footV,
    Math.max(footRU, footRV),
  );
  footGrad.addColorStop(0, "rgba(0,0,0,1)");
  footGrad.addColorStop(0.6, "rgba(0,0,0,0.75)");
  footGrad.addColorStop(1, "rgba(0,0,0,0)");

  ctx.save();
  ctx.translate(footU, footV);
  ctx.scale(footRU / footRV, 1);
  ctx.translate(-footU, -footV);
  ctx.fillStyle = footGrad;
  ctx.beginPath();
  ctx.arc(footU, footV, footRV, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // ── Tail (only if there is a meaningful cast direction) ───────────────────
  const tailLen = Math.sqrt(tailX * tailX + tailZ * tailZ);
  if (tailLen > 0.1) {
    const tailU = toU(tailX);
    const tailV = toV(tailZ);
    const tailGrad = ctx.createRadialGradient(
      footU,
      footV,
      0,
      footU,
      footV,
      Math.sqrt((tailU - footU) ** 2 + (tailV - footV) ** 2),
    );
    tailGrad.addColorStop(0, "rgba(0,0,0,0.7)");
    tailGrad.addColorStop(0.55, "rgba(0,0,0,0.35)");
    tailGrad.addColorStop(1, "rgba(0,0,0,0)");

    // Perpendicular offset for the triangle base
    const perpLen = Math.sqrt((tailV - footV) ** 2 + (tailU - footU) ** 2);
    const perpX = (-(tailV - footV) / perpLen) * footRU * 0.9;
    const perpY = ((tailU - footU) / perpLen) * footRU * 0.9;

    ctx.fillStyle = tailGrad;
    ctx.beginPath();
    ctx.moveTo(footU + perpX, footV + perpY);
    ctx.lineTo(tailU, tailV);
    ctx.lineTo(footU - perpX, footV - perpY);
    ctx.closePath();
    ctx.fill();
  }

  // ── Blur ──────────────────────────────────────────────────────────────────
  const blurPx = Math.max(Math.round(blur * 24), 2);
  const final = document.createElement("canvas");
  final.width = res;
  final.height = res;
  const fc = final.getContext("2d")!;
  fc.filter = `blur(${blurPx}px)`;
  fc.drawImage(raw, 0, 0);

  // Build a debug thumbnail: white bg + the raw (non-blurred) shapes
  const debugCanvas = document.createElement("canvas");
  debugCanvas.width = res;
  debugCanvas.height = res;
  const dc = debugCanvas.getContext("2d")!;
  dc.fillStyle = "#ffffff";
  dc.fillRect(0, 0, res, res);
  dc.drawImage(raw, 0, 0);

  return {
    tex: new THREE.CanvasTexture(final),
    rawCanvas: debugCanvas,
    cx,
    cz,
    halfW,
    halfD,
  };
}

// ── Public API ────────────────────────────────────────────────────────────────

export interface ShadowDecalResult {
  meshes: THREE.Mesh[];
  debugSrc: string;
  cx: number;
  cz: number;
  halfW: number;
  halfD: number;
}

/**
 * Build decal meshes projecting a teardrop shadow onto the given terrain meshes.
 * Pass `lightDir` (normalised FROM light TO scene, y < 0) for a directional teardrop;
 * omit for a plain oval blob.
 *
 * `terrainMeshes` should be either the fused low-res terrain mesh (for fast
 * real-time rebuilds) or the full-res tile meshes (for baked quality).
 */
export function buildShadowDecals(
  p: PlacedObject,
  terrainMeshes: THREE.Mesh[],
  getTerrainHeight: (x: number, z: number) => number,
  lightDir?: THREE.Vector3,
): ShadowDecalResult {
  const worldPos = new THREE.Vector3();
  p.root.getWorldPosition(worldPos);
  const groundY = getTerrainHeight(worldPos.x, worldPos.z);

  const content = buildTeardropCanvas(p, worldPos, groundY, lightDir);
  const { tex, rawCanvas, cx, cz, halfW, halfD } = content;
  const meshes: THREE.Mesh[] = [];

  for (const terrainMesh of terrainMeshes) {
    // Cheap AABB pre-check
    const tileBB = new THREE.Box3().setFromObject(terrainMesh);
    if (
      tileBB.max.x < cx - halfW ||
      tileBB.min.x > cx + halfW ||
      tileBB.max.z < cz - halfD ||
      tileBB.min.z > cz + halfD
    ) {
      continue;
    }

    terrainMesh.updateWorldMatrix(true, false);

    const position = new THREE.Vector3(cx, groundY + 0.05, cz);
    const orientation = new THREE.Euler(-Math.PI / 2, 0, 0);
    const decalHeight = (p.modelSize?.y ?? 2) + 2;
    const size = new THREE.Vector3(halfW * 2, halfD * 2, decalHeight);

    let geometry: THREE.BufferGeometry;
    try {
      geometry = new DecalGeometry(terrainMesh, position, orientation, size);
    } catch {
      continue;
    }

    const posAttr = geometry.attributes["position"];
    if (!posAttr || posAttr.count === 0) {
      geometry.dispose();
      continue;
    }

    const mat = new THREE.MeshBasicMaterial({
      map: tex,
      color: new THREE.Color(p.shadowColor),
      transparent: true,
      opacity: p.shadowOpacity,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });

    const mesh = new THREE.Mesh(geometry, mat);
    mesh.name = "shadow-decal";
    mesh.renderOrder = 1;
    meshes.push(mesh);
  }

  if (meshes.length === 0) tex.dispose();

  return {
    meshes,
    debugSrc: rawCanvas.toDataURL(),
    cx,
    cz,
    halfW,
    halfD,
  };
}

/**
 * Remove and dispose all shadow decal meshes for a placed object.
 */
export function disposeShadowDecals(p: PlacedObject, scene: THREE.Scene): void {
  if (p.shadowDecals?.length) {
    for (const m of p.shadowDecals) {
      scene.remove(m);
      m.geometry.dispose();
      const mat = m.material as THREE.MeshBasicMaterial;
      mat.map?.dispose();
      mat.dispose();
    }
    p.shadowDecals = [];
  }

  // Also dispose the proxy plane if it exists
  if (p.shadowProxy) {
    scene.remove(p.shadowProxy);
    p.shadowProxy.geometry.dispose();
    (p.shadowProxy.material as THREE.MeshBasicMaterial).dispose();
    p.shadowProxy = undefined;
  }
}

/**
 * Update only the material properties (color / opacity) of existing shadow
 * decals without rebuilding the geometry.  Returns false if decals don't exist.
 */
export function updateShadowDecalMaterial(
  p: PlacedObject,
  color?: string,
  opacity?: number,
): boolean {
  if (!p.shadowDecals?.length) return false;
  for (const m of p.shadowDecals) {
    const mat = m.material as THREE.MeshBasicMaterial;
    if (color !== undefined) mat.color.set(color);
    if (opacity !== undefined) mat.opacity = opacity;
  }
  return true;
}
