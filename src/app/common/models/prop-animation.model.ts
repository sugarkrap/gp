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

export interface PropAnimation {
  id: string;
  name: string;
  objectId: string;
  duration: number;
  createdAt: string;
  tracks: BoneTrack[];
}
