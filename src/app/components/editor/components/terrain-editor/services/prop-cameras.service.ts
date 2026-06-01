import { Injectable, computed, signal } from "@angular/core";
import * as THREE from "three";
import type {
  CollisionFile,
  PropCamera,
} from "../../../../../common/models/bounding-box.model";
import type { GizmoMode } from "../terrain.types";

@Injectable({ providedIn: "root" })
export class PropCamerasService {
  readonly defId = signal<string | null>(null);
  readonly cameras = signal<PropCamera[]>([]);
  readonly selectedId = signal<string | null>(null);
  readonly gizmoMode = signal<GizmoMode>("translate");
  readonly saveStatus = signal<string | null>(null);

  readonly selected = computed<PropCamera | null>(() => {
    const id = this.selectedId();
    return id ? (this.cameras().find((c) => c.id === id) ?? null) : null;
  });

  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  async load(defId: string): Promise<void> {
    this.defId.set(defId);
    this.selectedId.set(null);
    this.saveStatus.set(null);
    try {
      const r = await fetch(`/api/objects/${encodeURIComponent(defId)}/bounds`);
      if (!r.ok) {
        this.cameras.set([]);
        return;
      }
      const data = (await r.json()) as CollisionFile;
      this.cameras.set(Array.isArray(data.cameras) ? data.cameras : []);
    } catch {
      this.cameras.set([]);
    }
  }

  addCamera(): PropCamera {
    const cam: PropCamera = {
      id: crypto.randomUUID(),
      name: `Camera ${this.cameras().length + 1}`,
      position: [0, 1.6, 0],
    };
    this.cameras.update((list) => [...list, cam]);
    this.selectedId.set(cam.id);
    this.scheduleSave();
    return cam;
  }

  duplicateCamera(id: string): void {
    const src = this.cameras().find((c) => c.id === id);
    if (!src) return;
    const copy: PropCamera = {
      ...src,
      id: crypto.randomUUID(),
      name: `${src.name} copy`,
    };
    this.cameras.update((list) => [...list, copy]);
    this.selectedId.set(copy.id);
    this.scheduleSave();
  }

  rename(id: string, name: string): void {
    this.cameras.update((list) =>
      list.map((c) =>
        c.id === id ? { ...c, name: name.trim() || c.name } : c,
      ),
    );
    this.scheduleSave();
  }

  deleteSelected(): void {
    const id = this.selectedId();
    if (!id) return;
    this.cameras.update((list) => list.filter((c) => c.id !== id));
    this.selectedId.set(null);
    this.scheduleSave();
  }

  /** Write the holder Object3D's position and quaternion (model-local) back to the camera entry. */
  setFromObject(id: string, holder: THREE.Object3D): void {
    const position: [number, number, number] = [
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
    this.cameras.update((list) =>
      list.map((c) => (c.id === id ? { ...c, position, quaternion } : c)),
    );
    this.scheduleSave();
  }

  clear(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.defId.set(null);
    this.cameras.set([]);
    this.selectedId.set(null);
    this.saveStatus.set(null);
  }

  async flush(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    await this.saveNow();
  }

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
      const r = await fetch(`/api/objects/${encodeURIComponent(id)}/cameras`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cameras: this.cameras() }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      this.saveStatus.set("Saved");
      setTimeout(() => this.saveStatus.set(null), 1500);
    } catch (err) {
      this.saveStatus.set(`Save failed: ${(err as Error).message}`);
    }
  }
}
