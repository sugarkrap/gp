export interface BoneKeyframe {
  time: number;
  position: [number, number, number];
  quaternion: [number, number, number, number]; // x, y, z, w
  scale: [number, number, number];
}

export interface BoneTrack {
  bone: string;
  keyframes: BoneKeyframe[];
}

/** Interpolation curve applied between a clip's keyframes. */
export type EasingType = "linear" | "easeIn" | "easeOut" | "bezier";

/**
 * A named marker placed at a specific time in a clip. Markers are stored at
 * the clip level (not per-bone) and fire `game.animate.onEvent` callbacks
 * during runtime playback when the playhead crosses them.
 */
export interface AnimationMarker {
  /** Time in seconds from the start of the clip. */
  time: number;
  /** Name shown on the timeline and used in `game.animate.onEvent(clip, name, cb)`. */
  name: string;
}

export interface PropAnimation {
  id: string;
  name: string;
  objectId: string;
  duration: number;
  createdAt: string;
  tracks: BoneTrack[];
  /** Tween curve for the whole clip (defaults to linear). */
  easing?: EasingType;
  /** Yaw (degrees, around vertical) applied to the root/hips — fixes the facing
   *  mismatch when a clip is retargeted from a differently-oriented rig. */
  rootYaw?: number;
  /** Named event markers placed at specific times in the clip. */
  markers?: AnimationMarker[];
}
