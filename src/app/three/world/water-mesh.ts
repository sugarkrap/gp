import * as THREE from "three";
import { WaterMesh as ThreeWaterMesh } from "three/examples/jsm/objects/WaterMesh.js";

export class WaterMesh {
  readonly mesh: ThreeWaterMesh;

  /**
   * @param size  World-space diameter of the water plane (default 600)
   * @param level Y position of the water surface (default −1.5)
   */
  constructor(size = 600, level = -0.3, sunDir?: THREE.Vector3) {
    const geo = new THREE.PlaneGeometry(size, size);

    const waterNormals = new THREE.TextureLoader().load(
      "/textures/waternormals.jpg",
      (t) => {
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
      },
    );

    this.mesh = new ThreeWaterMesh(geo, {
      waterNormals,
      sunDirection: sunDir ?? new THREE.Vector3(5, 10, 5).normalize(),
      sunColor: 0xffffff, // bright white highlights
      waterColor: 0x0066cc, // vivid cartoon blue
      distortionScale: 4.5, // exaggerated ripple distortion
      size: 5.0, // tighter normal-map detail
    });

    this.mesh.rotation.x = -Math.PI / 2;
    this.mesh.position.y = level;
    this.mesh.name = "water";
  }

  /** WaterMesh animates via Three.js TSL's built-in time node — no manual update needed. */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  update(_timeSec: number): void {
    /* no-op */
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
