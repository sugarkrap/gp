import * as THREE from "three";
import type { RoadPieceDef, RoadSegment, SnapTarget } from "../models/road.model";
import { ROAD_PIECE_DEFS } from "../models/road.model";

const Y_AXIS = new THREE.Vector3(0, 1, 0);
const SOCKET_CONNECT_THRESHOLD = 0.5;

/**
 * Build a terrain-conformed square plane for a road piece.
 * Vertex heights are sampled from `getHeight(worldX, worldZ)`.
 */
export function buildRoadPlane(
  size: number,
  segs: number,
  cx: number,
  cz: number,
  rotationY: number,
  getHeight: (x: number, z: number) => number,
  yOffset: number,
): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(size, size, segs, segs);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes["position"] as THREE.BufferAttribute;
  const cosRy = Math.cos(rotationY);
  const sinRy = Math.sin(rotationY);
  for (let i = 0; i < pos.count; i++) {
    const lx = pos.getX(i);
    const lz = pos.getZ(i);
    // Rotate local offset into world space, then offset by piece center.
    const wx = cx + lx * cosRy + lz * sinRy;
    const wz = cz - lx * sinRy + lz * cosRy;
    pos.setY(i, getHeight(wx, wz) + yOffset);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

/** Compute world-space socket positions and directions for a segment. */
export function segmentWorldSockets(
  seg: RoadSegment,
  def: RoadPieceDef,
): Array<{ worldPos: THREE.Vector3; worldDir: THREE.Vector3 }> {
  const origin = new THREE.Vector3(seg.position.x, seg.position.y, seg.position.z);
  return def.sockets.map((s) => ({
    worldPos: new THREE.Vector3(...s.localPos)
      .applyAxisAngle(Y_AXIS, seg.rotationY)
      .add(origin),
    worldDir: new THREE.Vector3(...s.localDir).applyAxisAngle(Y_AXIS, seg.rotationY),
  }));
}

/** True if two socket world positions are close enough to count as connected. */
export function socketsConnected(a: THREE.Vector3, b: THREE.Vector3): boolean {
  return a.distanceTo(b) < SOCKET_CONNECT_THRESHOLD;
}

/**
 * Find the nearest open (unconnected) socket on any placed segment.
 * Returns null if nothing is within `snapRadius`.
 */
export function findNearestOpenSocket(
  segments: readonly RoadSegment[],
  worldPos: THREE.Vector3,
  snapRadius: number,
): SnapTarget | null {
  let best: SnapTarget | null = null;
  let bestDist = snapRadius;

  for (const seg of segments) {
    const def = ROAD_PIECE_DEFS.find((d) => d.id === seg.pieceId);
    if (!def) continue;
    const socks = segmentWorldSockets(seg, def);

    for (let i = 0; i < socks.length; i++) {
      // Check if already connected to any other segment.
      const connected = segments.some((other) => {
        if (other.id === seg.id) return false;
        const otherDef = ROAD_PIECE_DEFS.find((d) => d.id === other.pieceId);
        if (!otherDef) return false;
        return segmentWorldSockets(other, otherDef).some((os) =>
          socketsConnected(os.worldPos, socks[i].worldPos),
        );
      });
      if (connected) continue;

      const d = worldPos.distanceTo(socks[i].worldPos);
      if (d < bestDist) {
        bestDist = d;
        const sp = socks[i].worldPos;
        const sd = socks[i].worldDir;
        best = {
          worldPos: { x: sp.x, y: sp.y, z: sp.z },
          worldDir: { x: sd.x, y: sd.y, z: sd.z },
          segId: seg.id,
          socketIdx: i,
        };
      }
    }
  }
  return best;
}

/**
 * Given a snap target, compute the piece center position and Y rotation that
 * aligns one of `pieceDef`'s sockets with the target socket.
 * Returns the placement with the smallest alignment error, quantised to 90°.
 */
export function computeSnapPlacement(
  pieceDef: RoadPieceDef,
  snapTarget: SnapTarget,
  getHeight: (x: number, z: number) => number,
): { position: THREE.Vector3; rotationY: number } | null {
  const snapPos = new THREE.Vector3(snapTarget.worldPos.x, snapTarget.worldPos.y, snapTarget.worldPos.z);
  const snapDir = new THREE.Vector3(snapTarget.worldDir.x, snapTarget.worldDir.y, snapTarget.worldDir.z);
  // The incoming piece socket must oppose the target direction.
  const targetDir = snapDir.clone().negate();

  let bestError = Infinity;
  let bestResult: { position: THREE.Vector3; rotationY: number } | null = null;

  for (const socket of pieceDef.sockets) {
    const sLocalDir = new THREE.Vector3(...socket.localDir);
    const sLocalPos = new THREE.Vector3(...socket.localPos);

    // Angle to rotate so sLocalDir aligns with targetDir (in XZ plane).
    const angle =
      Math.atan2(targetDir.x, targetDir.z) - Math.atan2(sLocalDir.x, sLocalDir.z);
    // Quantise to nearest 90° step.
    const quantized = Math.round(angle / (Math.PI / 2)) * (Math.PI / 2);

    const rotatedLocalPos = sLocalPos.clone().applyAxisAngle(Y_AXIS, quantized);
    const pieceCenter = snapPos.clone().sub(rotatedLocalPos);
    pieceCenter.y = getHeight(pieceCenter.x, pieceCenter.z);

    const err = rotatedLocalPos.clone().add(pieceCenter).distanceTo(snapPos);
    if (err < bestError) {
      bestError = err;
      bestResult = { position: pieceCenter, rotationY: quantized };
    }
  }
  return bestResult;
}
