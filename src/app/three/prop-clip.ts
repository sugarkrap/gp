import * as THREE from "three";
import type { PropAnimation } from "../common/models/prop-animation.model";

/**
 * Convert a keyframe-based prop animation (bone tracks of position/quaternion/
 * scale) into a native THREE.AnimationClip so it can play through a standard
 * AnimationMixer. Bone names map directly to the model's nodes — no retargeting.
 *
 * Shared by the editor (preview) and the in-game runtime so both play prop-tool
 * clips identically.
 */
export function propAnimationToClip(anim: PropAnimation): THREE.AnimationClip {
  const tracks: THREE.KeyframeTrack[] = [];
  for (const t of anim.tracks) {
    if (!t.keyframes.length) continue;
    const times = t.keyframes.map((k) => k.time);
    const pos: number[] = [];
    const quat: number[] = [];
    const scl: number[] = [];
    for (const k of t.keyframes) {
      pos.push(k.position[0], k.position[1], k.position[2]);
      quat.push(k.quaternion[0], k.quaternion[1], k.quaternion[2], k.quaternion[3]);
      scl.push(k.scale[0], k.scale[1], k.scale[2]);
    }
    tracks.push(new THREE.VectorKeyframeTrack(`${t.bone}.position`, times, pos));
    tracks.push(new THREE.QuaternionKeyframeTrack(`${t.bone}.quaternion`, times, quat));
    tracks.push(new THREE.VectorKeyframeTrack(`${t.bone}.scale`, times, scl));
  }
  return new THREE.AnimationClip(anim.name || "prop", anim.duration, tracks);
}

/** Fetch a saved prop animation from the server by id (null if missing). */
export async function fetchPropAnimation(id: string): Promise<PropAnimation | null> {
  const r = await fetch(`/api/prop-animations/${encodeURIComponent(id)}`);
  if (!r.ok) return null;
  return (await r.json()) as PropAnimation;
}
