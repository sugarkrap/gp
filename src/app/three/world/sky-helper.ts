import * as THREE from "three";
import { MeshBasicNodeMaterial } from "three/webgpu";
import { vec3, float, max, mix, normalize, positionLocal } from "three/tsl";

/**
 * Adds a WebGPU-compatible procedural sky gradient to the scene.
 * Uses MeshBasicNodeMaterial (TSL) — no ShaderMaterial, no compat warnings.
 * Returns the sun Vector3 so callers can align lights and water.
 */
export function createSky(scene: THREE.Scene): THREE.Vector3 {
  const skyMat = new MeshBasicNodeMaterial();
  skyMat.side = THREE.BackSide;
  skyMat.depthWrite = false;

  // t = 0 at horizon, 1 at zenith — night sky
  const t = max(float(0.0), normalize(positionLocal).y);
  skyMat.colorNode = mix(
    vec3(0.01, 0.02, 0.08), // horizon: very dark navy
    vec3(0.0, 0.0, 0.02), // zenith: near-black
    t,
  );

  const skyMesh = new THREE.Mesh(
    new THREE.SphereGeometry(8000, 16, 8),
    skyMat as unknown as THREE.Material,
  );
  skyMesh.frustumCulled = false;
  scene.add(skyMesh);

  // Moon direction: high elevation (~80°), pale moonlight
  const sun = new THREE.Vector3();
  const phi = THREE.MathUtils.degToRad(90 - 80);
  const theta = THREE.MathUtils.degToRad(180);
  sun.setFromSphericalCoords(1, phi, theta);

  return sun;
}
