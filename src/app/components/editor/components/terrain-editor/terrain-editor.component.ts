import {
  Component,
  ElementRef,
  ViewChild,
  AfterViewInit,
  OnDestroy,
  HostListener,
  computed,
  signal,
  inject,
  input,
} from "@angular/core";
import { AssetRegistryService } from "../../../../common/services/asset-registry.service";
import { MapLoaderService } from "../../../../common/services/map-loader.service";
import type { ParsedMapSpawner } from "../../../../common/models/map.model";
import type { SpawnerInfo } from "../../../../common/models/spawner.model";
import { ENTITY_TYPES } from "../../../../common/models/spawner.model";
import { StyleShaderService } from "../../../../three/style-shader.service";
import { StylePipeline } from "../../../../three/style-pipeline";
import { WaterService } from "../../../../three/world/water.service";
import { WaterMesh } from "../../../../three/world/water-mesh";
import { WebGPURenderer } from "three/webgpu";
import { createSky } from "../../../../three/world/sky-helper";
import { EditorTool } from "../../editor.types";
import {
  GameObjectType,
  GameObjectCategory,
  GameObjectKind,
  PlacedObjectInfo,
} from "../../../../common/models/game-object.model";
import { DecimalPipe } from "@angular/common";
import { LoadingOverlayComponent } from "../../../shared/loading-overlay/loading-overlay.component";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";

export type BrushMode = "raise" | "lower" | "smooth" | "flatten";
export type GizmoMode = "translate" | "rotate" | "scale";

interface TerrainTile {
  col: number;
  row: number;
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  grid: THREE.GridHelper;
}

interface PlacedObject {
  id: string;
  defId: string;
  type: GameObjectType;
  category: GameObjectCategory;
  kind: GameObjectKind;
  name: string;
  root: THREE.Group;
  picker: THREE.Mesh;
  mesh?: THREE.Mesh;
  light?: THREE.Light;
  particles?: THREE.Points;
  color: string;
  textureId: string | null;
  intensity: number;
  rimLight: boolean;
  rimColor: string;
  rimIntensity: number;
  rimLightObj?: THREE.PointLight;
}

interface PlacedSpawner {
  id: string;
  name: string;
  entityType: string;
  /** Three.js group that holds the visual marker + picker mesh. */
  marker: THREE.Group;
  /** Invisible sphere used for raycasting. */
  picker: THREE.Mesh;
  rimLight: boolean;
  rimColor: string;
  rimIntensity: number;
  rimLightObj?: THREE.PointLight;
}

@Component({
  selector: "app-terrain-editor",
  standalone: true,
  imports: [DecimalPipe, LoadingOverlayComponent],
  templateUrl: "./terrain-editor.component.html",
  styleUrl: "./terrain-editor.component.css",
})
export class TerrainEditorComponent implements AfterViewInit, OnDestroy {
  @ViewChild("canvas") canvasRef!: ElementRef<HTMLCanvasElement>;

  private readonly registry = inject(AssetRegistryService);
  private readonly mapLoader = inject(MapLoaderService);
  private readonly style = inject(StyleShaderService);
  private readonly waterSvc = inject(WaterService);

  // inputs from parent
  activeTool = input<EditorTool>("sculpt");
  selectedTextureId = input<string | null>(null);
  selectedObjectId = input<string | null>(null);

  // public: dirty state
  readonly hasChanges = signal(false);

  // placed objects (richer model)
  private placed: PlacedObject[] = [];
  /** Public list of placed object info (for sidebars / property panels). */
  readonly placedList = signal<PlacedObjectInfo[]>([]);
  /** Currently selected placed-object id (null = none). */
  readonly selectedId = signal<string | null>(null);
  /** Reactive snapshot of the selected object's editable info. */
  readonly selectedInfo = computed<PlacedObjectInfo | null>(() => {
    const id = this.selectedId();
    if (!id) return null;
    return this.placedList().find((p) => p.id === id) ?? null;
  });

  // ─── Spawner state ─────────────────────────────────────────────────────────
  private placedSpawners: PlacedSpawner[] = [];
  readonly spawnerList = signal<SpawnerInfo[]>([]);
  readonly selectedSpawnerId = signal<string | null>(null);

  /** null = hidden. 0–100 = loading progress overlay visible. */
  readonly loadingProgress = signal<number | null>(null);

  private selectionHelper: THREE.BoxHelper | null = null;

  // Transform gizmo
  private transformControls!: TransformControls;
  readonly gizmoMode = signal<GizmoMode>("translate");
  readonly gizmoDragging = signal(false);

  brushSize = signal(4);
  brushStrength = signal(0.5);
  brushMode = signal<BrushMode>("raise");
  wireframe = signal(false);
  navMode = signal(false); // false = sculpt, true = navigate

  readonly brushModes: { id: BrushMode; label: string }[] = [
    { id: "raise", label: "▲ Raise" },
    { id: "lower", label: "▼ Lower" },
    { id: "smooth", label: "~ Smooth" },
    { id: "flatten", label: "⬜ Flatten" },
  ];

  // history
  private snapshots: Map<string, Float32Array>[] = [];
  private snapIdx = signal(-1);
  readonly canUndo = computed(() => this.snapIdx() > 0);
  readonly canRedo = computed(() => this.snapIdx() < this.snapshots.length - 1);

  // WASD state
  private readonly keys = new Set<string>();

  private renderer!: WebGPURenderer;
  private scene!: THREE.Scene;
  private camera!: THREE.PerspectiveCamera;
  private controls!: OrbitControls;
  private pipeline: StylePipeline | null = null;
  // Multi-tile terrain grid
  private tiles = new Map<string, TerrainTile>(); // key "col,row"
  private previewMeshes: THREE.Mesh[] = [];
  private edgeArrows: Array<{
    dir: "left" | "right" | "top" | "bottom";
    mesh: THREE.Mesh;
  }> = [];
  readonly gridMinCol = signal(0);
  readonly gridMaxCol = signal(0);
  readonly gridMinRow = signal(0);
  readonly gridMaxRow = signal(0);
  readonly gridCols = computed(() => this.gridMaxCol() - this.gridMinCol() + 1);
  readonly gridRows = computed(() => this.gridMaxRow() - this.gridMinRow() + 1);
  private animId = 0;
  private raycaster = new THREE.Raycaster();
  private mouse = new THREE.Vector2();
  private isPainting = false;
  private isRightDragging = false;
  private lastMouseX = 0;
  private lastMouseY = 0;
  private resizeObserver!: ResizeObserver;

  private readonly SIZE = 20;
  private currentSegments = 64;
  private readonly loader = new THREE.TextureLoader();
  private readonly texCache = new Map<string, THREE.Texture>();
  private water: WaterMesh | null = null;

  ngAfterViewInit(): void {
    // Defer to a macrotask so Angular fully completes its initial CD pass
    // before signal writes inside buildTileGrid / pushSnapshot fire.
    // A microtask (Promise.then) is not sufficient — NG0100 still triggers.
    setTimeout(() => {
      void this.initScene().then(() => {
        this.watchResize();
        this.animate();
        this.spawnDefaultLight();
      });
    });
  }

  private async initScene(): Promise<void> {
    const canvas = this.canvasRef.nativeElement;

    this.renderer = new WebGPURenderer({ canvas, antialias: true });
    await this.renderer.init();
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.setSize(canvas.offsetWidth, canvas.offsetHeight);
    this.renderer.shadowMap.enabled = true;

    this.scene = new THREE.Scene(); // background handled by Sky below

    this.camera = new THREE.PerspectiveCamera(
      50,
      canvas.offsetWidth / canvas.offsetHeight,
      0.1,
      20000, // extended for sky
    );
    this.camera.position.set(0, 18, 22);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.05;
    this.controls.maxPolarAngle = Math.PI / 2;
    this.controls.enableZoom = false; // handled manually via wheel event
    this.controls.enabled = false; // start in sculpt mode

    // Transform gizmo (attached to selected object's root)
    this.transformControls = new TransformControls(this.camera, canvas);
    this.transformControls.setMode("translate");
    this.transformControls.setSize(1.1);
    this.transformControls.setSpace("local");
    const gizmoHelper = this.transformControls.getHelper();
    gizmoHelper.visible = false; // hidden until something is selected
    this.scene.add(gizmoHelper);
    this.transformControls.addEventListener(
      "dragging-changed",
      (e: { value: boolean }) => {
        this.gizmoDragging.set(e.value);
        // Avoid camera-orbit / sculpting fighting the gizmo while dragging
        if (e.value) {
          this.controls.enabled = false;
          this.isPainting = false;
        } else {
          this.controls.enabled = this.navMode();
          this.refreshPlacedList();
          this.refreshSpawnerList();
          this.hasChanges.set(true);
        }
      },
    );
    this.transformControls.addEventListener("objectChange", () => {
      this.selectionHelper?.update();
      // Keep light-picker proxy in sync with its light position (gizmo edits the root,
      // but lights store their own .position — we keep the picker glued to the light).
      const sel = this.findSelected();
      if (sel?.light)
        sel.picker.position.copy((sel.light as THREE.Object3D).position);
      this.refreshPlacedList();
      this.refreshSpawnerList();
    });

    this.buildTileGrid(0, 0, 0, 0);
    this.pushSnapshot(); // initial state

    // Stylized post-processing pipeline (toggled by StyleShaderService)
    this.pipeline = new StylePipeline(
      this.renderer,
      this.scene,
      this.camera,
      this.style,
    );

    // ─── Water plane ──────────────────────────────────────────────────────────
    const sun = createSky(this.scene);
    this.water = new WaterMesh(600, -0.3, sun);
    this.scene.add(this.water.mesh);
  }

