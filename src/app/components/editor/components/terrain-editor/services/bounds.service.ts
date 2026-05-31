import { Injectable, computed, signal } from "@angular/core";
import * as THREE from "three";
import type {
  BoundingBoxData,
  CollisionFile,
} from "../../../../../common/models/bounding-box.model";
import type { GizmoMode } from "../terrain.types";

/** Bridge to the terrain-editor's Del key (mirrors {@link PropEditingHandle}). */
export interface BoundsEditingHandle {
  hasSelection(): boolean;
  deleteSelected(): void;
}

/**
 * Per-model bounding-box (OBB) editor state.
 *
 * Holds the currently-loaded model's user-defined boxes plus the auto AABB
 * we seed new boxes from. The terrain editor reads `boxes()` for the overlay
 * and writes back via the mutator methods; persistence is debounced into
 * `POST /api/objects/:id/bounds`.
 */
@Injectable({ providedIn: "root" })
export class BoundsService {
  /** Active model's defId; null when no model is loaded into the tool. */
  readonly defId = signal<string | null>(null);
  /** User-edited OBBs (in model-local space). */
  readonly boxes = signal<BoundingBoxData[]>([]);
  /** Auto-generated AABB read from `.collision.json` (used to seed Add). */
  readonly autoAabb = signal<{ center: [number, number, number]; halfExtents: [number, number, number] } | null>(null);
  /** Currently selected OBB id (or null). */
  readonly selectedId = signal<string | null>(null);
  /** Gizmo mode for the bounding-box transform (translate / rotate / scale). */
  readonly gizmoMode = signal<GizmoMode>("translate");
  /** Last save state — surfaced as a small status string in the sidebar. */
  readonly saveStatus = signal<string | null>(null);

  /** Convenience: the currently selected OBB (or null). */
  readonly selected = computed<BoundingBoxData | null>(() => {
    const id = this.selectedId();
    return id ? this.boxes().find((b) => b.id === id) ?? null : null;
  });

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
        this.boxes.set([]);
        this.autoAabb.set(null);
        return;
      }
      const data = (await r.json()) as CollisionFile;
      this.boxes.set(Array.isArray(data.boxes) ? data.boxes : []);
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
      this.boxes.set([]);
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
    const box: BoundingBoxData = {
      id: crypto.randomUUID(),
      center: seed ? [...seed.center] : [0, 0.5, 0],
      halfExtents: seed ? [...seed.halfExtents] : [0.5, 0.5, 0.5],
      quaternion: [0, 0, 0, 1],
    };
    this.boxes.update((list) => [...list, box]);
    this.selectedId.set(box.id);
    this.scheduleSave();
    return box;
  }

  deleteSelected(): void {
    const id = this.selectedId();
    if (!id) return;
    this.boxes.update((list) => list.filter((b) => b.id !== id));
    this.selectedId.set(null);
    this.scheduleSave();
  }

  /** Replace the box's fields (partial update). Triggers a debounced save. */
  updateBox(id: string, patch: Partial<Omit<BoundingBoxData, "id">>): void {
    this.boxes.update((list) =>
      list.map((b) => (b.id === id ? { ...b, ...patch } : b)),
    );
    this.scheduleSave();
  }

  /** Set a box's pose from the gizmo's holder Object3D (in *model-local* space). */
  setBoxFromObject(id: string, holder: THREE.Object3D): void {
    // halfExtents = base half-extents × the holder's scale (scale gizmo edits).
    // We store the *resulting* halfExtents and reset the holder's scale to 1
    // on detach so successive edits don't compound.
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
    const halfExtents: [number, number, number] = [
      Math.max(0.01, Math.abs(holder.scale.x)),
      Math.max(0.01, Math.abs(holder.scale.y)),
      Math.max(0.01, Math.abs(holder.scale.z)),
    ];
    this.updateBox(id, { center, quaternion, halfExtents });
  }

  /** Force-flush any pending save. */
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
    this.boxes.set([]);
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
        body: JSON.stringify({ boxes: this.boxes() }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      this.saveStatus.set("Saved");
      setTimeout(() => this.saveStatus.set(null), 1500);
    } catch (err) {
      this.saveStatus.set(`Save failed: ${(err as Error).message}`);
    }
  }
}
