import { Injectable, inject } from "@angular/core";
import * as THREE from "three";
import { Subscription } from "rxjs";
import { WebGPURenderer } from "three/webgpu";
import { StylePipeline } from "./style-pipeline";
import { StyleShaderService } from "./style-shader.service";
import { WaterService } from "./world/water.service";
import { FogService } from "./world/fog.service";
import { CloudService } from "./world/cloud.service";
import { MoonService } from "./world/moon.service";
import { GraphicsService } from "./world/graphics.service";
import { MoonMesh, syncMoonLight } from "./world/moon-mesh";
import { WaterMesh } from "./world/water-mesh";
import { createSky } from "./world/sky-helper";
import { AssetRegistryService } from "../common/services/asset-registry.service";

@Injectable({ providedIn: "root" })
export class GameSceneService {
  private readonly style = inject(StyleShaderService);
  readonly waterSvc = inject(WaterService);
  readonly fogSvc = inject(FogService);
  readonly cloudSvc = inject(CloudService);
  readonly moonSvc = inject(MoonService);
  readonly gfxSvc = inject(GraphicsService);
  private readonly registry = inject(AssetRegistryService);

  scene!: THREE.Scene;
  camera!: THREE.PerspectiveCamera;
  renderer!: WebGPURenderer;
  pipeline: StylePipeline | null = null;
  water: WaterMesh | null = null;
  /** Sun direction vector, shared with world lights. */
  sun!: THREE.Vector3;
  /** Main directional sun light — repositioned each frame to follow the player. */
  sunLight!: THREE.DirectionalLight;

  /** Moon billboard (disc + glow halo); null until init. */
  private moon: MoonMesh | null = null;
  /** Directional moonlight, created on demand from the Moon settings. */
  private moonLight: THREE.DirectionalLight | null = null;
  get currentMoonLight(): THREE.DirectionalLight | null { return this.moonLight; }

  private readonly _onResize = this.onResize.bind(this);
  private _gfxSubs: Subscription[] = [];

  async init(canvas: HTMLCanvasElement): Promise<void> {
    const gpuAdapter = navigator.gpu
      ? await navigator.gpu.requestAdapter().catch(() => null)
      : null;

    if (!gpuAdapter) {
      const probe = document.createElement("canvas").getContext("webgl2");
      if (!probe) {
        throw new Error(
          "No GPU backend available: neither WebGPU nor WebGL2 could be initialised. " +
            "Enable hardware acceleration in your browser settings.",
        );
      }
    }

    this.renderer = new WebGPURenderer({
      canvas,
      antialias: true,
      forceWebGL: !gpuAdapter,
    });
    await this.renderer.init();
    this.renderer.setPixelRatio(window.devicePixelRatio * this.gfxSvc.renderScale());
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = this.gfxSvc.shadows();
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this._gfxSubs = [
      this.gfxSvc.shadows$.subscribe(v => { this.renderer.shadowMap.enabled = v; }),
      this.gfxSvc.renderScale$.subscribe(v => { this.renderer.setPixelRatio(window.devicePixelRatio * v); }),
    ];

    this.scene = new THREE.Scene();

    this.camera = new THREE.PerspectiveCamera(
      60,
      window.innerWidth / window.innerHeight,
      0.1,
      20000,
    );
    this.camera.position.set(0, 2, 8);

    const ambient = new THREE.AmbientLight(0x1a2a4a, 0.2);
    this.scene.add(ambient);

    const dirLight = new THREE.DirectionalLight(0x9999cc, 0.35);
    dirLight.castShadow = true;
    dirLight.shadow.mapSize.width = 4096;
    dirLight.shadow.mapSize.height = 4096;
    dirLight.shadow.camera.top = 20;
    dirLight.shadow.camera.right = 20;
    dirLight.shadow.camera.bottom = -20;
    dirLight.shadow.camera.left = -20;
    dirLight.shadow.camera.near = 0.5;
    dirLight.shadow.camera.far = 200;
    dirLight.shadow.bias = 0.001;
    dirLight.shadow.normalBias = 0.1;
    this.scene.add(dirLight);
    this.scene.add(dirLight.target);
    this.sunLight = dirLight;

    this.sun = createSky(this.scene, this.cloudSvc);
    dirLight.position.copy(this.sun.clone().multiplyScalar(100));

    this.water = new WaterMesh(400, -0.05, this.sun);
    this.scene.add(this.water.mesh);

    this.moon = new MoonMesh(this.registry);
    this.scene.add(this.moon.group);

    this.pipeline = new StylePipeline(
      this.renderer,
      this.scene,
      this.camera,
      this.style,
    );

    window.addEventListener("resize", this._onResize);
  }

  render(now: number): void {
    if (this.water) {
      this.water.mesh.visible = this.waterSvc.enabled();
      this.water.update(now / 1000);
    }
    if (this.fogSvc.enabled()) {
      this.fogSvc.uColor.value.set(this.fogSvc.color());
      this.fogSvc.uFar.value = this.fogSvc.distance();
      this.fogSvc.uNear.value = Math.max(this.fogSvc.distance() / 5, 1);
      this.scene.fogNode = this.fogSvc.node;
      this.scene.fog = null;
    } else {
      this.scene.fogNode = null;
      this.scene.fog = null;
    }

    this.cloudSvc.uEnabled.value = (this.cloudSvc.enabled() && this.gfxSvc.clouds()) ? 1 : 0;
    this.cloudSvc.uCoverage.value = this.cloudSvc.coverage();
    this.cloudSvc.uDensity.value = this.cloudSvc.density();
    this.cloudSvc.uSpeed.value = this.cloudSvc.speed();
    this.moon?.update({
      enabled: this.moonSvc.enabled(),
      camera: this.camera,
      textureId: this.moonSvc.textureId(),
      size: this.moonSvc.size(),
      elevation: this.moonSvc.elevation(),
      azimuth: this.moonSvc.azimuth(),
      bloomEnabled: this.moonSvc.bloomEnabled(),
      bloom: this.moonSvc.bloom(),
    });
    this.moonLight = syncMoonLight(this.scene, this.moonLight, {
      enabled: this.moonSvc.lightEnabled(),
      elevation: this.moonSvc.elevation(),
      azimuth: this.moonSvc.azimuth(),
      intensity: this.moonSvc.lightIntensity(),
      color: this.moonSvc.lightColor(),
      shadow: this.moonSvc.lightShadow() && this.gfxSvc.shadows() && this.gfxSvc.nightShadows(),
    });
    if (this.style.enabled() && this.pipeline) this.pipeline.render();
    else this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    for (const s of this._gfxSubs) s.unsubscribe();
    this._gfxSubs = [];
    window.removeEventListener("resize", this._onResize);
    this.pipeline?.dispose();
    this.pipeline = null;
    if (this.water) {
      this.scene?.remove(this.water.mesh);
      this.water.dispose();
      this.water = null;
    }
    if (this.moon) {
      this.moon.dispose();
      this.moon = null;
    }
    this.moonLight = syncMoonLight(this.scene, this.moonLight, {
      enabled: false,
      elevation: 0,
      azimuth: 0,
      intensity: 0,
      color: "#000000",
      shadow: false,
    });
    try {
      (this.renderer as unknown as { dispose?: () => void })?.dispose?.();
    } catch (_) {
      /* ignore */
    }
  }

  private onResize(): void {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.pipeline?.setSize(window.innerWidth, window.innerHeight);
  }
}
