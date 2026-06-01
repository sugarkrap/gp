import { Injectable, inject } from "@angular/core";
import * as THREE from "three";
import { WebGPURenderer } from "three/webgpu";
import { StylePipeline } from "./style-pipeline";
import { StyleShaderService } from "./style-shader.service";
import { WaterService } from "./world/water.service";
import { FogService } from "./world/fog.service";
import { WaterMesh } from "./world/water-mesh";
import { createSky } from "./world/sky-helper";

@Injectable({ providedIn: "root" })
export class GameSceneService {
  private readonly style = inject(StyleShaderService);
  readonly waterSvc = inject(WaterService);
  readonly fogSvc = inject(FogService);

  scene!: THREE.Scene;
  camera!: THREE.PerspectiveCamera;
  renderer!: WebGPURenderer;
  pipeline: StylePipeline | null = null;
  water: WaterMesh | null = null;
  /** Sun direction vector, shared with world lights. */
  sun!: THREE.Vector3;

  private readonly _onResize = this.onResize.bind(this);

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
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;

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
    dirLight.shadow.mapSize.width = 2048;
    dirLight.shadow.mapSize.height = 2048;
    dirLight.shadow.camera.top = 40;
    dirLight.shadow.camera.right = 40;
    dirLight.shadow.camera.bottom = -40;
    dirLight.shadow.camera.left = -40;
    dirLight.shadow.camera.near = 1;
    dirLight.shadow.camera.far = 200;
    this.scene.add(dirLight);

    this.sun = createSky(this.scene);
    dirLight.position.copy(this.sun.clone().multiplyScalar(100));

    this.water = new WaterMesh(400, -0.05, this.sun);
    this.scene.add(this.water.mesh);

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
    this.scene.fog = this.fogSvc.enabled()
      ? new THREE.Fog(this.fogSvc.color(), 20, 200)
      : null;
    if (this.style.enabled() && this.pipeline) this.pipeline.render();
    else this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    window.removeEventListener("resize", this._onResize);
    this.pipeline?.dispose();
    this.pipeline = null;
    if (this.water) {
      this.scene?.remove(this.water.mesh);
      this.water.dispose();
      this.water = null;
    }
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
