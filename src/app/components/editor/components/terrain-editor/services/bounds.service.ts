import { Injectable, computed, signal } from "@angular/core";
import * as THREE from "three";
import type {
  BoundingBoxData,
  BoundingCapsuleData,
  BoundingCylinderData,
  BoundingTriangleData,
  BoundingShape,
  CollisionFile,
} from "../../../../../common/models/bounding-box.model";
import { isBox, isCapsule, isCylinder } from "../../../../../common/models/bounding-box.model";
import type { GizmoMode } from "../terrain.types";

/** Bridge to the terrain-editor's Del key (mirrors {@link PropEditingHandle}). */
export interface BoundsEditingHandle {
  hasSelection(): boolean;
  deleteSelected(): void;
}

/**
 * Per-model bounding-shape editor state.
 *
 * Holds the currently-loaded model's user-defined shapes plus the auto AABB
 * we seed new boxes from. The terrain editor reads `shapes()` for the overlay
 * and writes back via the mutator methods; persistence is debounced into
 * `POST /api/objects/:id/bounds`.
 */
@Injectable({ providedIn: "root" })
export class BoundsService {
  /** Active model's defId; null when no model is loaded into the tool. */
  readonly defId = signal<string | null>(null);
  /** User-edited shapes (in model-local space). */
  readonly shapes = signal<BoundingShape[]>([]);
  /** Auto-generated AABB read from `.collision.json` (used to seed Add). */
  readonly autoAabb = signal<{ center: [number, number, number]; halfExtents: [number, number, number] } | null>(null);
  /** Currently selected shape id (or null). */
  readonly selectedId = signal<string | null>(null);
  /** Gizmo mode for the shape transform (translate / rotate / scale). */
  readonly gizmoMode = signal<GizmoMode>("translate");
  /** Last save state — surfaced as a small status string in the sidebar. */
  readonly saveStatus = signal<string | null>(null);

  /** Convenience: the currently selected shape (or null). */
  readonly selected = computed<BoundingShape | null>(() => {
    const id = this.selectedId();
    return id ? this.shapes().find((s) => s.id === id) ?? null : null;
  });

  /** Compatibility alias — the UI still refers to boxes in some places. */
  readonly boxes = this.shapes;

  /** Registered by the active editor; lets the global Del key route here. */
  editing: BoundsEditingHandle | null = null;

  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  /** Load the model's `.collision.json` and populate signals. */
  async load(defId: string): Promise<void> {
    this.defId.set(defId);
    this.selectedId.set(null);
    this.saveStatus.set(null);
    try {
      const r = await fetch(`/api/objects/${encodeURIComponent(defId)}/bounds`);
      if (!r.ok) {
        this.shapes.set([]);
        this.autoAabb.set(null);
        return;
      }
      const data = (await r.json()) as CollisionFile;
      const raw = Array.isArray(data.boxes) ? data.boxes : [];
      // Migration: assign names to any shape that doesn't have one yet.
      let boxN = 0, capsuleN = 0, cylinderN = 0, rampN = 0;
      let migrated = false;
      const named = raw.map((s) => {
        if (s.name) return s;
        migrated = true;
        if (s.type === "capsule") return { ...s, name: `Capsule ${++capsuleN}` };
        if (s.type === "cylinder") return { ...s, name: `Cylinder ${++cylinderN}` };
        if (s.type === "triangle") return { ...s, name: `Ramp ${++rampN}` };
        return { ...s, name: `Box ${++boxN}` };
      });
      this.shapes.set(named);
      if (migrated) this.scheduleSave();
      // Seed for Add: prefer the explicit auto bounding box, else derive from
      // the AABB min/max. Falls through to a unit box later if neither exists.
      if (data.boundingBox) {
        this.autoAabb.set({
          center: [
            data.boundingBox.center.x,
            data.boundingBox.center.y,
            data.boundingBox.center.z,
          ],
          halfExtents: [
            data.boundingBox.halfExtents.x,
            data.boundingBox.halfExtents.y,
            data.boundingBox.halfExtents.z,
          ],
        });
      } else if (data.bounds) {
        const min = data.bounds.min;
        const max = data.bounds.max;
        this.autoAabb.set({
          center: [
            (min.x + max.x) / 2,
            (min.y + max.y) / 2,
            (min.z + max.z) / 2,
          ],
          halfExtents: [
            Math.max(0, (max.x - min.x) / 2),
            Math.max(0, (max.y - min.y) / 2),
            Math.max(0, (max.z - min.z) / 2),
          ],
        });
      } else {
        this.autoAabb.set(null);
      }
    } catch {
      this.shapes.set([]);
      this.autoAabb.set(null);
    }
  }

