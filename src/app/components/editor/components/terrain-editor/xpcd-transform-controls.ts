/**
 * XpcdTransformControls — extends Three.js TransformControls with:
 *
 *  1. Slick muted color palette (replaces the default saturated RGB/CMY).
 *  2. Precision-rotation mode: the further the cursor is from the gizmo
 *     center, the smaller each pixel of mouse movement contributes to the
 *     rotation.  At ½ viewport-diagonal distance the sensitivity reaches
 *     PRECISION_MIN (0.001).  A subtle dashed ring + multiplier badge
 *     appears around the gizmo when precision mode is active.
 */

import * as THREE from "three";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";

// ── Color remap table ────────────────────────────────────────────────────────
// [originalHex, replacementHex]
// Three.js TransformControls uses exact 0xff0000-style saturated colors.
const COLOR_REMAP = new Map<number, number>([
  [0xff0000, 0xc05040], // red    → muted coral       (X axis)
  [0x00ff00, 0x3fa060], // green  → sage green        (Y axis)
  [0x0000ff, 0x4070d0], // blue   → steel blue        (Z axis)
  [0xffff00, 0xcca840], // yellow → warm gold         (XY / screen-rot ring)
  [0x00ffff, 0x38b0b8], // cyan   → teal              (YZ plane)
  [0xff00ff, 0xa050c8], // magenta→ soft violet       (XZ plane)
  [0x787878, 0x606060], // gray   → slightly darker   (inactive handles)
]);

// ── Precision thresholds ─────────────────────────────────────────────────────
const PREC_INNER = 0.06; // fraction of half-viewport: below this = full speed
const PREC_OUTER = 0.5; // fraction of half-viewport: at/beyond this = min speed
const PREC_MIN = 0.001; // minimum sensitivity multiplier

export class XpcdTransformControls extends TransformControls {
  // Declare inherited TransformControls / Object3D / EventDispatcher members.
  // TransformControls ships without bundled .d.ts files in this project so
  // TypeScript can't infer them from the base class automatically.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  declare domElement: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  declare camera: any;
  declare mode: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  declare object: any;
  declare dragging: boolean;
  declare enabled: boolean;
  declare rotationAngle: number;
  declare axis: string | null;
  declare space: string;

  // Precision-rotation state
  private _prec_isDraggingRot = false;
  private _prec_accumulated = 0;   // our precision-scaled angle so far
  private _prec_lastMouseAngle = 0; // atan2(mouse-gizmo) at previous event
  private _prec_startQuat = new THREE.Quaternion();
  private _prec_factor = 1.0;

  // Mouse screen position (px, updated on every pointermove)
  private _mouseScreen = new THREE.Vector2(-9999, -9999);

  // Overlay canvas for the precision arc
  private _arcCanvas!: HTMLCanvasElement;
  private _arcCtx!: CanvasRenderingContext2D;
  private _arcVisible = false;

  constructor(camera: THREE.Camera, domElement: HTMLElement) {
    super(camera, domElement);
    this._applySlickColors();
    this._initArcCanvas(domElement);
    this._bindPrecision(domElement);
  }

  // ── 1. Slick color palette ────────────────────────────────────────────────

