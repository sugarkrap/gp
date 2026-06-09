import { Injectable, inject, signal } from "@angular/core";
import * as THREE from "three";
import { WebGPURenderer } from "three/webgpu";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { AssetRegistryService } from "../../../../common/services/asset-registry.service";
import { XpcdTransformControls } from "../terrain-editor/xpcd-transform-controls";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import type { GizmoMode } from "../scene-panel/scene-panel.component";
import type {
  Prefab,
  PrefabConnectingPoint,
  PrefabObject,
} from "../../../../common/models/prefab.model";

interface LiveObject {
  prefabObj: PrefabObject;
  group: THREE.Group;
}

interface LiveCP {
  cp: PrefabConnectingPoint;
  group: THREE.Group;
}

const CP_COLOR = 0xffaa00;
const SNAP_THRESHOLD = 2;

@Injectable()
export class PrefabSceneService {
  private readonly registry = inject(AssetRegistryService);

  canvas!: HTMLCanvasElement;
  scene!: THREE.Scene;
  camera!: THREE.PerspectiveCamera;
  renderer!: WebGPURenderer;
  controls!: OrbitControls;
  transform!: TransformControls;

  readonly objects = signal<PrefabObject[]>([]);
  readonly connectingPoints = signal<PrefabConnectingPoint[]>([]);
  readonly selectedId = signal<string | null>(null);
  readonly gizmoMode = signal<GizmoMode>("translate");

  private liveObjects = new Map<string, LiveObject>();
  private liveCPs = new Map<string, LiveCP>();
  private ghostGroup: THREE.Group | null = null;
  private ghostCp: THREE.Group | null = null;
  private animId = 0;
  private _onResize!: () => void;
  private _loader = new GLTFLoader();