  /**
   * Add a new OBB. Uses the model's auto AABB when available so the first
   * Add gives the user something visible right away; otherwise drops a 1×1×1
   * box at the origin.
   */
  addBox(): BoundingBoxData {
    const seed = this.autoAabb();
    const n = this.shapes().filter((s) => s.type === "box" || !s.type).length + 1;
    const box: BoundingBoxData = {
      type: "box",
      id: crypto.randomUUID(),
      name: `Box ${n}`,
      center: seed ? [...seed.center] : [0, 0.5, 0],
      halfExtents: seed ? [...seed.halfExtents] : [0.5, 0.5, 0.5],
      quaternion: [0, 0, 0, 1],
    };
    this.shapes.update((list) => [...list, box]);
    this.selectedId.set(box.id);
    this.scheduleSave();
    return box;
  }

  /** Add a new capsule (pill) shape. */
  addCapsule(): BoundingCapsuleData {
    const seed = this.autoAabb();
    const radius = seed
      ? Math.max(0.01, Math.min(seed.halfExtents[0], seed.halfExtents[2]))
      : 0.25;
    const height = seed
      ? Math.max(0.01, seed.halfExtents[1] * 2 - radius * 2)
      : 1.0;
    const n = this.shapes().filter((s) => s.type === "capsule").length + 1;
    const capsule: BoundingCapsuleData = {
      type: "capsule",
      id: crypto.randomUUID(),
      name: `Capsule ${n}`,
      center: seed ? [...seed.center] : [0, 0.5, 0],
      radius,
      height,
      quaternion: [0, 0, 0, 1],
    };
    this.shapes.update((list) => [...list, capsule]);
    this.selectedId.set(capsule.id);
    this.scheduleSave();
    return capsule;
  }

  /** Add a new flat cylinder (disc/puck) shape. */
  addCylinder(): BoundingCylinderData {
    const seed = this.autoAabb();
    const radius = seed
      ? Math.max(0.01, Math.min(seed.halfExtents[0], seed.halfExtents[2]))
      : 0.25;
    const height = seed
      ? Math.max(0.01, seed.halfExtents[1] * 2)
      : 0.25;
    const n = this.shapes().filter((s) => s.type === "cylinder").length + 1;
    const cylinder: BoundingCylinderData = {
      type: "cylinder",
      id: crypto.randomUUID(),
      name: `Cylinder ${n}`,
      center: seed ? [...seed.center] : [0, 0.5, 0],
      radius,
      height,
      quaternion: [0, 0, 0, 1],
    };
    this.shapes.update((list) => [...list, cylinder]);
    this.selectedId.set(cylinder.id);
    this.scheduleSave();
    return cylinder;
  }

  /** Add a new triangle/ramp (wedge) shape for stairs/slopes. */
  addTriangle(): BoundingTriangleData {
    const seed = this.autoAabb();
    const n = this.shapes().filter((s) => s.type === "triangle").length + 1;
    const tri: BoundingTriangleData = {
      type: "triangle",
      id: crypto.randomUUID(),
      name: `Ramp ${n}`,
      center: seed ? [...seed.center] : [0, 0.5, 0],
      halfExtents: seed ? [...seed.halfExtents] : [0.5, 0.5, 0.5],
      quaternion: [0, 0, 0, 1],
    };
    this.shapes.update((list) => [...list, tri]);
    this.selectedId.set(tri.id);
    this.scheduleSave();
    return tri;
  }

  /** Rename a shape by id. */
  rename(id: string, name: string): void {
    this.updateShape(id, { name } as Partial<Omit<BoundingShape, "id">>);
  }

  /** Toggle the default enabled state of a shape. */
  setEnabled(id: string, enabled: boolean): void {
    this.updateShape(id, { enabled } as Partial<Omit<BoundingShape, "id">>);
  }

