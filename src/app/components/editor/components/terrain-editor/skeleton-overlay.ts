import * as THREE from "three";

/**
 * Clickable skeleton overlay for the prop animation scene.
 *
 * Renders a small sphere at every bone (joint) plus parent→child connector
 * lines, all drawn on top of the mesh (depthTest off) so joints can be picked
 * even when they sit inside the model. Joint world positions are refreshed each
 * frame from the live bones via {@link update}.
 */
export class SkeletonOverlay {
  readonly group = new THREE.Group();

  private readonly joints: THREE.Mesh[] = [];
  private readonly lines: THREE.LineSegments;
  private readonly linePositions: Float32Array;
  /** parent/child bone pairs backing each line segment. */
  private readonly segments: Array<[THREE.Bone, THREE.Bone]> = [];

  private hovered: THREE.Mesh | null = null;
  private selected: THREE.Mesh | null = null;

  private static readonly COLOR_BASE = 0xffd24a;
  private static readonly COLOR_HOVER = 0xffffff;
  private static readonly COLOR_SELECTED = 0x4aa3ff;

  /** Base geometry radius (world units); per-frame scaling targets a screen size. */
  private readonly jointRadius: number;
  /** Joint diameter as a fraction of viewport height (kept constant on screen). */
  private static readonly SCREEN_FRACTION = 0.018;

  constructor(bones: THREE.Bone[], jointRadius: number) {
    this.jointRadius = jointRadius;
    this.group.renderOrder = 999;

    const geo = new THREE.SphereGeometry(jointRadius, 12, 8);
    for (const bone of bones) {
      const mat = new THREE.MeshBasicMaterial({
        color: SkeletonOverlay.COLOR_BASE,
        depthTest: false,
        depthWrite: false,
        transparent: true,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.renderOrder = 1000;
      mesh.userData["bone"] = bone;
      this.joints.push(mesh);
      this.group.add(mesh);

      const parent = bone.parent;
      if (parent && (parent as THREE.Bone).isBone) {
        this.segments.push([parent as THREE.Bone, bone]);
      }
    }

    this.linePositions = new Float32Array(this.segments.length * 6);
    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute("position", new THREE.BufferAttribute(this.linePositions, 3));
    const lineMat = new THREE.LineBasicMaterial({
      color: SkeletonOverlay.COLOR_BASE,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      opacity: 0.6,
    });
    this.lines = new THREE.LineSegments(lineGeo, lineMat);
    this.lines.renderOrder = 999;
    this.group.add(this.lines);
  }

  /**
   * Reposition joints from current bone world transforms and rescale each so it
   * keeps a constant on-screen size (perspective: world size ∝ camera distance).
   * Zooming in therefore spreads the bones apart without growing the dots.
   */
  update(camera?: THREE.PerspectiveCamera): void {
    const v = new THREE.Vector3();
    // worldRadius = dist * tan(fov/2) * SCREEN_FRACTION keeps the dot a fixed
    // fraction of the viewport height regardless of zoom.
    const k = camera
      ? Math.tan((camera.fov * Math.PI) / 360) * SkeletonOverlay.SCREEN_FRACTION
      : 0;
    for (const mesh of this.joints) {
      (mesh.userData["bone"] as THREE.Bone).getWorldPosition(v);
      mesh.position.copy(v);
      if (camera) {
        const dist = camera.position.distanceTo(v);
        const emphasis = mesh === this.selected || mesh === this.hovered ? 1.6 : 1;
        mesh.scale.setScalar(((dist * k) / this.jointRadius) * emphasis);
      }
    }
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    for (let i = 0; i < this.segments.length; i++) {
      this.segments[i][0].getWorldPosition(a);
      this.segments[i][1].getWorldPosition(b);
      this.linePositions.set([a.x, a.y, a.z, b.x, b.y, b.z], i * 6);
    }
    if (this.segments.length) {
      (this.lines.geometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
    }
  }

  /** Return the bone under the cursor, if any. Raycaster must be camera-primed. */
  pick(raycaster: THREE.Raycaster): THREE.Bone | null {
    const hit = raycaster.intersectObjects(this.joints, false)[0];
    return hit ? (hit.object.userData["bone"] as THREE.Bone) : null;
  }

  setHover(bone: THREE.Bone | null): void {
    const next = bone ? this.jointFor(bone) : null;
    if (next === this.hovered) return;
    const prev = this.hovered;
    // Update state BEFORE recoloring so the old joint resets to its base color.
    this.hovered = next;
    this.recolor(prev);
    this.recolor(next);
  }

  /** Hover the joint whose bone has the given name (e.g. from a timeline label). */
  setHoverByName(name: string | null): void {
    if (!name) {
      this.setHover(null);
      return;
    }
    const mesh = this.joints.find((m) => (m.userData["bone"] as THREE.Bone).name === name);
    this.setHover(mesh ? (mesh.userData["bone"] as THREE.Bone) : null);
  }

  setSelected(bone: THREE.Bone | null): void {
    const prev = this.selected;
    this.selected = bone ? this.jointFor(bone) : null;
    this.recolor(prev);
    this.recolor(this.selected);
  }

  private jointFor(bone: THREE.Bone): THREE.Mesh | null {
    return this.joints.find((m) => m.userData["bone"] === bone) ?? null;
  }

  private recolor(mesh: THREE.Mesh | null): void {
    if (!mesh) return;
    const color =
      mesh === this.selected
        ? SkeletonOverlay.COLOR_SELECTED
        : mesh === this.hovered
          ? SkeletonOverlay.COLOR_HOVER
          : SkeletonOverlay.COLOR_BASE;
    (mesh.material as THREE.MeshBasicMaterial).color.setHex(color);
    // Scale (incl. hover/select emphasis) is applied per-frame in update().
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const m of this.joints) (m.material as THREE.Material).dispose();
    // Joint spheres share one geometry; dispose once.
    this.joints[0]?.geometry.dispose();
    this.lines.geometry.dispose();
    (this.lines.material as THREE.Material).dispose();
  }
}
