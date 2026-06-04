import { Injectable, inject } from "@angular/core";
import * as THREE from "three";
import { GameSceneService } from "../game-scene.service";
import { GameWorldService } from "../game-world.service";
import {
  ROAD_PIECE_DEFS,
  ROAD_STYLE_DEFS,
  type RoadSegment,
} from "../../common/models/road.model";
import { buildRoadPlane } from "../../common/utils/road-geometry";

const ROAD_SUBDIV = 8;

@Injectable({ providedIn: "root" })
export class RoadService {
  private readonly sceneSvc = inject(GameSceneService);
  private readonly worldSvc = inject(GameWorldService);

  private readonly _segmentGroups = new Map<string, THREE.Group>();
  /** Keyed as "styleId/pieceId". */
  private readonly _roadMats = new Map<string, THREE.MeshStandardMaterial>();

  constructor() {
    const loader = new THREE.TextureLoader();

    for (const style of ROAD_STYLE_DEFS) {
      for (const [pieceId, texDef] of Object.entries(style.textures)) {
        const tex = loader.load(texDef.roadTextureUrl, (t) => {
          t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
        });
        tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
        const mat = new THREE.MeshStandardMaterial({
          map: tex,
          roughness: 0.8,
          metalness: 0,
          polygonOffset: true,
          polygonOffsetFactor: -1,
        });
        if (texDef.roadNormalUrl) {
          mat.normalMap = loader.load(texDef.roadNormalUrl, (t) => {
            t.colorSpace = THREE.NoColorSpace;
          });
        }
        this._roadMats.set(`${style.id}/${pieceId}`, mat);
      }
    }
  }

  loadSegments(segments: readonly RoadSegment[]): void {
    this.clearMeshes();
    for (const seg of segments) this._buildMesh(seg);
  }

  clearMeshes(): void {
    for (const group of this._segmentGroups.values()) {
      this.sceneSvc.scene?.remove(group);
      group.traverse((o) => {
        (o as THREE.Mesh).geometry?.dispose();
      });
    }
    this._segmentGroups.clear();
  }

  private _buildMesh(seg: RoadSegment): void {
    const def = ROAD_PIECE_DEFS.find((d) => d.id === seg.pieceId);
    const roadMat = this._roadMats.get(`${seg.styleId}/${seg.pieceId}`);
    if (!def || !roadMat || !this.sceneSvc.scene) return;

    const getH = (x: number, z: number): number =>
      this.worldSvc.getFloorHeight(x, z);

    const geo = buildRoadPlane(
      def.size, ROAD_SUBDIV,
      seg.position.x, seg.position.z, seg.rotationY, getH, 0.01,
    );
    const mesh = new THREE.Mesh(geo, roadMat);
    mesh.receiveShadow = true;

    const group = new THREE.Group();
    group.position.set(seg.position.x, 0, seg.position.z);
    group.rotation.y = seg.rotationY;
    group.add(mesh);

    this.sceneSvc.scene.add(group);
    this._segmentGroups.set(seg.id, group);
  }
}
