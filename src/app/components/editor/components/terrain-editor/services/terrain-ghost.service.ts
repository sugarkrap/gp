import { Injectable, inject } from "@angular/core";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { TerrainSceneService } from "./terrain-scene.service";
import type { GameObject } from "../../../../../common/models/game-object.model";
import type { Prefab } from "../../../../../common/models/prefab.model";

/**
 * Translucent "ghost" preview shown while drag-spawning an object into the
 * scene. Extracted from TerrainObjectsService — it owns only its own preview
 * group/cache and the scene reference.
 */
@Injectable()
export class TerrainGhostService {
  private readonly sceneService = inject(TerrainSceneService);

  private ghostGroup: THREE.Group | null = null;
  private readonly ghostCache = new Map<string, THREE.Group>();

  showGhost(def: GameObject): void {
    this.clearGhost();
    const root = new THREE.Group();
    const ghostMat = new THREE.MeshStandardMaterial({
      color: 0x8888ff,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    });

    if (def.kind === "mesh" && def.type === "model" && def.modelUrl) {
      // Show placeholder box immediately so the ghost is visible right away.
      const placeholder = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), ghostMat);
      placeholder.position.y = 0.5;
      root.add(placeholder);

      const cached = this.ghostCache.get(def.modelUrl);
      if (cached) {
        root.remove(placeholder);
        root.add(cached.clone());
      } else {
        const encodedUrl = def.modelUrl.split("/").map((s) => encodeURIComponent(s)).join("/");
        new GLTFLoader().loadAsync(encodedUrl).then((gltf) => {
          if (!this.ghostGroup) return;
          gltf.scene.traverse((node) => {
            if ((node as THREE.Mesh).isMesh) {
              (node as THREE.Mesh).material = ghostMat;
            }
          });
          this.ghostCache.set(def.modelUrl!, gltf.scene);
          root.remove(placeholder);
          root.add(gltf.scene.clone());
        }).catch(() => {});
      }
    } else if (def.kind === "mesh") {
      const size = 0.6;
      const geo = def.type === "cube"
        ? new THREE.BoxGeometry(size, size, size)
        : new THREE.SphereGeometry(size / 2, 16, 16);
      const mesh = new THREE.Mesh(geo, ghostMat);
      mesh.position.y = size / 2;
      root.add(mesh);
    }

    this.sceneService.scene.add(root);
    this.ghostGroup = root;
  }

  showPrefabGhost(prefab: Prefab): void {
    this.clearGhost();
    const root = new THREE.Group();
    const ghostMat = new THREE.MeshStandardMaterial({
      color: 0xffaa00,
      transparent: true,
      opacity: 0.35,
      depthWrite: false,
    });
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.2, 1.2), ghostMat);
    body.position.y = 0.6;
    root.add(body);

    // Add CP indicators so the user can see which connector will snap.
    const CP_COLOR = 0xff8800;
    const cpMat = new THREE.MeshStandardMaterial({
      color: CP_COLOR,
      emissive: new THREE.Color(CP_COLOR),
      emissiveIntensity: 0.6,
    });
    for (const cp of prefab.connectingPoints) {
      const cpGroup = new THREE.Group();
      cpGroup.position.set(...cp.position);

      cpGroup.add(Object.assign(
        new THREE.Mesh(new THREE.TorusGeometry(0.25, 0.03, 8, 24), cpMat),
        { rotation: new THREE.Euler(Math.PI / 2, 0, 0) },
      ));
      const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.4, 8), cpMat);
      shaft.position.y = 0.2;
      cpGroup.add(shaft);
      const head = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.18, 8), cpMat);
      head.position.y = 0.49;
      cpGroup.add(head);

      const dir = new THREE.Vector3(...cp.direction).normalize();
      if (dir.lengthSq() > 0.01) {
        cpGroup.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
      }
      root.add(cpGroup);
    }

    this.sceneService.scene.add(root);
    this.ghostGroup = root;
  }

  moveGhost(pos: THREE.Vector3): void {
    if (this.ghostGroup) this.ghostGroup.position.copy(pos);
  }

  rotateGhostY(deltaRad: number): void {
    if (this.ghostGroup) this.ghostGroup.rotation.y += deltaRad;
  }

  ghostRotationY(): number {
    return this.ghostGroup?.rotation.y ?? 0;
  }

  clearGhost(): void {
    if (!this.ghostGroup) return;
    this.sceneService.scene.remove(this.ghostGroup);
    this.ghostGroup.traverse((obj) => {
      if ((obj as THREE.Mesh).geometry) (obj as THREE.Mesh).geometry.dispose();
      const mat = (obj as THREE.Mesh).material;
      if (Array.isArray(mat)) mat.forEach((m) => (m as THREE.Material).dispose());
      else if (mat) (mat as THREE.Material).dispose();
    });
    this.ghostGroup = null;
  }
}
