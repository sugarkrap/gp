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

  // ── Prop (isolated model) scene ────────────────────────────────────────────
  // A second scene sharing the renderer/canvas. The terrain scene is kept alive
  // (never disposed) and simply not rendered while the prop scene is active.
  propScene: THREE.Scene | null = null;
  propCamera: THREE.PerspectiveCamera | null = null;
  propControls: OrbitControls | null = null;
  propTransform: TransformControls | null = null;
  private propModel: THREE.Group | null = null;
  private propRestore: {
    parent: THREE.Object3D;
    position: THREE.Vector3;
    quaternion: THREE.Quaternion;
    scale: THREE.Vector3;
  } | null = null;

  readonly propActive = signal(false);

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
      const aspect = canvas.offsetWidth / canvas.offsetHeight;
      this.camera.aspect = aspect;
      this.camera.updateProjectionMatrix();
      if (this.propCamera) {
        this.propCamera.aspect = aspect;
        this.propCamera.updateProjectionMatrix();
      }
      this.renderer.setSize(canvas.offsetWidth, canvas.offsetHeight);
      this.pipeline?.setSize(canvas.offsetWidth, canvas.offsetHeight);
    });
    this.resizeObserver.observe(container);
  }

  /**
   * Enter the isolated prop scene: build a fresh scene with neutral lighting,
   * reparent the selected model's group into it (preserving its world transform,
   * then recentering for framing), and frame a dedicated camera + rotate gizmo.
   * The terrain scene is left fully intact.
   */
  enterPropScene(modelGroup: THREE.Group): void {
    if (this.propScene) this.exitPropScene();

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x1a1d22);
    scene.add(new THREE.AmbientLight(0xffffff, 0.6));
    const key = new THREE.DirectionalLight(0xffffff, 1.2);
    key.position.set(3, 6, 4);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0x99aabb, 0.5);
    fill.position.set(-4, 2, -3);
    scene.add(fill);

    // Remember where the model lived so we can restore it exactly on exit.
    this.propRestore = {
      parent: modelGroup.parent!,
      position: modelGroup.position.clone(),
      quaternion: modelGroup.quaternion.clone(),
      scale: modelGroup.scale.clone(),
    };
    scene.attach(modelGroup); // reparent, preserving world transform
    this.propModel = modelGroup;

    // Recenter: horizontally at origin, feet at y=0.
    const box = new THREE.Box3().setFromObject(modelGroup);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);
    modelGroup.position.x -= center.x;
    modelGroup.position.z -= center.z;
    modelGroup.position.y -= box.min.y;

    const aspect = this.canvas.offsetWidth / this.canvas.offsetHeight;
    const cam = new THREE.PerspectiveCamera(45, aspect, 0.01, 1000);
    cam.layers.enable(1);
    const radius = Math.max(size.x, size.y, size.z) * 0.5 || 1;
    const dist = (radius / Math.tan((cam.fov * Math.PI) / 360)) * 1.7;
    const targetY = size.y * 0.5;
    cam.position.set(0, targetY, dist);
    cam.lookAt(0, targetY, 0);

    const controls = new OrbitControls(cam, this.canvas);
    controls.enableDamping = true;
    controls.dampingFactor = 0.05;
    controls.target.set(0, targetY, 0);
    controls.update();

    const transform = new TransformControls(cam, this.canvas);
    transform.setMode("rotate");
    transform.setSpace("local");
    transform.addEventListener(
      "dragging-changed",
      (e: { value: boolean }) => {
        controls.enabled = !e.value;
      },
    );
    const helper = transform.getHelper();
    helper.visible = false;
    scene.add(helper);

    // Suppress terrain controls/gizmo while the prop scene owns the canvas.
    this.controls.enabled = false;
    this.transformControls.enabled = false;

    this.propScene = scene;
    this.propCamera = cam;
    this.propControls = controls;
    this.propTransform = transform;
    this.propActive.set(true);
  }

  /** Tear down the prop scene and return the model to the terrain scene. */
  exitPropScene(): void {
    if (!this.propScene) return;

    if (this.propModel && this.propRestore) {
      this.propRestore.parent.add(this.propModel);
      this.propModel.position.copy(this.propRestore.position);
      this.propModel.quaternion.copy(this.propRestore.quaternion);
      this.propModel.scale.copy(this.propRestore.scale);
    }

    this.propTransform?.detach();
    this.propTransform?.dispose();
    this.propControls?.dispose();

    this.propScene = null;
    this.propCamera = null;
    this.propControls = null;
    this.propTransform = null;
    this.propModel = null;
    this.propRestore = null;
    this.propActive.set(false);

    // Restore terrain gizmo handling (orbit stays off until nav-mode re-enables it).
    this.transformControls.enabled = true;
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
    // Prop scene renders directly (the stylized pipeline is bound to the
    // terrain scene/camera); the editing view is intentionally un-stylized.
    if (this.propScene && this.propCamera) {
      this.renderer.render(this.propScene, this.propCamera);
      return;
    }
    if (this.style.enabled() && this.pipeline) this.pipeline.render();
    else this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.resizeObserver?.disconnect();
    this.exitPropScene();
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
