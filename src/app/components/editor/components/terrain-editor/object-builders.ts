import * as THREE from "three";

// Pure builders/updaters for a placed object's auxiliary visuals (rim light).
// Extracted from TerrainObjectsService — they take only their arguments,
// hold no service state, and return/mutate THREE objects.

/** Directional rim light at the model's middle-bottom, aimed up into it. */
export function buildRimLight(
  color: string,
  intensity: number,
): THREE.DirectionalLight {
  const light = new THREE.DirectionalLight(new THREE.Color(color), intensity);
  light.position.set(0, 0, 0);
  light.target.position.set(0, 1, 0);
  light.add(light.target);
  light.layers.set(1); // only affects objects on the rim-light layer
  return light;
}
