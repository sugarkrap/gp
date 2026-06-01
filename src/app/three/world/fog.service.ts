import { Injectable, signal } from "@angular/core";
import * as THREE from "three";
import {
  cameraPosition,
  distance,
  fog,
  positionWorld,
  smoothstep,
  uniform,
} from "three/tsl";

@Injectable({ providedIn: "root" })
export class FogService {
  readonly enabled = signal(false);
  readonly color = signal("#b0c8e0");
  /** Far-plane distance for radial fog (near is fixed at 20). */
  readonly distance = signal(200);

  /** TSL uniform for the fog color. */
  readonly uColor = uniform(new THREE.Color(this.color()));
  /** TSL uniform for the fog start radius. */
  readonly uNear = uniform(20);
  /** TSL uniform for the fog end radius. */
  readonly uFar = uniform(this.distance());

  /**
   * Spherical (N64-style) fog node — radial distance from camera.
   * Unlike Three.js's built-in linear fog (depth-based), this fades
   * based on true 3-D world-space distance, giving that round N64 look.
   */
  readonly node = fog(
    this.uColor,
    smoothstep(
      this.uNear,
      this.uFar,
      distance(positionWorld, cameraPosition),
    ),
  );
}
