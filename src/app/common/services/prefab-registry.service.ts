import { Injectable, signal } from "@angular/core";
import type { Prefab } from "../models/prefab.model";

@Injectable({ providedIn: "root" })
export class PrefabRegistryService {
  readonly prefabs = signal<Prefab[]>([]);

  constructor() {
    void this.loadPrefabs();
  }

  async loadPrefabs(): Promise<void> {
    try {
      const r = await fetch("/api/prefabs");
      const data = (await r.json()) as { prefabs: Prefab[] };
      this.prefabs.set(data.prefabs ?? []);
    } catch {
      this.prefabs.set([]);
    }
  }

  async savePrefab(prefab: Prefab): Promise<void> {
    const isNew = !this.prefabs().find((p) => p.id === prefab.id);
    if (isNew) {
      await fetch("/api/prefabs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(prefab),
      });
    } else {
      await fetch(`/api/prefabs/${prefab.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(prefab),
      });
    }
    await this.loadPrefabs();
  }

  async deletePrefab(id: string): Promise<void> {
    await fetch(`/api/prefabs/${id}`, { method: "DELETE" });
    this.prefabs.update((list) => list.filter((p) => p.id !== id));
  }
}
