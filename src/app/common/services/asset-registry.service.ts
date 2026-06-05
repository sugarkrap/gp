import { Injectable, signal } from "@angular/core";
import { GameTexture } from "../models/texture.model";
import { GameObject } from "../models/game-object.model";
import { AnimationEntry } from "../models/animation.model";

@Injectable({ providedIn: "root" })
export class AssetRegistryService {
  // Editor-generated color-only textures. File-based textures are appended async from the API.
  readonly textures = signal<GameTexture[]>([
    { id: "tex-grass", name: "Grass", color: "#4caf50" },
    { id: "tex-dirt", name: "Dirt", color: "#795548", editorGenerated: true },
    { id: "tex-stone", name: "Stone", color: "#9e9e9e", editorGenerated: true },
    { id: "tex-moon", name: "Moon", color: "#cfcfcf", url: "/textures/moon.webp" },
  ]);

  // Built-in procedural/light objects. Model objects are appended async from the API.
  readonly objects = signal<GameObject[]>([
    {
      id: "obj-cube",
      name: "Cube",
      type: "cube",
      kind: "mesh",
      category: "static",
      subcategory: "dummy",
      defaultColor: "#ff6600",
    },
    {
      id: "obj-sphere",
      name: "Sphere",
      type: "sphere",
      kind: "mesh",
      category: "static",
      subcategory: "dummy",
      defaultColor: "#6688ff",
    },
    {
      id: "obj-particle-basic",
      name: "Basic Particles",
      type: "particle-basic",
      kind: "particle",
      category: "particle",
      subcategory: "sparks",
      defaultColor: "#ffd166",
    },
    {
      id: "obj-light-point",
      name: "Point Light",
      type: "light-point",
      kind: "light",
      category: "light",
      subcategory: "omni",
      defaultColor: "#ffffff",
    },
    {
      id: "obj-light-directional",
      name: "Directional Light",
      type: "light-directional",
      kind: "light",
      category: "light",
      subcategory: "directional",
      defaultColor: "#fff4d6",
    },
    {
      id: "obj-scene-camera",
      name: "Scene Camera",
      type: "camera",
      kind: "camera",
      category: "camera",
      subcategory: "scene",
      defaultColor: "#44ccff",
    },
  ]);

  private static readonly CUSTOM_COLORS_KEY = "editor.customColors";

  constructor() {
    this.animationsReady = new Promise<void>((resolve) => {
      this._resolveAnimationsReady = resolve;
    });
    this.loadCustomColors();
    this.loadFileTextures();
    this.loadModelObjects();
    this.loadAnimations();
    this.loadDecalTextures();
  }

  /** Load user-defined paint colors persisted in localStorage. */
  private loadCustomColors(): void {
    try {
      const raw = localStorage.getItem(AssetRegistryService.CUSTOM_COLORS_KEY);
      if (!raw) return;
      const custom = JSON.parse(raw) as GameTexture[];
      const existingIds = new Set(this.textures().map((t) => t.id));
      const fresh = custom.filter((t) => !existingIds.has(t.id));
      if (fresh.length) this.textures.update((list) => [...list, ...fresh]);
    } catch (err) {
      console.warn("[AssetRegistry] Could not load custom colors:", err);
    }
  }

  private persistCustomColors(): void {
    const custom = this.textures().filter((t) => t.editorGenerated && t.custom);
    localStorage.setItem(
      AssetRegistryService.CUSTOM_COLORS_KEY,
      JSON.stringify(custom),
    );
  }

  /** Register a new user-defined paint color (color-only texture). */
  addCustomColor(name: string, color: string): void {
    const id = "tex-custom-" + Date.now().toString(36);
    this.textures.update((list) => [
      ...list,
      { id, name, color, editorGenerated: true, custom: true },
    ]);
    this.persistCustomColors();
  }

  /** Remove a user-defined paint color. */
  removeCustomColor(id: string): void {
    this.textures.update((list) => list.filter((t) => t.id !== id));
    this.persistCustomColors();
  }

