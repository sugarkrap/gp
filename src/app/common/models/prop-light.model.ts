export interface PropLight {
  id: string;
  type: 'point' | 'directional';
  name: string;
  color: string;        // hex e.g. "#ffffff"
  intensity: number;
  position: [number, number, number]; // model-local
  range?: number;       // point light only (THREE.PointLight.distance, 0=infinite)
  targetOffset?: [number, number, number]; // directional only, default [0,-1,0]
}
