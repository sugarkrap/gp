export interface PrefabObject {
  id: string;
  defId: string;
  position: [number, number, number];
  rotation: [number, number, number]; // euler XYZ in degrees
  scale: [number, number, number];
  shadow?: boolean;
  shadowColor?: string;
  shadowDirection?: number;
  shadowOpacity?: number;
  shadowDistance?: number;
  shadowType?: "simple" | "teardrop";
  shadowBlur?: number;
}

export interface PrefabConnectingPoint {
  id: string;
  position: [number, number, number];
  direction: [number, number, number]; // normalized arrow direction
}

export interface Prefab {
  id: string;
  name: string;
  objects: PrefabObject[];
  connectingPoints: PrefabConnectingPoint[];
}
