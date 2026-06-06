import { Injectable, computed, signal } from "@angular/core";
import * as THREE from "three";
import type { PropMount } from "../../../../../common/models/bounding-box.model";
import type { GizmoMode } from "../terrain.types";

@Injectable({ providedIn: "root" })
export class PropMountsService {
  readonly defId = signal<string | null>(null);
  readonly mounts = signal<PropMount[]>([]);
  readonly selectedId = signal<string | null>(null);
  readonly gizmoMode = signal<GizmoMode>("translate");
  readonly saveStatus = signal<string | null>(null);

  readonly selected = computed<PropMount | null>(() => {
    const id = this.selectedId();
    return id ? (this.mounts().find((m) => m.id === id) ?? null) : null;
  });

  /** Preview mount state — consumed by toolbar + terrain editor. */
  readonly previewModelDefId = signal<string | null>(null);
  readonly previewMountId = signal<string | null>(null);
  readonly previewLoading = signal(false);

  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  async load(defId: string): Promise<void> {
    this.defId.set(defId);
    this.selectedId.set(null);
    this.saveStatus.set(null);
    try {
      const r = await fetch(`/api/objects/${encodeURIComponent(defId)}/bounds`);
      if (!r.ok) {
        this.mounts.set([]);
        return;
      }
      const data = (await r.json()) as { mounts?: PropMount[] };
      this.mounts.set(Array.isArray(data.mounts) ? data.mounts : []);
    } catch {
      this.mounts.set([]);
    }
  }

  addMount(): PropMount {
    const mount: PropMount = {
      id: crypto.randomUUID(),
      name: `Mount ${this.mounts().length + 1}`,
      position: [0, 1, 0],
    };
    this.mounts.update((list) => [...list, mount]);
    this.selectedId.set(mount.id);
    this.scheduleSave();
    return mount;
  }

  duplicateMount(id: string): void {
    const src = this.mounts().find((m) => m.id === id);
    if (!src) return;
    const copy: PropMount = {
      ...src,
      id: crypto.randomUUID(),
      name: `${src.name} copy`,
    };
    this.mounts.update((list) => [...list, copy]);
    this.selectedId.set(copy.id);
    this.scheduleSave();
  }

  rename(id: string, name: string): void {
    this.mounts.update((list) =>
      list.map((m) =>
        m.id === id ? { ...m, name: name.trim() || m.name } : m,
      ),
    );
    this.scheduleSave();
  }

  setBone(id: string, boneName: string | null, position?: { x: number; y: number; z: number }): void {
    this.mounts.update((list) =>
      list.map((m) => {
        if (m.id !== id) return m;
        const updates: Partial<PropMount> = { boneName: boneName ?? undefined };
        if (position) {
          updates.position = [position.x, position.y, position.z];
        }
        return { ...m, ...updates } as PropMount;
      }),
    );
    this.scheduleSave();
  }

  deleteSelected(): void {
    const id = this.selectedId();
    if (!id) return;
    this.mounts.update((list) => list.filter((m) => m.id !== id));
    this.selectedId.set(null);
    this.scheduleSave();
  }

  /** Write the holder Object3D's position and quaternion (model-local) back to the mount entry. */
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
    this.mounts.update((list) =>
      list.map((m) => (m.id === id ? { ...m, position, quaternion } : m)),
    );
    this.scheduleSave();
  }

  clear(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.defId.set(null);
    this.mounts.set([]);
    this.selectedId.set(null);
    this.saveStatus.set(null);
    this.previewModelDefId.set(null);
    this.previewMountId.set(null);
    this.previewLoading.set(false);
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
      const r = await fetch(`/api/objects/${encodeURIComponent(id)}/mounts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mounts: this.mounts() }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      this.saveStatus.set("Saved");
      setTimeout(() => this.saveStatus.set(null), 1500);
    } catch (err) {
      this.saveStatus.set(`Save failed: ${(err as Error).message}`);
    }
  }
}
