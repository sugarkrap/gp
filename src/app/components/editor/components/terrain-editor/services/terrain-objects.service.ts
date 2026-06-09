import { Injectable, inject, signal, computed } from "@angular/core";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { retargetClip } from "../../../../../three/animation-retarget";
import { TerrainSceneService } from "./terrain-scene.service";
import { TerrainGridService } from "./terrain-grid.service";
import type { PlacedObjectRecord } from "./terrain-grid.service";
import { AssetRegistryService } from "../../../../../common/services/asset-registry.service";
import { PropAnimationService } from "./prop-animation.service";
import {
  GameObjectType,
  GameObjectCategory,
  GameObjectKind,
  PlacedObjectInfo,
  GameObject,
} from "../../../../../common/models/game-object.model";
import type { PlacedObject } from "../terrain.types";
import type { GizmoMode } from "../terrain.types";
import { buildRimLight } from "../object-builders";
import type {
  BoundingShape,
  CollisionFile,
} from "../../../../../common/models/bounding-box.model";
import { isCapsule } from "../../../../../common/models/bounding-box.model";
import type { Prefab, PrefabConnectingPoint } from "../../../../../common/models/prefab.model";

export interface PlacedPrefabInstance {
  id: string;
  prefabId: string;
  name: string;
  objectIds: string[];
  parentGroup: THREE.Group;
  connectingPoints: PrefabConnectingPoint[];
}

@Injectable()
export class TerrainObjectsService {
  private readonly sceneService = inject(TerrainSceneService);
  private readonly tilesService = inject(TerrainGridService);
  readonly registry = inject(AssetRegistryService);
  private readonly propSvc = inject(PropAnimationService);

  placed: PlacedObject[] = [];
  _nextSpawnId: string | null = null;
  private _prefabInstances = new Map<string, PlacedPrefabInstance>();
  readonly prefabInstanceList = signal<PlacedPrefabInstance[]>([]);
  /** null = hidden, 0–100 = model loading in progress */
  readonly spawnProgress = signal<number | null>(null);
  readonly placedList = signal<PlacedObjectInfo[]>([]);
  readonly selectedIds = signal<Set<string>>(new Set());
  readonly selectedId = computed<string | null>(() => {
    const ids = this.selectedIds();
    return ids.size === 1 ? [...ids][0] : null;
  });
  readonly selectedInfo = computed<PlacedObjectInfo | null>(() => {
    const id = this.selectedId();
    if (!id) return null;
    return this.placedList().find((p) => p.id === id) ?? null;
  });
  readonly selectedCount = computed(() => this.selectedIds().size);
  /**
   * Bumped whenever rig detection completes for a model. `hasRig` is set on a
   * plain `placed` record after the glTF loads asynchronously, so mutating it
   * cannot invalidate `selectedHasRig` on its own — this signal provides that
   * reactive trigger. Without it the gate stays stale at the value captured
   * when the object was first selected (false, since load hadn't finished).
   */
  private readonly rigDetectionVersion = signal(0);
  readonly selectedHasRig = computed<boolean>(() => {
    this.rigDetectionVersion();
    const id = this.selectedId();
    if (!id) return false;
    return this.placed.find((p) => p.id === id)?.hasRig ?? false;
  });
  readonly selectedPlacedObject = computed(() => {
    const id = this.selectedId();
    if (!id) return null;
    return this.placed.find((p) => p.id === id) ?? null;
  });

  readonly gizmoMode = signal<GizmoMode>("translate");
  readonly gizmoDragging = signal(false);
  readonly selectedPrefabInstanceId = signal<string | null>(null);
  private _pfbPrevPos = new THREE.Vector3();
  private _pfbPrevRotY = 0;

  selectionHelpers: THREE.BoxHelper[] = [];

  // Callback for the component to hook deselect-spawner when object is selected
  onObjectSelected?: (id: string | null) => void;

  // ─── Init ─────────────────────────────────────────────────────────────────────

  init(): void {
    // Intentionally empty – TC listeners are wired by TerrainEditorComponent.ngAfterViewInit
    // which has access to the full component context (navMode, history, etc.).
    // Call snapshotPrefabGroupPose() / syncPrefabGroupDelta() from there instead.
  }

  /** Called by the component's dragging-changed=true handler to baseline the
   *  prefab group's pose so objectChange can compute incremental deltas. */
  snapshotPrefabGroupPose(): void {
    const pfbId = this.selectedPrefabInstanceId();
    if (!pfbId) return;
    const inst = this._prefabInstances.get(pfbId);
    if (!inst) return;
    this._pfbPrevPos.copy(inst.parentGroup.position);
    this._pfbPrevRotY = inst.parentGroup.rotation.y;
  }

  /** When TC is attached to a prefab's parentGroup, propagate the incremental
   *  position/rotation delta to every placed object in the group.
   *  Called from the component's objectChange handler. */
  syncPrefabGroupDelta(): void {
    const pfbId = this.selectedPrefabInstanceId();
    if (!pfbId) return;
    const inst = this._prefabInstances.get(pfbId);
    if (!inst) return;

    const newPos = inst.parentGroup.position;
    const newRotY = inst.parentGroup.rotation.y;
    const dPos = newPos.clone().sub(this._pfbPrevPos);
    const dRotY = newRotY - this._pfbPrevRotY;

    if (dPos.lengthSq() < 1e-10 && Math.abs(dRotY) < 1e-8) return;

    const pivot = this._pfbPrevPos.clone();

    for (const objId of inst.objectIds) {
      const p = this.placed.find((o) => o.id === objId);
      if (!p) continue;

      if (Math.abs(dRotY) > 1e-8) {
        // Rotate position around the old pivot point.
        const relX = p.root.position.x - pivot.x;
        const relZ = p.root.position.z - pivot.z;
        const cos = Math.cos(dRotY);
        const sin = Math.sin(dRotY);
        p.root.position.x = pivot.x + cos * relX - sin * relZ;
        p.root.position.z = pivot.z + sin * relX + cos * relZ;
        p.root.rotation.y += dRotY;
      }

      // Apply translation delta.
      p.root.position.add(dPos);
    }

    this._pfbPrevPos.copy(newPos);
    this._pfbPrevRotY = newRotY;
  }

  /** Build local-space collision-shape meshes from authored data and attach them to the object's root. */
  private buildCollisionShapeMeshes(
    shapes: BoundingShape[],
    parent: THREE.Group,
  ): THREE.Mesh[] {
    const unitCube = new THREE.BoxGeometry(1, 1, 1);
    const unitCapsule = new THREE.CapsuleGeometry(1, 1, 4, 8);
    const out: THREE.Mesh[] = [];

    for (const s of shapes) {
      const geo = isCapsule(s) ? unitCapsule : unitCube;
      // Fill is transparent (opacity 0) so it’s pickable but invisible.
      const fillMat = new THREE.MeshBasicMaterial({
        color: 0x4aa3ff,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geo, fillMat);
      mesh.renderOrder = 998;
      mesh.position.set(s.center[0], s.center[1], s.center[2]);
      mesh.quaternion.set(
        s.quaternion[0],
        s.quaternion[1],
        s.quaternion[2],
        s.quaternion[3],
      );

      if (isCapsule(s)) {
        const r = Math.max(0.001, s.radius);
        const h = Math.max(0, s.height);
        mesh.scale.set(r, (h + 2 * r) / 3, r);
      } else {
        mesh.scale.set(
          Math.max(0.001, s.halfExtents[0] * 2),
          Math.max(0.001, s.halfExtents[1] * 2),
          Math.max(0.001, s.halfExtents[2] * 2),
        );
      }

      // Wireframe edges — hidden by default, shown when the object is selected.
      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(geo),
        new THREE.LineBasicMaterial({
          color: 0x4aa3ff,
          transparent: true,
          opacity: 0.6,
          depthTest: false,
          visible: false,
        }),
      );
      edges.renderOrder = 999;
      edges.name = "collision-edges";
      mesh.add(edges);

      parent.add(mesh);
      out.push(mesh);
    }
    return out;
  }

