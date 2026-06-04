import { Injectable, inject, signal } from "@angular/core";
import * as THREE from "three";
import { WebGPURenderer } from "three/webgpu";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import { XpcdTransformControls } from "../xpcd-transform-controls";
import { StyleShaderService } from "../../../../../three/style-shader.service";
import { StylePipeline } from "../../../../../three/style-pipeline";
import { WaterService } from "../../../../../three/world/water.service";
import { FogService } from "../../../../../three/world/fog.service";
import { CloudService } from "../../../../../three/world/cloud.service";
import { MoonService } from "../../../../../three/world/moon.service";
import { WaterMesh } from "../../../../../three/world/water-mesh";
import { MoonMesh, syncMoonLight } from "../../../../../three/world/moon-mesh";
import { createSky } from "../../../../../three/world/sky-helper";
import { AssetRegistryService } from "../../../../../common/services/asset-registry.service";
import { GraphicsService } from "../../../../../three/world/graphics.service";
import { Subscription } from "rxjs";

@Injectable()
export class TerrainSceneService {
  private readonly style = inject(StyleShaderService);
  readonly waterSvc = inject(WaterService);
  readonly fogSvc = inject(FogService);
  readonly cloudSvc = inject(CloudService);
  readonly moonSvc = inject(MoonService);
  private readonly registry = inject(AssetRegistryService);
  private readonly gfxSvc = inject(GraphicsService);

  private _gfxSub: Subscription | null = null;

  canvas!: HTMLCanvasElement;
  scene!: THREE.Scene;
  camera!: THREE.PerspectiveCamera;
  renderer!: WebGPURenderer;
  controls!: OrbitControls;
  transformControls!: TransformControls;
  pipeline: StylePipeline | null = null;
  water: WaterMesh | null = null;
  moon: MoonMesh | null = null;
  moonLight: THREE.DirectionalLight | null = null;
  raycaster = new THREE.Raycaster();

  mouse = new THREE.Vector2();

  private readonly _onResize = this.onResize.bind(this);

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
    parent: THREE.Object3D | null; // null when model was loaded directly (no prior parent)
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
    this.renderer.setPixelRatio(window.devicePixelRatio * this.gfxSvc.renderScale());
    this.renderer.setSize(canvas.offsetWidth, canvas.offsetHeight);
    this.renderer.shadowMap.enabled = this.gfxSvc.shadows();

    this._gfxSub = new Subscription();
    this._gfxSub.add(this.gfxSvc.renderScale$.subscribe((scale) => {
      this.renderer.setPixelRatio(window.devicePixelRatio * scale);
    }));
    this._gfxSub.add(this.gfxSvc.shadows$.subscribe((on) => {
      this.renderer.shadowMap.enabled = on;
    }));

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

    this.transformControls = new XpcdTransformControls(this.camera, canvas);
    this.transformControls.setMode("translate");
    this.transformControls.setSize(1.1);
    this.transformControls.setSpace("local");
    const gizmoHelper = this.transformControls.getHelper();
    gizmoHelper.visible = false;
    this.scene.add(gizmoHelper);

    this.pipeline = new StylePipeline(
      this.renderer,
      this.scene,
      this.camera,
      this.style,
    );

    const sun = createSky(this.scene, this.cloudSvc);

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
    dirLight.position.copy(sun.clone().multiplyScalar(100));
    this.scene.add(dirLight);

    this.water = new WaterMesh(600, -0.3, sun);
    this.scene.add(this.water.mesh);

    this.moon = new MoonMesh(this.registry);
    this.scene.add(this.moon.group);

    window.addEventListener("resize", this._onResize);
  }

  watchResize(container: Element): void {
    this.resizeObserver = new ResizeObserver(() => this.onResize());
    this.resizeObserver.observe(container);
  }

  private onResize(): void {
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
    // parent may be null when the model was loaded directly (File > Open Prop)
    // and hasn't been added to any scene yet.
    this.propRestore = {
      parent: modelGroup.parent,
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

    // Cast to TransformControls (which resolves as `any`) so all TC methods
    // are accessible without explicit declaration in the subclass.
    const transform = new XpcdTransformControls(
      cam,
      this.canvas,
    ) as unknown as TransformControls;
    transform.setMode("rotate");
    transform.setSpace("local");
    transform.addEventListener("dragging-changed", (e: { value: boolean }) => {
      controls.enabled = !e.value;
    });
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
      if (this.propRestore.parent) {
        // Return the model to its original scene location.
        this.propRestore.parent.add(this.propModel);
        this.propModel.position.copy(this.propRestore.position);
        this.propModel.quaternion.copy(this.propRestore.quaternion);
        this.propModel.scale.copy(this.propRestore.scale);
      } else {
        // Orphaned model (File > Open Prop) — was never part of the terrain scene,
        // so dispose its GPU resources instead of trying to restore it.
        this.propModel.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (mesh.isMesh) {
            mesh.geometry?.dispose();
            const mat = mesh.material;
            if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
            else if (mat) (mat as THREE.Material).dispose();
          }
        });
      }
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
    this.setMouseCoords(e.clientX, e.clientY);
  }

  /** Normalize raw client coordinates to NDC and update mouse/raycaster state. */
  setMouseCoords(clientX: number, clientY: number): void {
    const rect = this.canvas.getBoundingClientRect();
    this.mouse.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
  }

  render(): void {
    // Prop scene renders directly (the stylized pipeline is bound to the
    // terrain scene/camera); the editing view is intentionally un-stylized.
    if (this.propScene && this.propCamera) {
      this.renderer.render(this.propScene, this.propCamera);
      return;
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
    this._gfxSub?.unsubscribe();
    window.removeEventListener("resize", this._onResize);
    this.resizeObserver?.disconnect();
    this.exitPropScene();
    this.transformControls?.detach();
    this.transformControls?.dispose();
    this.moon?.dispose();
    this.moon = null;
    this.moonLight = syncMoonLight(this.scene, this.moonLight, {
      enabled: false,
      elevation: 0,
      azimuth: 0,
      intensity: 0,
      color: "#000000",
      shadow: false,
    });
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
