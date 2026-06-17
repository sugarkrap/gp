import * as THREE from "three";
import type { BoundingShape } from "../../../../common/models/bounding-box.model";
import { isBox, isCapsule, isCylinder, isTriangle } from "../../../../common/models/bounding-box.model";

/**
 * Pickable wireframe overlay for the prop scene's Bounding tool.
 *
 * Each authored shape gets one Three.js Mesh so the same mesh is both the
 * visual + the raycast target. Geometry is shared per shape type; only
 * material/transform vary. Selection and hover are recolours; the actual
 * transform gizmo is attached by the editor to a separate holder Object3D.
 */
export class BoundsOverlay {
  readonly group = new THREE.Group();

  private readonly meshes = new Map<string, THREE.Mesh>();
  /** Shared unit-cube geometry; per-box scale = halfExtents × 2. */
  private static readonly UNIT_CUBE = new THREE.BoxGeometry(1, 1, 1);
  /** Shared capsule geometry (radius=1, length=1); scale adapts per shape. */
  private static readonly UNIT_CAPSULE = new THREE.CapsuleGeometry(1, 1, 4, 8);
  /** Shared flat-cylinder geometry (radius=1, height=1); scale.x/z = radius, scale.y = height. */
  private static readonly UNIT_CYLINDER = new THREE.CylinderGeometry(1, 1, 1, 24);
  /**
   * Shared wedge (triangular prism) geometry for ramp/stair shapes.
   * Vertices span ±0.5 so the same scale = halfExtents × 2 rule applies.
   *
   * Layout: base rectangle at y=−0.5, back-top edge at y=+0.5, z=−0.5.
   * Front-bottom edge (y=−0.5, z=+0.5) → back-top edge is the slope.
   */
  private static readonly UNIT_WEDGE: THREE.BufferGeometry = (() => {
    const geo = new THREE.BufferGeometry();
    // 6 vertices of the right-angle triangular prism
    geo.setAttribute(
      "position",
      new THREE.BufferAttribute(
        new Float32Array([
          -0.5, -0.5,  0.5, // 0 bottom-front-left
           0.5, -0.5,  0.5, // 1 bottom-front-right
          -0.5, -0.5, -0.5, // 2 bottom-back-left
           0.5, -0.5, -0.5, // 3 bottom-back-right
          -0.5,  0.5, -0.5, // 4 top-back-left
           0.5,  0.5, -0.5, // 5 top-back-right
        ]),
        3,
      ),
    );
    geo.setIndex([
      0, 3, 2,  0, 1, 3, // bottom
      2, 3, 5,  2, 5, 4, // back wall
      0, 2, 4,           // left triangle
      1, 5, 3,           // right triangle
      0, 4, 5,  0, 5, 1, // slope
    ]);
    geo.computeVertexNormals();
    return geo;
  })();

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

  /** Sync the overlay's meshes to the supplied list of shapes (creates/removes). */
  setShapes(shapes: ReadonlyArray<BoundingShape>): void {
    const seen = new Set<string>();
    for (const s of shapes) {
      seen.add(s.id);
      let mesh = this.meshes.get(s.id);
      const kind = isCylinder(s) ? "cylinder" : isCapsule(s) ? "capsule" : isTriangle(s) ? "triangle" : "box";
      const currentKind = mesh?.userData["kind"] as string | undefined;
      // If the shape changed type, rebuild the mesh.
      if (mesh && currentKind !== kind) {
        this.disposeMesh(mesh);
        this.group.remove(mesh);
        mesh = undefined;
      }
      if (!mesh) {
        mesh = this.createMesh(s.id, kind);
        this.meshes.set(s.id, mesh);
        this.group.add(mesh);
      }
      this.applyTransform(mesh, s);
      this.recolor(mesh, s.id);
    }
    // Remove meshes whose shapes have been deleted.
    for (const [id, mesh] of [...this.meshes]) {
      if (seen.has(id)) continue;
      this.group.remove(mesh);
      this.disposeMesh(mesh);
      this.meshes.delete(id);
    }
  }

  /** Return the shape id under the cursor (raycast hit on any mesh), or null. */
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

  /** Hide the mesh for `id` (used while a gizmo holder is owning its transform). */
  setVisible(id: string, visible: boolean): void {
    const mesh = this.meshes.get(id);
    if (mesh) mesh.visible = visible;
  }

