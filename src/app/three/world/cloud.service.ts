import { Injectable, signal } from "@angular/core";
import * as THREE from "three";
import { uniform, texture, uv, vec2, float, Fn } from "three/tsl";

@Injectable({ providedIn: "root" })
export class CloudService {
  readonly enabled = signal(false);
  readonly coverage = signal(0.4);
  readonly density = signal(0.4);
  readonly speed = signal(0.0001);

  /** TSL uniforms for the sky material. */
  readonly uEnabled = uniform(float(0));
  readonly uCoverage = uniform(float(0.4));
  readonly uDensity = uniform(float(0.4));
  readonly uSpeed = uniform(float(0.0001));

  /** Blue-noise texture for cloud detail. */
  noiseTexture: THREE.Texture | null = null;

  constructor() {
    const loader = new THREE.TextureLoader();
    const tex = loader.load("/textures/bluenoise.png", (t: THREE.Texture) => {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.colorSpace = THREE.NoColorSpace;
      t.needsUpdate = true;
    });
    this.noiseTexture = tex;
  }
}
