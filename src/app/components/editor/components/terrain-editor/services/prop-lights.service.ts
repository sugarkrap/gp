import { Injectable, computed, signal } from "@angular/core";
import * as THREE from "three";
import type { PropLight } from "../../../../../common/models/prop-light.model";
import type { GizmoMode } from "../terrain.types";

@Injectable({ providedIn: "root" })
export class PropLightsService {
  readonly defId = signal<string | null>(null);
  readonly lights = signal<PropLight[]>([]);
  readonly selectedId = signal<string | null>(null);
  readonly gizmoMode = signal<GizmoMode>("translate");
  readonly saveStatus = signal<string | null>(null);

  readonly selected = computed<PropLight | null>(() => {
    const id = this.selectedId();
    return id ? (this.lights().find((l) => l.id === id) ?? null) : null;
  });

  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  async load(defId: string): Promise<void> {
    this.defId.set(defId);
    this.selectedId.set(null);
    this.saveStatus.set(null);
    try {
      const r = await fetch(`/api/objects/${encodeURIComponent(defId)}/bounds`);
      if (!r.ok) {
        this.lights.set([]);
        return;
      }
      const data = (await r.json()) as { lights?: PropLight[] };
      this.lights.set(Array.isArray(data.lights) ? data.lights : []);
    } catch {
      this.lights.set([]);
    }
  }

  addLight(type: 'point' | 'directional'): void {
    const light: PropLight =
      type === 'point'
        ? {
            id: crypto.randomUUID(),
            type: 'point',
            name: `Point Light ${this.lights().length + 1}`,
            color: '#ffddaa',
            intensity: 1.5,
            position: [0, 1, 0],
            range: 10,
          }
        : {
            id: crypto.randomUUID(),
            type: 'directional',
            name: `Directional Light ${this.lights().length + 1}`,
            color: '#ffffff',
            intensity: 0.8,
            position: [0, 2, 0],
            targetOffset: [0, -1, 0],
          };
    this.lights.update((list) => [...list, light]);
    this.selectedId.set(light.id);
    this.scheduleSave();
  }

  deleteSelected(): void {
    const id = this.selectedId();
    if (!id) return;
    this.lights.update((list) => list.filter((l) => l.id !== id));
    this.selectedId.set(null);
    this.scheduleSave();
  }

  /** Write the holder Object3D's position (model-local) back to the light entry. */
  setFromObject(id: string, holder: THREE.Object3D): void {
    const position: [number, number, number] = [
      holder.position.x,
      holder.position.y,
      holder.position.z,
    ];
    this.lights.update((list) =>
      list.map((l) => (l.id === id ? { ...l, position } : l)),
    );
    this.scheduleSave();
  }

  updateLight(id: string, changes: Partial<PropLight>): void {
    this.lights.update((list) =>
      list.map((l) => (l.id === id ? { ...l, ...changes } : l)),
    );
    this.scheduleSave();
  }

  clear(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.defId.set(null);
    this.lights.set([]);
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
      const r = await fetch(`/api/objects/${encodeURIComponent(id)}/lights`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lights: this.lights() }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      this.saveStatus.set("Saved");
      setTimeout(() => this.saveStatus.set(null), 1500);
    } catch (err) {
      this.saveStatus.set(`Save failed: ${(err as Error).message}`);
    }
  }
}
