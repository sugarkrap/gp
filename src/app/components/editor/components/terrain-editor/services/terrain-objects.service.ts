import { Injectable, inject, signal, computed } from "@angular/core";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { TerrainSceneService } from "./terrain-scene.service";
import { TerrainTilesService } from "./terrain-tiles.service";
import { AssetRegistryService } from "../../../../../common/services/asset-registry.service";
import {
  GameObjectType,
  GameObjectCategory,
  GameObjectKind,
  PlacedObjectInfo,
  GameObject,
} from "../../../../../common/models/game-object.model";
import type { PlacedObject } from "../terrain.types";
import type { GizmoMode } from "../terrain.types";

@Injectable()
export class TerrainObjectsService {
  private readonly sceneService = inject(TerrainSceneService);
  private readonly tilesService = inject(TerrainTilesService);
  readonly registry = inject(AssetRegistryService);

  placed: PlacedObject[] = [];
  readonly placedList = signal<PlacedObjectInfo[]>([]);
  readonly selectedId = signal<string | null>(null);
  readonly selectedInfo = computed<PlacedObjectInfo | null>(() => {
    const id = this.selectedId();
    if (!id) return null;
    return this.placedList().find((p) => p.id === id) ?? null;
  });

  readonly gizmoMode = signal<GizmoMode>("translate");
  readonly gizmoDragging = signal(false);

  selectionHelper: THREE.BoxHelper | null = null;

  // Callback for the component to hook deselect-spawner when object is selected
  onObjectSelected?: (id: string | null) => void;

  // ─── Init ─────────────────────────────────────────────────────────────────────

  init(): void {
    const { transformControls, controls } = this.sceneService;
    transformControls.addEventListener("dragging-changed", (e: { value: boolean }) => {
      this.gizmoDragging.set(e.value);
      if (e.value) {
        controls.enabled = false;
      } else {
        controls.enabled = false; // sculpt mode default
        this.refreshPlacedList();
        this.sceneService.hasChanges.set(true);
      }
    });
    transformControls.addEventListener("objectChange", () => {
      this.selectionHelper?.update();
      const sel = this.findSelected();
      if (sel?.light) sel.picker.position.copy((sel.light as THREE.Object3D).position);
      this.refreshPlacedList();
    });
  }

  // ─── Spawning ─────────────────────────────────────────────────────────────────

