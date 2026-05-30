/** A single animation clip extracted from a glTF file. */
export interface AnimationEntry {
  id: string;
  name: string;
  /** URL to the .gltf file containing animations. */
  url: string;
  /** Names of animation clips found in the glTF (populated at extract time). */
  clips: string[];
  /** Source rig the FBX was authored for, e.g. "mixamo", "ue-mannequin". */
  sourceRig?: string;
  /** True if clips were retargeted onto the canonical skeleton at extract time. */
  retargeted?: boolean;
}