  private watchResize(): void {
    this.resizeObserver = new ResizeObserver(() => {
      const canvas = this.canvasRef.nativeElement;
      this.camera.aspect = canvas.offsetWidth / canvas.offsetHeight;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(canvas.offsetWidth, canvas.offsetHeight);
      this.pipeline?.setSize(canvas.offsetWidth, canvas.offsetHeight);
    });
    this.resizeObserver.observe(this.canvasRef.nativeElement.parentElement!);
  }

  // ─── Controls ────────────────────────────────────────────────────────────────

  toggleNavMode(): void {
    const next = !this.navMode();
    this.navMode.set(next);
    this.controls.enabled = next;
  }

  toggleWireframe(): void {
    const next = !this.wireframe();
    this.wireframe.set(next);
    for (const tile of this.allTiles()) tile.mesh.material.wireframe = next;
  }

  setBrushMode(mode: BrushMode): void {
    this.brushMode.set(mode);
    if (this.navMode()) {
      this.navMode.set(false);
      this.controls.enabled = false;
    }
  }

  clearTerrain(): void {
    for (const tile of this.allTiles()) {
      const pos = tile.mesh.geometry.attributes[
        "position"
      ] as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) pos.setY(i, 0);
      pos.needsUpdate = true;
      tile.mesh.geometry.computeVertexNormals();
      const colors = tile.mesh.geometry.attributes[
        "color"
      ] as THREE.BufferAttribute;
      if (colors) {
        colors.array.fill(1);
        colors.needsUpdate = true;
      }
    }
    this.disposeAllPlaced();
    this.pushSnapshot();
    this.hasChanges.set(true);
  }

  // ─── Tile Grid ───────────────────────────────────────────────────────────────

  // ─── Tile helpers ────────────────────────────────────────────────────────────

  private tileKey(col: number, row: number): string {
    return `${col},${row}`;
  }

  /** All tiles in row-major order. */
  allTiles(): TerrainTile[] {
    return Array.from(this.tiles.values()).sort((a, b) =>
      a.row !== b.row ? a.row - b.row : a.col - b.col,
    );
  }

  /** Rebuild the entire tile grid. Disposes existing tiles. Does not reset history. */
  buildTileGrid(
    minCol: number,
    maxCol: number,
    minRow: number,
    maxRow: number,
  ): void {
    this.disposeEdgeArrows();
    for (const tile of this.allTiles()) this.disposeTile(tile);
    this.tiles.clear();
    this.gridMinCol.set(minCol);
    this.gridMaxCol.set(maxCol);
    this.gridMinRow.set(minRow);
    this.gridMaxRow.set(maxRow);
    for (let row = minRow; row <= maxRow; row++) {
      for (let col = minCol; col <= maxCol; col++) {
        this.tiles.set(this.tileKey(col, row), this.buildTile(col, row));
      }
    }
    if (this.wireframe())
      for (const t of this.allTiles()) t.mesh.material.wireframe = true;
    this.updateEdgeArrows();
  }

  private buildTile(col: number, row: number): TerrainTile {
    const offsetX = col * this.SIZE;
    const offsetZ = row * this.SIZE;
    const segs = this.currentSegments;

    const geo = new THREE.PlaneGeometry(this.SIZE, this.SIZE, segs, segs);
    geo.rotateX(-Math.PI / 2);
    const count = geo.attributes["position"].count;
    const colours = new Float32Array(count * 3).fill(1);
    geo.setAttribute("color", new THREE.BufferAttribute(colours, 3));

    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.85,
      metalness: 0,
      vertexColors: true,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(offsetX, 0, offsetZ);
    mesh.receiveShadow = true;
    mesh.castShadow = true;

    // Apply default Ground034 texture so new tiles look textured from the start
    const defTex = this.registry
      .textures()
      .find((t) => t.id === "tex-ground034");
    if (defTex?.url) {
      mat.map = this.getTexture(defTex.url);
      if (defTex.normalUrl) {
        mat.normalMap = this.getTexture(defTex.normalUrl, true);
        mat.normalScale.set(0.5, 0.5);
      }
      if (defTex.roughnessUrl)
        mat.roughnessMap = this.getTexture(defTex.roughnessUrl, true);
      mat.needsUpdate = true;
    }

    this.scene.add(mesh);

    const grid = new THREE.GridHelper(this.SIZE, segs, 0x334466, 0x223355);
    grid.position.set(offsetX, 0, offsetZ);
    this.scene.add(grid);

    return { col, row, mesh, grid };
  }

  private disposeTile(tile: TerrainTile): void {
    this.scene.remove(tile.mesh);
    tile.mesh.geometry.dispose();
    tile.mesh.material.dispose();
    this.scene.remove(tile.grid);
    tile.grid.geometry.dispose();
    (tile.grid.material as THREE.Material).dispose();
  }

  /** Add one row or column on the requested side. Preserves all existing sculpt work. */
  expandGrid(dir: "left" | "right" | "top" | "bottom"): void {
    this.disposeEdgeArrows();

    // Snapshot which tiles exist BEFORE the expansion so the seam-sync only
    // borrows heights from real sculpted neighbors, not from freshly-added ones.
    const existingKeys = new Set(this.tiles.keys());

    const addTile = (col: number, row: number) => {
      const tile = this.buildTile(col, row);
      this.tiles.set(this.tileKey(col, row), tile);
      this.syncNewTileEdges(tile, existingKeys);
    };
    const buildCol = (col: number) => {
      for (let row = this.gridMinRow(); row <= this.gridMaxRow(); row++)
        addTile(col, row);
    };
    const buildRow = (row: number) => {
      for (let col = this.gridMinCol(); col <= this.gridMaxCol(); col++)
        addTile(col, row);
    };

    if (dir === "right") {
      this.gridMaxCol.update((v) => v + 1);
      buildCol(this.gridMaxCol());
    }
    if (dir === "left") {
      this.gridMinCol.update((v) => v - 1);
      buildCol(this.gridMinCol());
    }
    if (dir === "bottom") {
      this.gridMaxRow.update((v) => v + 1);
      buildRow(this.gridMaxRow());
    }
    if (dir === "top") {
      this.gridMinRow.update((v) => v - 1);
      buildRow(this.gridMinRow());
    }

    if (this.wireframe())
      for (const t of this.allTiles()) t.mesh.material.wireframe = true;
    // Clear undo history — snapshot size changes when tiles are added
    this.snapshots = [];
    this.snapIdx.set(-1);
    this.pushSnapshot();
    this.updateEdgeArrows();
    this.hasChanges.set(true);
  }

  /**
   * Copy edge heights from pre-existing neighbors into a freshly created tile
   * so the new tile's border seamlessly follows the sculpted terrain next to it.
   *
   * PlaneGeometry(SIZE, SIZE, n, n) after rotateX(-PI/2):
   *   left  edge: vertex index i*(n+1)+0   for i=0..n  (top→bottom, world Z order)
   *   right edge: vertex index i*(n+1)+n   for i=0..n
   *   top   edge: vertex index j           for j=0..n  (left→right, world X order)
   *   bottom edge: vertex index n*(n+1)+j  for j=0..n
   * Both sides of every seam share identical world positions in the same order.
   */
  private syncNewTileEdges(
    tile: TerrainTile,
    existingKeys: ReadonlySet<string>,
  ): void {
    const n = this.currentSegments;
    const pos = tile.mesh.geometry.attributes[
      "position"
    ] as THREE.BufferAttribute;
    let dirty = false;

    const neighborPos = (
      col: number,
      row: number,
    ): THREE.BufferAttribute | null => {
      const key = this.tileKey(col, row);
      if (!existingKeys.has(key)) return null;
      const t = this.tiles.get(key);
      return t
        ? (t.mesh.geometry.attributes["position"] as THREE.BufferAttribute)
        : null;
    };

    // Left neighbor → its right edge → our left edge
    const lp = neighborPos(tile.col - 1, tile.row);
    if (lp) {
      for (let i = 0; i <= n; i++)
        pos.setY(i * (n + 1), lp.getY(i * (n + 1) + n));
      dirty = true;
    }
    // Right neighbor → its left edge → our right edge
    const rp = neighborPos(tile.col + 1, tile.row);
    if (rp) {
      for (let i = 0; i <= n; i++)
        pos.setY(i * (n + 1) + n, rp.getY(i * (n + 1)));
      dirty = true;
    }
    // Top neighbor (row-1) → its bottom edge → our top edge
    const tp = neighborPos(tile.col, tile.row - 1);
    if (tp) {
      for (let j = 0; j <= n; j++) pos.setY(j, tp.getY(n * (n + 1) + j));
      dirty = true;
    }
    // Bottom neighbor (row+1) → its top edge → our bottom edge
    const bp = neighborPos(tile.col, tile.row + 1);
    if (bp) {
      for (let j = 0; j <= n; j++) pos.setY(n * (n + 1) + j, bp.getY(j));
      dirty = true;
    }

    if (dirty) {
      pos.needsUpdate = true;
      tile.mesh.geometry.computeVertexNormals();
    }
  }

  // ─── Edge Arrows ─────────────────────────────────────────────────────────────

  private updateEdgeArrows(): void {
    this.disposeEdgeArrows();
    const S = this.SIZE;
    const midX = ((this.gridMinCol() + this.gridMaxCol()) / 2) * S;
    const midZ = ((this.gridMinRow() + this.gridMaxRow()) / 2) * S;
    const gap = S * 0.7; // distance from grid edge to arrow centre

    // Arrow pointing in +X, laid flat on the XZ plane
    const shape = new THREE.Shape();
    shape.moveTo(2.2, 0);
    shape.lineTo(-1.4, 2.0);
    shape.lineTo(-0.7, 0);
    shape.lineTo(-1.4, -2.0);
    shape.closePath();

    const mat = new THREE.MeshBasicMaterial({
      color: 0x4ade80,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    const configs: Array<{
      dir: "left" | "right" | "top" | "bottom";
      x: number;
      z: number;
      rotY: number;
    }> = [
      { dir: "right", x: this.gridMaxCol() * S + gap, z: midZ, rotY: 0 },
      { dir: "left", x: this.gridMinCol() * S - gap, z: midZ, rotY: Math.PI },
      {
        dir: "bottom",
        x: midX,
        z: this.gridMaxRow() * S + gap,
        rotY: -Math.PI / 2,
      },
      {
        dir: "top",
        x: midX,
        z: this.gridMinRow() * S - gap,
        rotY: Math.PI / 2,
      },
    ];

    for (const cfg of configs) {
      const geo = new THREE.ShapeGeometry(shape);
      geo.rotateX(-Math.PI / 2);
      const mesh = new THREE.Mesh(geo, mat.clone());
      mesh.position.set(cfg.x, 0.5, cfg.z);
      mesh.rotation.y = cfg.rotY;
      this.scene.add(mesh);
      this.edgeArrows.push({ dir: cfg.dir, mesh });
    }
  }

  private disposeEdgeArrows(): void {
    for (const a of this.edgeArrows) {
      this.scene.remove(a.mesh);
      a.mesh.geometry.dispose();
      (a.mesh.material as THREE.Material).dispose();
    }
    this.edgeArrows = [];
  }

  /** Returns true if an edge arrow was clicked and the grid was expanded. */
  private tryPickArrow(e: MouseEvent): boolean {
    if (!this.edgeArrows.length) return false;
    const canvas = this.canvasRef.nativeElement;
    const rect = canvas.getBoundingClientRect();
    this.mouse.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.mouse, this.camera);
    const hits = this.raycaster.intersectObjects(
      this.edgeArrows.map((a) => a.mesh),
      false,
    );
    if (!hits.length) return false;
    const arrow = this.edgeArrows.find((a) => a.mesh === hits[0].object);
    if (!arrow) return false;
    this.expandGrid(arrow.dir);
    return true;
  }

  undo(): void {
    if (!this.canUndo()) return;
    this.snapIdx.update((i) => i - 1);
    this.applySnapshot(this.snapshots[this.snapIdx()]);
  }

  redo(): void {
    if (!this.canRedo()) return;
    this.snapIdx.update((i) => i + 1);
    this.applySnapshot(this.snapshots[this.snapIdx()]);
  }

  private pushSnapshot(): void {
    const snap = new Map<string, Float32Array>();
    for (const tile of this.allTiles()) {
      const pos = tile.mesh.geometry.attributes[
        "position"
      ] as THREE.BufferAttribute;
      snap.set(
        this.tileKey(tile.col, tile.row),
        new Float32Array(pos.array as Float32Array),
      );
    }
    const cut = this.snapIdx() + 1;
    this.snapshots = this.snapshots.slice(0, cut);
    this.snapshots.push(snap);
    if (this.snapshots.length > 60) this.snapshots.shift();
    this.snapIdx.set(this.snapshots.length - 1);
  }

  private applySnapshot(snap: Map<string, Float32Array>): void {
    for (const tile of this.allTiles()) {
      const heights = snap.get(this.tileKey(tile.col, tile.row));
      if (!heights) continue;
      const pos = tile.mesh.geometry.attributes[
        "position"
      ] as THREE.BufferAttribute;
      (pos.array as Float32Array).set(heights);
      pos.needsUpdate = true;
      tile.mesh.geometry.computeVertexNormals();
    }
  }

  // ─── Mouse ───────────────────────────────────────────────────────────────────

  onMouseDown(e: MouseEvent): void {
    if (e.button === 2) {
      this.isRightDragging = true;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
      return;
    }
    if (this.navMode() || e.button !== 0) return;
    // If the gizmo is being interacted with, don't sculpt/paint/spawn underneath it.
    if (this.gizmoDragging()) return;
    // Edge arrows expand the grid in any non-preview mode
    if (this.activeTool() !== "preview" && this.tryPickArrow(e)) return;
    const tool = this.activeTool();
    if (tool === "spawn") {
      // Click-to-select: if cursor hits an existing placed object, select it
      if (this.tryPickPlaced(e)) return;
      this.doSpawn(e);
    } else if (tool === "spawner") {
      if (this.tryPickSpawner(e)) return;
      this.doSpawnSpawner(e);
    } else {
      this.isPainting = true;
      if (tool === "sculpt") this.sculpt(e);
      else if (tool === "paint") this.paintColors(e);
    }
  }

  onMouseMove(e: MouseEvent): void {
    if (this.isRightDragging) this.fpsRotate(e);
    if (!this.isPainting) return;
    const tool = this.activeTool();
    if (tool === "sculpt") this.sculpt(e);
    else if (tool === "paint") this.paintColors(e);
  }

  onMouseUp(e?: MouseEvent): void {
    if (e?.button === 2) {
      this.isRightDragging = false;
      return;
    }
    if (this.isPainting) {
      if (this.activeTool() === "sculpt") this.pushSnapshot();
      this.hasChanges.set(true);
    }
    this.isPainting = false;
  }

  @HostListener("document:keydown", ["$event"])
  onKeyDown(e: KeyboardEvent): void {
    if (e.ctrlKey && e.key === "z" && !e.shiftKey) {
      e.preventDefault();
      this.undo();
    }
    if (e.ctrlKey && (e.key === "y" || (e.key === "z" && e.shiftKey))) {
      e.preventDefault();
      this.redo();
    }
    this.keys.add(e.code);
  }

  @HostListener("document:keyup", ["$event"])
  onKeyUp(e: KeyboardEvent): void {
    this.keys.delete(e.code);
  }

  onWheel(e: WheelEvent): void {
    e.preventDefault();
    const dir = new THREE.Vector3();
    this.camera.getWorldDirection(dir);
    const delta = e.deltaY * 0.02;
    this.camera.position.addScaledVector(dir, -delta);
    this.controls.target.addScaledVector(dir, -delta);
  }

  // ─── Sculpt ──────────────────────────────────────────────────────────────────

  private fpsRotate(e: MouseEvent): void {
    const dx = e.clientX - this.lastMouseX;
    const dy = e.clientY - this.lastMouseY;
    this.lastMouseX = e.clientX;
    this.lastMouseY = e.clientY;

    const sensitivity = 0.003;

    // Yaw: rotate around world Y axis
    const yawQ = new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(0, 1, 0),
      -dx * sensitivity,
    );
    this.camera.quaternion.premultiply(yawQ);

    // Pitch: clamp to ±81° and prevent roll using YXZ Euler order
    const euler = new THREE.Euler().setFromQuaternion(
      this.camera.quaternion,
      "YXZ",
    );
    euler.x = Math.max(
      -Math.PI * 0.45,
      Math.min(Math.PI * 0.45, euler.x - dy * sensitivity),
    );
    euler.z = 0;
    this.camera.quaternion.setFromEuler(euler);

    // Keep OrbitControls target in sync with look direction
    const dir = new THREE.Vector3();
    this.camera.getWorldDirection(dir);
    this.controls.target.copy(this.camera.position).addScaledVector(dir, 10);
  }

  private sculpt(e: MouseEvent): void {
    const canvas = this.canvasRef.nativeElement;
    const rect = canvas.getBoundingClientRect();
    this.mouse.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.mouse, this.camera);
    const hits = this.raycaster.intersectObjects(
      this.allTiles().map((t) => t.mesh),
      false,
    );
    if (!hits.length) return;

    // Use world-space hit point and test every tile so edge vertices stay in sync
    const worldPoint = hits[0].point;
    const radius = this.brushSize();
    const str = this.brushStrength();
    const mode = this.brushMode();

    for (const tile of this.allTiles()) {
      const localPoint = tile.mesh.worldToLocal(worldPoint.clone());
      const pos = tile.mesh.geometry.attributes[
        "position"
      ] as THREE.BufferAttribute;
      let touched = false;

      for (let i = 0; i < pos.count; i++) {
        const dx = pos.getX(i) - localPoint.x;
        const dz = pos.getZ(i) - localPoint.z;
        const dist = Math.sqrt(dx * dx + dz * dz);
        if (dist >= radius) continue;

        touched = true;
        const falloff = Math.pow(1 - dist / radius, 2);
        const y = pos.getY(i);

        if (mode === "raise") pos.setY(i, y + str * falloff * 0.08);
        else if (mode === "lower") pos.setY(i, y - str * falloff * 0.08);
        else if (mode === "smooth") pos.setY(i, y * (1 - falloff * str * 0.08));
        else if (mode === "flatten")
          pos.setY(i, y + (localPoint.y - y) * falloff * str * 0.4);
      }

      if (touched) {
        pos.needsUpdate = true;
        tile.mesh.geometry.computeVertexNormals();
      }
    }
  }

  // ─── Paint ───────────────────────────────────────────────────────────────────

  private paintColors(e: MouseEvent): void {
    const texId = this.selectedTextureId();
    if (!texId) return;
    const tex = this.registry.textures().find((t) => t.id === texId);
    if (!tex) return;

    const canvas = this.canvasRef.nativeElement;
    const rect = canvas.getBoundingClientRect();
    this.mouse.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.mouse, this.camera);
    const hits = this.raycaster.intersectObjects(
      this.allTiles().map((t) => t.mesh),
      false,
    );
    if (!hits.length) return;

    // Paint all tiles so seam vertices match
    const worldPoint = hits[0].point;
    const [r, g, b] = this.hexToRgb(tex.color);
    const radius = this.brushSize();
    const str = this.brushStrength();

    for (const tile of this.allTiles()) {
      const localPoint = tile.mesh.worldToLocal(worldPoint.clone());
      const colors = tile.mesh.geometry.attributes[
        "color"
      ] as THREE.BufferAttribute;
      const pos = tile.mesh.geometry.attributes[
        "position"
      ] as THREE.BufferAttribute;
      let touched = false;

      for (let i = 0; i < pos.count; i++) {
        const dx = pos.getX(i) - localPoint.x;
        const dz = pos.getZ(i) - localPoint.z;
        const dist = Math.sqrt(dx * dx + dz * dz);
        if (dist >= radius) continue;
        touched = true;
        const falloff = Math.pow(1 - dist / radius, 2) * str;
        colors.setXYZ(
          i,
          colors.getX(i) + (r - colors.getX(i)) * falloff,
          colors.getY(i) + (g - colors.getY(i)) * falloff,
          colors.getZ(i) + (b - colors.getZ(i)) * falloff,
        );
      }
      if (touched) colors.needsUpdate = true;
    }
  }

  private hexToRgb(hex: string): [number, number, number] {
    const n = parseInt(hex.replace("#", ""), 16);
    return [
      ((n >> 16) & 0xff) / 255,
      ((n >> 8) & 0xff) / 255,
      (n & 0xff) / 255,
    ];
  }

  /** Load a texture from cache or kick off an async load. */
  private getTexture(url: string, linear = false): THREE.Texture {
    const key = linear ? url + ":l" : url;
    let tex = this.texCache.get(key);
    if (!tex) {
      tex = this.loader.load(url);
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(4, 4);
      if (linear) tex.colorSpace = THREE.NoColorSpace;
      this.texCache.set(key, tex);
    }
    return tex;
  }

  /** Fill the entire terrain with the currently selected texture in one shot. */
  fillAll(): void {
    const texId = this.selectedTextureId();
    if (!texId) return;
    const tex = this.registry.textures().find((t) => t.id === texId);
    if (!tex) return;
    const isReal = !!tex.url;
    const [r, g, b] = this.hexToRgb(tex.color);
    for (const tile of this.allTiles()) {
      const colors = tile.mesh.geometry.attributes[
        "color"
      ] as THREE.BufferAttribute;
      if (isReal) {
        // Real texture: reset vertex colors to white so the texture shows cleanly
        colors.array.fill(1);
        tile.mesh.material.map = this.getTexture(tex.url!);
        tile.mesh.material.normalMap = tex.normalUrl
          ? this.getTexture(tex.normalUrl, true)
          : null;
        if (tex.normalUrl) tile.mesh.material.normalScale.set(0.5, 0.5);
        tile.mesh.material.roughnessMap = tex.roughnessUrl
          ? this.getTexture(tex.roughnessUrl, true)
          : null;
      } else {
        // Color-only texture: fill vertex colors and remove any map
        for (let i = 0; i < colors.count; i++) colors.setXYZ(i, r, g, b);
        tile.mesh.material.map = null;
        tile.mesh.material.normalMap = null;
        tile.mesh.material.roughnessMap = null;
      }
      colors.needsUpdate = true;
      tile.mesh.material.needsUpdate = true;
    }
    this.pushSnapshot();
    this.hasChanges.set(true);
  }

  // ─── Spawn ───────────────────────────────────────────────────────────────────

  /** Spawns a default directional light above the centre of the terrain on editor start. */
  private spawnDefaultLight(): void {
    const def = this.registry
      .objects()
      .find((o) => o.type === "light-directional");
    if (!def) return;

    const id = "placed-default-dir-light";
    const color = def.defaultColor ?? "#ffffff";
    const root = new THREE.Group();
    root.position.set(0, 0, 0);

    const dl = new THREE.DirectionalLight(new THREE.Color(color), 1.0);
    dl.position.set(0, 3, 0);
    dl.target.position.set(0, 0, 0);
    root.add(dl.target);
    root.add(dl);

    const pickerGeo = new THREE.SphereGeometry(0.25, 12, 8);
    const pickerMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(color),
      wireframe: true,
      transparent: true,
      opacity: 0.9,
    });
    const picker = new THREE.Mesh(pickerGeo, pickerMat);
    picker.position.copy(dl.position);
    root.add(picker);

    const placed: PlacedObject = {
      id,
      defId: def.id,
      type: def.type,
      category: def.category,
      kind: def.kind,
      name: "Default Light",
      root,
      picker,
      light: dl,
      color,
      textureId: null,
    };

    this.scene.add(root);
    this.placed.push(placed);
    this.refreshPlacedList();
    // Start with it deselected so the editor opens in a clean state.
    this.selectObject(null);
    this.hasChanges.set(false);
  }

  private doSpawn(e: MouseEvent): void {
    const objId = this.selectedObjectId();
    if (!objId) return;
    const def = this.registry.objects().find((o) => o.id === objId);
    if (!def) return;

    const point = this.raycastTerrain(e);
    if (!point) return;

    const id =
      "placed-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7);
    const color = def.defaultColor ?? "#ffffff";

    const root = new THREE.Group();
    root.position.set(point.x, point.y, point.z);

    let placed: PlacedObject;
    if (def.kind === "mesh") {
      const size = 0.6;
      const geo =
        def.type === "cube"
          ? new THREE.BoxGeometry(size, size, size)
          : new THREE.SphereGeometry(size / 2, 16, 16);
      const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(color),
        roughness: 0.5,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.y = size / 2;
      mesh.castShadow = true;
      root.add(mesh);
      placed = {
        id,
        defId: def.id,
        type: def.type,
        category: def.category,
        kind: def.kind,
        name: def.name,
        root,
        picker: mesh,
        mesh,
        color,
        textureId: def.textureId ?? null,
        intensity: 1.5,
        rimLight: false,
        rimColor: "#ffffff",
        rimIntensity: 0.8,
      };
    } else if (def.kind === "light") {
      const lightColor = new THREE.Color(color);
      const defaultIntensity = def.type === "light-point" ? 1.5 : 1.0;
      let light: THREE.Light;
      if (def.type === "light-point") {
        light = new THREE.PointLight(lightColor, defaultIntensity, 12, 1.4);
        light.position.y = 1.2;
      } else {
        // light-directional
        const dl = new THREE.DirectionalLight(lightColor, defaultIntensity);
        dl.position.set(0, 3, 0);
        dl.target.position.set(0, 0, 0);
        root.add(dl.target);
        light = dl;
      }
      root.add(light);
      const pickerGeo = new THREE.SphereGeometry(0.25, 12, 8);
      const pickerMat = new THREE.MeshBasicMaterial({
        color: lightColor,
        wireframe: true,
        transparent: true,
        opacity: 0.9,
      });
      const picker = new THREE.Mesh(pickerGeo, pickerMat);
      picker.position.copy((light as THREE.Object3D).position);
      root.add(picker);
      placed = {
        id,
        defId: def.id,
        type: def.type,
        category: def.category,
        kind: def.kind,
        name: def.name,
        root,
        picker,
        light,
        color,
        textureId: null,
        intensity: defaultIntensity,
        rimLight: false,
        rimColor: "#ffffff",
        rimIntensity: 0.8,
      };
    } else {
      // particle
      const COUNT = 80;
      const positions = new Float32Array(COUNT * 3);
      for (let i = 0; i < COUNT; i++) {
        positions[i * 3] = (Math.random() - 0.5) * 0.8;
        positions[i * 3 + 1] = Math.random() * 0.8;
        positions[i * 3 + 2] = (Math.random() - 0.5) * 0.8;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      const mat = new THREE.PointsMaterial({
        color: new THREE.Color(color),
        size: 0.08,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
      });
      const points = new THREE.Points(geo, mat);
      root.add(points);
      // Picker proxy: invisible sphere covering the cloud
      const pickerGeo = new THREE.SphereGeometry(0.5, 10, 6);
      const pickerMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        wireframe: true,
        transparent: true,
        opacity: 0.15,
      });
      const picker = new THREE.Mesh(pickerGeo, pickerMat);
      picker.position.set(0, 0.4, 0);
      root.add(picker);
      placed = {
        id,
        defId: def.id,
        type: def.type,
        category: def.category,
        kind: def.kind,
        name: def.name,
        root,
        picker,
        particles: points,
        color,
        textureId: null,
        intensity: 1.5,
        rimLight: false,
        rimColor: "#ffffff",
        rimIntensity: 0.8,
      };
    }

    this.scene.add(root);
    this.placed.push(placed);
    this.refreshPlacedList();
    this.selectObject(id);
    this.hasChanges.set(true);
  }

  // ─── Selection ───────────────────────────────────────────────────────────────

  private tryPickPlaced(e: MouseEvent): boolean {
    const canvas = this.canvasRef.nativeElement;
    const rect = canvas.getBoundingClientRect();
    this.mouse.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.mouse, this.camera);
    const pickers = this.placed.map((p) => p.picker);
    const hits = this.raycaster.intersectObjects(pickers, false);
    if (!hits.length) return false;
    const hit = hits[0].object;
    const found = this.placed.find((p) => p.picker === hit);
    if (found) {
      this.selectObject(found.id);
      return true;
    }
    return false;
  }

  private raycastTerrain(e: MouseEvent): THREE.Vector3 | null {
    const canvas = this.canvasRef.nativeElement;
    const rect = canvas.getBoundingClientRect();
    this.mouse.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.mouse, this.camera);
    const hits = this.raycaster.intersectObjects(
      this.allTiles().map((t) => t.mesh),
      false,
    );
    return hits.length ? hits[0].point.clone() : null;
  }

  selectObject(id: string | null): void {
    // Deselect any active spawner so gizmo is not double-attached
    if (id !== null) this.selectedSpawnerId.set(null);
    this.selectedId.set(id);
    this.updateSelectionHelper();
    this.updateGizmoAttachment();
  }

  /** Switch the gizmo mode between translate / rotate / scale. */
  setGizmoMode(mode: GizmoMode): void {
    this.gizmoMode.set(mode);
    this.transformControls?.setMode(mode);
  }

  private updateGizmoAttachment(): void {
    if (!this.transformControls) return;
    const helper = this.transformControls.getHelper();

    // Spawner takes priority when selected
    const spawnerId = this.selectedSpawnerId();
    if (spawnerId) {
      const spawner = this.placedSpawners.find((s) => s.id === spawnerId);
      if (spawner) {
        this.transformControls.attach(spawner.marker);
        helper.visible = true;
        return;
      }
    }

    const sel = this.findSelected();
    if (sel) {
      this.transformControls.attach(sel.root);
      helper.visible = true;
    } else {
      this.transformControls.detach();
      helper.visible = false;
    }
  }

  private updateSelectionHelper(): void {
    if (this.selectionHelper) {
      this.scene.remove(this.selectionHelper);
      this.selectionHelper.geometry.dispose();
      this.selectionHelper = null;
    }
    const id = this.selectedId();
    if (!id) return;
    const sel = this.placed.find((p) => p.id === id);
    if (!sel) return;
    const helper = new THREE.BoxHelper(sel.root, 0x63b3ed);
    helper.update();
    this.scene.add(helper);
    this.selectionHelper = helper;
  }

  private refreshPlacedList(): void {
    this.placedList.set(this.placed.map((p) => this.toInfo(p)));
  }

  private toInfo(p: PlacedObject): PlacedObjectInfo {
    return {
      id: p.id,
      defId: p.defId,
      type: p.type,
      category: p.category,
      kind: p.kind,
      name: p.name,
      position: {
        x: p.root.position.x,
        y: p.root.position.y,
        z: p.root.position.z,
      },
      rotation: {
        x: p.root.rotation.x,
        y: p.root.rotation.y,
        z: p.root.rotation.z,
      },
      color: p.color,
      textureId: p.textureId,
      intensity: p.light ? p.light.intensity : p.intensity,
      rimLight: p.rimLight,
      rimColor: p.rimColor,
      rimIntensity: p.rimIntensity,
    };
  }

  // ─── Property updates (called by parent / properties panel) ──────────────────

  updateSelectedPosition(axis: "x" | "y" | "z", value: number): void {
    const sel = this.findSelected();
    if (!sel) return;
    sel.root.position[axis] = value;
    this.selectionHelper?.update();
    this.refreshPlacedList();
    this.hasChanges.set(true);
  }

  updateSelectedRotationDeg(axis: "x" | "y" | "z", degrees: number): void {
    const sel = this.findSelected();
    if (!sel) return;
    sel.root.rotation[axis] = (degrees * Math.PI) / 180;
    this.selectionHelper?.update();
    this.refreshPlacedList();
    this.hasChanges.set(true);
  }

  updateSelectedColor(hex: string): void {
    const sel = this.findSelected();
    if (!sel) return;
    const col = new THREE.Color(hex);
    if (sel.mesh)
      (sel.mesh.material as THREE.MeshStandardMaterial).color.copy(col);
    if (sel.light) sel.light.color.copy(col);
    if (sel.particles)
      (sel.particles.material as THREE.PointsMaterial).color.copy(col);
    if (sel.kind === "light")
      (sel.picker.material as THREE.MeshBasicMaterial).color.copy(col);
    sel.color = hex;
    sel.textureId = null;
    this.refreshPlacedList();
    this.hasChanges.set(true);
  }

  updateSelectedName(name: string): void {
    const sel = this.findSelected();
    if (!sel) return;
    sel.name = name.trim() || sel.name;
    this.refreshPlacedList();
    this.hasChanges.set(true);
  }

  updateSelectedTexture(textureId: string | null): void {
    const sel = this.findSelected();
    if (!sel) return;
    if (sel.kind !== "mesh" || !sel.mesh) return;
    if (textureId) {
      const tex = this.registry.textures().find((t) => t.id === textureId);
      if (!tex) return;
      const col = new THREE.Color(tex.color);
      (sel.mesh.material as THREE.MeshStandardMaterial).color.copy(col);
      sel.color = tex.color;
      sel.textureId = textureId;
    } else {
      sel.textureId = null;
    }
    this.refreshPlacedList();
    this.hasChanges.set(true);
  }

  updateSelectedIntensity(value: number): void {
    const sel = this.findSelected();
    if (!sel || !sel.light) return;
    sel.light.intensity = value;
    sel.intensity = value;
    this.refreshPlacedList();
    this.hasChanges.set(true);
  }

  updateSelectedRimLight(enabled: boolean): void {
    const sel = this.findSelected();
    if (!sel) return;
    sel.rimLight = enabled;
    if (enabled && !sel.rimLightObj) {
      sel.rimLightObj = this.buildRimLight(sel.rimColor, sel.rimIntensity);
      sel.root.add(sel.rimLightObj);
    } else if (!enabled && sel.rimLightObj) {
      sel.root.remove(sel.rimLightObj);
      sel.rimLightObj.dispose();
      sel.rimLightObj = undefined;
    }
    this.refreshPlacedList();
    this.hasChanges.set(true);
  }

  updateSelectedRimColor(hex: string): void {
    const sel = this.findSelected();
    if (!sel) return;
    sel.rimColor = hex;
    if (sel.rimLightObj) sel.rimLightObj.color.set(hex);
    this.refreshPlacedList();
    this.hasChanges.set(true);
  }

  updateSelectedRimIntensity(value: number): void {
    const sel = this.findSelected();
    if (!sel) return;
    sel.rimIntensity = value;
    if (sel.rimLightObj) sel.rimLightObj.intensity = value;
    this.refreshPlacedList();
    this.hasChanges.set(true);
  }

  private buildRimLight(color: string, intensity: number): THREE.PointLight {
    const light = new THREE.PointLight(new THREE.Color(color), intensity, 8, 2);
    light.position.set(0, 1.2, 0);
    return light;
  }

  deleteSelected(): void {
    const sel = this.findSelected();
    if (!sel) return;
    this.disposePlaced(sel);
    this.placed = this.placed.filter((p) => p.id !== sel.id);
    this.selectObject(null);
    this.refreshPlacedList();
    this.hasChanges.set(true);
  }

  private findSelected(): PlacedObject | undefined {
    const id = this.selectedId();
    return id ? this.placed.find((p) => p.id === id) : undefined;
  }

  private disposePlaced(p: PlacedObject): void {
    this.scene.remove(p.root);
    p.root.traverse((obj) => {
      if ((obj as THREE.Mesh).geometry) (obj as THREE.Mesh).geometry.dispose();
      const mat = (obj as THREE.Mesh).material;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else if (mat) (mat as THREE.Material).dispose();
    });
  }

  // ─── Spawner methods ─────────────────────────────────────────────────────────

  private buildSpawnerMarker(): { group: THREE.Group; picker: THREE.Mesh } {
    const group = new THREE.Group();

    const box = new THREE.Mesh(
      new THREE.BoxGeometry(0.6, 1.0, 0.6),
      new THREE.MeshBasicMaterial({ color: 0xff6600, wireframe: true }),
    );
    box.position.y = 0.5;
    group.add(box);

    const arrow = new THREE.ArrowHelper(
      new THREE.Vector3(0, 0, -1),
      new THREE.Vector3(0, 1.0, 0),
      1.2,
      0xff6600,
      0.35,
      0.2,
    );
    group.add(arrow);

    const picker = new THREE.Mesh(
      new THREE.SphereGeometry(0.5, 8, 6),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    picker.position.y = 0.5;
    group.add(picker);

    return { group, picker };
  }

  private refreshSpawnerList(): void {
    this.spawnerList.set(
      this.placedSpawners.map((s) => ({
        id: s.id,
        name: s.name,
        entityType: s.entityType as (typeof ENTITY_TYPES)[number],
        position: {
          x: s.marker.position.x,
          y: s.marker.position.y,
          z: s.marker.position.z,
        },
        rotationY: s.marker.rotation.y,
        rimLight: s.rimLight,
        rimColor: s.rimColor,
        rimIntensity: s.rimIntensity,
      })),
    );
  }

  private tryPickSpawner(e: MouseEvent): boolean {
    const canvas = this.canvasRef.nativeElement;
    const rect = canvas.getBoundingClientRect();
    this.mouse.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.mouse, this.camera);
    const pickers = this.placedSpawners.map((s) => s.picker);
    const hits = this.raycaster.intersectObjects(pickers, false);
    if (!hits.length) return false;
    const found = this.placedSpawners.find((s) => s.picker === hits[0].object);
    if (found) {
      this.selectSpawner(found.id);
      return true;
    }
    return false;
  }

  private doSpawnSpawner(e: MouseEvent): void {
    const point = this.raycastTerrain(e);
    if (!point) return;
    const id = `spawner-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const { group, picker } = this.buildSpawnerMarker();
    group.position.copy(point);
    this.scene.add(group);
    this.placedSpawners.push({
      id,
      name: `spawner-${this.placedSpawners.length + 1}`,
      entityType: "intelligent-cube",
      marker: group,
      picker,
      rimLight: false,
      rimColor: "#ffffff",
      rimIntensity: 0.8,
    });
    this.refreshSpawnerList();
    this.selectSpawner(id);
    this.hasChanges.set(true);
  }

  /** Add a spawner at the scene origin (useful from the + button in the panel). */
  addSpawner(): void {
    const id = `spawner-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const { group, picker } = this.buildSpawnerMarker();
    group.position.set(0, 0, 0);
    this.scene.add(group);
    this.placedSpawners.push({
      id,
      name: `spawner-${this.placedSpawners.length + 1}`,
      entityType: "intelligent-cube",
      marker: group,
      picker,
      rimLight: false,
      rimColor: "#ffffff",
      rimIntensity: 0.8,
    });
    this.refreshSpawnerList();
    this.selectSpawner(id);
    this.hasChanges.set(true);
  }

  selectSpawner(id: string | null): void {
    // Deselect any placed object so the gizmo isn't double-attached
    if (id !== null) {
      this.selectedId.set(null);
      this.updateSelectionHelper();
    }
    this.selectedSpawnerId.set(id);
    this.updateGizmoAttachment();
  }

  updateSpawnerName(name: string): void {
    const s = this.placedSpawners.find((sp) => sp.id === this.selectedSpawnerId());
    if (!s) return;
    s.name = name;
    this.refreshSpawnerList();
    this.hasChanges.set(true);
  }

  updateSpawnerEntityType(type: string): void {
    const s = this.placedSpawners.find((sp) => sp.id === this.selectedSpawnerId());
    if (!s) return;
    s.entityType = type;
    this.refreshSpawnerList();
    this.hasChanges.set(true);
  }

  updateSpawnerPosition(axis: "x" | "y" | "z", value: number): void {
    const s = this.placedSpawners.find((sp) => sp.id === this.selectedSpawnerId());
    if (!s) return;
    s.marker.position[axis] = value;
    this.refreshSpawnerList();
    this.hasChanges.set(true);
  }

  updateSpawnerRotationY(rad: number): void {
    const s = this.placedSpawners.find((sp) => sp.id === this.selectedSpawnerId());
    if (!s) return;
    s.marker.rotation.y = rad;
    this.refreshSpawnerList();
    this.hasChanges.set(true);
  }

  updateSpawnerRimLight(enabled: boolean): void {
    const s = this.placedSpawners.find((sp) => sp.id === this.selectedSpawnerId());
    if (!s) return;
    s.rimLight = enabled;
    if (enabled && !s.rimLightObj) {
      s.rimLightObj = this.buildRimLight(s.rimColor, s.rimIntensity);
      s.marker.add(s.rimLightObj);
    } else if (!enabled && s.rimLightObj) {
      s.marker.remove(s.rimLightObj);
      s.rimLightObj.dispose();
      s.rimLightObj = undefined;
    }
    this.refreshSpawnerList();
    this.hasChanges.set(true);
  }

  updateSpawnerRimColor(hex: string): void {
    const s = this.placedSpawners.find((sp) => sp.id === this.selectedSpawnerId());
    if (!s) return;
    s.rimColor = hex;
    if (s.rimLightObj) s.rimLightObj.color.set(hex);
    this.refreshSpawnerList();
    this.hasChanges.set(true);
  }

  updateSpawnerRimIntensity(value: number): void {
    const s = this.placedSpawners.find((sp) => sp.id === this.selectedSpawnerId());
    if (!s) return;
    s.rimIntensity = value;
    if (s.rimLightObj) s.rimLightObj.intensity = value;
    this.refreshSpawnerList();
    this.hasChanges.set(true);
  }

  deleteSelectedSpawner(): void {
    const id = this.selectedSpawnerId();
    if (!id) return;
    const idx = this.placedSpawners.findIndex((s) => s.id === id);
    if (idx < 0) return;
    const s = this.placedSpawners[idx];
    this.scene.remove(s.marker);
    s.marker.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (mesh.isMesh) mesh.geometry?.dispose();
    });
    this.placedSpawners.splice(idx, 1);
    this.selectedSpawnerId.set(null);
    this.updateGizmoAttachment(); // detach gizmo from the now-removed marker
    this.refreshSpawnerList();
    this.hasChanges.set(true);
  }

  private disposeAllSpawners(): void {
    for (const s of this.placedSpawners) {
      this.scene.remove(s.marker);
      s.marker.traverse((child) => {
        const mesh = child as THREE.Mesh;
        if (mesh.isMesh) mesh.geometry?.dispose();
      });
    }
    this.placedSpawners = [];
    this.selectedSpawnerId.set(null);
    this.refreshSpawnerList();
  }

  // ─────────────────────────────────────────────────────────────────────────────

  private disposeAllPlaced(): void {
    for (const p of this.placed) this.disposePlaced(p);
    this.placed = [];
    this.selectObject(null);
    this.refreshPlacedList();
  }

  // ─── Resize ───────────────────────────────────────────────────────────────────

  resizeTerrain(segments: number): void {
    this.disposeAllPlaced();
    this.snapshots = [];
    this.snapIdx.set(-1);
    this.currentSegments = segments;
    this.buildTileGrid(
      this.gridMinCol(),
      this.gridMaxCol(),
      this.gridMinRow(),
      this.gridMaxRow(),
    );
    this.pushSnapshot();
    this.hasChanges.set(false);
  }

  // ─── Preview LOD ─────────────────────────────────────────────────────────────

  /** Show a downsampled overlay of the current terrain. Pass null to exit preview. */
  setPreviewLod(seg: number | null): void {
    // Tear down any existing previews
    for (const m of this.previewMeshes) {
      this.scene.remove(m);
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
    this.previewMeshes = [];

    const allTiles = this.allTiles();
    if (seg === null || seg === this.currentSegments) {
      for (const tile of allTiles) {
        tile.mesh.visible = true;
        tile.grid.visible = true;
      }
      if (seg === null) return;
    }
    if (seg === null) return;

    // Build one downsampled preview mesh per tile
    for (const tile of allTiles) {
      const pos = tile.mesh.geometry.attributes[
        "position"
      ] as THREE.BufferAttribute;
      const src = new Float32Array(pos.count);
      for (let i = 0; i < pos.count; i++) src[i] = pos.getY(i);
      const heights =
        seg === this.currentSegments
          ? src
          : this.downsampleHeights(src, this.currentSegments, seg);

      const geo = new THREE.PlaneGeometry(this.SIZE, this.SIZE, seg, seg);
      geo.rotateX(-Math.PI / 2);
      const ppos = geo.attributes["position"] as THREE.BufferAttribute;
      for (let i = 0; i < ppos.count; i++) ppos.setY(i, heights[i]);
      ppos.needsUpdate = true;
      geo.computeVertexNormals();

      const mat = new THREE.MeshStandardMaterial({
        color: 0x5a8f45,
        roughness: 0.9,
        flatShading: true,
      });
      const preview = new THREE.Mesh(geo, mat);
      preview.position.copy(tile.mesh.position);
      preview.receiveShadow = true;
      this.scene.add(preview);
      this.previewMeshes.push(preview);
      tile.mesh.visible = false;
      tile.grid.visible = false;
    }
  }

  // ─── Load ────────────────────────────────────────────────────────────────────

  async loadMapFromUrl(url: string): Promise<void> {
    this.loadingProgress.set(0);
    try {
      await this._doLoadMap(url);
    } finally {
      this.loadingProgress.set(null);
    }
  }

  private async _doLoadMap(url: string): Promise<void> {
    const map = await this.mapLoader.load(url, (pct) =>
      this.loadingProgress.set(pct),
    );

    // Rebuild tile grid to match saved dimensions
    this.disposeAllPlaced();
    this.disposeAllSpawners();
    this.currentSegments = map.sourceSegments;
    this.buildTileGrid(
      map.gridMinCol,
      map.gridMaxCol,
      map.gridMinRow,
      map.gridMaxRow,
    );

    // Apply heights + vertex colours per tile
    for (const tileData of map.tiles) {
      const key = this.tileKey(tileData.col, tileData.row);
      const tile = this.tiles.get(key);
      if (!tile) continue;

      const pos = tile.mesh.geometry.attributes[
        "position"
      ] as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) pos.setY(i, tileData.heights[i] ?? 0);
      pos.needsUpdate = true;
      tile.mesh.geometry.computeVertexNormals();

      if (tileData.colors && tileData.colors.length === pos.count * 3) {
        const colAttr = tile.mesh.geometry.attributes[
          "color"
        ] as THREE.BufferAttribute;
        if (colAttr) {
          (colAttr.array as Float32Array).set(tileData.colors);
          colAttr.needsUpdate = true;
        }
      }
    }

    // Restore placed objects
    for (const obj of map.objects) {
      const def = this.registry.objects().find((o) => o.id === obj.defId);
      if (!def) continue;

      const root = new THREE.Group();
      root.position.set(obj.position.x, obj.position.y, obj.position.z);
      root.rotation.set(obj.rotation.x, obj.rotation.y, obj.rotation.z);

      if (obj.kind === "light") {
        const lightColor = new THREE.Color(obj.color);
        const savedIntensity = obj.intensity ?? 1.5;
        let light: THREE.Light;
        if (obj.type === "light-point") {
          light = new THREE.PointLight(lightColor, savedIntensity, 12, 1.4);
          (light as THREE.Object3D).position.y = 1.2;
        } else {
          const dl = new THREE.DirectionalLight(lightColor, savedIntensity);
          dl.position.set(0, 3, 0);
          dl.target.position.set(0, 0, 0);
          root.add(dl.target);
          light = dl;
        }
        root.add(light);
        const picker = new THREE.Mesh(
          new THREE.SphereGeometry(0.25, 12, 8),
          new THREE.MeshBasicMaterial({
            color: lightColor,
            wireframe: true,
            transparent: true,
            opacity: 0.9,
          }),
        );
        picker.position.copy((light as THREE.Object3D).position);
        root.add(picker);
        const rimLightObj = (obj.rimLight ?? false)
          ? this.buildRimLight(obj.rimColor ?? "#ffffff", obj.rimIntensity ?? 0.8)
          : undefined;
        if (rimLightObj) root.add(rimLightObj);
        this.scene.add(root);
        this.placed.push({
          id: obj.id,
          defId: obj.defId,
          type: obj.type as GameObjectType,
          category: obj.category as GameObjectCategory,
          kind: obj.kind as GameObjectKind,
          name: obj.name,
          root,
          picker,
          light,
          color: obj.color,
          textureId: obj.textureId,
          intensity: savedIntensity,
          rimLight: obj.rimLight ?? false,
          rimColor: obj.rimColor ?? "#ffffff",
          rimIntensity: obj.rimIntensity ?? 0.8,
          rimLightObj,
        });
      } else if (obj.kind === "mesh") {
        const size = 0.6;
        const geo =
          obj.type === "cube"
            ? new THREE.BoxGeometry(size, size, size)
            : new THREE.SphereGeometry(size / 2, 16, 16);
        const mat = new THREE.MeshStandardMaterial({
          color: new THREE.Color(obj.color),
          roughness: 0.5,
        });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.position.y = size / 2;
        mesh.castShadow = true;
        root.add(mesh);
        const rimLightObj = (obj.rimLight ?? false)
          ? this.buildRimLight(obj.rimColor ?? "#ffffff", obj.rimIntensity ?? 0.8)
          : undefined;
        if (rimLightObj) root.add(rimLightObj);
        this.scene.add(root);
        this.placed.push({
          id: obj.id,
          defId: obj.defId,
          type: obj.type as GameObjectType,
          category: obj.category as GameObjectCategory,
          kind: obj.kind as GameObjectKind,
          name: obj.name,
          root,
          picker: mesh,
          mesh,
          color: obj.color,
          textureId: obj.textureId,
          intensity: 1.5,
          rimLight: obj.rimLight ?? false,
          rimColor: obj.rimColor ?? "#ffffff",
          rimIntensity: obj.rimIntensity ?? 0.8,
          rimLightObj,
        });
      }
    }

    this.snapshots = [];
    this.snapIdx.set(-1);
    this.pushSnapshot();
    this.refreshPlacedList();

    // Restore spawners
    for (const sp of map.spawners) {
      const { group, picker } = this.buildSpawnerMarker();
      group.position.set(sp.position.x, sp.position.y, sp.position.z);
      group.rotation.y = sp.rotationY;
      const rimLightObj = (sp.rimLight ?? false)
        ? this.buildRimLight(sp.rimColor ?? "#ffffff", sp.rimIntensity ?? 0.8)
        : undefined;
      if (rimLightObj) group.add(rimLightObj);
      this.scene.add(group);
      this.placedSpawners.push({
        id: sp.id,
        name: sp.name,
        entityType: sp.entityType,
        marker: group,
        picker,
        rimLight: sp.rimLight ?? false,
        rimColor: sp.rimColor ?? "#ffffff",
        rimIntensity: sp.rimIntensity ?? 0.8,
        rimLightObj,
      });
    }
    this.refreshSpawnerList();

    this.hasChanges.set(false);
  }

  // ─── Save ────────────────────────────────────────────────────────────────────

  async saveMesh(): Promise<void> {
    const { default: JSZip } = await import("jszip");
    const zip = new JSZip();
    const srcSeg = this.currentSegments;

    // LOD levels: source + every smaller power-of-2 down to 16
    const lods: number[] = [];
    for (const seg of [256, 128, 64, 32, 16]) {
      if (seg <= srcSeg && srcSeg % seg === 0) lods.push(seg);
    }

    const mapTiles: object[] = [];
    for (const tile of this.allTiles()) {
      const pos = tile.mesh.geometry.attributes[
        "position"
      ] as THREE.BufferAttribute;
      const src = new Float32Array(pos.count);
      for (let i = 0; i < pos.count; i++) src[i] = pos.getY(i);

      // Vertex colours (only at source resolution)
      const colAttr = tile.mesh.geometry.attributes["color"] as
        | THREE.BufferAttribute
        | undefined;
      const srcColors = colAttr
        ? this.float32ToBase64(new Float32Array(colAttr.array as Float32Array))
        : null;

      const lodFiles: Record<string, string> = {};
      for (const seg of lods) {
        const heights =
          seg === srcSeg ? src : this.downsampleHeights(src, srcSeg, seg);
        const filename = `terrain_${tile.col}_${tile.row}_${seg}.json`;
        const payload: Record<string, unknown> = {
          col: tile.col,
          row: tile.row,
          segments: seg,
          size: this.SIZE,
          format: "float32-base64",
          heights: this.float32ToBase64(heights),
        };
        if (seg === srcSeg && srcColors) payload["colors"] = srcColors;
        zip.file(filename, JSON.stringify(payload));
        lodFiles[seg] = filename;
      }

      mapTiles.push({
        col: tile.col,
        row: tile.row,
        worldX: parseFloat(tile.mesh.position.x.toFixed(3)),
        worldZ: parseFloat(tile.mesh.position.z.toFixed(3)),
        lods: lodFiles,
      });
    }

    const objects = this.placed.map((p) => {
      const info = this.toInfo(p);
      return {
        id: info.id,
        defId: info.defId,
        type: info.type,
        category: info.category,
        kind: info.kind,
        name: info.name,
        position: {
          x: parseFloat(info.position.x.toFixed(3)),
          y: parseFloat(info.position.y.toFixed(3)),
          z: parseFloat(info.position.z.toFixed(3)),
        },
        rotation: {
          x: parseFloat(info.rotation.x.toFixed(4)),
          y: parseFloat(info.rotation.y.toFixed(4)),
          z: parseFloat(info.rotation.z.toFixed(4)),
        },
        color: info.color,
        textureId: info.textureId,
        intensity: parseFloat(info.intensity.toFixed(3)),
        rimLight: info.rimLight,
        rimColor: info.rimColor,
        rimIntensity: parseFloat(info.rimIntensity.toFixed(3)),
      };
    });

      "map.json",
      JSON.stringify(
        {
          gridMinCol: this.gridMinCol(),
          gridMaxCol: this.gridMaxCol(),
          gridMinRow: this.gridMinRow(),
          gridMaxRow: this.gridMaxRow(),
          tileSize: this.SIZE,
          sourceSegments: srcSeg,
          lodLevels: lods,
          tiles: mapTiles,
        },
        null,
        2,
      ),
    );

    const spawners = this.placedSpawners.map((s) => ({
      id: s.id,
      name: s.name,
      entityType: s.entityType,
      position: {
        x: parseFloat(s.marker.position.x.toFixed(3)),
        y: parseFloat(s.marker.position.y.toFixed(3)),
        z: parseFloat(s.marker.position.z.toFixed(3)),
      },
      rotationY: parseFloat(s.marker.rotation.y.toFixed(4)),
      rimLight: s.rimLight,
      rimColor: s.rimColor,
      rimIntensity: parseFloat(s.rimIntensity.toFixed(3)),
    }));

    zip.file("scene.json", JSON.stringify({ objects, spawners }, null, 2));

    const blob = await zip.generateAsync({
      type: "blob",
      compression: "DEFLATE",
      compressionOptions: { level: 6 },
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "map.zip";
    a.click();
    URL.revokeObjectURL(url);
  }

  private downsampleHeights(
    src: Float32Array,
    srcSeg: number,
    tgtSeg: number,
  ): Float32Array {
    const stride = srcSeg / tgtSeg;
    const srcStride = srcSeg + 1;
    const tgtStride = tgtSeg + 1;
    const out = new Float32Array(tgtStride * tgtStride);
    for (let j = 0; j <= tgtSeg; j++) {
      for (let i = 0; i <= tgtSeg; i++) {
        out[j * tgtStride + i] = src[j * stride * srcStride + i * stride];
      }
    }
    return out;
  }

  private float32ToBase64(arr: Float32Array): string {
    const uint8 = new Uint8Array(arr.buffer);
    let binary = "";
    for (let i = 0; i < uint8.length; i++)
      binary += String.fromCharCode(uint8[i]);
    return btoa(binary);
  }

  saveScene(): void {
    const objects = this.placed.map((p) => {
      const info = this.toInfo(p);
      return {
        id: info.id,
        defId: info.defId,
        type: info.type,
        category: info.category,
        kind: info.kind,
        name: info.name,
        position: {
          x: parseFloat(info.position.x.toFixed(3)),
          y: parseFloat(info.position.y.toFixed(3)),
          z: parseFloat(info.position.z.toFixed(3)),
        },
        rotation: {
          x: parseFloat(info.rotation.x.toFixed(4)),
          y: parseFloat(info.rotation.y.toFixed(4)),
          z: parseFloat(info.rotation.z.toFixed(4)),
        },
        color: info.color,
        textureId: info.textureId,
        intensity: parseFloat(info.intensity.toFixed(3)),
        rimLight: info.rimLight,
        rimColor: info.rimColor,
        rimIntensity: parseFloat(info.rimIntensity.toFixed(3)),
      };
    });
    this.downloadJson({ objects }, "scene.json");
  }

  private downloadJson(data: unknown, filename: string): void {
    const blob = new Blob([JSON.stringify(data, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  // ─── Loop ────────────────────────────────────────────────────────────────────

  private animate(): void {
    this.animId = requestAnimationFrame(this.animate.bind(this));

    if ((this.navMode() || this.isRightDragging) && this.keys.size > 0) {
      const speed = 0.12;
      const fwd = new THREE.Vector3();
      this.camera.getWorldDirection(fwd);
      fwd.y = 0;
      fwd.normalize();
      const right = new THREE.Vector3()
        .crossVectors(fwd, THREE.Object3D.DEFAULT_UP)
        .normalize();
      const delta = new THREE.Vector3();

      if (this.keys.has("KeyW") || this.keys.has("ArrowUp"))
        delta.addScaledVector(fwd, speed);
      if (this.keys.has("KeyS") || this.keys.has("ArrowDown"))
        delta.addScaledVector(fwd, -speed);
      if (this.keys.has("KeyA") || this.keys.has("ArrowLeft"))
        delta.addScaledVector(right, -speed);
      if (this.keys.has("KeyD") || this.keys.has("ArrowRight"))
        delta.addScaledVector(right, speed);
      if (this.keys.has("KeyE") || this.keys.has("Space")) delta.y += speed;
      if (this.keys.has("KeyQ")) delta.y -= speed;

      this.camera.position.add(delta);
      this.controls.target.add(delta);
    }

    this.controls.update();
    if (this.water) {
      this.water.mesh.visible = this.waterSvc.enabled();
      this.water.update(performance.now() / 1000);
    }
    if (this.style.enabled() && this.pipeline) this.pipeline.render();
    else this.renderer.render(this.scene, this.camera);
  }

  ngOnDestroy(): void {
    cancelAnimationFrame(this.animId);
    this.resizeObserver?.disconnect();
    this.disposeEdgeArrows();
    for (const tile of this.allTiles()) this.disposeTile(tile);
    this.tiles.clear();
    for (const m of this.previewMeshes) {
      this.scene.remove(m);
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
    this.previewMeshes = [];
    if (this.selectionHelper) {
      this.scene.remove(this.selectionHelper);
      this.selectionHelper.geometry.dispose();
    }
    this.disposeAllPlaced();
    this.transformControls?.detach();
    this.transformControls?.dispose();
    this.pipeline?.dispose();
    this.renderer.dispose();
    this.controls.dispose();
    for (const t of this.texCache.values()) t.dispose();
    this.texCache.clear();
    if (this.water) {
      this.scene.remove(this.water.mesh);
      this.water.dispose();
      this.water = null;
    }
  }
}
