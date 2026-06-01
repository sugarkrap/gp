import * as THREE from "three";
import type { PropCamera } from "../../../../common/models/bounding-box.model";

/**
 * Pickable camera-mount markers for the prop-camera tool.
 *
 * Each camera gets a small frustum-shaped glyph (cone pointing forward + back
 * box body). The mesh is both the visual and the raycast target.
 * The group is added to propModelRef so positions are model-local.
 */
export class CameraOverlay {
  readonly group = new THREE.Group();

  private readonly meshes = new Map<string, THREE.Mesh>();
  private hoveredId: string | null = null;
  private selectedId: string | null = null;

  private static readonly COLOR_BASE = 0x44ccff;
  private static readonly COLOR_HOVER = 0xffffff;
  private static readonly COLOR_SELECTED = 0xff9900;

  private static readonly GEO = (() => {
    // Simple camera glyph: small box body + cone lens
    const body = new THREE.BoxGeometry(0.12, 0.08, 0.16);
    const lens = new THREE.ConeGeometry(0.06, 0.12, 6);
    lens.rotateX(Math.PI / 2);
    lens.translate(0, 0, -0.14);
    const merged = new THREE.BufferGeometry();
    // Merge the two geometries manually via vertices
    const bodyPos = body.attributes["position"] as THREE.BufferAttribute;
    const lensPos = lens.attributes["position"] as THREE.BufferAttribute;
    const combined = new Float32Array(bodyPos.count * 3 + lensPos.count * 3);
    combined.set(bodyPos.array as Float32Array, 0);
    combined.set(lensPos.array as Float32Array, bodyPos.count * 3);
    merged.setAttribute("position", new THREE.BufferAttribute(combined, 3));
    const bodyIdx = body.index ? body.index.array : null;
    const lensIdx = lens.index ? lens.index.array : null;
    if (bodyIdx && lensIdx) {
      const combined2 = new Uint16Array(bodyIdx.length + lensIdx.length);
      combined2.set(bodyIdx, 0);
      for (let i = 0; i < lensIdx.length; i++) {
        combined2[bodyIdx.length + i] = lensIdx[i] + bodyPos.count;
      }
      merged.setIndex(new THREE.BufferAttribute(combined2, 1));
    }
    body.dispose();
    lens.dispose();
    return merged;
  })();

  constructor() {
    this.group.renderOrder = 998;
  }

  setMarkers(cameras: ReadonlyArray<PropCamera>): void {
    const seen = new Set<string>();
    for (const cam of cameras) {
      seen.add(cam.id);
      let mesh = this.meshes.get(cam.id);
      if (!mesh) {
        mesh = this.createMesh(cam.id);
        this.meshes.set(cam.id, mesh);
        this.group.add(mesh);
      }
      mesh.position.set(cam.position[0], cam.position[1], cam.position[2]);
      if (cam.quaternion) {
        mesh.quaternion.set(
          cam.quaternion[0],
          cam.quaternion[1],
          cam.quaternion[2],
          cam.quaternion[3],
        );
      } else {
        mesh.quaternion.identity();
      }
      this.recolor(mesh, cam.id);
    }
    for (const [id, mesh] of [...this.meshes]) {
      if (seen.has(id)) continue;
      this.group.remove(mesh);
      this.disposeMesh(mesh);
      this.meshes.delete(id);
    }
  }

  pick(raycaster: THREE.Raycaster): string | null {
    const hit = raycaster.intersectObjects([...this.meshes.values()], false)[0];
    return hit ? ((hit.object.userData["camId"] as string) ?? null) : null;
  }

  setHover(id: string | null): void {
    if (id === this.hoveredId) return;
    const prev = this.hoveredId;
    this.hoveredId = id;
    if (prev) this.recolorById(prev);
    if (id) this.recolorById(id);
  }

  setSelected(id: string | null): void {
    if (id === this.selectedId) return;
    const prev = this.selectedId;
    this.selectedId = id;
    if (prev) this.recolorById(prev);
    if (id) this.recolorById(id);
  }

  setVisible(id: string, visible: boolean): void {
    const mesh = this.meshes.get(id);
    if (mesh) mesh.visible = visible;
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const mesh of this.meshes.values()) this.disposeMesh(mesh);
    this.meshes.clear();
  }

  private createMesh(id: string): THREE.Mesh {
    const mat = new THREE.MeshBasicMaterial({
      color: CameraOverlay.COLOR_BASE,
      transparent: true,
      opacity: 0.85,
      depthTest: false,
    });
    const mesh = new THREE.Mesh(CameraOverlay.GEO, mat);
    mesh.renderOrder = 999;
    mesh.userData["camId"] = id;
    return mesh;
  }

  private disposeMesh(mesh: THREE.Mesh): void {
    (mesh.material as THREE.Material).dispose();
  }

  private recolorById(id: string): void {
    const mesh = this.meshes.get(id);
    if (mesh) this.recolor(mesh, id);
  }

  private recolor(mesh: THREE.Mesh, id: string): void {
    const color =
      id === this.selectedId
        ? CameraOverlay.COLOR_SELECTED
        : id === this.hoveredId
          ? CameraOverlay.COLOR_HOVER
          : CameraOverlay.COLOR_BASE;
    (mesh.material as THREE.MeshBasicMaterial).color.setHex(color);
  }
}