  async init(canvas: HTMLCanvasElement): Promise<void> {
    this.canvas = canvas;
    this.renderer = new WebGPURenderer({ canvas, antialias: true });
    await this.renderer.init();
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.setSize(canvas.offsetWidth, canvas.offsetHeight);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x1a1d22);
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.6));
    const key = new THREE.DirectionalLight(0xffffff, 1.2);
    key.position.set(3, 6, 4);
    this.scene.add(key);
    const fill = new THREE.DirectionalLight(0x99aabb, 0.5);
    fill.position.set(-4, 2, -3);
    this.scene.add(fill);

    const grid = new THREE.GridHelper(20, 20, 0x404040, 0x303030);
    this.scene.add(grid);

    const aspect = canvas.offsetWidth / canvas.offsetHeight;
    this.camera = new THREE.PerspectiveCamera(45, aspect, 0.01, 1000);
    this.camera.position.set(0, 5, 8);
    this.camera.lookAt(0, 0, 0);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.05;
    this.controls.target.set(0, 0, 0);
    this.controls.update();

    this.transform = new XpcdTransformControls(
      this.camera,
      canvas,
    ) as unknown as TransformControls;
    this.transform.setMode("translate");
    this.transform.setSpace("world");
    this.transform.addEventListener(
      "dragging-changed",
      (e: { value: boolean }) => {
        this.controls.enabled = !e.value;
      },
    );
    this.transform.addEventListener("objectChange", () => {
      this._syncFromGizmo();
    });
    const helper = this.transform.getHelper();
    helper.visible = false;
    this.scene.add(helper);

    this._onResize = () => {
      const w = canvas.offsetWidth;
      const h = canvas.offsetHeight;
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
    };
    window.addEventListener("resize", this._onResize);

    this._animate();
  }

  private _animate(): void {
    this.animId = requestAnimationFrame(this._animate.bind(this));
    this.controls?.update();
    if (this.renderer && this.scene && this.camera) {
      this.renderer.render(this.scene, this.camera);
    }
  }

  setGizmoMode(mode: GizmoMode): void {
    this.gizmoMode.set(mode);
    this.transform?.setMode(mode);
  }

  // ── Load a prefab into the scene ──────────────────────────────────────────────

  async loadPrefab(prefab: Prefab): Promise<void> {
    this.clear();
    this.objects.set([...prefab.objects]);
    this.connectingPoints.set([...prefab.connectingPoints]);

    for (const obj of prefab.objects) {
      await this._addObjectToScene(obj);
    }
    for (const cp of prefab.connectingPoints) {
      this._addCpToScene(cp);
    }
  }

  // ── Objects ───────────────────────────────────────────────────────────────────

  async addObject(defId: string, position: THREE.Vector3): Promise<void> {
    const id = `pobj-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const obj: PrefabObject = {
      id,
      defId,
      position: [position.x, position.y, position.z],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
    };
    this.objects.update((list) => [...list, obj]);
    await this._addObjectToScene(obj);
    this.selectObject(id);
  }

  private async _addObjectToScene(pObj: PrefabObject): Promise<void> {
    const def = this.registry.objects().find((o) => o.id === pObj.defId);
    const group = new THREE.Group();
    group.position.set(...pObj.position);
    const rotRad = pObj.rotation.map((d) => (d * Math.PI) / 180) as [
      number,
      number,
      number,
    ];
    group.rotation.set(...rotRad);
    group.scale.set(...pObj.scale);
    group.userData["prefabObjId"] = pObj.id;

    if (def?.modelUrl) {
      try {
        const gltf = await this._loader.loadAsync(def.modelUrl);
        const model = gltf.scene;
        model.traverse((o) => {
          const mesh = o as THREE.Mesh;
          if (mesh.isMesh) {
            const mats = Array.isArray(mesh.material)
              ? mesh.material
              : [mesh.material];
            for (const m of mats) {
              if (m && "metalness" in m) {
                (m as THREE.MeshStandardMaterial).metalness = 0;
                (m as THREE.MeshStandardMaterial).roughness = 0.8;
              }
              if (m) (m as THREE.Material).transparent = false;
            }
          }
        });
        group.add(model);
      } catch {
        group.add(this._makePlaceholder());
      }
    } else if (def?.type === "cube") {
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshStandardMaterial({
          color: def.defaultColor ?? "#ff6600",
        }),
      );
      group.add(mesh);
    } else if (def?.type === "sphere") {
      const mesh = new THREE.Mesh(
        new THREE.SphereGeometry(0.5, 16, 16),
        new THREE.MeshStandardMaterial({
          color: def.defaultColor ?? "#6688ff",
        }),
      );
      group.add(mesh);
    } else {
      group.add(this._makePlaceholder());
    }

    this.scene.add(group);
    this.liveObjects.set(pObj.id, { prefabObj: pObj, group });
  }

  private _makePlaceholder(): THREE.Mesh {
    return new THREE.Mesh(
      new THREE.BoxGeometry(0.5, 0.5, 0.5),
      new THREE.MeshStandardMaterial({ color: 0x888888 }),
    );
  }

  removeObject(id: string): void {
    const live = this.liveObjects.get(id);
    if (live) {
      this.scene.remove(live.group);
      live.group.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (mesh.isMesh) {
          mesh.geometry?.dispose();
          const m = mesh.material;
          if (Array.isArray(m)) m.forEach((mat) => mat.dispose());
          else if (m) (m as THREE.Material).dispose();
        }
      });
      this.liveObjects.delete(id);
    }
    this.objects.update((list) => list.filter((o) => o.id !== id));
    if (this.selectedId() === id) this.selectObject(null);
  }

  selectObject(id: string | null): void {
    this.selectedId.set(id);
    if (id) {
      const liveObj = this.liveObjects.get(id);
      if (liveObj) {
        this.transform.attach(liveObj.group);
        this.transform.getHelper().visible = true;
        return;
      }
      const liveCp = this.liveCPs.get(id);
      if (liveCp) {
        this.transform.attach(liveCp.group);
        this.transform.getHelper().visible = true;
        return;
      }
    }
    this.transform.detach();
    this.transform.getHelper().visible = false;
  }

  private _syncFromGizmo(): void {
    const id = this.selectedId();
    if (!id) return;

    const liveObj = this.liveObjects.get(id);
    if (liveObj) {
      const g = liveObj.group;
      const rotDeg = [
        (g.rotation.x * 180) / Math.PI,
        (g.rotation.y * 180) / Math.PI,
        (g.rotation.z * 180) / Math.PI,
      ] as [number, number, number];
      const updated: PrefabObject = {
        ...liveObj.prefabObj,
        position: [g.position.x, g.position.y, g.position.z],
        rotation: rotDeg,
        scale: [g.scale.x, g.scale.y, g.scale.z],
      };
      liveObj.prefabObj = updated;
      this.objects.update((list) =>
        list.map((o) => (o.id === id ? updated : o)),
      );
      return;
    }

    const liveCp = this.liveCPs.get(id);
    if (liveCp) {
      const g = liveCp.group;
      const updated: PrefabConnectingPoint = {
        ...liveCp.cp,
        position: [g.position.x, g.position.y, g.position.z],
      };
      liveCp.cp = updated;
      this.connectingPoints.update((list) =>
        list.map((c) => (c.id === id ? updated : c)),
      );
    }
  }

  // ── Connecting points ─────────────────────────────────────────────────────────

  addConnectingPoint(position: THREE.Vector3): void {
    const id = `cp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const cp: PrefabConnectingPoint = {
      id,
      position: [position.x, position.y, position.z],
      direction: [0, 1, 0],
    };
    this.connectingPoints.update((list) => [...list, cp]);
    this._addCpToScene(cp);
  }

  removeConnectingPoint(id: string): void {
    if (this.selectedId() === id) this.selectObject(null);
    const live = this.liveCPs.get(id);
    if (live) {
      this.scene.remove(live.group);
      this.liveCPs.delete(id);
    }
    this.connectingPoints.update((list) => list.filter((c) => c.id !== id));
  }

  private _addCpToScene(cp: PrefabConnectingPoint): void {
    const group = new THREE.Group();
    group.position.set(...cp.position);
    group.userData["cpId"] = cp.id;

    // Ring (torus)
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(0.25, 0.03, 8, 24),
      new THREE.MeshStandardMaterial({ color: CP_COLOR, emissive: new THREE.Color(CP_COLOR), emissiveIntensity: 0.4 }),
    );
    ring.rotation.x = Math.PI / 2;
    group.add(ring);

    // Arrow shaft (cylinder)
    const shaft = new THREE.Mesh(
      new THREE.CylinderGeometry(0.03, 0.03, 0.4, 8),
      new THREE.MeshStandardMaterial({ color: CP_COLOR, emissive: new THREE.Color(CP_COLOR), emissiveIntensity: 0.4 }),
    );
    shaft.position.y = 0.2;
    group.add(shaft);

    // Arrow head (cone)
    const head = new THREE.Mesh(
      new THREE.ConeGeometry(0.08, 0.18, 8),
      new THREE.MeshStandardMaterial({ color: CP_COLOR, emissive: new THREE.Color(CP_COLOR), emissiveIntensity: 0.4 }),
    );
    head.position.y = 0.49;
    group.add(head);

    // Orient toward direction
    const dir = new THREE.Vector3(...cp.direction).normalize();
    if (dir.lengthSq() > 0.01) {
      group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    }

    this.scene.add(group);
    this.liveCPs.set(cp.id, { cp, group });
  }

  // ── Ghost preview during drag ─────────────────────────────────────────────────

  showGhost(defId: string): void {
    this.clearGhost();
    const def = this.registry.objects().find((o) => o.id === defId);
    const ghost = new THREE.Group();

    let mesh: THREE.Mesh;
    if (def?.type === "cube") {
      mesh = new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshStandardMaterial({
          color: 0x4488ff,
          transparent: true,
          opacity: 0.5,
        }),
      );
    } else if (def?.type === "sphere") {
      mesh = new THREE.Mesh(
        new THREE.SphereGeometry(0.5, 12, 12),
        new THREE.MeshStandardMaterial({
          color: 0x4488ff,
          transparent: true,
          opacity: 0.5,
        }),
      );
    } else {
      mesh = new THREE.Mesh(
        new THREE.BoxGeometry(0.6, 0.6, 0.6),
        new THREE.MeshStandardMaterial({
          color: 0x4488ff,
          transparent: true,
          opacity: 0.5,
        }),
      );
    }
    ghost.add(mesh);
    this.scene.add(ghost);
    this.ghostGroup = ghost;
  }

  showCpGhost(): void {
    this.clearCpGhost();
    const ghost = new THREE.Mesh(
      new THREE.TorusGeometry(0.25, 0.03, 8, 24),
      new THREE.MeshStandardMaterial({
        color: CP_COLOR,
        transparent: true,
        opacity: 0.6,
      }),
    );
    ghost.rotation.x = Math.PI / 2;
    const g = new THREE.Group();
    g.add(ghost);
    this.scene.add(g);
    this.ghostCp = g;
  }

  moveGhost(pos: THREE.Vector3): void {
    if (this.ghostGroup) this.ghostGroup.position.copy(pos);
  }

  moveCpGhost(pos: THREE.Vector3): void {
    if (this.ghostCp) this.ghostCp.position.copy(pos);
  }

  clearGhost(): void {
    if (this.ghostGroup) {
      this.scene.remove(this.ghostGroup);
      this.ghostGroup = null;
    }
  }

  clearCpGhost(): void {
    if (this.ghostCp) {
      this.scene.remove(this.ghostCp);
      this.ghostCp = null;
    }
  }

  rotateGhost(deltaRad: number): void {
    if (this.ghostGroup) this.ghostGroup.rotation.y += deltaRad;
  }

  // ── Raycasting ────────────────────────────────────────────────────────────────

  raycastScene(clientX: number, clientY: number): THREE.Vector3 | null {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, this.camera);

    // Intersect against the grid plane (y=0)
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const target = new THREE.Vector3();
    if (raycaster.ray.intersectPlane(plane, target)) return target;
    return null;
  }

  pickObject(clientX: number, clientY: number): string | null {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, this.camera);

    const meshes: THREE.Object3D[] = [];
    for (const [, live] of this.liveObjects) {
      live.group.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) meshes.push(o);
      });
    }
    for (const [, live] of this.liveCPs) {
      live.group.traverse((o: THREE.Object3D) => {
        if ((o as THREE.Mesh).isMesh) meshes.push(o);
      });
    }

    const hits = raycaster.intersectObjects(meshes, false);
    if (!hits.length) return null;

    let obj: THREE.Object3D | null = hits[0].object;
    while (obj) {
      if (obj.userData["prefabObjId"]) return obj.userData["prefabObjId"] as string;
      if (obj.userData["cpId"]) return obj.userData["cpId"] as string;
      obj = obj.parent;
    }
    return null;
  }

  // ── Connecting point snapping ─────────────────────────────────────────────────

  findNearestCpPosition(worldPos: THREE.Vector3): THREE.Vector3 | null {
    let best: THREE.Vector3 | null = null;
    let bestDist = SNAP_THRESHOLD;
    for (const [, live] of this.liveCPs) {
      const cp = new THREE.Vector3(...live.cp.position);
      const d = cp.distanceTo(worldPos);
      if (d < bestDist) {
        bestDist = d;
        best = cp.clone();
      }
    }
    return best;
  }

  // ── Build Prefab snapshot ─────────────────────────────────────────────────────

  buildPrefab(id: string, name: string): Prefab {
    return {
      id,
      name,
      objects: this.objects(),
      connectingPoints: this.connectingPoints(),
    };
  }

  // ── Clear / dispose ───────────────────────────────────────────────────────────

  clear(): void {
    this.transform?.detach();
    if (this.transform?.getHelper()) this.transform.getHelper().visible = false;
    for (const [, live] of this.liveObjects) this.scene?.remove(live.group);
    for (const [, live] of this.liveCPs) this.scene?.remove(live.group);
    this.liveObjects.clear();
    this.liveCPs.clear();
    this.clearGhost();
    this.clearCpGhost();
    this.objects.set([]);
    this.connectingPoints.set([]);
    this.selectedId.set(null);
  }

  dispose(): void {
    cancelAnimationFrame(this.animId);
    window.removeEventListener("resize", this._onResize);
    this.clear();
    this.transform?.detach();
    (this.transform as unknown as { disposeAll?: () => void })?.disposeAll?.();
    this.controls?.dispose();
    this.renderer?.dispose();
  }
}
