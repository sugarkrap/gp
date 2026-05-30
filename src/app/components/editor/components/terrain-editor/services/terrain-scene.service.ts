import { Injectable, inject, signal } from "@angular/core";
import * as THREE from "three";
import { WebGPURenderer } from "three/webgpu";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import { StyleShaderService } from "../../../../../three/style-shader.service";
import { StylePipeline } from "../../../../../three/style-pipeline";
import { WaterService } from "../../../../../three/world/water.service";
import { WaterMesh } from "../../../../../three/world/water-mesh";
import { createSky } from "../../../../../three/world/sky-helper";

@Injectable()
export class TerrainSceneService {
  private readonly style = inject(StyleShaderService);
  readonly waterSvc = inject(WaterService);

  canvas!: HTMLCanvasElement;
  scene!: THREE.Scene;
  camera!: THREE.PerspectiveCamera;
  renderer!: WebGPURenderer;
  controls!: OrbitControls;
  transformControls!: TransformControls;
  pipeline: StylePipeline | null = null;
  water: WaterMesh | null = null;
  raycaster = new THREE.Raycaster();
  mouse = new THREE.Vector2();

  readonly hasChanges = signal(false);

  private resizeObserver!: ResizeObserver;

  async init(canvas: HTMLCanvasElement): Promise<void> {
    this.canvas = canvas;

    this.renderer = new WebGPURenderer({ canvas, antialias: true });
    await this.renderer.init();
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.setSize(canvas.offsetWidth, canvas.offsetHeight);
    this.renderer.shadowMap.enabled = true;

    this.scene = new THREE.Scene();

    this.camera = new THREE.PerspectiveCamera(
      50,
      canvas.offsetWidth / canvas.offsetHeight,
      0.1,
      20000,
    );
    this.camera.position.set(0, 18, 22);
    this.camera.layers.enable(1); // rim-light layer

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.05;
    this.controls.maxPolarAngle = Math.PI / 2;
    this.controls.enableZoom = false;
    this.controls.enabled = false;

    this.transformControls = new TransformControls(this.camera, canvas);
    this.transformControls.setMode("translate");
    this.transformControls.setSize(1.1);
    this.transformControls.setSpace("local");
    const gizmoHelper = this.transformControls.getHelper();
    gizmoHelper.visible = false;
    this.scene.add(gizmoHelper);

    this.pipeline = new StylePipeline(this.renderer, this.scene, this.camera, this.style);

    const sun = createSky(this.scene);
    this.water = new WaterMesh(600, -0.3, sun);
    this.scene.add(this.water.mesh);
  }

  watchResize(container: Element): void {
    this.resizeObserver = new ResizeObserver(() => {
      const canvas = this.canvas;
      this.camera.aspect = canvas.offsetWidth / canvas.offsetHeight;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(canvas.offsetWidth, canvas.offsetHeight);
      this.pipeline?.setSize(canvas.offsetWidth, canvas.offsetHeight);
    });
    this.resizeObserver.observe(container);
  }

  /** Normalize a mouse event to NDC and update the shared mouse/raycaster state. */
  setMouse(e: MouseEvent): void {
    const rect = this.canvas.getBoundingClientRect();
    this.mouse.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
  }

  render(): void {
    if (this.style.enabled() && this.pipeline) this.pipeline.render();
    else this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.resizeObserver?.disconnect();
    this.transformControls?.detach();
    this.transformControls?.dispose();
    this.pipeline?.dispose();
    this.renderer.dispose();
    this.controls.dispose();
    if (this.water) {
      this.scene.remove(this.water.mesh);
      this.water.dispose();
      this.water = null;
    }
  }
}
