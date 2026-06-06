import * as THREE from "three";
import type { PropMount } from "../../../../common/models/bounding-box.model";

/**
 * Pickable mount-anchor markers for the prop-mounting tool.
 *
 * Each mount gets a small diamond-shaped glyph (octahedron).
 * The mesh is both the visual and the raycast target.
 * The group is added to propModelRef so positions are model-local.
 */
export class MountOverlay {
  readonly group = new THREE.Group();

  private readonly meshes = new Map<string, THREE.Mesh>();
  private hoveredId: string | null = null;
  private selectedId: string | null = null;

  private static readonly COLOR_BASE = 0x88cc44;
  private static readonly COLOR_HOVER = 0xffffff;
  private static readonly COLOR_SELECTED = 0xff9900;

  private static readonly GEO = new THREE.OctahedronGeometry(0.1, 0);

  constructor() {
    this.group.renderOrder = 998;
  }

  setMarkers(mounts: ReadonlyArray<PropMount>): void {
    const seen = new Set<string>();
    for (const mount of mounts) {
      seen.add(mount.id);
      let mesh = this.meshes.get(mount.id);
      if (!mesh) {
        mesh = this.createMesh(mount.id);
        this.meshes.set(mount.id, mesh);
        this.group.add(mesh);
      }
      mesh.position.set(mount.position[0], mount.position[1], mount.position[2]);
      if (mount.quaternion) {
        mesh.quaternion.set(
          mount.quaternion[0],
          mount.quaternion[1],
          mount.quaternion[2],
          mount.quaternion[3],
        );
      } else {
        mesh.quaternion.identity();
      }
      this.recolor(mesh, mount.id);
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
    return hit ? ((hit.object.userData["mountId"] as string) ?? null) : null;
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
      color: MountOverlay.COLOR_BASE,
      transparent: true,
      opacity: 0.85,
      depthTest: false,
    });
    const mesh = new THREE.Mesh(MountOverlay.GEO, mat);
    mesh.renderOrder = 999;
    mesh.userData["mountId"] = id;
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
        ? MountOverlay.COLOR_SELECTED
        : id === this.hoveredId
          ? MountOverlay.COLOR_HOVER
          : MountOverlay.COLOR_BASE;
    (mesh.material as THREE.MeshBasicMaterial).color.setHex(color);
  }
}
