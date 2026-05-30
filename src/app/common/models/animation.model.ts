/** A single animation clip extracted from a glTF file. */
export interface AnimationEntry {
  id: string;
  name: string;
  /** URL to the .gltf file containing animations. */
  url: string;
  /** Names of animation clips found in the glTF (populated at extract time). */
  clips: string[];
}
