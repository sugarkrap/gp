import { Injectable, signal } from "@angular/core";

/**
 * State for the moon disc rendered in the night sky.
 *
 * The mesh itself lives in GameSceneService (like the water mesh); this service
 * just holds the reactive settings so the editor's Settings dialog and the map
 * (de)serialiser can drive it.
 */
@Injectable({ providedIn: "root" })
export class MoonService {
  /** Whether the moon is rendered. */
  readonly enabled = signal(false);
  /** Asset-registry texture id used for the moon's face. */
  readonly textureId = signal<string | null>("tex-moon");
  /** Apparent size of the moon disc in world units at its sky distance. */
  readonly size = signal(600);
  /** Elevation above the horizon, in degrees (0 = horizon, 90 = zenith). */
  readonly elevation = signal(30);
  /** Compass azimuth, in degrees (0–360). 180 ≈ the default spawn look direction. */
  readonly azimuth = signal(180);
  /** Whether a directional "moonlight" is cast from the moon's sky position. */
  readonly lightEnabled = signal(false);
  /** Moonlight strength. */
  readonly lightIntensity = signal(1.0);
  /** Moonlight color (hex). Defaults to a pale blue. */
  readonly lightColor = signal("#9bb0ff");
  /** Whether the moonlight casts shadows. */
  readonly lightShadow = signal(false);
  /** Whether the moon emits a glow halo ("bloom"). */
  readonly bloomEnabled = signal(false);
  /** Bloom strength (0–1): drives the halo's size and brightness. */
  readonly bloom = signal(0.5);
}
