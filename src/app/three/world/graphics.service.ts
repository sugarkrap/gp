import { Injectable, effect, signal } from "@angular/core";
import { toObservable } from "@angular/core/rxjs-interop";

export const RENDER_SCALES   = [1, 0.75, 0.5, 0.25] as const;
export const TEXTURE_SCALES  = [1, 0.5, 0.25] as const;

export type RenderScale  = (typeof RENDER_SCALES)[number];
export type TextureScale = (typeof TEXTURE_SCALES)[number];

const NS = "gfx.";

function load<T>(key: string, def: T): T {
  try {
    const raw = localStorage.getItem(NS + key);
    return raw !== null ? (JSON.parse(raw) as T) : def;
  } catch {
    return def;
  }
}

function save<T>(key: string, val: T): void {
  try { localStorage.setItem(NS + key, JSON.stringify(val)); } catch { /* quota / private mode */ }
}

/**
 * Graphics quality settings — the single source of truth for hardware-level
 * caps.  All settings are persisted to localStorage so they survive reloads.
 *
 * Consumers that need to react to changes (Three.js material traversal, renderer
 * configuration, etc.) should subscribe to the `$`-suffixed observables.
 */
@Injectable({ providedIn: "root" })
export class GraphicsService {
  // ── Toggles ──────────────────────────────────────────────────────────────────

  /** Enable roughness + normal maps on all loaded materials. */
  readonly roughnessNormal = signal<boolean>(load("roughnessNormal", true));

  /** Enable the global shadow map (all shadow casters / receivers). */
  readonly shadows = signal<boolean>(load("shadows", true));

  /**
   * Enable shadows cast by the moonlight directional light.
   * Only meaningful when `shadows` is also on.
   */
  readonly nightShadows = signal<boolean>(load("nightShadows", true));

  /**
   * Master switch for cloud rendering.  Acts as a hardware cap — clouds are
   * suppressed even when the loaded map has them enabled.
   */
  readonly clouds = signal<boolean>(load("clouds", true));

  // ── Resolution scales ─────────────────────────────────────────────────────

  /** Renderer pixel-ratio multiplier (applied on top of devicePixelRatio). */
  readonly renderScale = signal<RenderScale>(load("renderScale", 1));

  /** Downscale factor for terrain diffuse / blend textures at load time. */
  readonly terrainScale = signal<TextureScale>(load("terrainScale", 1));

  /** Downscale factor for decal textures at load time. */
  readonly decalScale = signal<TextureScale>(load("decalScale", 1));

  // ── Observables for Three.js consumers ───────────────────────────────────────
  // Each emits the current value on subscribe, then on every subsequent change.

  readonly roughnessNormal$ = toObservable(this.roughnessNormal);
  readonly shadows$         = toObservable(this.shadows);
  readonly nightShadows$    = toObservable(this.nightShadows);
  readonly clouds$          = toObservable(this.clouds);
  readonly renderScale$     = toObservable(this.renderScale);
  readonly terrainScale$    = toObservable(this.terrainScale);
  readonly decalScale$      = toObservable(this.decalScale);

  constructor() {
    effect(() => save("roughnessNormal", this.roughnessNormal()));
    effect(() => save("shadows",         this.shadows()));
    effect(() => save("nightShadows",    this.nightShadows()));
    effect(() => save("clouds",          this.clouds()));
    effect(() => save("renderScale",     this.renderScale()));
    effect(() => save("terrainScale",    this.terrainScale()));
    effect(() => save("decalScale",      this.decalScale()));
  }
}
