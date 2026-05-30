import * as THREE from "three";

/**
 * Bind a pre-retargeted animation clip to a target character.
 *
 * Clips in `assets/animations/` are retargeted **offline** onto the canonical
 * Mixamo skeleton (`mixamorig:*` bone names) by `tools/retarget.py` at import
 * time — including the rest-pose/bone-axis math that runtime can't do well. So
 * this runtime step is intentionally thin: it only needs to
 *
 *  1. **Bind by bone name** — every character in this project shares the Mixamo
 *     rig, so an exact name match (with a `mixamorig:` / separator-insensitive
 *     fallback) resolves each track to a target bone. Unmappable tracks are
 *     dropped to avoid `THREE.PropertyBinding: No target node found …` warnings.
 *
 *  2. **Keep rotations only** — humanoid motion needs bone *rotations*; the
 *     target's own rest pose supplies bone lengths. Position/scale tracks carry
 *     the source rig's units and would warp the model, so we discard all `scale`
 *     and non-hip `position` tracks (the hip's position is kept only on request).
 *
 * If a clip resolves zero tracks it almost certainly wasn't retargeted — a dev
 * warning flags that so a bad import is caught early rather than failing silently.
 */
export function retargetClip(
  targetModel: THREE.Object3D,
  clip: THREE.AnimationClip,
  options: { keepHipPosition?: boolean } = {},
): THREE.AnimationClip {
  const targetBones = collectBones(targetModel);
  if (targetBones.length === 0) return clip; // not skinned — leave as-is

  const byExact = new Set<string>();
  const byNormalized = new Map<string, string>();
  for (const b of targetBones) {
    byExact.add(b.name);
    byNormalized.set(normalize(b.name), b.name);
  }

  const resolveTarget = (sourceNode: string): string | null => {
    if (byExact.has(sourceNode)) return sourceNode;
    return byNormalized.get(normalize(sourceNode)) ?? null;
  };

  // Hip = source track bone that normalizes to hips/pelvis/root.
  const hipName = clip.tracks
    .map((t) => t.name.slice(0, t.name.lastIndexOf(".")))
    .find((n) => {
      const norm = normalize(n);
      return norm.includes("hip") || norm.includes("pelvis") || norm.includes("root");
    });

  const tracks: THREE.KeyframeTrack[] = [];
  for (const track of clip.tracks) {
    const lastDot = track.name.lastIndexOf(".");
    const sourceNode = track.name.slice(0, lastDot);
    const property = track.name.slice(lastDot + 1);

    const keep =
      property === "quaternion" ||
      (property === "position" && options.keepHipPosition === true && sourceNode === hipName);
    if (!keep) continue;

    const targetName = resolveTarget(sourceNode);
    if (!targetName) continue; // unmappable bone — skip (prevents binding warnings)

    const cloned = track.clone();
    cloned.name = `${targetName}.${property}`;
    tracks.push(cloned);
  }

  if (tracks.length === 0) {
    console.warn(
      `[retargetClip] Clip "${clip.name}" resolved 0 tracks against this rig — ` +
        `was it retargeted onto the canonical skeleton at import time?`,
    );
  }

  return new THREE.AnimationClip(clip.name, clip.duration, tracks);
}

function collectBones(root: THREE.Object3D): THREE.Bone[] {
  const bones: THREE.Bone[] = [];
  root.traverse((o) => {
    if ((o as THREE.Bone).isBone) bones.push(o as THREE.Bone);
  });
  return bones;
}

/** Lowercase, drop namespace prefixes (`mixamorig:Hips` → `hips`) and separators. */
function normalize(name: string): string {
  let n = name.toLowerCase();
  const colon = n.lastIndexOf(":");
  if (colon >= 0) n = n.slice(colon + 1);
  return n.replace(/[\s._-]+/g, "");
}
