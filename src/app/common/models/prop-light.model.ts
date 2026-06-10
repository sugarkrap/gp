export type IntensityAnimation = 'none' | 'flame';

export interface PropLight {
  id: string;
  type: 'point' | 'directional';
  name: string;
  color: string;        // hex e.g. "#ffffff"
  intensity: number;
  position: [number, number, number]; // model-local
  range?: number;       // point light only (THREE.PointLight.distance, 0=infinite)
  targetOffset?: [number, number, number]; // directional only, default [0,-1,0]
  intensityAnimation?: IntensityAnimation;
  intensityAnimMin?: number;   // absolute minimum intensity during animation
  intensityAnimMax?: number;   // absolute maximum intensity during animation
  intensityAnimSpeed?: number; // speed multiplier (default 1.0)
}