  private _applySlickColors(): void {
    // In three.js r140+ TransformControls extends Controls (not Object3D);
    // the visual gizmo is a separate Object3D returned by getHelper().
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (this as any).getHelper().traverse((node: any) => {
      // Handle both Mesh and Line objects
      const obj = node as THREE.Mesh | THREE.Line;
      if (!obj.isMesh && !(obj instanceof THREE.Line)) return;

      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of mats) {
        if (!mat || !("color" in mat)) continue;
        const m = mat as THREE.MeshBasicMaterial;
        // Skip fully-transparent picker helpers
        if (m.transparent && (m.opacity ?? 1) < 0.05) continue;
        const mapped = COLOR_REMAP.get(m.color.getHex());
        if (mapped !== undefined) m.color.setHex(mapped);
      }
    });
  }

  // ── 2. Precision-arc overlay ──────────────────────────────────────────────

  private _initArcCanvas(domElement: HTMLElement): void {
    const parent = domElement.parentElement ?? document.body;
    // Ensure the parent is a positioned container so absolute children work.
    const parentStyle = window.getComputedStyle(parent).position;
    if (parentStyle === "static") parent.style.position = "relative";

    const canvas = document.createElement("canvas");
    canvas.style.cssText =
      "position:absolute;inset:0;width:100%;height:100%;" +
      "pointer-events:none;z-index:20;" +
      "opacity:0;transition:opacity 0.12s ease";
    parent.appendChild(canvas);

    this._arcCanvas = canvas;
    this._arcCtx = canvas.getContext("2d")!;
  }

  /** Sync the overlay canvas size to the domElement each time we draw. */
  private _syncArcSize(): void {
    const el = this.domElement as HTMLElement;
    const w = el.clientWidth;
    const h = el.clientHeight;
    if (this._arcCanvas.width !== w || this._arcCanvas.height !== h) {
      this._arcCanvas.width = w;
      this._arcCanvas.height = h;
    }
  }

  /**
   * Draw the precision arc:
   *  - dashed ring at the current mouse distance (fades in as factor drops)
   *  - faint inner "threshold" ring
   *  - spoke from gizmo to cursor
   *  - multiplier badge next to cursor
   */
  private _drawArc(
    gizmo: THREE.Vector2,
    mouse: THREE.Vector2,
    factor: number,
  ): void {
    this._syncArcSize();
    const ctx = this._arcCtx;
    const W = this._arcCanvas.width;
    const H = this._arcCanvas.height;
    ctx.clearRect(0, 0, W, H);

    const dist = gizmo.distanceTo(mouse);
    if (dist < 2) return;

    const a = Math.min(1, (1 - factor) * 1.3); // 0→1 as precision increases

    // ── Spoke ────────────────────────────────────────────────────────────────
    ctx.save();
    ctx.strokeStyle = `rgba(255,255,255,${a * 0.22})`;
    ctx.lineWidth = 0.9;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(gizmo.x, gizmo.y);
    ctx.lineTo(mouse.x, mouse.y);
    ctx.stroke();
    ctx.restore();

    // ── Inner threshold ring (subtle reminder of the dead-zone) ──────────────
    const halfDiag = Math.hypot(W, H) * 0.5;
    const innerR = halfDiag * PREC_INNER;
    ctx.save();
    ctx.strokeStyle = `rgba(255,255,255,0.14)`;
    ctx.lineWidth = 0.7;
    ctx.setLineDash([3, 9]);
    ctx.beginPath();
    ctx.arc(gizmo.x, gizmo.y, innerR, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // ── Outer precision ring at mouse distance ────────────────────────────────
    ctx.save();
    ctx.strokeStyle = `rgba(255,255,255,${a * 0.55})`;
    ctx.lineWidth = 1.3;
    ctx.setLineDash([6, 6]);
    ctx.beginPath();
    ctx.arc(gizmo.x, gizmo.y, dist, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // ── Rule ticks every 45° on the outer ring ────────────────────────────────
    ctx.save();
    ctx.strokeStyle = `rgba(255,255,255,${a * 0.4})`;
    ctx.lineWidth = 1.0;
    ctx.setLineDash([]);
    for (let i = 0; i < 8; i++) {
      const ang = (i / 8) * Math.PI * 2;
      const cos = Math.cos(ang),
        sin = Math.sin(ang);
      const len = i % 2 === 0 ? 7 : 4;
      ctx.beginPath();
      ctx.moveTo(
        gizmo.x + cos * (dist - len * 0.5),
        gizmo.y + sin * (dist - len * 0.5),
      );
      ctx.lineTo(
        gizmo.x + cos * (dist + len * 0.5),
        gizmo.y + sin * (dist + len * 0.5),
      );
      ctx.stroke();
    }
    ctx.restore();

    // ── Multiplier badge beside the cursor ────────────────────────────────────
    const label =
      factor >= 0.01 ? `×${factor.toFixed(2)}` : `×${factor.toFixed(3)}`;
    const angle = Math.atan2(mouse.y - gizmo.y, mouse.x - gizmo.x);
    const badgeR = dist + 22;
    const bx = gizmo.x + Math.cos(angle) * badgeR;
    const by = gizmo.y + Math.sin(angle) * badgeR;

    ctx.save();
    ctx.font = `600 10px 'Inter', system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const tw = ctx.measureText(label).width;
    // pill background
    ctx.fillStyle = "rgba(0,0,0,0.60)";
    ctx.beginPath();
    ctx.roundRect(bx - tw / 2 - 6, by - 9, tw + 12, 18, 5);
    ctx.fill();
    // label text
    ctx.fillStyle = `rgba(255,255,255,${0.55 + a * 0.45})`;
    ctx.fillText(label, bx, by);
    ctx.restore();
  }

  private _showArc(visible: boolean): void {
    if (visible === this._arcVisible) return;
    this._arcVisible = visible;
    this._arcCanvas.style.opacity = visible ? "1" : "0";
    if (!visible) {
      this._arcCtx.clearRect(
        0,
        0,
        this._arcCanvas.width,
        this._arcCanvas.height,
      );
    }
  }

  // ── 3. Precision-rotation binding ────────────────────────────────────────

  private _bindPrecision(domElement: HTMLElement): void {
    // Track raw mouse position in element-local pixels
    domElement.addEventListener("pointermove", (e: Event) => {
      const pe = e as PointerEvent;
      const rect = (domElement as HTMLElement).getBoundingClientRect();
      this._mouseScreen.set(pe.clientX - rect.left, pe.clientY - rect.top);
    });

    // Bind precision-rotation events via base-class EventDispatcher (any cast
    // because TransformControls ships without bundled types in this project).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const base = this as unknown as any;

    base.addEventListener("mouseDown", () => {
      if (this.mode !== "rotate" || !this.object) return;
      this._prec_startQuat.copy(this.object.quaternion);
      this._prec_accumulated = 0;
      this._prec_isDraggingRot = true;
      // Seed the last angle so the first change-event delta is zero.
      const el = this.domElement as HTMLElement;
      const W = el.clientWidth, H = el.clientHeight;
      const wp = new THREE.Vector3();
      this.object.getWorldPosition(wp);
      wp.project(this.camera as THREE.PerspectiveCamera);
      const gx = (wp.x + 1) * 0.5 * W;
      const gy = (1 - wp.y) * 0.5 * H;
      this._prec_lastMouseAngle = Math.atan2(
        this._mouseScreen.y - gy,
        this._mouseScreen.x - gx,
      );
    });

    base.addEventListener("change", () => {
      if (!this._prec_isDraggingRot || !this.object || this.mode !== "rotate")
        return;
      this._applyPrecisionRotation();
    });

    base.addEventListener("mouseUp", () => {
      this._prec_isDraggingRot = false;
      this._showArc(false);
    });
  }

  /**
   * Core precision-rotation handler.  Called synchronously inside the `change`
   * event (before the next render frame), so there is no visible flicker.
   *
   * Algorithm:
   *  1. Compute the angle of the mouse cursor around the gizmo screen-center
   *     (atan2).  Only circular motion contributes — radial motion does not.
   *  2. Scale the angular delta by the precision factor (0.001…1) derived from
   *     the mouse distance to the gizmo screen-center.
   *  3. Accumulate the scaled delta into `_prec_accumulated`.
   *  4. Revert the object to its drag-start quaternion and re-apply the
   *     accumulated angle — exactly mirroring TransformControls' own formula
   *     so it works in both world-space and local-space modes.
   */
  private _applyPrecisionRotation(): void {
    const obj = this.object!;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tcAny = this as unknown as Record<string, any>;

    // Project gizmo world-position to screen pixels
    const el = this.domElement as HTMLElement;
    const W = el.clientWidth;
    const H = el.clientHeight;
    const wp = new THREE.Vector3();
    obj.getWorldPosition(wp);
    wp.project(this.camera as THREE.PerspectiveCamera);
    const gizmo = new THREE.Vector2((wp.x + 1) * 0.5 * W, (1 - wp.y) * 0.5 * H);

    // Precision factor: lerp(1 → PREC_MIN) as distance grows from innerR to outerR
    const halfDiag = Math.hypot(W, H) * 0.5;
    const dist = gizmo.distanceTo(this._mouseScreen);
    const innerR = halfDiag * PREC_INNER;
    const outerR = halfDiag * PREC_OUTER;
    const t = Math.max(0, Math.min(1, (dist - innerR) / (outerR - innerR)));
    const factor = PREC_MIN + (1 - PREC_MIN) * (1 - t); // lerp(1, PREC_MIN, t)
    this._prec_factor = factor;

    // Angle of mouse around gizmo center — only circular motion contributes.
    // If the cursor is too close to the gizmo, the angle is unstable; skip.
    if (dist < 8) {
      this._prec_lastMouseAngle = Math.atan2(
        this._mouseScreen.y - gizmo.y,
        this._mouseScreen.x - gizmo.x,
      );
      return;
    }
    const currentAngle = Math.atan2(
      this._mouseScreen.y - gizmo.y,
      this._mouseScreen.x - gizmo.x,
    );
    // Shortest-path delta in [-π, π] to handle the 0 / ±π wrap.
    let delta = currentAngle - this._prec_lastMouseAngle;
    if (delta > Math.PI) delta -= Math.PI * 2;
    if (delta < -Math.PI) delta += Math.PI * 2;
    this._prec_lastMouseAngle = currentAngle;
    if (Math.abs(delta) < 1e-7) return;

    this._prec_accumulated += delta * factor;

    // Resolve the rotation axis for this frame
    let axis!: THREE.Vector3;
    switch (this.axis) {
      case "X":
        axis = new THREE.Vector3(1, 0, 0);
        break;
      case "Y":
        axis = new THREE.Vector3(0, 1, 0);
        break;
      case "Z":
        axis = new THREE.Vector3(0, 0, 1);
        break;
      default: {
        // "E" (screen-space) or "XYZE" (trackball): TC stores the world-space
        // axis in _rotationAxis after computing it in _onPointerMove.
        const ra = tcAny["_rotationAxis"];
        if (ra && typeof ra.clone === "function") {
          axis = (ra as THREE.Vector3).clone().normalize();
        } else {
          return; // axis unknown — skip precision scaling this frame
        }
      }
    }

    const rotQ = new THREE.Quaternion().setFromAxisAngle(
      axis,
      this._prec_accumulated,
    );

    // Mirror TransformControls' own quaternion composition:
    //   local  → startQuat * rotQ * parentInverse
    //   world  → rotQ * startQuat
    if (
      this.space === "local" &&
      (this.axis === "X" || this.axis === "Y" || this.axis === "Z")
    ) {
      obj.quaternion.copy(this._prec_startQuat).multiply(rotQ);
      const pi = tcAny["_quaternionParentInverse"];
      if (pi && typeof pi.w === "number" && Math.abs(pi.w - 1) > 1e-4) {
        obj.quaternion.multiply(pi as THREE.Quaternion);
      }
    } else {
      obj.quaternion.copy(rotQ).multiply(this._prec_startQuat);
    }

    // Arc indicator: visible only when meaningfully in precision territory
    const showArc = factor < 0.9;
    this._showArc(showArc);
    if (showArc) this._drawArc(gizmo, this._mouseScreen, factor);
  }

  // ── Cleanup ───────────────────────────────────────────────────────────────

  disposeAll(): void {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (this as any).dispose?.();
    this._arcCanvas.remove();
  }
}