  private loadFileTextures(): void {
    // Fetch directly from Vite's static server — works without Express.
    fetch("/textures.json")
      .then((r) => r.json())
      .then((data: GameTexture[]) => {
        const existingIds = new Set(this.textures().map((t) => t.id));
        const fresh = data.filter((t) => !existingIds.has(t.id));
        if (fresh.length) this.textures.update((list) => [...list, ...fresh]);
      })
      .catch((err) =>
        console.warn("[AssetRegistry] Could not load file textures:", err),
      );
  }

  /** Run sync-textures on the server then reload the catalog into the signal. */
  async syncTextures(): Promise<void> {
    try {
      await fetch("/api/tools/sync-textures", { method: "POST" });
      const r = await fetch("/api/textures");
      const data = (await r.json()) as { textures: GameTexture[] };
      const existingIds = new Set(this.textures().map((t) => t.id));
      const fresh = data.textures.filter((t) => !existingIds.has(t.id));
      if (fresh.length) this.textures.update((list) => [...list, ...fresh]);
    } catch (err) {
      console.warn("[AssetRegistry] Could not sync textures:", err);
    }
  }

  // ── Decal Textures (distinct registry) ──────────────────────────────────────

  /** Decal textures from assets/decals/ — separate from the main texture registry. */
  readonly decalTextures = signal<GameTexture[]>([]);

  private loadDecalTextures(): void {
    fetch("/api/decals")
      .then((r) => r.json())
      .then((data: { decals: GameTexture[] }) => {
        this.decalTextures.set(data.decals ?? []);
      })
      .catch((err) =>
        console.warn("[AssetRegistry] Could not load decal textures:", err),
      );
  }

  /** Re-scan decals folder and refresh the registry. */
  async syncDecalTextures(): Promise<void> {
    try {
      const r = await fetch("/api/decals");
      const data = (await r.json()) as { decals: GameTexture[] };
      this.decalTextures.set(data.decals ?? []);
    } catch (err) {
      console.warn("[AssetRegistry] Could not sync decal textures:", err);
    }
  }

  private loadModelObjects(): void {
    fetch("/api/objects")
      .then((r) => r.json())
      .then((data: { objects: Partial<GameObject>[] }) => {
        const models: GameObject[] = data.objects.map(
          (o) =>
            ({
              type: "model",
              kind: "mesh",
              category: "static",
              defaultColor: "#ffffff",
              ...o,
            }) as GameObject,
        );
        this.objects.update((list) => [...list, ...models]);
      })
      .catch((err) =>
        console.warn("[AssetRegistry] Could not load model objects:", err),
      );
  }

  // ── Animations ──────────────────────────────────────────────────────────────

  readonly animations = signal<AnimationEntry[]>([]);
  /** Resolves once the animations registry has been fetched (success or failure). */
  readonly animationsReady: Promise<void>;
  private _resolveAnimationsReady!: () => void;

  private loadAnimations(): void {
    fetch("/api/animations")
      .then((r) => r.json())
      .then((data: { animations: AnimationEntry[] }) => {
        this.animations.set(data.animations ?? []);
      })
      .catch((err) =>
        console.warn("[AssetRegistry] Could not load animations:", err),
      )
      .finally(() => this._resolveAnimationsReady());
  }

  addTexture(texture: GameTexture): void {
    this.textures.update((list) => [...list, texture]);
  }

  removeTexture(id: string): void {
    this.textures.update((list) => list.filter((t) => t.id !== id));
    fetch(`/api/textures/${id}`, { method: "DELETE" }).catch((err) =>
      console.warn("[AssetRegistry] Could not delete texture:", err),
    );
  }

  addObject(obj: GameObject): void {
    this.objects.update((list) => [...list, obj]);
  }

  removeObject(id: string): void {
    this.objects.update((list) => list.filter((o) => o.id !== id));
    fetch(`/api/objects/${id}`, { method: "DELETE" }).catch((err) =>
      console.warn("[AssetRegistry] Could not delete object:", err),
    );
  }

  /** Remove multiple objects atomically — single server request prevents concurrent-write corruption. */
  removeObjects(ids: string[]): void {
    if (!ids.length) return;
    const idSet = new Set(ids);
    this.objects.update((list) => list.filter((o) => !idSet.has(o.id)));
    fetch("/api/objects/bulk", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids }),
    }).catch((err) =>
      console.warn("[AssetRegistry] Could not bulk-delete objects:", err),
    );
  }
}