  // ─── Spawning ─────────────────────────────────────────────────────────────────

  doSpawn(def: GameObject, point: THREE.Vector3, opts?: {
    rotationY?: number;
    scale?: [number, number, number];
    prefabInstanceId?: string;
    prefabInstanceName?: string;
    localOffset?: THREE.Vector3;
    parentGroupRotY?: number;
  }): void {
    const id =
      this._nextSpawnId ??
      "placed-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7);
    this._nextSpawnId = null;
    const color = def.defaultColor ?? "#ffffff";

    if (opts?.localOffset) {
      const cos = Math.cos(opts.parentGroupRotY ?? 0);
      const sin = Math.sin(opts.parentGroupRotY ?? 0);
      const ox = opts.localOffset.x;
      const oz = opts.localOffset.z;
      point = new THREE.Vector3(
        point.x + cos * ox - sin * oz,
        point.y + opts.localOffset.y,
        point.z + sin * ox + cos * oz,
      );
    }

    const root = new THREE.Group();
    root.position.set(point.x, point.y, point.z);
    if (opts?.rotationY) root.rotation.y = opts.rotationY;
    if (opts?.scale) root.scale.set(...opts.scale);

    let placed: PlacedObject;

    if (def.kind === "mesh" && def.type === "model" && def.modelUrl) {
      const picker = new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshBasicMaterial({
          color: 0x888888,
          wireframe: true,
          transparent: true,
          opacity: 0.4,
        }),
      );
      picker.position.y = 0.5;
      picker.layers.enable(1);
      root.add(picker);
      placed = {
        id,
        defId: def.id,
        type: def.type,
        category: def.category,
        kind: def.kind,
        name: def.name,
        root,
        picker,
        mesh: picker,
        color,
        textureId: null,
        intensity: 1.5,
        rimLight: false,
        rimColor: "#ffffff",
        rimIntensity: 0.8,
        shadow: false,
        shadowColor: "#000000",
        shadowDirection: 0,
        shadowOpacity: 0.5,
        shadowDistance: 1.5,
        shadowBlur: 0,
        shadowBaked: false,
        shadowAutoDirection: false,
        shadowLightId: null,
        prefabInstanceId: opts?.prefabInstanceId,
        prefabInstanceName: opts?.prefabInstanceName,
      };
      this.sceneService.scene.add(root);
      this.placed.push(placed);
      this.refreshPlacedList();
      this.selectObject(id);
      this.sceneService.hasChanges.set(true);
      this.loadGltfIntoPlaced(placed, def.modelUrl);
      return;
    } else if (def.kind === "mesh") {
      const size = 0.6;
      const geo =
        def.type === "cube"
          ? new THREE.BoxGeometry(size, size, size)
          : new THREE.SphereGeometry(size / 2, 16, 16);
      const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(color),
        roughness: 0.5,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.y = size / 2;
      mesh.castShadow = true;
      mesh.layers.enable(1);
      root.add(mesh);
      placed = {
        id,
        defId: def.id,
        type: def.type,
        category: def.category,
        kind: def.kind,
        name: def.name,
        root,
        picker: mesh,
        mesh,
        color,
        textureId: def.textureId ?? null,
        intensity: 1.5,
        rimLight: false,
        rimColor: "#ffffff",
        rimIntensity: 0.8,
        shadow: false,
        shadowColor: "#000000",
        shadowDirection: 0,
        shadowOpacity: 0.5,
        shadowDistance: 1.5,
        shadowBlur: 0,
        shadowBaked: false,
      };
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
        new THREE.MeshBasicMaterial({
          color: lightColor,
          wireframe: true,
          transparent: true,
          opacity: 0.9,
        }),
      );
      picker.position.copy((light as THREE.Object3D).position);
      picker.layers.enable(1);
      root.add(picker);
      placed = {
        id,
        defId: def.id,
        type: def.type,
        category: def.category,
        kind: def.kind,
        name: def.name,
        root,
        picker,
        light,
        color,
        textureId: null,
        intensity: defaultIntensity,
        lightRange: 12,
        rimLight: false,
        rimColor: "#ffffff",
        rimIntensity: 0.8,
        shadow: false,
        shadowColor: "#000000",
        shadowDirection: 0,
        shadowOpacity: 0.5,
        shadowDistance: 1.5,
        shadowBlur: 0,
        shadowBaked: false,
        shadowAutoDirection: false,
        shadowLightId: null,
      };
    } else if (def.kind === "camera") {
      // Camera glyph: a small body box + a triangular lens pointing along −Z (look direction).
      const bodyGeo = new THREE.BoxGeometry(0.28, 0.18, 0.36);
      const lensGeo = new THREE.ConeGeometry(0.09, 0.22, 6);
      lensGeo.rotateX(Math.PI / 2);
      lensGeo.translate(0, 0, -0.29);
      const mat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(color),
        transparent: true,
        opacity: 0.85,
        depthTest: false,
      });
      const body = new THREE.Mesh(bodyGeo, mat);
      body.renderOrder = 999;
      const lens = new THREE.Mesh(lensGeo, mat.clone());
      lens.renderOrder = 999;
      root.add(body);
      root.add(lens);
      const picker = new THREE.Mesh(
        new THREE.SphereGeometry(0.25, 12, 8),
        new THREE.MeshBasicMaterial({
          color: new THREE.Color(color),
          wireframe: true,
          transparent: true,
          opacity: 0.5,
        }),
      );
      picker.layers.enable(1);
      root.add(picker);
      placed = {
        id,
        defId: def.id,
        type: def.type,
        category: def.category,
        kind: def.kind,
        name: def.name,
        root,
        picker,
        color,
        textureId: null,
        intensity: 1,
        rimLight: false,
        rimColor: "#ffffff",
        rimIntensity: 0.8,
        shadow: false,
        shadowColor: "#000000",
        shadowDirection: 0,
        shadowOpacity: 0.5,
        shadowDistance: 1.5,
        shadowBlur: 0,
        shadowBaked: false,
      };
    } else {
      const COUNT = 80;
      const positions = new Float32Array(COUNT * 3);
      for (let i = 0; i < COUNT; i++) {
        positions[i * 3] = (Math.random() - 0.5) * 0.8;
        positions[i * 3 + 1] = Math.random() * 0.8;
        positions[i * 3 + 2] = (Math.random() - 0.5) * 0.8;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      const mat = new THREE.PointsMaterial({
        color: new THREE.Color(color),
        size: 0.08,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
      });
      const points = new THREE.Points(geo, mat);
      points.layers.enable(1);
      root.add(points);
      const picker = new THREE.Mesh(
        new THREE.SphereGeometry(0.5, 10, 6),
        new THREE.MeshBasicMaterial({
          color: 0xffffff,
          wireframe: true,
          transparent: true,
          opacity: 0.15,
        }),
      );
      picker.position.set(0, 0.4, 0);
      picker.layers.enable(1);
      root.add(picker);
      placed = {
        id,
        defId: def.id,
        type: def.type,
        category: def.category,
        kind: def.kind,
        name: def.name,
        root,
        picker,
        particles: points,
        color,
        textureId: null,
        intensity: 1.5,
        rimLight: false,
        rimColor: "#ffffff",
        rimIntensity: 0.8,
        shadow: false,
        shadowColor: "#000000",
        shadowDirection: 0,
        shadowOpacity: 0.5,
        shadowDistance: 1.5,
        shadowBlur: 0,
        shadowBaked: false,
        shadowAutoDirection: false,
        shadowLightId: null,
        prefabInstanceId: opts?.prefabInstanceId,
        prefabInstanceName: opts?.prefabInstanceName,
      };
    }

    placed!.prefabInstanceId = opts?.prefabInstanceId;
    placed!.prefabInstanceName = opts?.prefabInstanceName;
    this.sceneService.scene.add(root);
    this.placed.push(placed!);
    this.refreshPlacedList();
    this.selectObject(id);
    this.sceneService.hasChanges.set(true);
  }

  doSpawnPrefabGroup(prefab: Prefab, dropPoint: THREE.Vector3, ghostRotY: number): string {
    const instanceId = `pfb-inst-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const parentGroup = new THREE.Group();
    parentGroup.position.copy(dropPoint);
    parentGroup.rotation.y = ghostRotY;
    this.sceneService.scene.add(parentGroup);

    const objectIds: string[] = [];
    for (const pObj of prefab.objects) {
      const def = this.registry.objects().find((o) => o.id === pObj.defId);
      if (!def) continue;
      const localPos = new THREE.Vector3(...pObj.position);
      const rotY = (pObj.rotation[1] * Math.PI) / 180;
      this._nextSpawnId = `placed-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      objectIds.push(this._nextSpawnId);
      this.doSpawn(def, dropPoint, {
        rotationY: rotY + ghostRotY,
        scale: pObj.scale,
        prefabInstanceId: instanceId,
        prefabInstanceName: prefab.name,
        localOffset: localPos,
        parentGroupRotY: ghostRotY,
      });
    }

    // Add visible CP indicator meshes to the parent group
    for (const cp of prefab.connectingPoints) {
      this._addCpIndicator(parentGroup, cp);
    }

    const instance: PlacedPrefabInstance = {
      id: instanceId,
      prefabId: prefab.id,
      name: prefab.name,
      objectIds,
      parentGroup,
      connectingPoints: prefab.connectingPoints,
    };
    this._prefabInstances.set(instanceId, instance);
    this.prefabInstanceList.update(() => [...this._prefabInstances.values()]);
    return instanceId;
  }

  private _addCpIndicator(parentGroup: THREE.Group, cp: PrefabConnectingPoint): void {
    const CP_COLOR = 0xff8800;
    const group = new THREE.Group();
    group.position.set(...cp.position);
    group.userData["cpIndicator"] = true;

    const mat = new THREE.MeshStandardMaterial({
      color: CP_COLOR,
      emissive: new THREE.Color(CP_COLOR),
      emissiveIntensity: 0.5,
    });

    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.25, 0.03, 8, 24), mat);
    ring.rotation.x = Math.PI / 2;
    group.add(ring);

    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.4, 8), mat);
    shaft.position.y = 0.2;
    group.add(shaft);

    const head = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.18, 8), mat);
    head.position.y = 0.49;
    group.add(head);

    const dir = new THREE.Vector3(...cp.direction).normalize();
    if (dir.lengthSq() > 0.01) {
      group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    }

    parentGroup.add(group);
  }

  getPrefabInstance(instanceId: string): PlacedPrefabInstance | undefined {
    return this._prefabInstances.get(instanceId);
  }

  removePrefabInstance(instanceId: string): void {
    const inst = this._prefabInstances.get(instanceId);
    if (!inst) return;

    // Detach TC before removing the group so TransformControls stops
    // trying to update an object no longer in the scene graph.
    const tc = this.sceneService.transformControls;
    if (tc && (tc as any).object === inst.parentGroup) {
      tc.detach();
      tc.getHelper().visible = false;
    }
    if (this.selectedPrefabInstanceId() === instanceId) {
      this.selectedPrefabInstanceId.set(null);
    }

    for (const objId of inst.objectIds) {
      this.deleteObject(objId);
    }
    this.sceneService.scene.remove(inst.parentGroup);
    this._prefabInstances.delete(instanceId);
    this.prefabInstanceList.update(() => [...this._prefabInstances.values()]);
  }

  async loadGltfIntoPlaced(placed: PlacedObject, url: string): Promise<void> {
    try {
      const loader = new GLTFLoader();
      const encodedUrl = url
        .split("/")
        .map((seg) => encodeURIComponent(seg))
        .join("/");
      this.spawnProgress.set(0);
      const gltf = await new Promise<{
        scene: THREE.Group;
        animations: THREE.AnimationClip[];
      }>((resolve, reject) =>
        loader.load(
          encodedUrl,
          resolve as any,
          (event: ProgressEvent) => {
            if (event.total > 0) {
              this.spawnProgress.set(
                Math.round((event.loaded / event.total) * 100),
              );
            }
          },
          reject,
        ),
      );
      const model = gltf.scene;
      model.traverse((node: THREE.Object3D) => {
        if ((node as THREE.Mesh).isMesh) {
          (node as THREE.Mesh).castShadow = true;
          (node as THREE.Mesh).receiveShadow = true;
          node.layers.enable(1);
        }
      });
      this.fixMaterialTransparency(model);
      placed.root.remove(placed.picker);
      placed.root.add(model);
      placed.root.updateWorldMatrix(true, false);
      const box = new THREE.Box3().setFromObject(model);
      const size = new THREE.Vector3();
      const center = new THREE.Vector3();
      box.getSize(size);
      box.getCenter(center);
      placed.root.worldToLocal(center); // box is world-space; convert to root-local
      placed.modelSize = size.clone();
      const picker = new THREE.Mesh(
        new THREE.BoxGeometry(
          Math.max(size.x, 0.1),
          Math.max(size.y, 0.1),
          Math.max(size.z, 0.1),
        ),
        new THREE.MeshBasicMaterial({ visible: false }),
      );
      picker.position.copy(center);
      placed.root.add(picker);
      placed.picker = picker;
      placed.mesh = picker;
      placed.modelGroup = model;

      // Detect bones / rig
      let hasBones = false;
      model.traverse((node: THREE.Object3D) => {
        if (
          (node as THREE.Bone).isBone ||
          (node as THREE.SkinnedMesh).isSkinnedMesh
        )
          hasBones = true;
      });
      placed.hasRig = hasBones;
      // Invalidate the selectedHasRig computed now that detection is done.
      this.rigDetectionVersion.update((v) => v + 1);

      // Extract embedded animations
      if (gltf.animations && gltf.animations.length > 0) {
        placed.modelAnimations = gltf.animations.map(
          (a) => a.name || "unnamed",
        );
      }

      // Fused clips (layered) take precedence, then a single prop clip, then an
      // external pack, then embedded.
      if (placed.fusedAnimationIds?.length) {
        await this.playFusedAnimations(placed, model);
      } else if (placed.propAnimationId) {
        await this.playPropAnimation(placed, model);
      } else if (placed.animationId) {
        const entry = this.registry
          .animations()
          .find((a) => a.id === placed.animationId);
        if (entry) {
          try {
            const animLoader = new GLTFLoader();
            const encodedAnimUrl = entry.url
              .split("/")
              .map((seg) => encodeURIComponent(seg))
              .join("/");
            const animGltf = await new Promise<{
              scene: THREE.Group;
              animations: THREE.AnimationClip[];
            }>((resolve, reject) =>
              animLoader.load(
                encodedAnimUrl,
                resolve as any,
                undefined,
                reject,
              ),
            );
            if (animGltf.animations.length > 0) {
              placed.mixer = new THREE.AnimationMixer(model);
              placed.clips = animGltf.animations.map((c) =>
                retargetClip(model, c),
              );
              if (placed.animationClip) {
                const clip = placed.clips.find(
                  (a) => a.name === placed.animationClip,
                );
                if (clip)
                  placed.mixer
                    .clipAction(clip)
                    .reset()
                    .setLoop(THREE.LoopRepeat, Infinity)
                    .play();
              }
            }
          } catch (err) {
            console.warn(
              "[Editor] Failed to load animation pack on load",
              entry.url,
              err,
            );
          }
        }
      } else if (gltf.animations && gltf.animations.length > 0) {
        placed.clips = gltf.animations;
        placed.mixer = new THREE.AnimationMixer(model);
        if (placed.animationClip) {
          const clip = gltf.animations.find(
            (a) => a.name === placed.animationClip,
          );
          if (clip) placed.mixer.clipAction(clip).play();
        }
      }

      // Load custom collision shapes (boxes/capsules) if the model has a `.collision.json`.
      const collisionUrl = encodedUrl.replace(/\.gltf$/, ".collision.json");
      fetch(collisionUrl)
        .then((r) => (r.ok ? (r.json() as Promise<CollisionFile>) : null))
        .then((data) => {
          if (data?.boxes?.length) {
            placed.collisionShapes = this.buildCollisionShapeMeshes(
              data.boxes,
              placed.root,
            );
          }
        })
        .catch(() => {
          /* no collision file — ignore */
        });

      this.refreshPlacedList();
    } catch (err) {
      console.warn("[Editor] Failed to load model", url, err);
    } finally {
      this.spawnProgress.set(null);
    }
  }

  spawnDefaultLight(): void {
    const def = this.registry.objects().find((o) => o.type === "light-point");
    if (!def) return;
    const color = def.defaultColor ?? "#ffffff";
    const root = new THREE.Group();
    root.position.set(0, 0, 0);
    // Omni (point) light with infinite distance — distance 0 means no falloff cutoff.
    const light = new THREE.PointLight(new THREE.Color(color), 1.0, 0, 1.4);
    light.position.set(0, 3, 0);
    root.add(light);
    const picker = new THREE.Mesh(
      new THREE.SphereGeometry(0.25, 12, 8),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(color),
        wireframe: true,
        transparent: true,
        opacity: 0.9,
      }),
    );
    picker.position.copy(light.position);
    root.add(picker);
    const placed: PlacedObject = {
      id: "placed-default-light",
      defId: def.id,
      type: def.type,
      category: def.category,
      kind: def.kind,
      name: "Default Light",
      root,
      picker,
      light,
      color,
      textureId: null,
      intensity: 1.0,
      lightRange: 0,
      rimLight: false,
      rimColor: "#ffffff",
      rimIntensity: 0.8,
      shadow: false,
      shadowColor: "#000000",
      shadowDirection: 0,
      shadowOpacity: 0.5,
      shadowDistance: 1.5,
      shadowBlur: 0,
      shadowBaked: false,
    };
    this.sceneService.scene.add(root);
    this.placed.push(placed);
    this.refreshPlacedList();
    this.selectObject(null);
    this.sceneService.hasChanges.set(false);
  }

  // ─── Raycasting ──────────────────────────────────────────────────────────────

  raycastTerrain(e: MouseEvent): THREE.Vector3 | null {
    if (!this.sceneService.camera) return null;
    this.sceneService.setMouse(e);
    this.sceneService.raycaster.setFromCamera(
      this.sceneService.mouse,
      this.sceneService.camera,
    );
    const hits = this.sceneService.raycaster.intersectObjects(
      this.tilesService.allTiles().map((t) => t.mesh),
      false,
    );
    return hits.length ? hits[0].point.clone() : null;
  }

  tryPickPlaced(e: MouseEvent): boolean {
    if (!this.sceneService.camera) return false;
    this.sceneService.setMouse(e);
    this.sceneService.raycaster.setFromCamera(
      this.sceneService.mouse,
      this.sceneService.camera,
    );
    const targets = this.placed.flatMap((p) =>
      p.collisionShapes?.length ? p.collisionShapes : [p.picker],
    );
    const hits = this.sceneService.raycaster.intersectObjects(targets, false);
    if (!hits.length) return false;
    const found = this.placed.find((p) => {
      if (p.collisionShapes?.length)
        return p.collisionShapes.includes(hits[0].object as THREE.Mesh);
      return p.picker === hits[0].object;
    });
    if (found) {
      this.selectObject(found.id);
      return true;
    }
    return false;
  }

  tryTogglePickPlaced(e: MouseEvent): boolean {
    if (!this.sceneService.camera) return false;
    this.sceneService.setMouse(e);
    this.sceneService.raycaster.setFromCamera(
      this.sceneService.mouse,
      this.sceneService.camera,
    );
    const targets = this.placed.flatMap((p) =>
      p.collisionShapes?.length ? p.collisionShapes : [p.picker],
    );
    const hits = this.sceneService.raycaster.intersectObjects(targets, false);
    if (!hits.length) return false;
    const found = this.placed.find((p) => {
      if (p.collisionShapes?.length)
        return p.collisionShapes.includes(hits[0].object as THREE.Mesh);
      return p.picker === hits[0].object;
    });
    if (found) {
      this.toggleSelectObject(found.id);
      return true;
    }
    return false;
  }

  /** Non-selecting lookup of the placed object under the cursor (for hover). */
  pickPlacedAt(e: MouseEvent): { id: string; name: string } | null {
    if (!this.sceneService.camera) return null;
    this.sceneService.setMouse(e);
    this.sceneService.raycaster.setFromCamera(
      this.sceneService.mouse,
      this.sceneService.camera,
    );
    const targets = this.placed.flatMap((p) =>
      p.collisionShapes?.length ? p.collisionShapes : [p.picker],
    );
    const hits = this.sceneService.raycaster.intersectObjects(targets, false);
    if (!hits.length) return null;
    const found = this.placed.find((p) => {
      if (p.collisionShapes?.length)
        return p.collisionShapes.includes(hits[0].object as THREE.Mesh);
      return p.picker === hits[0].object;
    });
    return found ? { id: found.id, name: found.name } : null;
  }

  // ─── Selection ───────────────────────────────────────────────────────────────

  selectObject(id: string | null): void {
    // If the target object belongs to a prefab instance that already exists in the
    // scene, redirect to whole-group selection instead of selecting one prop.
    if (id) {
      const p = this.placed.find((o) => o.id === id);
      if (p?.prefabInstanceId && this._prefabInstances.has(p.prefabInstanceId)) {
        this.onObjectSelected?.(null);
        this.selectedIds.set(new Set());
        this.updateSelectionHelper();
        this.selectPrefabInstance(p.prefabInstanceId);
        return;
      }
    }

    this.onObjectSelected?.(id);
    // Selecting a regular object (or nothing) always clears prefab-instance selection.
    this.selectedPrefabInstanceId.set(null);
    this.selectedIds.set(id ? new Set([id]) : new Set());
    this.updateSelectionHelper();
    this.updateGizmoAttachment(this.selectedId(), null);
  }

  toggleSelectObject(id: string): void {
    const next = new Set(this.selectedIds());
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
      this.onObjectSelected?.(id);
    }
    this.selectedIds.set(next);
    this.updateSelectionHelper();
    this.updateGizmoAttachment(this.selectedId(), null);
  }

  clearSelection(): void {
    this.selectedIds.set(new Set());
    this.selectedPrefabInstanceId.set(null);
    this.updateSelectionHelper();
    this.updateGizmoAttachment(null, null);
  }

  /** Attach the transform gizmo to the prefab instance's parentGroup so the
   *  whole group (all props + CP indicators) moves / rotates together. */
  selectPrefabInstance(instanceId: string): void {
    const inst = this._prefabInstances.get(instanceId);
    if (!inst) return;

    // Clear regular object selection first.
    this.selectedIds.set(new Set());
    this.updateSelectionHelper();
    this.onObjectSelected?.(null);

    this.selectedPrefabInstanceId.set(instanceId);

    // Initialise delta-tracking state.
    this._pfbPrevPos.copy(inst.parentGroup.position);
    this._pfbPrevRotY = inst.parentGroup.rotation.y;

    // Attach TC to the parentGroup (which already holds the CP indicators).
    const tc = this.sceneService.transformControls;
    if (tc) {
      tc.attach(inst.parentGroup);
      tc.getHelper().visible = true;
    }
  }

  setGizmoMode(mode: GizmoMode): void {
    this.gizmoMode.set(mode);
    this.sceneService.transformControls?.setMode(mode);
  }

  updateGizmoAttachment(
    objectId: string | null,
    spawnerId: string | null,
  ): void {
    const tc = this.sceneService.transformControls;
    if (!tc) return;
    const helper = tc.getHelper();

    if (spawnerId) {
      helper.visible = true;
      return; // spawner service handles its own attachment
    }

    const sel = objectId
      ? this.placed.find((p) => p.id === objectId)
      : undefined;
    if (sel && this.selectedIds().size === 1) {
      tc.attach(sel.root);
      helper.visible = true;
    } else {
      tc.detach();
      helper.visible = false;
    }
  }

  updateSelectionHelper(): void {
    for (const h of this.selectionHelpers) {
      this.sceneService.scene.remove(h);
      h.geometry.dispose();
    }
    this.selectionHelpers = [];

    // Show/hide collision-shape wireframes based on selection.
    const selectedSet = this.selectedIds();
    for (const p of this.placed) {
      if (!p.collisionShapes) continue;
      const isSelected = selectedSet.has(p.id);
      for (const mesh of p.collisionShapes) {
        const edges = mesh.getObjectByName("collision-edges") as
          | THREE.LineSegments
          | undefined;
        if (edges) {
          (edges.material as THREE.LineBasicMaterial).visible = isSelected;
        }
      }
    }

    for (const id of selectedSet) {
      const sel = this.placed.find((p) => p.id === id);
      if (!sel) continue;
      const helper = new THREE.BoxHelper(sel.root, 0x63b3ed);
      helper.update();
      this.sceneService.scene.add(helper);
      this.selectionHelpers.push(helper);
    }
  }

  // ─── Property updates ────────────────────────────────────────────────────────

  updateSelectedPosition(axis: "x" | "y" | "z", value: number): void {
    const sel = this.findSelected();
    if (!sel) return;
    sel.root.position[axis] = value;
    for (const h of this.selectionHelpers) h.update();
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
  }

  updateSelectedRotationDeg(axis: "x" | "y" | "z", degrees: number): void {
    const sel = this.findSelected();
    if (!sel) return;
    sel.root.rotation[axis] = (degrees * Math.PI) / 180;
    for (const h of this.selectionHelpers) h.update();
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
  }

  updateSelectedScale(axis: "x" | "y" | "z", value: number): void {
    const sel = this.findSelected();
    if (!sel) return;
    sel.root.scale[axis] = value;
    for (const h of this.selectionHelpers) h.update();
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
  }

  updateSelectedColor(hex: string): void {
    const sel = this.findSelected();
    if (!sel) return;
    const col = new THREE.Color(hex);
    if (sel.mesh)
      (sel.mesh.material as THREE.MeshStandardMaterial).color.copy(col);
    if (sel.light) sel.light.color.copy(col);
    if (sel.particles)
      (sel.particles.material as THREE.PointsMaterial).color.copy(col);
    if (sel.kind === "light")
      (sel.picker.material as THREE.MeshBasicMaterial).color.copy(col);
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
      (sel.mesh.material as THREE.MeshStandardMaterial).color.copy(
        new THREE.Color(tex.color),
      );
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

  /** Set the point-light range ("size of action"). No-op for non-point lights. */
  updateSelectedLightRange(value: number): void {
    const sel = this.findSelected();
    if (!sel || !sel.light || !(sel.light as THREE.PointLight).isPointLight)
      return;
    (sel.light as THREE.PointLight).distance = value;
    sel.lightRange = value;
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
  }

  updateSelectedLightType(type: "light-point" | "light-directional"): void {
    const sel = this.findSelected();
    if (!sel || sel.kind !== "light" || sel.type === type) return;

    // Remove old light.
    if (sel.light) {
      sel.root.remove(sel.light);
      sel.light.dispose();
    }
    // Remove old directional target if present.
    sel.root.children
      .filter(
        (c) =>
          c instanceof THREE.Object3D &&
          !(c as THREE.Mesh).isMesh &&
          c !== sel.picker,
      )
      .forEach((c) => sel.root.remove(c));

    const lightColor = new THREE.Color(sel.color);
    let newLight: THREE.Light;
    if (type === "light-point") {
      newLight = new THREE.PointLight(
        lightColor,
        sel.intensity,
        sel.lightRange ?? 12,
        1.4,
      );
      newLight.position.y = 1.2;
    } else {
      const dl = new THREE.DirectionalLight(lightColor, sel.intensity);
      dl.position.set(0, 3, 0);
      dl.target.position.set(0, 0, 0);
      sel.root.add(dl.target);
      newLight = dl;
    }
    sel.root.add(newLight);
    sel.light = newLight;
    sel.type = type;
    // Move picker to match new light position.
    sel.picker.position.copy((newLight as THREE.Object3D).position);
    for (const h of this.selectionHelpers) h.update();
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
  }

  updateSelectedRimLight(enabled: boolean): void {
    const sel = this.findSelected();
    if (!sel) return;
    sel.rimLight = enabled;
    if (enabled && !sel.rimLightObj) {
      sel.rimLightObj = buildRimLight(sel.rimColor, sel.rimIntensity);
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

  updateSelectedPhysic(_enabled: boolean): void { /* removed — use updateSelectedPhysicsPosition */ }

  updateSelectedPhysicWeight(_weight: number): void { /* removed — use updateSelectedPhysicsWeight */ }

  updateSelectedShadow(enabled: boolean): void {
    const sel = this.findSelected();
    if (!sel || sel.kind !== "mesh") return;
    sel.shadow = enabled;
    sel.root.traverse((node: THREE.Object3D) => {
      if ((node as THREE.Mesh).isMesh) {
        (node as THREE.Mesh).castShadow = enabled;
      }
    });
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
  }

  updateSelectedShadowBaked(baked: boolean): void {
    const sel = this.findSelected();
    if (!sel || sel.kind !== "mesh") return;
    sel.shadowBaked = baked;
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
  }

  /** Switch the shadow type between "simple" (spotlight) and "teardrop" (decal). */
  updateSelectedShadowType(type: "simple" | "teardrop"): void {
    const sel = this.findSelected();
    if (!sel || sel.kind !== "mesh") return;
    sel.shadowType = type;
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
  }

  updateSelectedShadowColor(hex: string): void {
    const sel = this.findSelected();
    if (!sel) return;
    sel.shadowColor = hex;
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
  }

  updateSelectedShadowDirection(deg: number): void {
    const sel = this.findSelected();
    if (!sel) return;
    sel.shadowDirection = deg;
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
  }

  updateSelectedShadowOpacity(value: number): void {
    const sel = this.findSelected();
    if (!sel) return;
    sel.shadowOpacity = value;
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
  }

  updateSelectedShadowDistance(value: number): void {
    const sel = this.findSelected();
    if (!sel) return;
    sel.shadowDistance = value;
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
  }

  updateSelectedShadowBlur(value: number): void {
    const sel = this.findSelected();
    if (!sel) return;
    sel.shadowBlur = value;
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
  }

  updateSelectedPhysicsPosition(enabled: boolean): void {
    const sel = this.findSelected();
    if (!sel) return;
    sel.physics = { ...sel.physics, position: enabled };
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
  }

  updateSelectedPhysicsRotation(enabled: boolean): void {
    const sel = this.findSelected();
    if (!sel) return;
    sel.physics = { ...sel.physics, rotation: enabled };
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
  }

  updateSelectedPhysicsWeight(weight: number): void {
    const sel = this.findSelected();
    if (!sel) return;
    sel.physics = { ...sel.physics, weight };
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
  }

  updateSelectedAnimationClip(clipName: string | null): void {
    const sel = this.findSelected();
    if (!sel) return;
    sel.animationClip = clipName ?? undefined;
    if (sel.mixer) {
      sel.mixer.stopAllAction();
      if (clipName && sel.clips) {
        const clip = sel.clips.find((c) => c.name === clipName);
        if (clip) {
          sel.mixer
            .clipAction(clip)
            .reset()
            .setLoop(THREE.LoopRepeat, Infinity)
            .play();
        }
      }
    }
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
  }

  /** Build + play a saved prop-tool clip on a model via the standard mixer. */
  private async playPropAnimation(
    placed: PlacedObject,
    model: THREE.Group,
  ): Promise<void> {
    if (!placed.propAnimationId) return;
    const anim = await this.propSvc.getAnimation(placed.propAnimationId);
    if (!anim) return;
    const clip = this.propSvc.toAnimationClip(anim);
    placed.mixer = new THREE.AnimationMixer(model);
    placed.clips = [clip];
    placed.mixer
      .clipAction(clip)
      .reset()
      .setLoop(THREE.LoopRepeat, Infinity)
      .play();
  }

  /**
   * Play several prop clips at once ("fused"). Each clip only carries tracks for
   * its own bones, so layering them on one mixer composes (e.g. walk + point).
   */
  private async playFusedAnimations(
    placed: PlacedObject,
    model: THREE.Group,
  ): Promise<void> {
    const ids = placed.fusedAnimationIds ?? [];
    if (!ids.length) return;
    const anims = await Promise.all(
      ids.map((id) => this.propSvc.getAnimation(id)),
    );
    const clips = anims
      .filter((a): a is NonNullable<typeof a> => !!a)
      .map((a) => this.propSvc.toAnimationClip(a));
    if (!clips.length) return;
    const mixer = new THREE.AnimationMixer(model);
    for (const clip of clips) {
      mixer.clipAction(clip).reset().setLoop(THREE.LoopRepeat, Infinity).play();
    }
    placed.mixer = mixer;
    placed.clips = clips;
  }

  /** Select a saved prop-tool animation as the object's playing animation. */
  async updateSelectedPropAnimation(
    propAnimationId: string | null,
  ): Promise<void> {
    const sel = this.findSelected();
    if (!sel) return;
    sel.propAnimationId = propAnimationId ?? undefined;
    // A prop clip is mutually exclusive with a registry pack.
    sel.animationId = undefined;
    sel.animationClip = undefined;
    if (sel.mixer) {
      sel.mixer.stopAllAction();
      sel.mixer = undefined;
      sel.clips = undefined;
    }
    const target = sel.modelGroup;
    if (propAnimationId && target) await this.playPropAnimation(sel, target);
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
  }

  async updateSelectedAnimationId(animationId: string | null): Promise<void> {
    const sel = this.findSelected();
    if (!sel) return;
    sel.animationId = animationId ?? undefined;
    sel.animationClip = undefined;
    sel.propAnimationId = undefined;
    if (sel.mixer) {
      sel.mixer.stopAllAction();
      sel.mixer = undefined;
      sel.clips = undefined;
    }
    if (animationId) {
      const entry = this.registry
        .animations()
        .find((a) => a.id === animationId);
      if (entry) {
        try {
          const loader = new GLTFLoader();
          const encodedUrl = entry.url
            .split("/")
            .map((seg) => encodeURIComponent(seg))
            .join("/");
          const gltf = await new Promise<{
            scene: THREE.Group;
            animations: THREE.AnimationClip[];
          }>((resolve, reject) =>
            loader.load(encodedUrl, resolve as any, undefined, reject),
          );
          if (gltf.animations.length > 0) {
            const target = sel.modelGroup ?? sel.root;
            sel.mixer = new THREE.AnimationMixer(target);
            sel.clips = gltf.animations.map((c) => retargetClip(target, c));
          }
        } catch (err) {
          console.warn(
            "[Editor] Failed to load animation pack",
            entry.url,
            err,
          );
        }
      }
    }
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
  }

  updateSelectedShadowAutoDirection(enabled: boolean): void {
    const sel = this.findSelected();
    if (!sel || sel.kind !== "mesh") return;
    sel.shadowAutoDirection = enabled;
    if (enabled && sel.shadowLightId) {
      this.recalcShadowDirectionFromLight(sel);
    }
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
  }

  updateSelectedShadowLightId(id: string | null): void {
    const sel = this.findSelected();
    if (!sel || sel.kind !== "mesh") return;
    sel.shadowLightId = id;
    if (sel.shadowAutoDirection && id) {
      this.recalcShadowDirectionFromLight(sel);
    }
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
  }

  private recalcShadowDirectionFromLight(p: PlacedObject): void {
    if (!p.shadowAutoDirection || !p.shadowLightId) return;
    const lightObj = this.placed.find((x) => x.id === p.shadowLightId);
    if (!lightObj || !lightObj.light) return;

    const objWorldPos = new THREE.Vector3();
    p.root.getWorldPosition(objWorldPos);
    let dirX: number, dirZ: number;

    if (lightObj.type === "light-point") {
      const lightWorldPos = new THREE.Vector3();
      lightObj.root.getWorldPosition(lightWorldPos);
      dirX = lightWorldPos.x - objWorldPos.x;
      dirZ = lightWorldPos.z - objWorldPos.z;
    } else {
      const d = new THREE.Vector3();
      (lightObj.light as THREE.DirectionalLight).getWorldDirection(d);
      dirX = -d.x;
      dirZ = -d.z;
    }

    let deg = (Math.atan2(dirX, dirZ) * 180) / Math.PI;
    if (deg < 0) deg += 360;
    p.shadowDirection = deg;
  }

  deleteSelected(): void {
    const ids = [...this.selectedIds()];
    if (!ids.length) return;
    for (const id of ids) {
      const obj = this.placed.find((p) => p.id === id);
      if (obj) {
        this.disposePlaced(obj);
      }
    }
    this.placed = this.placed.filter((p) => !this.selectedIds().has(p.id));
    this.selectedIds.set(new Set());
    this.updateSelectionHelper();
    this.updateGizmoAttachment(null, null);
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
  }

  deleteObject(id: string): void {
    const obj = this.placed.find((p) => p.id === id);
    if (!obj) return;
    this.disposePlaced(obj);
    this.placed = this.placed.filter((p) => p.id !== id);
    if (this.selectedIds().has(id)) {
      const next = new Set(this.selectedIds());
      next.delete(id);
      this.selectedIds.set(next);
      this.updateSelectionHelper();
      this.updateGizmoAttachment(this.selectedId(), null);
    }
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
      position: {
        x: p.root.position.x,
        y: p.root.position.y,
        z: p.root.position.z,
      },
      rotation: {
        x: p.root.rotation.x,
        y: p.root.rotation.y,
        z: p.root.rotation.z,
      },
      color: p.color,
      textureId: p.textureId,
      intensity: p.light ? p.light.intensity : p.intensity,
      lightRange: (p.light as THREE.PointLight)?.isPointLight
        ? (p.light as THREE.PointLight).distance
        : p.lightRange,
      rimLight: p.rimLight,
      rimColor: p.rimColor,
      rimIntensity: p.rimIntensity,
      shadow: p.shadow,
      shadowColor: p.shadowColor,
      shadowDirection: p.shadowDirection,
      shadowOpacity: p.shadowOpacity,
      shadowDistance: p.shadowDistance,
      shadowBaked: p.shadowBaked,
      shadowType: p.shadowType,
      shadowBlur: p.shadowBlur,
      shadowAutoDirection: p.shadowAutoDirection,
      shadowLightId: p.shadowLightId,
      animationId: p.animationId,
      animationClip: p.animationClip,
      propAnimationId: p.propAnimationId,
      fusedAnimationIds: p.fusedAnimationIds
        ? [...p.fusedAnimationIds]
        : undefined,
      modelAnimations: p.modelAnimations,
      scale: { x: p.root.scale.x, y: p.root.scale.y, z: p.root.scale.z },
      physics: p.physics,
      prefabInstanceId: p.prefabInstanceId,
      prefabInstanceName: p.prefabInstanceName,
    };
  }

  findSelected(): PlacedObject | undefined {
    const id = this.selectedId();
    return id ? this.placed.find((p) => p.id === id) : undefined;
  }

  disposePlaced(p: PlacedObject): void {
    this.sceneService.scene.remove(p.root);
    // Dispose collision-shape meshes explicitly so their edge geometries
    // (which are children) get cleaned up before the root traverse.
    if (p.collisionShapes) {
      for (const mesh of p.collisionShapes) {
        (mesh.material as THREE.Material).dispose();
        for (const child of mesh.children) {
          if ((child as THREE.LineSegments).isLine) {
            (child as THREE.LineSegments).geometry.dispose();
            (
              (child as THREE.LineSegments).material as THREE.Material
            ).dispose();
          }
        }
      }
      p.collisionShapes = undefined;
    }
    p.root.traverse((obj) => {
      if ((obj as THREE.Mesh).geometry) (obj as THREE.Mesh).geometry.dispose();
      const mat = (obj as THREE.Mesh).material;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else if (mat) (mat as THREE.Material).dispose();
    });
  }

  /** How many placed instances reference the given object definition. */
  countPlacedByDef(defId: string): number {
    return this.placed.filter((p) => p.defId === defId).length;
  }

  /** Remove every placed instance of the given definition from the scene. */
  removePlacedByDef(defId: string): void {
    const toRemove = this.placed.filter((p) => p.defId === defId);
    if (!toRemove.length) return;
    for (const p of toRemove) this.disposePlaced(p);
    this.placed = this.placed.filter((p) => p.defId !== defId);
    if (toRemove.some((p) => this.selectedIds().has(p.id))) {
      const remaining = new Set(this.selectedIds());
      for (const p of toRemove) remaining.delete(p.id);
      this.selectedIds.set(remaining);
      this.updateSelectionHelper();
      this.updateGizmoAttachment(this.selectedId(), null);
    }
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
  }

  // ─── History ─────────────────────────────────────────────────────────────────

  captureSnapshot(): PlacedObjectRecord[] {
    return this.placed.map((p) => this.captureRecord(p));
  }

  /** Serialize a single placed object to a record (transforms + all properties). */
  captureRecord(p: PlacedObject): PlacedObjectRecord {
    return {
      id: p.id,
      defId: p.defId,
      name: p.name,
      type: p.type,
      category: p.category,
      kind: p.kind,
      px: p.root.position.x,
      py: p.root.position.y,
      pz: p.root.position.z,
      rx: p.root.rotation.x,
      ry: p.root.rotation.y,
      rz: p.root.rotation.z,
      sx: p.root.scale.x,
      sy: p.root.scale.y,
      sz: p.root.scale.z,
      color: p.color,
      textureId: p.textureId,
      intensity: p.intensity,
      lightRange: p.lightRange,
      rimLight: p.rimLight,
      rimColor: p.rimColor,
      rimIntensity: p.rimIntensity,
      shadow: p.shadow,
      shadowColor: p.shadowColor,
      shadowDirection: p.shadowDirection,
      shadowOpacity: p.shadowOpacity,
      shadowDistance: p.shadowDistance,
      shadowBaked: p.shadowBaked,
      shadowType: p.shadowType,
      shadowBlur: p.shadowBlur,
      shadowAutoDirection: p.shadowAutoDirection,
      shadowLightId: p.shadowLightId,
      animationId: p.animationId,
      animationClip: p.animationClip,
      propAnimationId: p.propAnimationId,
      fusedAnimationIds: p.fusedAnimationIds
        ? [...p.fusedAnimationIds]
        : undefined,
      physicsPosition: p.physics?.position,
      physicsRotation: p.physics?.rotation,
      physicsWeight: p.physics?.weight,
    };
  }

  /**
   * Reconstruct a placed object from a record (spawns + restores transforms,
   * lights, shadows, animation). Used by undo-respawn and duplicate.
   */
  spawnFromRecord(r: PlacedObjectRecord): PlacedObject | null {
    const def = this.registry.objects().find((o) => o.id === r.defId);
    if (!def) return null;
    const point = new THREE.Vector3(r.px, r.py, r.pz);
    // Temporarily override id generation so the new object keeps the record id.
    this._nextSpawnId = r.id;
    this.doSpawn(def, point);
    this._nextSpawnId = null;
    const spawned = this.placed.find((p) => p.id === r.id);
    if (!spawned) return null;

    spawned.name = r.name;
    spawned.root.rotation.set(r.rx, r.ry, r.rz);
    spawned.root.scale.set(r.sx, r.sy, r.sz);
    spawned.color = r.color;
    spawned.textureId = r.textureId;
    spawned.shadow = r.shadow;
    if (r.shadow) {
      spawned.root.traverse((node: THREE.Object3D) => {
        if ((node as THREE.Mesh).isMesh) (node as THREE.Mesh).castShadow = true;
      });
    }
    spawned.shadowColor = r.shadowColor;
    spawned.shadowDirection = r.shadowDirection;
    spawned.shadowOpacity = r.shadowOpacity;
    spawned.shadowDistance = r.shadowDistance;
    spawned.shadowBlur = r.shadowBlur;
    spawned.shadowAutoDirection = r.shadowAutoDirection;
    spawned.shadowLightId = r.shadowLightId;
    spawned.shadowBaked = r.shadowBaked ?? false;
    spawned.shadowType = r.shadowType;
    spawned.animationId = r.animationId;
    spawned.animationClip = r.animationClip;
    spawned.propAnimationId = r.propAnimationId;
    spawned.fusedAnimationIds = r.fusedAnimationIds
      ? [...r.fusedAnimationIds]
      : undefined;
    if (r.physicsPosition || r.physicsRotation || r.physicsWeight != null) {
      spawned.physics = { position: r.physicsPosition, rotation: r.physicsRotation, weight: r.physicsWeight };
    }
    spawned.intensity = r.intensity;
    if (spawned.light) spawned.light.intensity = r.intensity;
    spawned.lightRange = r.lightRange;
    if (
      (spawned.light as THREE.PointLight)?.isPointLight &&
      r.lightRange != null
    ) {
      (spawned.light as THREE.PointLight).distance = r.lightRange;
    }
    spawned.rimLight = r.rimLight;
    spawned.rimColor = r.rimColor;
    spawned.rimIntensity = r.rimIntensity;
    if (spawned.rimLight) {
      spawned.rimLightObj = buildRimLight(
        spawned.rimColor,
        spawned.rimIntensity,
      );
      spawned.root.add(spawned.rimLightObj);
    }
    if (r.physicsPosition || r.physicsRotation || r.physicsWeight != null) {
      spawned.physics = { position: r.physicsPosition, rotation: r.physicsRotation, weight: r.physicsWeight };
    }
    return spawned;
  }

  /** Duplicate a placed object, offset slightly, with a "(n)" name suffix. */
  duplicateObject(id: string): string | null {
    const src = this.placed.find((p) => p.id === id);
    if (!src) return null;
    const rec = this.captureRecord(src);
    const dup: PlacedObjectRecord = {
      ...rec,
      id: "placed-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7),
      name: this.uniqueName(rec.name),
      // Keep the original's exact position/rotation/scale (no offset).
    };
    const spawned = this.spawnFromRecord(dup);
    if (!spawned) return null;
    this.updateSelectionHelper();
    this.refreshPlacedList();
    this.sceneService.hasChanges.set(true);
    return spawned.id;
  }

  /** Next free "Base (n)" name, stripping any existing "(n)" suffix first. */
  private uniqueName(name: string): string {
    const base = name.replace(/ \(\d+\)$/, "");
    const taken = new Set(this.placed.map((p) => p.name));
    let n = 1;
    while (taken.has(`${base} (${n})`)) n++;
    return `${base} (${n})`;
  }

  applyHistorySnapshot(records: PlacedObjectRecord[]): void {
    const recordMap = new Map(records.map((r) => [r.id, r]));
    const currentMap = new Map(this.placed.map((p) => [p.id, p]));

    // Remove objects not in the snapshot.
    for (const p of this.placed) {
      if (!recordMap.has(p.id)) this.disposePlaced(p);
    }
    this.placed = this.placed.filter((p) => recordMap.has(p.id));

    // Update existing objects' transforms and properties.
    for (const p of this.placed) {
      const r = recordMap.get(p.id)!;
      p.root.position.set(r.px, r.py, r.pz);
      p.root.rotation.set(r.rx, r.ry, r.rz);
      p.root.scale.set(r.sx, r.sy, r.sz);
      p.color = r.color;
      p.textureId = r.textureId;
      p.intensity = r.intensity;
      if (p.light) p.light.intensity = r.intensity;
      p.lightRange = r.lightRange;
      if ((p.light as THREE.PointLight)?.isPointLight && r.lightRange != null) {
        (p.light as THREE.PointLight).distance = r.lightRange;
      }
      p.rimLight = r.rimLight;
      p.rimColor = r.rimColor;
      p.rimIntensity = r.rimIntensity;
      p.shadow = r.shadow;
      p.shadowColor = r.shadowColor;
      p.shadowDirection = r.shadowDirection;
      p.shadowOpacity = r.shadowOpacity;
      p.shadowDistance = r.shadowDistance;
      p.shadowType = r.shadowType;
      p.shadowBlur = r.shadowBlur;
      p.shadowAutoDirection = r.shadowAutoDirection;
      p.shadowLightId = r.shadowLightId;
      p.animationId = r.animationId;
      p.animationClip = r.animationClip;
      p.propAnimationId = r.propAnimationId;
      p.fusedAnimationIds = r.fusedAnimationIds
        ? [...r.fusedAnimationIds]
        : undefined;
    }

    // Re-spawn objects that existed in snapshot but not current scene.
    for (const r of records) {
      if (currentMap.has(r.id)) continue;
      this.spawnFromRecord(r);
    }

    this.updateSelectionHelper();
    this.refreshPlacedList();
  }

  disposeAllPlaced(): void {
    for (const p of this.placed) this.disposePlaced(p);
    this.placed = [];
    for (const h of this.selectionHelpers) {
      this.sceneService.scene.remove(h);
      h.geometry.dispose();
    }
    this.selectionHelpers = [];
    this.selectedIds.set(new Set());
    this.updateGizmoAttachment(null, null);
    this.refreshPlacedList();
  }

  /** Update all animation mixers. Call once per frame from the editor loop. */
  updateAnimations(delta: number): void {
    for (const p of this.placed) {
      if (p.mixer) {
        p.mixer.update(delta);
      }
    }
  }

  /**
   * Public entry-point so the terrain-editor component can fix materials on
   * models loaded outside the normal spawn path (e.g. File > Open Prop).
   */
  fixModelMaterials(model: THREE.Group): void {
    this.fixMaterialTransparency(model);
  }

  /**
   * Safety-net for glTF models that were exported without alphaMode.
   * If a material has a texture but no alpha handling, enable alphaTest
   * so transparent pixels in the texture are discarded.
   */
  /**
   * Safety-net for textured glTF materials that FBX→glTF converters mis-flag.
   *
   * Two failure modes, both fixed by turning the material into an opaque
   * alpha-cutout (depthWrite on, hard alphaTest):
   *   • alphaMode omitted  → opaque material whose texture has alpha holes
   *     that never get discarded.
   *   • alphaMode "BLEND"  → material.transparent=true (so depthWrite=false),
   *     which on a solid mesh causes back/overlapping faces to blend in
   *     arbitrary draw order — the dark "Z-fighting" triangles on characters.
   *
   * Genuinely translucent materials (opacity < 1) are left untouched.
   */
  private fixMaterialTransparency(model: THREE.Group): void {
    model.traverse((node) => {
      const mesh = node as THREE.Mesh;
      if (mesh.isMesh && mesh.material) {
        const mats = Array.isArray(mesh.material)
          ? mesh.material
          : [mesh.material];
        for (const mat of mats) {
          const std = mat as THREE.MeshStandardMaterial;
          if (
            std.isMeshStandardMaterial &&
            std.map &&
            std.alphaTest === 0 &&
            std.opacity >= 1
          ) {
            std.transparent = false;
            std.depthWrite = true;
            std.alphaTest = 0.5;
            std.needsUpdate = true;
          }
        }
      }
    });
  }
}
