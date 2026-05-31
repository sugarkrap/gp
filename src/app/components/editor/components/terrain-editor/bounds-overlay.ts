import * as THREE from "three";
import type { BoundingBoxData } from "../../../../common/models/bounding-box.model";

/**
 * Pickable wireframe-box overlay for the prop scene's Bounding tool.
 *
 * Each authored OBB gets one Three.js Mesh (a unit cube scaled to the box's
 * half-extents) so the same mesh is both the visual + the raycast target.
 * Geometry is shared; only material/transform vary per box. Selection and
 * hover are recolours; the actual transform gizmo is attached by the editor
 * to a separate holder Object3D the editor places at the selected box.
 */
export class BoundsOverlay {
  readonly group = new THREE.Group();

  private readonly meshes = new Map<string, THREE.Mesh>();
  /** Shared unit-cube geometry; per-box scale = halfExtents × 2. */
  private static readonly UNIT_CUBE = new THREE.BoxGeometry(1, 1, 1);

  /** Tunable: tag of edge thickness as a fraction of camera distance. */
  private static readonly LINE_OPACITY = 0.85;
  private static readonly FILL_OPACITY = 0.08;

  private hoveredId: string | null = null;
  private selectedId: string | null = null;

  private static readonly COLOR_BASE = 0xffd24a;
  private static readonly COLOR_HOVER = 0xffffff;
  private static readonly COLOR_SELECTED = 0x4aa3ff;

  constructor() {
    this.group.renderOrder = 998;
  }

  /** Sync the overlay's meshes to the supplied list of boxes (creates/removes). */
  setBoxes(boxes: ReadonlyArray<BoundingBoxData>): void {
    const seen = new Set<string>();
    for (const b of boxes) {
      seen.add(b.id);
      let mesh = this.meshes.get(b.id);
      if (!mesh) {
        mesh = this.createMesh(b.id);
        this.meshes.set(b.id, mesh);
        this.group.add(mesh);
      }
      this.applyTransform(mesh, b);
      this.recolor(mesh, b.id);
    }
    // Remove meshes whose boxes have been deleted.
    for (const [id, mesh] of [...this.meshes]) {
      if (seen.has(id)) continue;
      this.disposeMesh(mesh);
      this.meshes.delete(id);
    }
  }

  /** Return the box id under the cursor (raycast hit on any box mesh), or null. */
  pick(raycaster: THREE.Raycaster): string | null {
    const meshes = [...this.meshes.values()];
    const hit = raycaster.intersectObjects(meshes, false)[0];
    return hit ? (hit.object.userData["boxId"] as string) ?? null : null;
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

  /** Hide the box for `id` (used while a gizmo holder is owning its transform). */
  setVisible(id: string, visible: boolean): void {
    const mesh = this.meshes.get(id);
    if (mesh) mesh.visible = visible;
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const mesh of this.meshes.values()) this.disposeMesh(mesh);
    this.meshes.clear();
  }

  // ── Internals ──────────────────────────────────────────────────────────────

  private createMesh(id: string): THREE.Mesh {
    // Translucent fill so the box is visible from inside the model too.
    const fillMat = new THREE.MeshBasicMaterial({
      color: BoundsOverlay.COLOR_BASE,
      transparent: true,
      opacity: BoundsOverlay.FILL_OPACITY,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(BoundsOverlay.UNIT_CUBE, fillMat);
    mesh.renderOrder = 999;
    mesh.userData["boxId"] = id;

    // Wireframe edges as a child so picking still hits the fill mesh.
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(BoundsOverlay.UNIT_CUBE),
      new THREE.LineBasicMaterial({
        color: BoundsOverlay.COLOR_BASE,
        transparent: true,
        opacity: BoundsOverlay.LINE_OPACITY,
        depthTest: false,
      }),
    );
    edges.renderOrder = 1000;
    edges.userData["isOverlayEdges"] = true;
    mesh.add(edges);

    return mesh;
  }

  private disposeMesh(mesh: THREE.Mesh): void {
    (mesh.material as THREE.Material).dispose();
    for (const child of mesh.children) {
      if ((child as THREE.LineSegments).isLine) {
        const line = child as THREE.LineSegments;
        line.geometry.dispose();
        (line.material as THREE.Material).dispose();
      }
    }
  }

  private applyTransform(mesh: THREE.Mesh, b: BoundingBoxData): void {
    mesh.position.set(b.center[0], b.center[1], b.center[2]);
    mesh.quaternion.set(b.quaternion[0], b.quaternion[1], b.quaternion[2], b.quaternion[3]);
    // Unit cube → scale to full extents (halfExtents × 2 on each axis).
    mesh.scale.set(
      Math.max(0.001, b.halfExtents[0] * 2),
      Math.max(0.001, b.halfExtents[1] * 2),
      Math.max(0.001, b.halfExtents[2] * 2),
    );
  }

  private recolorById(id: string): void {
    const mesh = this.meshes.get(id);
    if (mesh) this.recolor(mesh, id);
  }

  private recolor(mesh: THREE.Mesh, id: string): void {
    const color =
      id === this.selectedId
        ? BoundsOverlay.COLOR_SELECTED
        : id === this.hoveredId
          ? BoundsOverlay.COLOR_HOVER
          : BoundsOverlay.COLOR_BASE;
    (mesh.material as THREE.MeshBasicMaterial).color.setHex(color);
    const edges = mesh.children[0] as THREE.LineSegments | undefined;
    if (edges) (edges.material as THREE.LineBasicMaterial).color.setHex(color);
  }
}
