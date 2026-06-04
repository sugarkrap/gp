import { Injectable, inject, signal } from "@angular/core";
import * as THREE from "three";
import { TerrainSceneService } from "./terrain-scene.service";
import { TerrainGridService } from "./terrain-grid.service";
import {
  ROAD_PIECE_DEFS,
  ROAD_PIECE_SIZE,
  ROAD_STYLE_DEFS,
  type RoadPieceDef,
  type RoadSegment,
} from "../../../../../common/models/road.model";
import {
  buildRoadPlane,
  computeSnapPlacement,
  findNearestOpenSocket,
  segmentWorldSockets,
  socketsConnected,
} from "../../../../../common/utils/road-geometry";

const SNAP_RADIUS = 6;
const ROAD_SUBDIV = 8;
const PAVEMENT_TILE_REPEAT = 2;

@Injectable()
export class TerrainRoadService {
  private readonly scene = inject(TerrainSceneService);
  private readonly grid = inject(TerrainGridService);

  readonly activePieceId = signal<string>("straight");
  readonly activeStyleId = signal<string>("generated");
  readonly hasSnap = signal(false);

  private _segments: RoadSegment[] = [];
  private readonly _segmentGroups = new Map<string, THREE.Group>();
  private readonly _socketHelpers: THREE.Mesh[] = [];
  private _ghostGroup: THREE.Group | null = null;
  private _ghostPos: THREE.Vector3 | null = null;
  private _ghostRotY = 0;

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

  // ── Public API ───────────────────────────────────────────────────────────────

  loadSegments(segments: RoadSegment[]): void {
    this._clearMeshes();
    this._segments = [...segments];
    for (const seg of this._segments) this._buildMesh(seg);
    this._refreshSocketHelpers();
  }

  getSegments(): RoadSegment[] {
    return [...this._segments];
  }

  /** Re-sample terrain heights for all segments — call after sculpting. */
  rebuildSegments(): void {
    const existing = [...this._segments];
    this._clearMeshes();
    this._segments = existing;
    for (const seg of this._segments) this._buildMesh(seg);
    this._refreshSocketHelpers();
  }

  dispose(): void {
    this._clearMeshes();
    this._pavementMat?.dispose();
    for (const mat of this._roadMats.values()) mat.dispose();
  }

  // ── Mouse event handlers (called from terrain-editor.component) ───────────────

  onMouseMove(e: MouseEvent): void {
    const hit = this._raycastTerrain(e);
    if (!hit) {
      this._hideGhost();
      this.hasSnap.set(false);
      return;
    }
    console.log('[road] move hit', hit.x.toFixed(2), hit.z.toFixed(2), '_ghostPos before show:', this._ghostPos);

    const def = ROAD_PIECE_DEFS.find((d) => d.id === this.activePieceId()) ?? ROAD_PIECE_DEFS[0];
    const snap = findNearestOpenSocket(this._segments, hit, SNAP_RADIUS);

    if (snap) {
      const placement = computeSnapPlacement(def, snap, (x, z) =>
        this.grid.getTerrainHeight(x, z),
      );
      if (placement) {
        this._ghostPos = placement.position;
        this._ghostRotY = placement.rotationY;
        this.hasSnap.set(true);
        this._showGhost(def, placement.position, placement.rotationY);
        return;
      }
    }

    this._ghostPos = hit.clone();
    this._ghostPos.y = this.grid.getTerrainHeight(hit.x, hit.z);
    this._ghostRotY = 0;
    this.hasSnap.set(false);
    this._showGhost(def, this._ghostPos, 0);
  }

  onMouseDown(e: MouseEvent): void {
    console.log('[road] mousedown button', e.button, '_ghostPos', this._ghostPos);
    if (e.button === 2) {
      const hit = this._raycastTerrain(e);
      if (hit) this._deleteAt(hit);
      return;
    }
    if (e.button !== 0 || !this._ghostPos) {
      console.log('[road] mousedown bail: button', e.button, 'ghostPos', this._ghostPos);
      return;
    }
    this._place();
  }

  onMouseLeave(): void {
    this._hideGhost();
    this.hasSnap.set(false);
  }

  // ── Private helpers ──────────────────────────────────────────────────────────

  private _place(): void {
    console.log('[road] _place called, ghostPos', this._ghostPos, 'styleId', this.activeStyleId(), 'pieceId', this.activePieceId());
    if (!this._ghostPos) return;
    const def = ROAD_PIECE_DEFS.find((d) => d.id === this.activePieceId()) ?? ROAD_PIECE_DEFS[0];
    const seg: RoadSegment = {
      id: crypto.randomUUID(),
      pieceId: def.id,
      styleId: this.activeStyleId(),
      position: {
        x: parseFloat(this._ghostPos.x.toFixed(3)),
        y: parseFloat(this._ghostPos.y.toFixed(3)),
        z: parseFloat(this._ghostPos.z.toFixed(3)),
      },
      rotationY: parseFloat(this._ghostRotY.toFixed(4)),
    };
    this._segments.push(seg);
    this._buildMesh(seg);
    this._refreshSocketHelpers();
  }

