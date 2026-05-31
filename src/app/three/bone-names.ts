// Pure bone-name helpers (no THREE / FBXLoader deps) so both the editor import
// pipeline and the lightweight game runtime can share them.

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