  /** Update a single shape's mesh transform without rebuilding the whole set. */
  updateShapeMesh(id: string, shape: BoundingShape): void {
    const mesh = this.meshes.get(id);
    if (mesh) this.applyTransform(mesh, shape);
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const mesh of this.meshes.values()) this.disposeMesh(mesh);
    this.meshes.clear();
  }

  // ── Internals ──────────────────────────────────────────────────────────────

  private createMesh(id: string, kind: "box" | "capsule" | "cylinder" | "triangle"): THREE.Mesh {
    const geo =
      kind === "capsule" ? BoundsOverlay.UNIT_CAPSULE :
      kind === "cylinder" ? BoundsOverlay.UNIT_CYLINDER :
      kind === "triangle" ? BoundsOverlay.UNIT_WEDGE :
      BoundsOverlay.UNIT_CUBE;
    // Translucent fill so the shape is visible from inside the model too.
    const fillMat = new THREE.MeshBasicMaterial({
      color: BoundsOverlay.COLOR_BASE,
      transparent: true,
      opacity: BoundsOverlay.FILL_OPACITY,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, fillMat);
    mesh.renderOrder = 999;
    mesh.userData["boxId"] = id;
    mesh.userData["kind"] = kind;

    // Wireframe edges as a child so picking still hits the fill mesh.
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(geo),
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

  private applyTransform(mesh: THREE.Mesh, s: BoundingShape): void {
    mesh.position.set(s.center[0], s.center[1], s.center[2]);
    mesh.quaternion.set(s.quaternion[0], s.quaternion[1], s.quaternion[2], s.quaternion[3]);
    if (isCapsule(s)) {
      // CapsuleGeometry: radius, length. The geometry's axis is Y.
      // We want the total tip-to-tip length = height + 2*radius.
      // CapsuleGeometry(radius, length) where length is the cylindrical part.
      // So length = height, and we scale by radius on X/Z and height on Y.
      // Actually, CapsuleGeometry takes (radius, length) where length is the
      // distance between the cap centers (cylinder length). So:
      //   scale.x = radius, scale.y = height/2 + radius, scale.z = radius
      // Wait no. The default CapsuleGeometry has radius 1 and length 1.
      // The total height of the default geometry is length + 2*radius = 3.
      // If we set scale.x = radius, scale.y = (height + 2*radius) / 3, scale.z = radius
      // then the rendered capsule would have the right dimensions.
      // But that's confusing. Let me reconsider.
      //
      // Actually, a simpler approach: we can just scale the unit capsule
      // (radius=1, length=1) so that:
      //   rendered_radius = scale.x = scale.z = s.radius
      //   rendered_length = scale.y * 1 + 2 * s.radius? No.
      //
      // CapsuleGeometry is: cylinder of height `length` capped by hemispheres of `radius`.
      // Total height = length + 2*radius.
      // We store `height` as the distance between cap centers (cylinder length).
      // So: scale.x = s.radius, scale.z = s.radius, and scale.y = s.height / 1 (since default length=1) + 2*s.radius / ???
      //
      // Hmm, the default geometry has radius=1 and length=1. If we scale it uniformly
      // by `s.radius`, we get radius=s.radius and length=s.radius. But we want
      // length = s.height. So:
      //   scale.x = s.radius
      //   scale.z = s.radius
      //   scale.y = (s.height + 2*s.radius) / (1 + 2*1) = (s.height + 2*s.radius) / 3
      //
      // Wait, that's if we want the total tip-to-tip height. But actually the
      // geometry's Y-scale directly scales the entire geometry including caps.
      // So if default total height is 3 (length=1 + 2*radius=2), and we want
      // total height = s.height + 2*s.radius, then:
      //   scale.y = (s.height + 2*s.radius) / 3
      //   scale.x = scale.z = s.radius / 1 = s.radius
      //
      // Yes, that works. The default geometry has radius 1, so X/Z scale by s.radius
      // gives rendered radius = s.radius. The default total Y extent is 3, so
      // scaling Y by (s.height + 2*s.radius)/3 gives total Y extent = s.height + 2*s.radius.
      const r = Math.max(0.001, s.radius);
      const h = Math.max(0, s.height);
      mesh.scale.set(r, (h + 2 * r) / 3, r);
    } else if (isCylinder(s)) {
      // CylinderGeometry(1, 1, 1): radius=1, height=1. Scale directly.
      mesh.scale.set(Math.max(0.001, s.radius), Math.max(0.001, s.height), Math.max(0.001, s.radius));
    } else {
      // Box and triangle both use halfExtents; unit geometry spans ±0.5.
      mesh.scale.set(
        Math.max(0.001, s.halfExtents[0] * 2),
        Math.max(0.001, s.halfExtents[1] * 2),
        Math.max(0.001, s.halfExtents[2] * 2),
      );
    }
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