  private _deleteAt(worldPos: THREE.Vector3): void {
    let closestId: string | null = null;
    let closestDist = ROAD_PIECE_SIZE / 2;
    for (const seg of this._segments) {
      const d = Math.hypot(worldPos.x - seg.position.x, worldPos.z - seg.position.z);
      if (d < closestDist) {
        closestDist = d;
        closestId = seg.id;
      }
    }
    if (!closestId) return;
    this._segments = this._segments.filter((s) => s.id !== closestId);
    const group = this._segmentGroups.get(closestId);
    if (group && this.scene.scene) {
      this.scene.scene.remove(group);
      group.traverse((o) => {
        (o as THREE.Mesh).geometry?.dispose();
      });
    }
    this._segmentGroups.delete(closestId);
    this._refreshSocketHelpers();
  }

  private _buildMesh(seg: RoadSegment): void {
    const def = ROAD_PIECE_DEFS.find((d) => d.id === seg.pieceId);
    console.log('[road] _buildMesh', seg.pieceId, seg.styleId, 'def?', !!def, 'pavMat?', !!this._pavementMat, 'scene?', !!this.scene.scene, 'roadMat?', !!this._roadMats.get(`${seg.styleId}/${seg.pieceId}`));
    if (!def || !this._pavementMat || !this.scene.scene) return;

    const getH = (x: number, z: number): number => this.grid.getTerrainHeight(x, z);

    const group = new THREE.Group();
    group.position.set(seg.position.x, 0, seg.position.z);
    group.rotation.y = seg.rotationY;

    // Pavement base
    const baseGeo = buildRoadPlane(
      def.size, ROAD_SUBDIV,
      seg.position.x, seg.position.z, seg.rotationY, getH, 0.01,
    );
    const baseMesh = new THREE.Mesh(baseGeo, this._pavementMat);
    baseMesh.receiveShadow = true;
    group.add(baseMesh);

    // Road overlay (transparent texture on top of pavement)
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

    this.scene.scene.add(group);
    this._segmentGroups.set(seg.id, group);
  }

  private _refreshSocketHelpers(): void {
    const s = this.scene.scene;
    for (const h of this._socketHelpers) {
      if (s) s.remove(h);
      h.geometry.dispose();
      (h.material as THREE.Material).dispose();
    }
    this._socketHelpers.length = 0;
    if (!s) return;

    for (const seg of this._segments) {
      const def = ROAD_PIECE_DEFS.find((d) => d.id === seg.pieceId);
      if (!def) continue;
      const socks = segmentWorldSockets(seg, def);

      for (const sock of socks) {
        const connected = this._segments.some((other) => {
          if (other.id === seg.id) return false;
          const od = ROAD_PIECE_DEFS.find((d) => d.id === other.pieceId);
          return od
            ? segmentWorldSockets(other, od).some((os) =>
                socketsConnected(os.worldPos, sock.worldPos),
              )
            : false;
        });
        if (!connected) {
          const ring = this._makeSocketRing(sock.worldPos);
          s.add(ring);
          this._socketHelpers.push(ring);
        }
      }
    }
  }

  private _makeSocketRing(pos: THREE.Vector3): THREE.Mesh {
    const geo = new THREE.RingGeometry(0.3, 0.6, 16);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      color: 0x00ffaa,
      side: THREE.DoubleSide,
      depthTest: false,
      transparent: true,
      opacity: 0.85,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 999;
    mesh.position.copy(pos).setY(pos.y + 0.1);
    return mesh;
  }

  private _showGhost(def: RoadPieceDef, pos: THREE.Vector3, rotY: number): void {
    this._disposeGhostGroup();
    if (!this.scene.scene) return;

    const getH = (x: number, z: number): number => this.grid.getTerrainHeight(x, z);
    const geo = buildRoadPlane(def.size, 4, pos.x, pos.z, rotY, getH, 0.05);
    const mat = new THREE.MeshBasicMaterial({
      color: 0x4488ff,
      transparent: true,
      opacity: 0.45,
      depthTest: false,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 998;

    const group = new THREE.Group();
    group.position.set(pos.x, 0, pos.z);
    group.rotation.y = rotY;
    group.add(mesh);

    this.scene.scene.add(group);
    this._ghostGroup = group;
  }

  /** Remove and dispose the ghost mesh without touching _ghostPos. */
  private _disposeGhostGroup(): void {
    if (!this._ghostGroup) return;
    if (this.scene.scene) this.scene.scene.remove(this._ghostGroup);
    this._ghostGroup.traverse((o) => {
      (o as THREE.Mesh).geometry?.dispose();
      (o as THREE.Mesh).material instanceof THREE.Material &&
        ((o as THREE.Mesh).material as THREE.Material).dispose();
    });
    this._ghostGroup = null;
  }

  private _hideGhost(): void {
    this._disposeGhostGroup();
    this._ghostPos = null;
  }

  private _clearMeshes(): void {
    this._hideGhost();
    const s = this.scene.scene;
    for (const group of this._segmentGroups.values()) {
      if (s) s.remove(group);
      group.traverse((o) => {
        (o as THREE.Mesh).geometry?.dispose();
      });
    }
    this._segmentGroups.clear();
    for (const h of this._socketHelpers) {
      if (s) s.remove(h);
      h.geometry.dispose();
      (h.material as THREE.Material).dispose();
    }
    this._socketHelpers.length = 0;
    this._segments = [];
  }

  private _raycastTerrain(e: MouseEvent): THREE.Vector3 | null {
    if (!this.scene.camera) return null;
    this.scene.setMouse(e);
    this.scene.raycaster.setFromCamera(this.scene.mouse, this.scene.camera);
    const hits = this.scene.raycaster.intersectObjects(
      this.grid.allTiles().map((t) => t.mesh),
      false,
    );
    return hits.length > 0 ? hits[0].point.clone() : null;
  }
}
