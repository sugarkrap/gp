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
const PAVEMENT_TILE_REPEAT = 2;

@Injectable({ providedIn: "root" })
export class RoadService {
  private readonly sceneSvc = inject(GameSceneService);
  private readonly worldSvc = inject(GameWorldService);

  private readonly _segmentGroups = new Map<string, THREE.Group>();
  private _pavementMat: THREE.MeshStandardMaterial | null = null;
  /** Keyed as "styleId/pieceId". */
  private readonly _roadMats = new Map<string, THREE.MeshStandardMaterial>();

  constructor() {
    const loader = new THREE.TextureLoader();

    const pavTex = loader.load("/models/props/Pavement_AlbedoGloss.png", (t) => {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(PAVEMENT_TILE_REPEAT, PAVEMENT_TILE_REPEAT);
    });
    pavTex.wrapS = pavTex.wrapT = THREE.RepeatWrapping;
    pavTex.repeat.set(PAVEMENT_TILE_REPEAT, PAVEMENT_TILE_REPEAT);
    const pavNorm = loader.load("/models/props/Pavement_Normal.png", (t) => {
      t.colorSpace = THREE.NoColorSpace;
    });
    this._pavementMat = new THREE.MeshStandardMaterial({
      map: pavTex,
      normalMap: pavNorm,
      roughness: 0.9,
      metalness: 0,
    });

    for (const style of ROAD_STYLE_DEFS) {
      for (const [pieceId, texDef] of Object.entries(style.textures)) {
        const tex = loader.load(texDef.roadTextureUrl, (t) => {
          t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
        });
        tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
        const mat = new THREE.MeshStandardMaterial({
          map: tex,
          transparent: true,
          alphaTest: 0.05,
          roughness: 0.8,
          metalness: 0,
          polygonOffset: true,
          polygonOffsetFactor: -2,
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
    if (!def || !this._pavementMat || !this.sceneSvc.scene) return;

    const getH = (x: number, z: number): number =>
      this.worldSvc.getFloorHeight(x, z);

    const group = new THREE.Group();
    group.position.set(seg.position.x, 0, seg.position.z);
    group.rotation.y = seg.rotationY;

    const baseGeo = buildRoadPlane(
      def.size, ROAD_SUBDIV,
      seg.position.x, seg.position.z, seg.rotationY, getH, 0.01,
    );
    const baseMesh = new THREE.Mesh(baseGeo, this._pavementMat);
    baseMesh.receiveShadow = true;
    group.add(baseMesh);

    const roadMat = this._roadMats.get(`${seg.styleId}/${seg.pieceId}`);
    if (roadMat) {
      const roadGeo = buildRoadPlane(
        def.size, ROAD_SUBDIV,
        seg.position.x, seg.position.z, seg.rotationY, getH, 0.03,
      );
      const roadMesh = new THREE.Mesh(roadGeo, roadMat);
      roadMesh.receiveShadow = true;
      roadMesh.renderOrder = 1;
      group.add(roadMesh);
    }

    this.sceneSvc.scene.add(group);
    this._segmentGroups.set(seg.id, group);
  }
}
