import { Injectable, signal } from "@angular/core";

export interface MapEntry {
  name: string;
  /** URL to load the zip from (via the API or static path). */
  url: string;
}

@Injectable({ providedIn: "root" })
export class MapRegistryService {
  readonly maps = signal<MapEntry[]>([]);
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);

  /** Fetch the current map list from the server. */
  async refresh(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const res = await fetch("/api/maps");
      if (!res.ok) throw new Error(`Server returned ${res.status}`);
      const data = (await res.json()) as { maps: { name: string }[] };
      this.maps.set(
        data.maps.map((m) => ({ name: m.name, url: `/api/maps/${m.name}` })),
      );
    } catch (err) {
      this.error.set("Could not reach map server");
      console.warn("[MapRegistry]", err);
    } finally {
      this.loading.set(false);
    }
  }
}
