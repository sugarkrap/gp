import * as THREE from "three";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";
import type { PropAnimation, BoneTrack } from "../common/models/prop-animation.model";
import { normalizeBone, canonicalBone } from "./bone-names";

// Re-export so existing importers (terrain editor) keep working.
export { normalizeBone, canonicalBone };

/** Parsed animation data from a dropped FBX, ready to retarget onto a rig. */
export interface FbxAnimData {
  name: string;
  duration: number;
  /** Bone (node) names that have animation tracks in the clip. */
  boneNames: string[];
  clip: THREE.AnimationClip;
}

/** Parse an FBX file and return its first animation clip + animated bone names. */
export async function loadFbxClip(file: File): Promise<FbxAnimData | null> {
  const buf = await file.arrayBuffer();
  const group = new FBXLoader().parse(buf, "");
  const clip = group.animations?.[0];
  if (!clip) return null;
  const names = (clip.tracks as Array<{ name: string }>).map(
    (t) => t.name.slice(0, t.name.lastIndexOf(".")),
  );
  const boneNames: string[] = [...new Set(names)];
  return { name: clip.name || file.name.replace(/\.fbx$/i, ""), duration: clip.duration, boneNames, clip };
}

/**
 * Auto-pair the target rig's bones to the FBX's bones by normalized name.
 * Returns a map of rigBoneName → fbxBoneName for the ones that match.
 */
export function autoMatchBones(rigBones: string[], fbxBones: string[]): Map<string, string> {
  const fbxByNorm = new Map<string, string>();
  for (const f of fbxBones) fbxByNorm.set(normalizeBone(f), f);
  // Canonical humanoid key → fbx bone (shortest name wins for a given key).
  const fbxByCanon = new Map<string, string>();
  for (const f of fbxBones) {
    const c = canonicalBone(f);
    if (!c) continue;
    const cur = fbxByCanon.get(c);
    if (!cur || f.length < cur.length) fbxByCanon.set(c, f);
  }

  const map = new Map<string, string>();
  const used = new Set<string>();
  for (const r of rigBones) {
    // 1) exact / normalized name (same-rig clips); 2) canonical humanoid key.
    let f = fbxByNorm.get(normalizeBone(r));
    if (!f || used.has(f)) {
      const c = canonicalBone(r);
      f = c ? fbxByCanon.get(c) : undefined;
    }
    if (f && !used.has(f)) {
      map.set(r, f);
      used.add(f); // never map two rig bones to the same clip bone
    }
  }
  return map;
}

/**
 * Build a PropAnimation by sampling the FBX clip's bone **rotations** onto the
 * target rig (via `rigToFbx`). Position/scale are taken from the rig's rest pose
 * so foreign units (Mixamo cm) can't warp the model — same philosophy as the
 * offline retargeter.
 */
export function buildPropAnimationFromFbx(
  data: FbxAnimData,
  rigToFbx: Map<string, string>,
  modelGroup: THREE.Group,
  objectId: string,
  name: string,
  fps = 30,
  rootYaw = 0,
): PropAnimation {
  // Rest-pose position/scale per rig bone.
  const rest = new Map<string, { pos: [number, number, number]; scale: [number, number, number] }>();
  modelGroup.traverse((node) => {
    if ((node as THREE.Bone).isBone) {
      const b = node as THREE.Bone;
      rest.set(b.name, {
        pos: [b.position.x, b.position.y, b.position.z],
        scale: [b.scale.x, b.scale.y, b.scale.z],
      });
    }
  });

  // Quaternion interpolants per FBX bone.
  const quatInterp = new Map<string, THREE.Interpolant>();
  for (const track of data.clip.tracks) {
    const dot = track.name.lastIndexOf(".");
    if (track.name.slice(dot + 1) === "quaternion") {
      quatInterp.set(track.name.slice(0, dot), track.createInterpolant());
    }
  }

  const frames = Math.max(2, Math.round(data.duration * fps) + 1);
  const tracks: BoneTrack[] = [];
  for (const [rigBone, fbxBone] of rigToFbx) {
    const interp = quatInterp.get(fbxBone);
    const r = rest.get(rigBone);
    if (!interp || !r) continue;
    const r4 = (x: number): number => Math.round(x * 1e4) / 1e4;
    const keyframes = [];
    for (let i = 0; i < frames; i++) {
      const time = (i / (frames - 1)) * data.duration;
      const q = interp.evaluate(time) as ArrayLike<number>;
      keyframes.push({
        time: r4(time),
        position: r.pos.map(r4) as [number, number, number],
        quaternion: [r4(q[0]), r4(q[1]), r4(q[2]), r4(q[3])] as [number, number, number, number],
        scale: r.scale.map(r4) as [number, number, number],
      });
    }
    tracks.push({ bone: rigBone, keyframes });
  }

  return {
    id: crypto.randomUUID(),
    name,
    objectId,
    duration: parseFloat(data.duration.toFixed(4)),
    createdAt: new Date().toISOString(),
    tracks,
    easing: "linear",
    rootYaw,
  };
}
