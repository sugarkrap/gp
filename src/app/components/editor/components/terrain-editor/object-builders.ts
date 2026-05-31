import * as THREE from "three";
import type { PlacedObject } from "./terrain.types";

// Pure builders/updaters for a placed object's auxiliary visuals (rim light,
// blob shadow). Extracted from TerrainObjectsService — they take only their
// arguments, hold no service state, and return/mutate THREE objects.

/** Directional rim light at the model's middle-bottom, aimed up into it. */
export function buildRimLight(color: string, intensity: number): THREE.DirectionalLight {
  const light = new THREE.DirectionalLight(new THREE.Color(color), intensity);
  light.position.set(0, 0, 0);
  light.target.position.set(0, 1, 0);
  light.add(light.target);
  light.layers.set(1); // only affects objects on the rim-light layer
  return light;
}

/** Canvas-textured ground blob shadow sized/colored from the object's settings. */
export function buildShadowMesh(p: PlacedObject): THREE.Mesh {
  const blur = p.shadowBlur ?? 0;
  const canvasSize = 128;
  const blurPx = Math.round(blur * 48);
  const paddedSize = canvasSize + blurPx * 2;

  const canvas = document.createElement("canvas");
  canvas.width = paddedSize;
  canvas.height = paddedSize;
  const ctx = canvas.getContext("2d")!;

  if (blurPx > 0) {
    ctx.filter = `blur(${blurPx}px)`;
  }

  const center = paddedSize / 2;
  const radius = canvasSize / 2;
  if (blur === 0) {
    // Sharp rectangle shadow when no blur
    ctx.fillStyle = `rgba(0,0,0,${1 - blur * 0.6})`;
    ctx.fillRect(0, 0, paddedSize, paddedSize);
  } else {
    const grad = ctx.createRadialGradient(center, center, 0, center, center, radius);
    const maxOpacity = 1 - blur * 0.6;
    grad.addColorStop(0, `rgba(0,0,0,${maxOpacity})`);
    grad.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, paddedSize, paddedSize);
  }

  const tex = new THREE.CanvasTexture(canvas);
  const mat = new THREE.MeshBasicMaterial({
    map: tex,
    color: new THREE.Color(p.shadowColor),
    transparent: true,
    opacity: p.shadowOpacity,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.name = "shadow";
  return mesh;
}

/** Position/scale a world-space blob shadow under its source object.
 *  `getTerrainHeight` is optional; when provided the shadow is lifted to sit
 *  on the terrain surface rather than clipping beneath it.
 */
export function updateShadowTransform(
  p: PlacedObject,
  getTerrainHeight?: (x: number, z: number) => number,
): void {
  if (!p.shadowMesh) return;
  const dist = p.shadowDistance;
  const rad = (p.shadowDirection * Math.PI) / 180;
  const worldPos = new THREE.Vector3();
  p.root.getWorldPosition(worldPos);

  const shadowX = worldPos.x - Math.sin(rad) * dist * 0.3;
  const shadowZ = worldPos.z - Math.cos(rad) * dist * 0.3;
  const terrainY = getTerrainHeight ? getTerrainHeight(shadowX, shadowZ) : worldPos.y;
  // Keep shadow slightly above terrain so it never z-fights or clips below.
  p.shadowMesh.position.set(shadowX, Math.max(worldPos.y + 0.02, terrainY + 0.02), shadowZ);

  const baseSize = p.modelSize ? Math.max(p.modelSize.x, p.modelSize.z) : 1;
  const scaleX = p.modelSize ? baseSize * dist * 0.5 : dist * 0.8;
  const scaleY = p.modelSize ? baseSize * dist * 0.75 : dist * 1.2;
  p.shadowMesh.scale.set(scaleX, scaleY, 1);
  p.shadowMesh.rotation.set(-Math.PI / 2, 0, -rad);
}
