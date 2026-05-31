// Pure bone-name helpers (no THREE / FBXLoader deps) so both the editor import
// pipeline and the lightweight game runtime can share them.

/** Maps a `canonicalBone()` key to its Mixamo rig name (`mixamorig:*`). */
export const CANONICAL_TO_MIXAMO: Readonly<Record<string, string>> = {
  hips:            "mixamorig:Hips",
  spine:           "mixamorig:Spine",
  chest:           "mixamorig:Spine1",
  upperchest:      "mixamorig:Spine2",
  neck:            "mixamorig:Neck",
  head:            "mixamorig:Head",
  "left.shoulder":  "mixamorig:LeftShoulder",
  "left.upperarm":  "mixamorig:LeftArm",
  "left.lowerarm":  "mixamorig:LeftForeArm",
  "left.hand":      "mixamorig:LeftHand",
  "right.shoulder": "mixamorig:RightShoulder",
  "right.upperarm": "mixamorig:RightArm",
  "right.lowerarm": "mixamorig:RightForeArm",
  "right.hand":     "mixamorig:RightHand",
  "left.upperleg":  "mixamorig:LeftUpLeg",
  "left.lowerleg":  "mixamorig:LeftLeg",
  "left.foot":      "mixamorig:LeftFoot",
  "left.toes":      "mixamorig:LeftToeBase",
  "right.upperleg": "mixamorig:RightUpLeg",
  "right.lowerleg": "mixamorig:RightLeg",
  "right.foot":     "mixamorig:RightFoot",
  "right.toes":     "mixamorig:RightToeBase",
  "left.thumb1":    "mixamorig:LeftHandThumb1",
  "left.thumb2":    "mixamorig:LeftHandThumb2",
  "left.thumb3":    "mixamorig:LeftHandThumb3",
  "left.index1":    "mixamorig:LeftHandIndex1",
  "left.index2":    "mixamorig:LeftHandIndex2",
  "left.index3":    "mixamorig:LeftHandIndex3",
  "left.middle1":   "mixamorig:LeftHandMiddle1",
  "left.middle2":   "mixamorig:LeftHandMiddle2",
  "left.middle3":   "mixamorig:LeftHandMiddle3",
  "left.ring1":     "mixamorig:LeftHandRing1",
  "left.ring2":     "mixamorig:LeftHandRing2",
  "left.ring3":     "mixamorig:LeftHandRing3",
  "left.little1":   "mixamorig:LeftHandPinky1",
  "left.little2":   "mixamorig:LeftHandPinky2",
  "left.little3":   "mixamorig:LeftHandPinky3",
  "right.thumb1":   "mixamorig:RightHandThumb1",
  "right.thumb2":   "mixamorig:RightHandThumb2",
  "right.thumb3":   "mixamorig:RightHandThumb3",
  "right.index1":   "mixamorig:RightHandIndex1",
  "right.index2":   "mixamorig:RightHandIndex2",
  "right.index3":   "mixamorig:RightHandIndex3",
  "right.middle1":  "mixamorig:RightHandMiddle1",
  "right.middle2":  "mixamorig:RightHandMiddle2",
  "right.middle3":  "mixamorig:RightHandMiddle3",
  "right.ring1":    "mixamorig:RightHandRing1",
  "right.ring2":    "mixamorig:RightHandRing2",
  "right.ring3":    "mixamorig:RightHandRing3",
  "right.little1":  "mixamorig:RightHandPinky1",
  "right.little2":  "mixamorig:RightHandPinky2",
  "right.little3":  "mixamorig:RightHandPinky3",
};

/** Lowercase, drop namespace prefix (`mixamorig:Hips`→`hips`) and separators. */
export function normalizeBone(name: string): string {
  let n = name.toLowerCase();
  const colon = n.lastIndexOf(":");
  if (colon >= 0) n = n.slice(colon + 1);
  return n.replace(/[\s._-]+/g, "");
}

// Sided parts end with one of these tokens (most specific first).
const SIDED_PARTS: Array<[string[], string]> = [
  [["shoulder", "clavicle"], "shoulder"],
  [["forearm", "lowerarm"], "lowerarm"],
  [["upperarm"], "upperarm"],
  [["arm"], "upperarm"], // Mixamo "LeftArm" = upper arm
  [["upleg", "upperleg", "thigh"], "upperleg"],
  [["lowerleg", "calf", "shin"], "lowerleg"],
  [["leg"], "lowerleg"], // Mixamo "LeftLeg" = lower leg
  [["toebase", "toes", "toe"], "toes"],
  [["foot", "ankle"], "foot"],
  [["hand", "wrist"], "hand"],
];
const CENTER_PARTS: Array<[string[], string]> = [
  [["upperchest", "spine2"], "upperchest"],
  [["chest", "spine1"], "chest"],
  [["spine"], "spine"],
  [["hips", "pelvis"], "hips"],
  [["neck"], "neck"],
  [["head"], "head"],
];

/**
 * Resolve a bone name to a convention-agnostic humanoid key (e.g.
 * `left.upperarm`, `hips`, `left.index2`) — bridging Mixamo (`LeftArm`),
 * VRoid (`J_Bip_L_UpperArm`), Unity, Blender, etc. Returns null for
 * non-humanoid / leaf bones (hair, bust, face, `*_end`).
 */
export function canonicalBone(raw: string): string | null {
  let n = raw.toLowerCase();
  const colon = n.lastIndexOf(":");
  if (colon >= 0) n = n.slice(colon + 1);
  if (n.includes("_end") || n.endsWith("end")) return null;
  // VRoid secondary/adjust chains (hair, bust, face) aren't humanoid.
  if (/j_(sec|adj|opt)_/.test(raw.toLowerCase())) return null;

  const flat = n.replace(/[\s._-]+/g, "");
  const side = /(^|[_:.])l([_:.]|$)/.test(n) || flat.includes("left")
    ? "left"
    : /(^|[_:.])r([_:.]|$)/.test(n) || flat.includes("right")
      ? "right"
      : "";

  // Fingers (most specific): <finger><1-4>.
  const fm = flat.match(/(thumb|index|middle|ring|little|pinky)(\d)/);
  if (fm) {
    const finger = fm[1] === "pinky" ? "little" : fm[1];
    return side ? `${side}.${finger}${fm[2]}` : null;
  }

  for (const [tokens, part] of CENTER_PARTS) {
    if (tokens.some((t) => flat.endsWith(t))) return part;
  }
  for (const [tokens, part] of SIDED_PARTS) {
    if (tokens.some((t) => flat.endsWith(t))) return side ? `${side}.${part}` : null;
  }
  return null;
}
