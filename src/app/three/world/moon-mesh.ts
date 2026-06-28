import * as THREE from "three";
import { AssetRegistryService } from "../../common/services/asset-registry.service";

/** World distance from the camera at which the moon billboard is parked. */
const MOON_DIST = 7000;

const _moonLightTmp = new THREE.Vector3();

/**
 * Unit vector pointing from the world origin toward the moon, from its sky
 * elevation (0 = horizon, 90 = zenith) and compass azimuth (degrees).
 */
export function moonDirection(
  elevation: number,
  azimuth: number,
  target = new THREE.Vector3(),
): THREE.Vector3 {
  return target.setFromSphericalCoords(
    1,
    THREE.MathUtils.degToRad(90 - elevation),
    THREE.MathUtils.degToRad(azimuth),
  );
}

/**
 * Add / move / remove a directional "moonlight" in a scene to match the moon's
 * sky position. The light is parked along the moon direction and aimed at the
 * origin, so it shines FROM the moon toward the ground (the moon→ground
 * direction is the moon vector rotated by π). Returns the current light (or
 * null when disabled) for the caller to store.
 */
export function syncMoonLight(
  scene: THREE.Scene,
  light: THREE.DirectionalLight | null,
  opts: {
    enabled: boolean;
    elevation: number;
    azimuth: number;
    intensity: number;
    color: string;
    shadow: boolean;
  },
): THREE.DirectionalLight | null {
  if (!opts.enabled) {
    if (light) {
      scene.remove(light);
      scene.remove(light.target);
      light.dispose();
    }
    return null;
  }
  if (!light) {
    light = new THREE.DirectionalLight(0x9bb0ff, 1.0);
    // Shadow frustum mirrors the scene's main directional light.
    light.shadow.mapSize.set(4096, 4096);
    const cam = light.shadow.camera;
    cam.top = 20;
    cam.right = 20;
    cam.bottom = -20;
    cam.left = -20;
    cam.near = 1;
    cam.far = 300;
    scene.add(light);
    scene.add(light.target); // target stays at the origin
  }
  moonDirection(opts.elevation, opts.azimuth, _moonLightTmp).multiplyScalar(100);
  light.position.copy(_moonLightTmp);
  light.target.position.set(0, 0, 0);
  light.intensity = opts.intensity;
  light.color.set(opts.color);
  light.castShadow = opts.shadow;
  return light;
}

/**
 * Moon billboard: a textured disc plus an optional additive glow halo
 * ("bloom"). Lives in both the game scene and the editor scene via a shared
 * instance pattern (like WaterMesh) so the look stays identical.
 */
export class MoonMesh {
  /** Add this to the scene. */
  readonly group = new THREE.Group();

  private readonly disc: THREE.Mesh;
  private readonly halo: THREE.Mesh;
  private readonly haloTexture: THREE.Texture;

  private _texId: string | null = null;
  private _map: THREE.Texture | null = null;
  /** Reused each frame to avoid per-frame allocation. */
  private readonly _dir = new THREE.Vector3();

  constructor(private readonly registry: AssetRegistryService) {
    this.group.frustumCulled = false;
    this.group.visible = false;

    // Glow halo sits behind the disc; additive radial gradient = soft bloom.
    this.haloTexture = makeGlowTexture();
    this.halo = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({
        map: this.haloTexture,
        color: 0xffffff,
        transparent: true,
        depthWrite: false,
        fog: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      }),
    );
    this.halo.position.z = -1; // local: keep it behind the disc
    this.halo.visible = false;

    // CircleGeometry (radius 0.5 → diameter 1) so the moon reads as a round
    // disc, clipping the square source texture to its inscribed circle.
    this.disc = new THREE.Mesh(
      new THREE.CircleGeometry(0.5, 48),
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        depthWrite: false,
        fog: false,
        // Additive so a moon-on-black texture reads as a glowing disc.
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      }),
    );

    this.group.add(this.halo);
    this.group.add(this.disc);
  }

  /** Call every frame with the current moon settings. */
  update(opts: {
    enabled: boolean;
    camera: THREE.Camera;
    textureId: string | null;
    size: number;
    elevation: number;
    azimuth: number;
    bloomEnabled: boolean;
    bloom: number;
  }): void {
    this.group.visible = opts.enabled;
    if (!opts.enabled) return;

    if (opts.textureId !== this._texId) {
      this._texId = opts.textureId;
      this._applyTexture(opts.textureId);
    }

    // Direction the moon hangs in (decoupled from the sun/moonlight vector):
    // elevation 0 = horizon, 90 = zenith.
    moonDirection(opts.elevation, opts.azimuth, this._dir);

    // Park far along the moon direction, relative to the camera, billboarded.
    this.group.position
      .copy(opts.camera.position)
      .addScaledVector(this._dir, MOON_DIST);
    this.group.lookAt(opts.camera.position);
    this.group.rotateY(Math.PI); // show the front (un-mirrored) face

    this.disc.scale.set(opts.size, opts.size, 1);

    this.halo.visible = opts.bloomEnabled && opts.bloom > 0;
    if (this.halo.visible) {
      // Bigger + brighter halo as the slider rises.
      const haloSize = opts.size * (1.8 + opts.bloom * 3);
      this.halo.scale.set(haloSize, haloSize, 1);
      (this.halo.material as THREE.MeshBasicMaterial).opacity = Math.min(
        1,
        opts.bloom,
      );
    }
  }

  dispose(): void {
    this.group.parent?.remove(this.group);
    this.disc.geometry.dispose();
    (this.disc.material as THREE.Material).dispose();
    this.halo.geometry.dispose();
    (this.halo.material as THREE.Material).dispose();
    this.haloTexture.dispose();
    this._map?.dispose();
    this._map = null;
  }

  private _applyTexture(texId: string | null): void {
    const mat = this.disc.material as THREE.MeshBasicMaterial;
    const tex = texId
      ? this.registry.textures().find((t) => t.id === texId)
      : undefined;

    this._map?.dispose();
    this._map = null;
    mat.map = null;

    const src = tex?.url ?? tex?.dataUrl;
    if (src) {
      this._map = new THREE.TextureLoader().load(src, (t) => {
        t.colorSpace = THREE.SRGBColorSpace;
        t.needsUpdate = true;
        mat.needsUpdate = true;
      });
      mat.map = this._map;
      mat.color.set(0xffffff);
    } else {
      mat.color.set(tex?.color ?? "#cfcfcf");
    }
    mat.needsUpdate = true;
  }
}

/** A white radial-gradient texture (opaque center → transparent edge). */
function makeGlowTexture(): THREE.Texture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const g = ctx.createRadialGradient(
    size / 2,
    size / 2,
    0,
    size / 2,
    size / 2,
    size / 2,
  );
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.25, "rgba(255,255,255,0.45)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