  deleteSelected(): void {
    const id = this.selectedId();
    if (!id) return;
    this.shapes.update((list) => list.filter((s) => s.id !== id));
    this.selectedId.set(null);
    this.scheduleSave();
  }

  /** Replace the shape's fields (partial update). Triggers a debounced save. */
  updateShape(id: string, patch: Partial<Omit<BoundingShape, "id">>): void {
    this.shapes.update((list) =>
      list.map((s) => (s.id === id ? { ...s, ...patch } as BoundingShape : s)),
    );
    this.scheduleSave();
  }

  /** Compatibility alias for box-only callers. */
  updateBox(id: string, patch: Partial<Omit<BoundingBoxData, "id">>): void {
    this.updateShape(id, patch);
  }

  /** Set a shape's pose from the gizmo's holder Object3D (in *model-local* space). */
  setShapeFromObject(id: string, holder: THREE.Object3D): void {
    const shape = this.shapes().find((s) => s.id === id);
    if (!shape) return;

    const center: [number, number, number] = [
      holder.position.x,
      holder.position.y,
      holder.position.z,
    ];
    const quaternion: [number, number, number, number] = [
      holder.quaternion.x,
      holder.quaternion.y,
      holder.quaternion.z,
      holder.quaternion.w,
    ];

    if (isCapsule(shape) || isCylinder(shape)) {
      // Capsule/cylinder scale semantics: holder.scale.x = radius, holder.scale.y = half-height.
      const radius = Math.max(0.01, Math.abs(holder.scale.x));
      const halfH = Math.max(0.01, Math.abs(holder.scale.y));
      this.updateShape(id, { center, quaternion, radius, height: halfH * 2 } as Partial<Omit<BoundingShape, "id">>);
    } else {
      const halfExtents: [number, number, number] = [
        Math.max(0.01, Math.abs(holder.scale.x)),
        Math.max(0.01, Math.abs(holder.scale.y)),
        Math.max(0.01, Math.abs(holder.scale.z)),
      ];
      this.updateShape(id, { center, quaternion, halfExtents } as Partial<Omit<BoundingShape, "id">>);
    }
  }

  /** Compatibility alias for box-only callers. */
  setBoxFromObject(id: string, holder: THREE.Object3D): void {
    this.setShapeFromObject(id, holder);
  }

  /** Force-flush any pending save. */
  /** Re-run server-side analyzeCollisionBounds and update the autoAabb seed. */
  readonly reprocessStatus = signal<"idle" | "running" | "error">("idle");

  async reprocessBounds(): Promise<void> {
    const id = this.defId();
    if (!id) return;
    this.reprocessStatus.set("running");
    try {
      const r = await fetch(`/api/objects/${encodeURIComponent(id)}/bounds/reprocess`, { method: "POST" });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const data = await r.json() as { boundingBox?: { center: { x: number; y: number; z: number }; halfExtents: { x: number; y: number; z: number } }; bounds?: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } } };
      if (data.boundingBox) {
        this.autoAabb.set({
          center: [data.boundingBox.center.x, data.boundingBox.center.y, data.boundingBox.center.z],
          halfExtents: [data.boundingBox.halfExtents.x, data.boundingBox.halfExtents.y, data.boundingBox.halfExtents.z],
        });
      }
      this.reprocessStatus.set("idle");
    } catch {
      this.reprocessStatus.set("error");
      setTimeout(() => this.reprocessStatus.set("idle"), 2000);
    }
  }

  async flush(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    await this.saveNow();
  }

  /** Reset editor state when leaving the tool / switching models. */
  clear(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.defId.set(null);
    this.shapes.set([]);
    this.autoAabb.set(null);
    this.selectedId.set(null);
    this.saveStatus.set(null);
  }

  // 300 ms debounce keeps a multi-axis gizmo drag from spamming the server.
  private scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.saveNow();
    }, 300);
  }

  private async saveNow(): Promise<void> {
    const id = this.defId();
    if (!id) return;
    try {
      const r = await fetch(`/api/objects/${encodeURIComponent(id)}/bounds`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ boxes: this.shapes() }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      this.saveStatus.set("Saved");
      setTimeout(() => this.saveStatus.set(null), 1500);
    } catch (err) {
      this.saveStatus.set(`Save failed: ${(err as Error).message}`);
    }
  }
}
