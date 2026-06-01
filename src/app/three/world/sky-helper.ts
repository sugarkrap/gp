import * as THREE from "three";
import { MeshBasicNodeMaterial } from "three/webgpu";
import {
  vec2,
  vec3,
  float,
  max,
  mix,
  normalize,
  positionLocal,
  positionWorld,
  cameraPosition,
  time,
  texture,
  Fn,
  Loop,
  If,
  fract,
  sin,
  floor,
  smoothstep,
  dot,
  sub,
  add,
  mul,
} from "three/tsl";
import { CloudService } from "./cloud.service";

/**
 * Adds a WebGPU-compatible procedural sky gradient to the scene.
 * Uses MeshBasicNodeMaterial (TSL) — no ShaderMaterial, no compat warnings.
 * Returns the sun Vector3 so callers can align lights and water.
 */
export function createSky(scene: THREE.Scene, cloudSvc: CloudService): THREE.Vector3 {
  const skyMat = new MeshBasicNodeMaterial();
  skyMat.side = THREE.BackSide;
  skyMat.depthWrite = false;
  skyMat.fog = false;

  // ── Cloud noise helpers (adapted from Three.js SkyMesh) ──────────────────
  const hash = Fn(([p]: [any]) => {
    return fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453123));
  });

  const valueNoise = Fn(([p_immutable]: [any]) => {
    const p = vec2(p_immutable).toVar();
    const i = floor(p);
    const f = fract(p);
    const ff = f.mul(f).mul(sub(float(3.0), f.mul(2.0)));

    const a = hash(i);
    const b = hash(add(i, vec2(1.0, 0.0)));
    const c = hash(add(i, vec2(0.0, 1.0)));
    const d = hash(add(i, vec2(1.0, 1.0)));

    return mix(mix(a, b, ff.x), mix(c, d, ff.x), ff.y);
  });

  const fbm = Fn(([p_immutable]: [any]) => {
    const p = vec2(p_immutable).toVar();
    const value = float(0.0).toVar();
    const amplitude = float(0.5).toVar();

    Loop(5, () => {
      value.addAssign(amplitude.mul(valueNoise(p)));
      p.mulAssign(2.0);
      amplitude.mulAssign(0.5);
    });

    return value;
  });

  // ── Sky color node (must be wrapped in Fn so If/Loop have a stack) ───────
  const colorNode = Fn(() => {
    const t = max(float(0.0), normalize(positionLocal).y);

    // Base sky gradient (dark night)
    const baseColor = mix(
      vec3(0.01, 0.02, 0.08), // horizon: very dark navy
      vec3(0.0, 0.0, 0.02),   // zenith: near-black
      t,
    );

    const texColor = baseColor.toVar();
    const direction = normalize(sub(positionWorld, cameraPosition));

    If(cloudSvc.uEnabled.greaterThan(0.5).and(direction.y.greaterThan(0.0)), () => {
      // Project view direction to a virtual cloud plane
      const elevation = float(0.5);
      const cloudUV = mul(
        direction.xz,
        float(1.0).div(mul(direction.y.add(0.05), elevation)),
      ).toVar();

      cloudUV.mulAssign(float(0.0002));
      cloudUV.addAssign(mul(time, cloudSvc.uSpeed));

      // Procedural FBM
      const cloudNoise = fbm(mul(cloudUV, 1000.0))
        .add(fbm(mul(cloudUV, 2000.0).add(3.7)).mul(0.5))
        .toVar();
      cloudNoise.assign(mul(cloudNoise, 0.5).add(0.5));

      // Blue-noise detail layer
      if (cloudSvc.noiseTexture) {
        const bn = texture(cloudSvc.noiseTexture, mul(cloudUV, 1500.0)).r;
        cloudNoise.assign(mix(cloudNoise, bn, float(0.15)));
      }

      // Coverage mask
      const coverage = cloudSvc.uCoverage;
      const mask = smoothstep(
        sub(float(1.0), coverage),
        add(sub(float(1.0), coverage), float(0.3)),
        cloudNoise,
      ).toVar();

      // Fade near horizon
      const horizonFade = smoothstep(
        float(0.0),
        add(float(0.1), mul(float(0.2), elevation)),
        direction.y,
      );
      mask.mulAssign(horizonFade);

      // Cloud color tinted by sky
      const cloudColor = mix(vec3(0.3), vec3(0.9), t).toVar();
      cloudColor.mulAssign(float(0.6));

      texColor.assign(mix(texColor, cloudColor, mask.mul(cloudSvc.uDensity)));
    });

    return texColor;
  })();

  skyMat.colorNode = colorNode;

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
