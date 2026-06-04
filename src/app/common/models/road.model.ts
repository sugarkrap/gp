export const ROAD_PIECE_SIZE = 8;

export interface RoadSocketDef {
  readonly localPos: readonly [number, number, number];
  readonly localDir: readonly [number, number, number];
}

export interface RoadPieceDef {
  readonly id: string;
  readonly label: string;
  readonly size: number;
  readonly sockets: readonly RoadSocketDef[];
  readonly roadTextureUrl: string;
  readonly roadNormalUrl?: string;
}

const H = ROAD_PIECE_SIZE / 2;

export const ROAD_PIECE_DEFS: readonly RoadPieceDef[] = [
  {
    id: "straight",
    label: "Straight",
    size: ROAD_PIECE_SIZE,
    sockets: [
      { localPos: [0, 0, -H], localDir: [0, 0, -1] },
      { localPos: [0, 0, +H], localDir: [0, 0, +1] },
    ],
    roadTextureUrl: "/models/props/Road-1-line_AlbedoGloss.png",
    roadNormalUrl: "/models/props/Road-1-line_Normal.png",
  },
  {
    id: "curve",
    label: "Curve",
    size: ROAD_PIECE_SIZE,
    sockets: [
      { localPos: [0, 0, +H], localDir: [0, 0, +1] },
      { localPos: [+H, 0, 0], localDir: [+1, 0, 0] },
    ],
    roadTextureUrl: "/models/props/Road-1-line-turn-1_AlbedoGloss.png",
    roadNormalUrl: "/models/props/Road-1-line-turn-1_Normal.png",
  },
  {
    id: "crossroads",
    label: "Crossroads",
    size: ROAD_PIECE_SIZE,
    sockets: [
      { localPos: [0, 0, -H], localDir: [0, 0, -1] },
      { localPos: [0, 0, +H], localDir: [0, 0, +1] },
      { localPos: [+H, 0, 0], localDir: [+1, 0, 0] },
      { localPos: [-H, 0, 0], localDir: [-1, 0, 0] },
    ],
    roadTextureUrl: "/models/props/Crossroads-1-lines-walk_AlbedoGloss.png",
    roadNormalUrl: "/models/props/Crossroads-1-lines-walk_Normal.png",
  },
] as const;

export interface RoadSegment {
  id: string;
  pieceId: string;
  position: { x: number; y: number; z: number };
  rotationY: number;
}

export interface SnapTarget {
  worldPos: { x: number; y: number; z: number };
  worldDir: { x: number; y: number; z: number };
  segId: string;
  socketIdx: number;
}
