import * as THREE from "three";
import type { PropLight } from "../../../../common/models/prop-light.model";

/**
 * Pickable light markers for the prop-lighting tool.
 *
 * Point lights → small sphere (radius 0.1).
 * Directional lights → small sphere + downward arrow (cylinder).
 * The group is added to propModelRef so positions are model-local.
 */
export class LightOverlay {
  readonly group = new THREE.Group();

  private readonly meshes = new Map<string, THREE.Mesh>();
  private hoveredId: string | null = null;
  private selectedId: string | null = null;

  private static readonly COLOR_BASE = 0xffcc44;
  private static readonly COLOR_HOVER = 0xffffff;
  private static readonly COLOR_SELECTED = 0xff4400;

  private static readonly SPHERE_GEO = new THREE.SphereGeometry(0.1, 8, 6);
  private static readonly DIR_GEO = (() => {
    // Sphere + downward cylinder arrow for directional lights
    const sphere = new THREE.SphereGeometry(0.1, 8, 6);
    const arrow = new THREE.CylinderGeometry(0.02, 0.05, 0.25, 6);
    arrow.translate(0, -0.22, 0);
    const spherePos = sphere.attributes["position"] as THREE.BufferAttribute;
    const arrowPos = arrow.attributes["position"] as THREE.BufferAttribute;
    const combined = new Float32Array(spherePos.count * 3 + arrowPos.count * 3);
    combined.set(spherePos.array as Float32Array, 0);
    combined.set(arrowPos.array as Float32Array, spherePos.count * 3);
    const merged = new THREE.BufferGeometry();
    merged.setAttribute("position", new THREE.BufferAttribute(combined, 3));
    const sIdx = sphere.index ? sphere.index.array : null;
    const aIdx = arrow.index ? arrow.index.array : null;
    if (sIdx && aIdx) {
      const combined2 = new Uint16Array(sIdx.length + aIdx.length);
      combined2.set(sIdx, 0);
      for (let i = 0; i < aIdx.length; i++) {
        combined2[sIdx.length + i] = aIdx[i] + spherePos.count;
      }
      merged.setIndex(new THREE.BufferAttribute(combined2, 1));
    }
    sphere.dispose();
    arrow.dispose();
    return merged;
  })();

  constructor() {
    this.group.renderOrder = 998;
  }

  setMarkers(lights: ReadonlyArray<PropLight>): void {
    const seen = new Set<string>();
    for (const light of lights) {
      seen.add(light.id);
      let mesh = this.meshes.get(light.id);
      if (!mesh) {
        mesh = this.createMesh(light.id, light.type);
        this.meshes.set(light.id, mesh);
        this.group.add(mesh);
      }
      mesh.position.set(light.position[0], light.position[1], light.position[2]);
      this.recolor(mesh, light.id);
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
    return hit ? ((hit.object.userData["lightId"] as string) ?? null) : null;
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

  private createMesh(id: string, type: 'point' | 'directional'): THREE.Mesh {
    const geo = type === 'directional' ? LightOverlay.DIR_GEO : LightOverlay.SPHERE_GEO;
    const mat = new THREE.MeshBasicMaterial({
      color: LightOverlay.COLOR_BASE,
      transparent: true,
      opacity: 0.85,
      depthTest: false,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 999;
    mesh.userData["lightId"] = id;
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
        ? LightOverlay.COLOR_SELECTED
        : id === this.hoveredId
          ? LightOverlay.COLOR_HOVER
          : LightOverlay.COLOR_BASE;
    (mesh.material as THREE.MeshBasicMaterial).color.setHex(color);
  }
}
