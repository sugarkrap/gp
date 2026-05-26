import { Injectable, signal } from "@angular/core";

/**
 * Global toggle + tunables for the stylized PSX/Jet-Set-Radio post-processing
 * pipeline. Both the in-game scene and the editor read this service so that
 * the look stays consistent across the whole app.
 */
@Injectable({ providedIn: "root" })
export class StyleShaderService {
  /** Master on/off. */
  readonly enabled = signal(false);

  /** Pixelation: 1 = native, higher = chunkier "PSX" pixels. */
  readonly pixelSize = signal(2);

  /** Outline sampling radius in pixels. */
  readonly outlineThickness = signal(1.4);

  /** How aggressively depth differences become outlines. */
  readonly outlineStrength = signal(28);

  /** Outline ink color (hex). */
  readonly outlineColor = signal("#0a0a14");

  /** Posterize bands per channel (lower = more cartoony). */
  readonly colorLevels = signal(35);

  toggle(): void {
    this.enabled.update((v) => !v);
  }
}