  doSpawn(def: GameObject, point: THREE.Vector3): void {
    const id = "placed-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7);
    const color = def.defaultColor ?? "#ffffff";
    const root = new THREE.Group();
    root.position.set(point.x, point.y, point.z);

    let placed: PlacedObject;

    if (def.kind === "mesh" && def.type === "model" && def.modelUrl) {
      const picker = new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshBasicMaterial({ color: 0x888888, wireframe: true, transparent: true, opacity: 0.4 }),
      );
      picker.position.y = 0.5;
      root.add(picker);
      placed = { id, defId: def.id, type: def.type, category: def.category, kind: def.kind, name: def.name, root, picker, mesh: picker, color, textureId: null, intensity: 1.5, rimLight: false, rimColor: "#ffffff", rimIntensity: 0.8 };
      this.sceneService.scene.add(root);
      this.placed.push(placed);
      this.refreshPlacedList();
      this.selectObject(id);
      this.sceneService.hasChanges.set(true);
      this.loadGltfIntoPlaced(placed, def.modelUrl);
      return;

    } else if (def.kind === "mesh") {
      const size = 0.6;
      const geo = def.type === "cube"
        ? new THREE.BoxGeometry(size, size, size)
        : new THREE.SphereGeometry(size / 2, 16, 16);
      const mat = new THREE.MeshStandardMaterial({ color: new THREE.Color(color), roughness: 0.5 });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.y = size / 2;
      mesh.castShadow = true;
      root.add(mesh);
      placed = { id, defId: def.id, type: def.type, category: def.category, kind: def.kind, name: def.name, root, picker: mesh, mesh, color, textureId: def.textureId ?? null, intensity: 1.5, rimLight: false, rimColor: "#ffffff", rimIntensity: 0.8 };

    } else if (def.kind === "light") {
      const lightColor = new THREE.Color(color);
      const defaultIntensity = def.type === "light-point" ? 1.5 : 1.0;
      let light: THREE.Light;
      if (def.type === "light-point") {
        light = new THREE.PointLight(lightColor, defaultIntensity, 12, 1.4);
        light.position.y = 1.2;
      } else {
        const dl = new THREE.DirectionalLight(lightColor, defaultIntensity);
        dl.position.set(0, 3, 0);
        dl.target.position.set(0, 0, 0);
        root.add(dl.target);
        light = dl;
      }
      root.add(light);
      const picker = new THREE.Mesh(
        new THREE.SphereGeometry(0.25, 12, 8),
        new THREE.MeshBasicMaterial({ color: lightColor, wireframe: true, transparent: true, opacity: 0.9 }),
      );
      picker.position.copy((light as THREE.Object3D).position);
      root.add(picker);
      placed = { id, defId: def.id, type: def.type, category: def.category, kind: def.kind, name: def.name, root, picker, light, color, textureId: null, intensity: defaultIntensity, rimLight: false, rimColor: "#ffffff", rimIntensity: 0.8 };

    } else {
      // particle
      const COUNT = 80;
      const positions = new Float32Array(COUNT * 3);
      for (let i = 0; i < COUNT; i++) {
        positions[i * 3] = (Math.random() - 0.5) * 0.8;
        positions[i * 3 + 1] = Math.random() * 0.8;
        positions[i * 3 + 2] = (Math.random() - 0.5) * 0.8;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      const mat = new THREE.PointsMaterial({ color: new THREE.Color(color), size: 0.08, transparent: true, opacity: 0.85, depthWrite: false });
      const points = new THREE.Points(geo, mat);
      root.add(points);
      const picker = new THREE.Mesh(
        new THREE.SphereGeometry(0.5, 10, 6),
        new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true, transparent: true, opacity: 0.15 }),
      );
      picker.position.set(0, 0.4, 0);
      root.add(picker);
      placed = { id, defId: def.id, type: def.type, category: def.category, kind: def.kind, name: def.name, root, picker, particles: points, color, textureId: null, intensity: 1.5, rimLight: false, rimColor: "#ffffff", rimIntensity: 0.8 };
    }

    this.sceneService.scene.add(root);
    this.placed.push(placed);
    this.refreshPlacedList();
    this.selectObject(id);
    this.sceneService.hasChanges.set(true);
  }

  async loadGltfIntoPlaced(placed: PlacedObject, url: string): Promise<void> {
    try {
      const loader = new GLTFLoader();
      const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) =>
        loader.load(url, resolve as any, undefined, reject),
      );
      const model = gltf.scene;
      model.traverse((node: THREE.Object3D) => {
        if ((node as THREE.Mesh).isMesh) {
          (node as THREE.Mesh).castShadow = true;
          (node as THREE.Mesh).receiveShadow = true;
        }
      });
      placed.root.remove(placed.picker);
      placed.root.add(model);
      const box = new THREE.Box3().setFromObject(model);
      const size = new THREE.Vector3();
      const center = new THREE.Vector3();
      box.getSize(size);
      box.getCenter(center);
      const picker = new THREE.Mesh(
        new THREE.BoxGeometry(Math.max(size.x, 0.1), Math.max(size.y, 0.1), Math.max(size.z, 0.1)),
        new THREE.MeshBasicMaterial({ visible: false }),
      );
      picker.position.copy(center);
      placed.root.add(picker);
      placed.picker = picker;
      placed.mesh = picker;
      this.refreshPlacedList();
    } catch (err) {
      console.warn("[Editor] Failed to load model", url, err);
    }
  }

  spawnDefaultLight(): void {
    const def = this.registry.objects().find((o) => o.type === "light-directional");
    if (!def) return;
    const color = def.defaultColor ?? "#ffffff";
    const root = new THREE.Group();
    root.position.set(0, 0, 0);
    const dl = new THREE.DirectionalLight(new THREE.Color(color), 1.0);
    dl.position.set(0, 3, 0);
    dl.target.position.set(0, 0, 0);
    root.add(dl.target);
    root.add(dl);
    const picker = new THREE.Mesh(
      new THREE.SphereGeometry(0.25, 12, 8),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(color), wireframe: true, transparent: true, opacity: 0.9 }),
    );
    picker.position.copy(dl.position);
    root.add(picker);
    const placed: PlacedObject = {
      id: "placed-default-dir-light",
      defId: def.id,
      type: def.type,
      category: def.category,
      kind: def.kind,
      name: "Default Light",
      root,
      picker,
      light: dl,
      color,
      textureId: null,
      intensity: 1.0,
      rimLight: false,
      rimColor: "#ffffff",
      rimIntensity: 0.8,
    };
    this.sceneService.scene.add(root);
    this.placed.push(placed);
    this.refreshPlacedList();
    this.selectObject(null);
    this.sceneService.hasChanges.set(false);
  }

  // ─── Raycasting ──────────────────────────────────────────────────────────────

  raycastTerrain(e: MouseEvent): THREE.Vector3 | null {
    this.sceneService.setMouse(e);
    this.sceneService.raycaster.setFromCamera(this.sceneService.mouse, this.sceneService.camera);
    const hits = this.sceneService.raycaster.intersectObjects(this.tilesService.allTiles().map((t) => t.mesh), false);
    return hits.length ? hits[0].point.clone() : null;
  }

  tryPickPlaced(e: MouseEvent): boolean {
    this.sceneService.setMouse(e);
    this.sceneService.raycaster.setFromCamera(this.sceneService.mouse, this.sceneService.camera);
    const pickers = this.placed.map((p) => p.picker);
    const hits = this.sceneService.raycaster.intersectObjects(pickers, false);
    if (!hits.length) return false;
    const found = this.placed.find((p) => p.picker === hits[0].object);
    if (found) { this.selectObject(found.id); return true; }
    return false;
  }

  // ─── Selection ───────────────────────────────────────────────────────────────

  selectObject(id: string | null): void {
    this.onObjectSelected?.(id);
    this.selectedId.set(id);
    this.updateSelectionHelper();
    this.updateGizmoAttachment(id, null);
  }

  setGizmoMode(mode: GizmoMode): void {
    this.gizmoMode.set(mode);
    this.sceneService.transformControls?.setMode(mode);
  }

  updateGizmoAttachment(objectId: string | null, spawnerId: string | null): void {
    const tc = this.sceneService.transformControls;
    if (!tc) return;
    const helper = tc.getHelper();

    if (spawnerId) {
      helper.visible = true;
      return; // spawner service handles its own attachment
    }

    const sel = objectId ? this.placed.find((p) => p.id === objectId) : undefined;
    if (sel) {
      tc.attach(sel.root);
      helper.visible = true;
    } else {
      tc.detach();
      helper.visible = false;
    }
  }

  private updateSelectionHelper(): void {
    if (this.selectionHelper) {
      this.sceneService.scene.remove(this.selectionHelper);
      this.selectionHelper.geometry.dispose();
      this.selectionHelper = null;
    }
    const id = this.selectedId();
    if (!id) return;
    const sel = this.placed.find((p) => p.id === id);
    if (!sel) return;
    const helper = new THREE.BoxHelper(sel.root, 0x63b3ed);
    helper.update();
    this.sceneService.scene.add(helper);
    this.selectionHelper = helper;
  }

  // ─── Property updates ────────────────────────────────────────────────────────

  updateSelectedPosition(axis: "x" | "y" | "z", value: number): void {
    const sel = this.findSelected();
    if (!sel) return;
    sel.root.position[axis] = value;
    this.selectionHelper?.update();
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
  }

  updateSelectedRotationDeg(axis: "x" | "y" | "z", degrees: number): void {
    const sel = this.findSelected();
    if (!sel) return;
    sel.root.rotation[axis] = (degrees * Math.PI) / 180;
    this.selectionHelper?.update();
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
  }

  updateSelectedColor(hex: string): void {
    const sel = this.findSelected();
    if (!sel) return;
    const col = new THREE.Color(hex);
    if (sel.mesh) (sel.mesh.material as THREE.MeshStandardMaterial).color.copy(col);
    if (sel.light) sel.light.color.copy(col);
    if (sel.particles) (sel.particles.material as THREE.PointsMaterial).color.copy(col);
    if (sel.kind === "light") (sel.picker.material as THREE.MeshBasicMaterial).color.copy(col);
    sel.color = hex;
    sel.textureId = null;
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
  }

  updateSelectedName(name: string): void {
    const sel = this.findSelected();
    if (!sel) return;
    sel.name = name.trim() || sel.name;
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
  }

  updateSelectedTexture(textureId: string | null): void {
    const sel = this.findSelected();
    if (!sel || sel.kind !== "mesh" || !sel.mesh) return;
    if (textureId) {
      const tex = this.registry.textures().find((t) => t.id === textureId);
      if (!tex) return;
      (sel.mesh.material as THREE.MeshStandardMaterial).color.copy(new THREE.Color(tex.color));
      sel.color = tex.color;
      sel.textureId = textureId;
    } else {
      sel.textureId = null;
    }
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
  }

  updateSelectedIntensity(value: number): void {
    const sel = this.findSelected();
    if (!sel || !sel.light) return;
    sel.light.intensity = value;
    sel.intensity = value;
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
  }

  updateSelectedRimLight(enabled: boolean): void {
    const sel = this.findSelected();
    if (!sel) return;
    sel.rimLight = enabled;
    if (enabled && !sel.rimLightObj) {
      sel.rimLightObj = this.buildRimLight(sel.rimColor, sel.rimIntensity);
      sel.root.add(sel.rimLightObj);
    } else if (!enabled && sel.rimLightObj) {
      sel.root.remove(sel.rimLightObj);
      sel.rimLightObj.dispose();
      sel.rimLightObj = undefined;
    }
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
  }

  updateSelectedRimColor(hex: string): void {
    const sel = this.findSelected();
    if (!sel) return;
    sel.rimColor = hex;
    if (sel.rimLightObj) sel.rimLightObj.color.set(hex);
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
  }

  updateSelectedRimIntensity(value: number): void {
    const sel = this.findSelected();
    if (!sel) return;
    sel.rimIntensity = value;
    if (sel.rimLightObj) sel.rimLightObj.intensity = value;
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
  }

  deleteSelected(): void {
    const sel = this.findSelected();
    if (!sel) return;
    this.disposePlaced(sel);
    this.placed = this.placed.filter((p) => p.id !== sel.id);
    this.selectObject(null);
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────────

  refreshPlacedList(): void {
    this.placedList.set(this.placed.map((p) => this.toInfo(p)));
  }

  toInfo(p: PlacedObject): PlacedObjectInfo {
    return {
      id: p.id,
      defId: p.defId,
      type: p.type,
      category: p.category,
      kind: p.kind,
      name: p.name,
      position: { x: p.root.position.x, y: p.root.position.y, z: p.root.position.z },
      rotation: { x: p.root.rotation.x, y: p.root.rotation.y, z: p.root.rotation.z },
      color: p.color,
      textureId: p.textureId,
      intensity: p.light ? p.light.intensity : p.intensity,
      rimLight: p.rimLight,
      rimColor: p.rimColor,
      rimIntensity: p.rimIntensity,
    };
  }

  buildRimLight(color: string, intensity: number): THREE.PointLight {
    const light = new THREE.PointLight(new THREE.Color(color), intensity, 8, 2);
    light.position.set(0, 1.2, 0);
    return light;
  }

  findSelected(): PlacedObject | undefined {
    const id = this.selectedId();
    return id ? this.placed.find((p) => p.id === id) : undefined;
  }

  disposePlaced(p: PlacedObject): void {
    this.sceneService.scene.remove(p.root);
    p.root.traverse((obj) => {
      if ((obj as THREE.Mesh).geometry) (obj as THREE.Mesh).geometry.dispose();
      const mat = (obj as THREE.Mesh).material;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else if (mat) (mat as THREE.Material).dispose();
    });
  }

  disposeAllPlaced(): void {
    for (const p of this.placed) this.disposePlaced(p);
    this.placed = [];
    if (this.selectionHelper) {
      this.sceneService.scene.remove(this.selectionHelper);
      this.selectionHelper.geometry.dispose();
      this.selectionHelper = null;
    }
    this.selectObject(null);
    this.refreshPlacedList();
  }
}
