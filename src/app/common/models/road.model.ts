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
  },
  {
    id: "curve",
    label: "Curve",
    size: ROAD_PIECE_SIZE,
    sockets: [
      { localPos: [0, 0, +H], localDir: [0, 0, +1] },
      { localPos: [+H, 0, 0], localDir: [+1, 0, 0] },
    ],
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
  },
] as const;

// ── Road styles ─────────────────────────────────────────────────────────────

export interface RoadStylePieceTextures {
  readonly roadTextureUrl: string;
  readonly roadNormalUrl?: string;
}

export interface RoadStyleDef {
  readonly id: string;
  readonly label: string;
  /** Texture set per piece id. */
  readonly textures: Record<string, RoadStylePieceTextures>;
}

export const ROAD_STYLE_DEFS: readonly RoadStyleDef[] = [
  {
    id: "generated",
    label: "Generated",
    textures: {
      straight: {
        roadTextureUrl: "/models/props/Road-1-line_AlbedoGloss.png",
        roadNormalUrl: "/models/props/Road-1-line_Normal.png",
      },
      curve: {
        roadTextureUrl: "/models/props/Road-1-line-turn-1_AlbedoGloss.png",
        roadNormalUrl: "/models/props/Road-1-line-turn-1_Normal.png",
      },
      crossroads: {
        roadTextureUrl: "/models/props/Crossroads-1-lines-walk_AlbedoGloss.png",
        roadNormalUrl: "/models/props/Crossroads-1-lines-walk_Normal.png",
      },
    },
  },
] as const;

// ── Segment / snap data ──────────────────────────────────────────────────────

export interface RoadSegment {
  id: string;
  pieceId: string;
  styleId: string;
  position: { x: number; y: number; z: number };
  rotationY: number;
}

export interface SnapTarget {
  worldPos: { x: number; y: number; z: number };
  worldDir: { x: number; y: number; z: number };
  segId: string;
  socketIdx: number;
}
