import { Injectable, inject } from "@angular/core";
import * as THREE from "three";
import { GameEntitiesService } from "./game-entities.service";

/**
 * Controls per-node camera visibility and shadow casting on spawned models,
 * independently — so e.g. an FPS head can be hidden from the camera while still
 * casting a shadow. Extracted from ThreeService to keep it an orchestrator.
 */
@Injectable({ providedIn: "root" })
export class ModelVisibilityService {
  private readonly entitiesSvc = inject(GameEntitiesService);

  /** Cache of bone → skinned meshes it dominates (keyed by group uuid + node). */
  private readonly _headMeshCache = new Map<string, THREE.SkinnedMesh[]>();

  /**
   * Set a model node's camera visibility and shadow casting independently.
   *
   * - `visible`            → normal rendering.
   * - `!visible && shadow` → invisible to the camera but still casts a shadow
   *   (material `colorWrite`/`depthWrite` off; mesh stays in the shadow pass).
   * - `!visible && !shadow` → fully hidden.
   *
   * For a renderable mesh (or a node with child meshes) all three states work.
   * For a *bone* whose geometry is skinned to it, we target the mesh(es)
   * predominantly weighted to that bone (e.g. a discrete "Face" mesh) so the
   * shadow-only path keeps working. If no such mesh is isolatable (one shared
   * body+head mesh), the bone is collapsed to hide it and the shadow can't be
   * preserved there.
   */
  setNodeVisibility(
    modelName: string,
    nodeName: string,
    visible: boolean,
    shadow: boolean,
  ): void {
    const group = this.entitiesSvc.findGroupByName(modelName);
    if (!group) {
      console.warn(`[set] model '${modelName}' not found in the scene.`);
      return;
    }
    const node = group.getObjectByName(nodeName);
    if (!node) {
      console.warn(`[set] node '${nodeName}' not found on '${modelName}'.`);
      return;
    }

    const meshes: THREE.Mesh[] = [];
    node.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
    });

    if (meshes.length > 0) {
      for (const mesh of meshes) this._applyMeshVisibility(mesh, visible, shadow);
    } else if ((node as THREE.Bone).isBone) {
      const headMeshes = this._meshesForBone(group, nodeName, node as THREE.Bone);
      if (headMeshes.length > 0) {
        node.scale.setScalar(1); // undo any legacy collapse
        for (const mesh of headMeshes) {
          this._applyMeshVisibility(mesh, visible, shadow);
        }
      } else {
        node.scale.setScalar(visible ? 1 : 0);
        if (!visible && shadow) {
          console.warn(
            `[set] '${modelName}/${nodeName}' is a skinned bone with no ` +
              `isolatable mesh; hiding it also removes its shadow.`,
          );
        }
      }
    } else {
      node.visible = visible;
    }
  }

  /**
   * Skinned meshes whose vertex weights are MAJORITY-bound to `bone` or its
   * descendant bones — i.e. meshes that "belong" to that bone (a head/face/hair
   * mesh for the head bone). Used so hiding a bone can target a discrete mesh
   * (preserving shadows) rather than collapsing the bone.
   */
  private _meshesForBone(
    group: THREE.Object3D,
    nodeName: string,
    bone: THREE.Bone,
  ): THREE.SkinnedMesh[] {
    const cacheKey = `${group.uuid}/${nodeName}`;
    const cached = this._headMeshCache.get(cacheKey);
    if (cached) return cached;

    const subtree = new Set<THREE.Object3D>();
    bone.traverse((o) => {
      if ((o as THREE.Bone).isBone) subtree.add(o);
    });

    const result: THREE.SkinnedMesh[] = [];
    group.traverse((o) => {
      const sm = o as THREE.SkinnedMesh;
      if (!sm.isSkinnedMesh || !sm.skeleton) return;
      const si = sm.geometry.getAttribute("skinIndex");
      const sw = sm.geometry.getAttribute("skinWeight");
      if (!si || !sw) return;
      const bones = sm.skeleton.bones;
      let total = 0;
      let inSubtree = 0;
      for (let v = 0; v < si.count; v++) {
        for (let k = 0; k < 4; k++) {
          const w = sw.getComponent(v, k);
          if (w <= 0.0001) continue;
          total += w;
          if (subtree.has(bones[si.getComponent(v, k)])) inSubtree += w;
        }
      }
      if (total > 0 && inSubtree / total > 0.5) result.push(sm);
    });

    this._headMeshCache.set(cacheKey, result);
    if (result.length) {
      console.info(
        `[set] '${nodeName}' → mesh(es): ${result
          .map((m) => m.name || "(unnamed)")
          .join(", ")}`,
      );
    }
    return result;
  }

  private _applyMeshVisibility(
    mesh: THREE.Mesh,
    visible: boolean,
    shadow: boolean,
  ): void {
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    if (visible) {
      mesh.visible = true;
      mesh.castShadow = true;
      for (const m of mats) {
        m.colorWrite = true;
        m.depthWrite = true;
      }
    } else if (shadow) {
      // Invisible to the camera (no color, no depth occlusion) but still drawn
      // into the shadow map (which uses a depth material, ignoring these flags).
      mesh.visible = true;
      mesh.castShadow = true;
      for (const m of mats) {
        m.colorWrite = false;
        m.depthWrite = false;
      }
    } else {
      mesh.visible = false;
    }
  }
}
