import * as THREE from "three";
import type { PropAnimation, EasingType } from "../common/models/prop-animation.model";
import { canonicalBone } from "./bone-names";

/** Map a 0..1 progress through a clip's easing curve. */
export function ease(type: EasingType | undefined, t: number): number {
  switch (type) {
    case "easeIn": return t * t;
    case "easeOut": return 1 - (1 - t) * (1 - t);
    case "bezier": return t * t * (3 - 2 * t); // smoothstep (ease-in-out)
    default: return t; // linear
  }
}

/** Samples per keyframe segment when baking a non-linear curve for THREE. */
const RESAMPLE_STEPS = 12;

/**
 * Convert a keyframe-based prop animation (bone tracks of position/quaternion/
 * scale) into a native THREE.AnimationClip so it can play through a standard
 * AnimationMixer. Bone names map directly to the model's nodes — no retargeting.
 *
 * Shared by the editor (preview) and the in-game runtime so both play prop-tool
 * clips identically.
 */
export function propAnimationToClip(anim: PropAnimation): THREE.AnimationClip {
  const eased = anim.easing && anim.easing !== "linear";
  // Root-yaw: premultiplied onto the hips track's rotations so the baked clip
  // faces the right way in-game (mirrors the editor's live applyRootYaw).
  const hipsBone = anim.rootYaw
    ? anim.tracks.find((t) => canonicalBone(t.bone) === "hips")?.bone
    : undefined;
  const yawQ = anim.rootYaw
    ? new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), (anim.rootYaw * Math.PI) / 180)
    : null;
  const tracks: THREE.KeyframeTrack[] = [];
  for (const t of anim.tracks) {
    if (!t.keyframes.length) continue;
    const applyYaw = yawQ && t.bone === hipsBone;
    const kfs = [...t.keyframes].sort((a, b) => a.time - b.time);
    const times: number[] = [];
    const pos: number[] = [];
    const quat: number[] = [];
    const scl: number[] = [];

    const pushSample = (time: number, p: number[], q: number[], s: number[]): void => {
      times.push(time);
      pos.push(p[0], p[1], p[2]);
      if (applyYaw && yawQ) {
        const rotated = new THREE.Quaternion(q[0], q[1], q[2], q[3]).premultiply(yawQ);
        quat.push(rotated.x, rotated.y, rotated.z, rotated.w);
      } else {
        quat.push(q[0], q[1], q[2], q[3]);
      }
      scl.push(s[0], s[1], s[2]);
    };

    if (!eased || kfs.length < 2) {
      for (const k of kfs) pushSample(k.time, k.position, k.quaternion, k.scale);
    } else {
      // Bake the easing into dense linear samples so THREE reproduces the curve.
      const qa = new THREE.Quaternion();
      const qb = new THREE.Quaternion();
      pushSample(kfs[0].time, kfs[0].position, kfs[0].quaternion, kfs[0].scale);
      for (let i = 0; i < kfs.length - 1; i++) {
        const a = kfs[i], b = kfs[i + 1];
        qa.set(a.quaternion[0], a.quaternion[1], a.quaternion[2], a.quaternion[3]);
        qb.set(b.quaternion[0], b.quaternion[1], b.quaternion[2], b.quaternion[3]);
        for (let step = 1; step <= RESAMPLE_STEPS; step++) {
          const f = step / RESAMPLE_STEPS;
          const e = ease(anim.easing, f);
          const time = a.time + (b.time - a.time) * f;
          const p = [0, 1, 2].map((c) => a.position[c] + (b.position[c] - a.position[c]) * e);
          const s = [0, 1, 2].map((c) => a.scale[c] + (b.scale[c] - a.scale[c]) * e);
          const q = qa.clone().slerp(qb, e);
          pushSample(time, p, [q.x, q.y, q.z, q.w], s);
        }
      }
    }

    tracks.push(new THREE.VectorKeyframeTrack(`${t.bone}.position`, times, pos));
    tracks.push(new THREE.QuaternionKeyframeTrack(`${t.bone}.quaternion`, times, quat));
    tracks.push(new THREE.VectorKeyframeTrack(`${t.bone}.scale`, times, scl));
  }
  const clip = new THREE.AnimationClip(anim.name || "prop", anim.duration, tracks);
  if (anim.markers?.length) {
    // Store a lightweight copy so the runtime can fire onEvent callbacks.
    clip.userData['markers'] = anim.markers.map((m) => ({ time: m.time, name: m.name }));
  }
  return clip;
}

/** Fetch a saved prop animation from the server by id (null if missing). */
export async function fetchPropAnimation(id: string): Promise<PropAnimation | null> {
  const r = await fetch(`/api/prop-animations/${encodeURIComponent(id)}`);
  if (!r.ok) return null;
  return (await r.json()) as PropAnimation;
}
