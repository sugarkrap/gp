import { Injectable, computed, signal } from "@angular/core";
import * as THREE from "three";
import type { PropWaterZone } from "../../../../../common/models/water-zone.model";
import type { GizmoMode } from "../terrain.types";

@Injectable({ providedIn: "root" })
export class PropWaterZonesService {
  readonly defId = signal<string | null>(null);
  readonly zones = signal<PropWaterZone[]>([]);
  readonly selectedId = signal<string | null>(null);
  readonly gizmoMode = signal<GizmoMode>("translate");
  readonly saveStatus = signal<string | null>(null);

  readonly selected = computed<PropWaterZone | null>(() => {
    const id = this.selectedId();
    return id ? (this.zones().find((z) => z.id === id) ?? null) : null;
  });

  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  async load(defId: string): Promise<void> {
    this.defId.set(defId);
    this.selectedId.set(null);
    this.saveStatus.set(null);
    try {
      const r = await fetch(`/api/objects/${encodeURIComponent(defId)}/bounds`);
      if (!r.ok) {
        this.zones.set([]);
        return;
      }
      const data = (await r.json()) as { waterZones?: PropWaterZone[] };
      this.zones.set(Array.isArray(data.waterZones) ? data.waterZones : []);
    } catch {
      this.zones.set([]);
    }
  }

  addZone(): void {
    const zone: PropWaterZone = {
      id: crypto.randomUUID(),
      name: `Water Zone ${this.zones().length + 1}`,
      enabled: true,
      position: [0, 0.5, 0],
      size: [1, 1],
      rotation: 0,
      shape: 'rectangle',
    };
    this.zones.update((list) => [...list, zone]);
    this.selectedId.set(zone.id);
    this.scheduleSave();
  }

  duplicateZone(id: string): void {
    const src = this.zones().find((z) => z.id === id);
    if (!src) return;
    const copy: PropWaterZone = {
      ...src,
      id: crypto.randomUUID(),
      name: `${src.name} copy`,
    };
    this.zones.update((list) => [...list, copy]);
    this.selectedId.set(copy.id);
    this.scheduleSave();
  }

  deleteSelected(): void {
    const id = this.selectedId();
    if (!id) return;
    this.zones.update((list) => list.filter((z) => z.id !== id));
    this.selectedId.set(null);
    this.scheduleSave();
  }

  update(id: string, changes: Partial<PropWaterZone>): void {
    this.zones.update((list) =>
      list.map((z) => (z.id === id ? { ...z, ...changes } : z)),
    );
    this.scheduleSave();
  }

  /** Write the holder Object3D's position, Y rotation, and XZ scale back to the zone entry. */
  setFromObject(id: string, holder: THREE.Object3D): void {
    const position: [number, number, number] = [
      holder.position.x,
      holder.position.y,
      holder.position.z,
    ];
    const rotation = holder.rotation.y;
    const size: [number, number] = [
      Math.max(0.001, Math.abs(holder.scale.x)),
      Math.max(0.001, Math.abs(holder.scale.z)),
    ];
    this.zones.update((list) =>
      list.map((z) => (z.id === id ? { ...z, position, rotation, size } : z)),
    );
    this.scheduleSave();
  }

  clear(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.defId.set(null);
    this.zones.set([]);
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
      const r = await fetch(`/api/objects/${encodeURIComponent(id)}/water-zones`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ waterZones: this.zones() }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      this.saveStatus.set("Saved");
      setTimeout(() => this.saveStatus.set(null), 1500);
    } catch (err) {
      this.saveStatus.set(`Save failed: ${(err as Error).message}`);
    }
  }
}
