import {
  Component,
  ElementRef,
  ViewChild,
  AfterViewInit,
  OnDestroy,
  HostListener,
  signal,
  computed,
  effect,
  inject,
  input,
  output,
} from "@angular/core";
import * as THREE from "three";
import { LoadingOverlayComponent } from "../../../shared/loading-overlay/loading-overlay.component";
import { PreviewDialogComponent } from "../preview-dialog/preview-dialog.component";
import { ContextMenuComponent } from "../context-menu/context-menu.component";
import { EditorTool } from "../../editor.types";
import type { BrushMode, GizmoMode } from "./terrain.types";
import type { GameObject } from "../../../../common/models/game-object.model";
import { TerrainSceneService } from "./services/terrain-scene.service";
import { TerrainTilesService } from "./services/terrain-tiles.service";
import { TerrainObjectsService } from "./services/terrain-objects.service";
import { TerrainSpawnersService } from "./services/terrain-spawners.service";
import { TerrainSaveService } from "./services/terrain-save.service";
import { StyleShaderService } from "../../../../three/style-shader.service";
import { DragSpawnService } from "../../../../common/services/drag-spawn.service";
import { AnimationTimelineComponent } from "../animation-timeline/animation-timeline.component";

@Component({
  selector: "app-terrain-editor",
  standalone: true,
  imports: [LoadingOverlayComponent, PreviewDialogComponent, ContextMenuComponent, AnimationTimelineComponent],
  templateUrl: "./terrain-editor.component.html",
  styleUrl: "./terrain-editor.component.css",
  providers: [
    TerrainSceneService,
    TerrainTilesService,
    TerrainObjectsService,
    TerrainSpawnersService,
    TerrainSaveService,
  ],
})
export class TerrainEditorComponent implements AfterViewInit, OnDestroy {
  @ViewChild("canvas") canvasRef!: ElementRef<HTMLCanvasElement>;

  readonly sceneSvc = inject(TerrainSceneService);
  readonly tilesSvc = inject(TerrainTilesService);
  readonly objectsSvc = inject(TerrainObjectsService);
  readonly spawnersSvc = inject(TerrainSpawnersService);
  readonly saveSvc = inject(TerrainSaveService);
  readonly styleSvc = inject(StyleShaderService);
  readonly dragSpawnSvc = inject(DragSpawnService);

  // inputs from parent
  activeTool = input<EditorTool>("sculpt");
  selectedTextureId = input<string | null>(null);
  selectedObjectId = input<string | null>(null);
  currentMapName = input<string | null>(null);
  propActiveTool = input<string | null>(null);

  // file menu outputs
  openNew = output<void>();
  openLoad = output<void>();
  openSave = output<void>();
  openSaveAs = output<void>();
  openSettings = output<void>();
  fileDrop = output<File>();
  toolChangeRequest = output<EditorTool>();
  viewTabChange = output<"scene" | "prop">();

  fileMenuOpen = signal(false);
  sceneMenuOpen = signal(false);

  // 3D tooltip for terrain-extension arrows
  readonly arrowTipVisible = signal(false);
  readonly arrowTipX = signal(0);
  readonly arrowTipY = signal(0);

  // Select-tool hover status text
  readonly hoverLabel = signal<string | null>(null);
  showPreviewDialog = signal(false);
  readonly activeLod = signal<number | null>(null);

  // Context menu
  contextMenuVisible = signal(false);
  contextMenuX = signal(0);
  contextMenuY = signal(0);
  contextMenuTargetId = signal<string | null>(null);

  // Temporary save status message
  readonly saveStatus = signal<string | null>(null);
  private saveStatusTimer: ReturnType<typeof setTimeout> | null = null;
  readonly availableLods = computed(() => {
    const seg = this.tilesSvc.currentSegments;
    return [16, 32, 64, 128, 256].filter((n) => n <= seg && seg % n === 0);
  });


  // forwarded signals
  readonly hasChanges = this.sceneSvc.hasChanges;
  readonly placedList = this.objectsSvc.placedList;
  readonly selectedId = this.objectsSvc.selectedId;
  readonly selectedIds = this.objectsSvc.selectedIds;
  readonly selectedInfo = this.objectsSvc.selectedInfo;
  readonly selectedHasRig = this.objectsSvc.selectedHasRig;
  readonly selectedPlacedObject = this.objectsSvc.selectedPlacedObject;
  readonly spawnerList = this.spawnersSvc.spawnerList;
  readonly selectedSpawnerId = this.spawnersSvc.selectedSpawnerId;
  readonly loadingProgress = this.saveSvc.loadingProgress;
  readonly gizmoMode = this.objectsSvc.gizmoMode;
  readonly gizmoDragging = this.objectsSvc.gizmoDragging;
  readonly brushSize = this.tilesSvc.brushSize;
  readonly brushStrength = this.tilesSvc.brushStrength;
  readonly brushMode = this.tilesSvc.brushMode;
  readonly wireframe = this.tilesSvc.wireframe;
  readonly gridVisible = this.tilesSvc.gridVisible;
  readonly canUndo = this.tilesSvc.canUndo;
  readonly canRedo = this.tilesSvc.canRedo;
  readonly gridMinCol = this.tilesSvc.gridMinCol;
  readonly gridMaxCol = this.tilesSvc.gridMaxCol;
  readonly gridMinRow = this.tilesSvc.gridMinRow;
  readonly gridMaxRow = this.tilesSvc.gridMaxRow;
  readonly gridCols = this.tilesSvc.gridCols;
  readonly gridRows = this.tilesSvc.gridRows;

  readonly navMode = signal(false);

  // View tabs: scene / prop
  readonly activeViewTab = signal<"scene" | "prop">("scene");
  readonly hasSelection = computed(() => this.selectedId() !== null || this.selectedSpawnerId() !== null);

  constructor() {
    // Auto-switch back to Scene tab when selection is lost while on Prop tab.
    effect(() => {
      if (this.activeViewTab() === "prop" && !this.hasSelection()) {
        this.activeViewTab.set("scene");
      }
    });

    // Emit view tab changes upward.
    effect(() => {
      this.viewTabChange.emit(this.activeViewTab());
    });
  }

  private animId = 0;
  private _lastAnimTime: number | undefined;
  private isPainting = false;
  private isRightDragging = false;
  private _ghostShownForId: string | null = null;
  private lastMouseX = 0;
  private lastMouseY = 0;
  private readonly keys = new Set<string>();

  ngAfterViewInit(): void {
    setTimeout(() => {
      void this.sceneSvc.init(this.canvasRef.nativeElement).then(() => {
        this.tilesSvc.buildTileGrid(0, 0, 0, 0);

        // Wire history extras so snapshots include object/spawner state.
        this.tilesSvc.snapshotExtras = () => ({
          objects: this.objectsSvc.captureSnapshot(),
          spawners: this.spawnersSvc.captureSnapshot(),
        });
        this.tilesSvc.applyExtras = (objects, spawners) => {
          this.objectsSvc.applyHistorySnapshot(objects);
          this.spawnersSvc.applyHistorySnapshot(spawners);
          // Re-attach gizmo to selection if it still exists after restore.
          const selObj = this.objectsSvc.selectedId();
          const selSpawner = this.spawnersSvc.selectedSpawnerId();
          if (selObj) this.objectsSvc.updateGizmoAttachment(selObj, null);
          else if (selSpawner) {
            const sp = this.spawnersSvc.placedSpawners.find((s) => s.id === selSpawner);
            if (sp) {
              this.sceneSvc.transformControls.attach(sp.marker);
              this.sceneSvc.transformControls.getHelper().visible = true;
            } else {
              this.sceneSvc.transformControls.detach();
              this.sceneSvc.transformControls.getHelper().visible = false;
            }
          } else {
            this.sceneSvc.transformControls.detach();
            this.sceneSvc.transformControls.getHelper().visible = false;
          }
        };

        this.tilesSvc.pushSnapshot();

        // Wire the objects service: re-enable nav-mode after gizmo drag ends
        this.sceneSvc.transformControls.addEventListener(
          "dragging-changed",
          (e: { value: boolean }) => {
            this.objectsSvc.gizmoDragging.set(e.value);
            if (e.value) {
              this.sceneSvc.controls.enabled = false;
              this.isPainting = false;
            } else {
              this.sceneSvc.controls.enabled = this.navMode();
              this.objectsSvc.refreshPlacedList();
              this.spawnersSvc.refreshSpawnerList();
              this.sceneSvc.hasChanges.set(true);
              this.tilesSvc.pushSnapshot();  // gizmo move/rotate/scale
            }
          },
        );
        this.sceneSvc.transformControls.addEventListener("objectChange", () => {
          for (const h of this.objectsSvc.selectionHelpers) h.update();
          const sel = this.objectsSvc.findSelected();
          if (sel?.light)
            sel.picker.position.copy((sel.light as THREE.Object3D).position);
          this.objectsSvc.refreshPlacedList();
          this.spawnersSvc.refreshSpawnerList();
        });

        // Cross-service deselection callbacks
        this.spawnersSvc.onSpawnerSelected = () => {
          this.objectsSvc.clearSelection();
        };
        this.objectsSvc.onObjectSelected = () => {
          this.spawnersSvc.selectedSpawnerId.set(null);
        };

        this.sceneSvc.watchResize(
          this.canvasRef.nativeElement.parentElement!,
        );
        this.objectsSvc.spawnDefaultLight();
        this.animate();
      });
    });
  }

  // ─── Controls ────────────────────────────────────────────────────────────────

  toggleNavMode(): void {
    const next = !this.navMode();
    this.navMode.set(next);
    this.sceneSvc.controls.enabled = next;
  }

  toggleGrid(): void {
    this.tilesSvc.toggleGrid();
  }

  toggleWireframe(): void {
    this.tilesSvc.toggleWireframe();
  }

  setBrushMode(mode: BrushMode): void {
    this.tilesSvc.brushMode.set(mode);
    if (this.navMode()) {
      this.navMode.set(false);
      this.sceneSvc.controls.enabled = false;
    }
  }

  setBrushSize(size: number): void {
    this.tilesSvc.brushSize.set(size);
  }

  setBrushStrength(strength: number): void {
    this.tilesSvc.brushStrength.set(strength);
  }

  clearTerrain(): void {
    this.objectsSvc.disposeAllPlaced();
    this.tilesSvc.clearTerrain();
  }

  fillAll(): void {
    const texId = this.selectedTextureId();
    if (texId) {
      this.tilesSvc.fillAll(texId);
      this.tilesSvc.pushSnapshot();
      this.sceneSvc.hasChanges.set(true);
    }
  }

  undo(): void {
    this.tilesSvc.undo();
  }

  redo(): void {
    this.tilesSvc.redo();
  }

  expandGrid(dir: "left" | "right" | "top" | "bottom"): void {
    this.tilesSvc.expandGrid(dir);
  }

  newTerrain(): boolean {
    if (this.hasChanges() && !window.confirm("Discard unsaved changes and start a new map?")) {
      return false;
    }
    this.objectsSvc.disposeAllPlaced();
    this.spawnersSvc.disposeAllSpawners();
    this.tilesSvc.buildTileGrid(0, 0, 0, 0);
    this.tilesSvc.resetHistory();
    this.tilesSvc.pushSnapshot();
    this.objectsSvc.spawnDefaultLight();
    this.sceneSvc.hasChanges.set(false);
    return true;
  }

  resizeTerrain(segments: number): void {
    this.objectsSvc.disposeAllPlaced();
    this.tilesSvc.resetHistory();
    this.tilesSvc.currentSegments = segments;
    this.tilesSvc.buildTileGrid(
      this.tilesSvc.gridMinCol(),
      this.tilesSvc.gridMaxCol(),
      this.tilesSvc.gridMinRow(),
      this.tilesSvc.gridMaxRow(),
    );
    this.tilesSvc.pushSnapshot();
    this.sceneSvc.hasChanges.set(false);
  }

  setPreviewLod(seg: number | null): void {
    this.activeLod.set(seg);
    this.tilesSvc.setPreviewLod(seg);
  }

  private updateSelectHover(e: MouseEvent): void {
    if (this.activeTool() !== "select") {
      if (this.hoverLabel() !== null) this.hoverLabel.set(null);
      return;
    }
    const obj = this.objectsSvc.pickPlacedAt(e);
    if (obj) { this.hoverLabel.set(obj.name); return; }
    this.sceneSvc.setMouse(e);
    const spId = this.spawnersSvc.tryPickSpawner(
      this.sceneSvc.mouse, this.sceneSvc.camera, this.sceneSvc.raycaster,
    );
    if (spId) {
      const sp = this.spawnersSvc.placedSpawners.find((s) => s.id === spId);
      this.hoverLabel.set(sp ? `${sp.name} (spawner)` : null);
      return;
    }
    this.hoverLabel.set(null);
  }

  private updateArrowTooltip(e: MouseEvent): void {
    const worldPos = this.tilesSvc.updateArrowHover(e);
    if (!worldPos) { this.arrowTipVisible.set(false); return; }
    const canvas = this.canvasRef.nativeElement;
    const ndc = worldPos.clone().project(this.sceneSvc.camera);
    const x = (ndc.x + 1) / 2 * canvas.offsetWidth;
    const y = (1 - ndc.y) / 2 * canvas.offsetHeight;
    this.arrowTipX.set(x);
    this.arrowTipY.set(y);
    this.arrowTipVisible.set(true);
  }

  private updateBrushCursor(e: MouseEvent): void {
    const tool = this.activeTool();
    if (tool !== "sculpt" && tool !== "paint") {
      this.tilesSvc.hideBrushRing();
      return;
    }
    const hit = this.objectsSvc.raycastTerrain(e);
    if (!hit) { this.tilesSvc.hideBrushRing(); return; }
    this.tilesSvc.showBrushRing(hit);
  }

  // ─── Gizmo ───────────────────────────────────────────────────────────────────

  setGizmoMode(mode: GizmoMode): void {
    this.objectsSvc.gizmoMode.set(mode);
    this.sceneSvc.transformControls?.setMode(mode);
  }

  // ─── Objects ─────────────────────────────────────────────────────────────────

  selectObject(id: string | null): void {
    this.objectsSvc.selectObject(id);
    this.objectsSvc.updateGizmoAttachment(id, null);
  }

  /** Clear any selected object/spawner and detach the gizmo. */
  deselectAll(): void {
    this.objectsSvc.clearSelection();
    this.spawnersSvc.selectSpawner(null);
    this.sceneSvc.transformControls.detach();
    this.sceneSvc.transformControls.getHelper().visible = false;
  }

  deleteSelected(): void {
    this.objectsSvc.deleteSelected();
    this.tilesSvc.pushSnapshot();
  }

  toggleSelectObject(id: string): void {
    this.objectsSvc.toggleSelectObject(id);
  }

  onContextMenuEdit(): void {
    const id = this.contextMenuTargetId();
    if (id) this.selectObject(id);
  }

  onContextMenuDelete(): void {
    const id = this.contextMenuTargetId();
    if (id) {
      this.objectsSvc.deleteObject(id);
      this.tilesSvc.pushSnapshot();
    }
  }

  updateSelectedPosition(axis: "x" | "y" | "z", value: number): void {
    this.objectsSvc.updateSelectedPosition(axis, value);
    this.tilesSvc.pushSnapshot();
  }

  updateSelectedRotationDeg(axis: "x" | "y" | "z", degrees: number): void {
    this.objectsSvc.updateSelectedRotationDeg(axis, degrees);
    this.tilesSvc.pushSnapshot();
  }

  updateSelectedScale(axis: "x" | "y" | "z", value: number): void {
    this.objectsSvc.updateSelectedScale(axis, value);
    this.tilesSvc.pushSnapshot();
  }

  updateSelectedColor(hex: string): void {
    this.objectsSvc.updateSelectedColor(hex);
    this.tilesSvc.pushSnapshot();
  }

  updateSelectedName(name: string): void {
    this.objectsSvc.updateSelectedName(name);
    this.tilesSvc.pushSnapshot();
  }

  updateSelectedTexture(textureId: string | null): void {
    this.objectsSvc.updateSelectedTexture(textureId);
    this.tilesSvc.pushSnapshot();
  }

  updateSelectedIntensity(value: number): void {
    this.objectsSvc.updateSelectedIntensity(value);
    this.tilesSvc.pushSnapshot();
  }

  updateSelectedLightType(type: "light-point" | "light-directional"): void {
    this.objectsSvc.updateSelectedLightType(type);
    this.tilesSvc.pushSnapshot();
  }

  updateSelectedRimLight(enabled: boolean): void {
    this.objectsSvc.updateSelectedRimLight(enabled);
    this.tilesSvc.pushSnapshot();
  }

  updateSelectedRimColor(hex: string): void {
    this.objectsSvc.updateSelectedRimColor(hex);
    this.tilesSvc.pushSnapshot();
  }

  updateSelectedRimIntensity(value: number): void {
    this.objectsSvc.updateSelectedRimIntensity(value);
    this.tilesSvc.pushSnapshot();
  }

  updateSelectedShadow(enabled: boolean): void {
    this.objectsSvc.updateSelectedShadow(enabled);
    this.tilesSvc.pushSnapshot();
  }

  updateSelectedShadowColor(hex: string): void {
    this.objectsSvc.updateSelectedShadowColor(hex);
    this.tilesSvc.pushSnapshot();
  }

  updateSelectedShadowDirection(deg: number): void {
    this.objectsSvc.updateSelectedShadowDirection(deg);
    this.tilesSvc.pushSnapshot();
  }

  updateSelectedShadowOpacity(value: number): void {
    this.objectsSvc.updateSelectedShadowOpacity(value);
    this.tilesSvc.pushSnapshot();
  }

  updateSelectedShadowDistance(value: number): void {
    this.objectsSvc.updateSelectedShadowDistance(value);
    this.tilesSvc.pushSnapshot();
  }

  updateSelectedShadowBaked(baked: boolean): void {
    this.objectsSvc.updateSelectedShadowBaked(baked);
    this.tilesSvc.pushSnapshot();
  }

  updateSelectedShadowBlur(value: number): void {
    this.objectsSvc.updateSelectedShadowBlur(value);
    this.tilesSvc.pushSnapshot();
  }

  updateSelectedShadowAutoDirection(enabled: boolean): void {
    this.objectsSvc.updateSelectedShadowAutoDirection(enabled);
    this.tilesSvc.pushSnapshot();
  }

  updateSelectedShadowLightId(id: string | null): void {
    this.objectsSvc.updateSelectedShadowLightId(id);
    this.tilesSvc.pushSnapshot();
  }

  updateSelectedAnimationId(animationId: string | null): void {
    this.objectsSvc.updateSelectedAnimationId(animationId);
    this.tilesSvc.pushSnapshot();
  }

  updateSelectedAnimationClip(clipName: string | null): void {
    this.objectsSvc.updateSelectedAnimationClip(clipName);
    this.tilesSvc.pushSnapshot();
  }

  // ─── Spawners ────────────────────────────────────────────────────────────────

  selectSpawner(id: string | null): void {
    this.spawnersSvc.selectSpawner(id);
    const spawner = id ? this.spawnersSvc.placedSpawners.find((s) => s.id === id) : null;
    if (spawner) this.sceneSvc.transformControls.attach(spawner.marker);
    else this.sceneSvc.transformControls.detach();
    this.sceneSvc.transformControls.getHelper().visible = !!spawner;
  }

  addSpawner(): void {
    this.spawnersSvc.addSpawner();
    const id = this.spawnersSvc.selectedSpawnerId();
    const spawner = id ? this.spawnersSvc.placedSpawners.find((s) => s.id === id) : null;
    if (spawner) {
      this.sceneSvc.transformControls.attach(spawner.marker);
      this.sceneSvc.transformControls.getHelper().visible = true;
    }
    this.tilesSvc.pushSnapshot();
  }

  deleteSelectedSpawner(): void {
    this.spawnersSvc.deleteSelectedSpawner(() => {
      this.sceneSvc.transformControls.detach();
      this.sceneSvc.transformControls.getHelper().visible = false;
    });
    this.tilesSvc.pushSnapshot();
  }

  updateSpawnerName(name: string): void {
    this.spawnersSvc.updateSpawnerName(name);
    this.tilesSvc.pushSnapshot();
  }

  updateSpawnerEntityType(type: string): void {
    this.spawnersSvc.updateSpawnerEntityType(type);
    this.tilesSvc.pushSnapshot();
  }

  updateSpawnerPosition(axis: "x" | "y" | "z", value: number): void {
    this.spawnersSvc.updateSpawnerPosition(axis, value);
    this.tilesSvc.pushSnapshot();
  }

  updateSpawnerRotationY(rad: number): void {
    this.spawnersSvc.updateSpawnerRotationY(rad);
    this.tilesSvc.pushSnapshot();
  }

  updateSpawnerRimLight(enabled: boolean): void {
    this.spawnersSvc.updateSpawnerRimLight(enabled);
    this.tilesSvc.pushSnapshot();
  }

  updateSpawnerRimColor(hex: string): void {
    this.spawnersSvc.updateSpawnerRimColor(hex);
    this.tilesSvc.pushSnapshot();
  }

  updateSpawnerRimIntensity(value: number): void {
    this.spawnersSvc.updateSpawnerRimIntensity(value);
    this.tilesSvc.pushSnapshot();
  }

  // ─── Save / Load ─────────────────────────────────────────────────────────────

  async saveMesh(name: string): Promise<void> {
    await this.saveSvc.saveMesh(name);
    this.showSaveStatus(`✓ Saved "${name}"`);
  }

  showSaveStatus(message: string, durationMs = 2500): void {
    if (this.saveStatusTimer) clearTimeout(this.saveStatusTimer);
    this.saveStatus.set(message);
    this.saveStatusTimer = setTimeout(() => this.saveStatus.set(null), durationMs);
  }

  saveScene(): void {
    this.saveSvc.saveScene();
  }

  async loadMapFromUrl(url: string): Promise<void> {
    await this.saveSvc.loadMapFromUrl(url);
  }

  // ─── Mouse ───────────────────────────────────────────────────────────────────

  onMouseDown(e: MouseEvent): void {
    if (e.button === 2) {
      // In select mode, right-click on an object shows context menu instead of starting drag
      if (this.activeTool() === "select") {
        const picked = this.objectsSvc.pickPlacedAt(e);
        if (picked) {
          e.preventDefault();
          this.contextMenuX.set(e.clientX);
          this.contextMenuY.set(e.clientY);
          this.contextMenuTargetId.set(picked.id);
          this.contextMenuVisible.set(true);
          return;
        }
      }
      this.isRightDragging = true;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
      return;
    }
    if (this.navMode() || e.button !== 0) return;
    if (this.objectsSvc.gizmoDragging()) return;
    if (this.activeTool() !== "preview" && this.tilesSvc.tryPickArrow(e)) return;

    const tool = this.activeTool();
    if (tool === "select") {
      // Try objects first, then spawners; deselect both if nothing hit.
      const additive = e.ctrlKey || e.shiftKey;
      if (additive) {
        if (this.objectsSvc.tryTogglePickPlaced(e)) return;
      } else {
        if (this.objectsSvc.tryPickPlaced(e)) return;
      }
      this.sceneSvc.setMouse(e);
      const picked = this.spawnersSvc.tryPickSpawner(
        this.sceneSvc.mouse, this.sceneSvc.camera, this.sceneSvc.raycaster,
      );
      if (picked) { this.selectSpawner(picked); return; }
      // Nothing under cursor — clear selection unless adding to selection.
      if (!additive) {
        this.selectObject(null);
        this.selectSpawner(null);
      }
      return;
    }
    if (tool === "spawn") {
      if (this.objectsSvc.tryPickPlaced(e)) return;
      const point = this.objectsSvc.raycastTerrain(e);
      if (point) {
        const objId = this.selectedObjectId();
        if (objId) {
          const def = this.objectsSvc.registry.objects().find((o: GameObject) => o.id === objId);
          if (def) { this.objectsSvc.doSpawn(def, point); this.tilesSvc.pushSnapshot(); }
        }
      }
    } else if (tool === "spawner") {
      this.sceneSvc.setMouse(e);
      const picked = this.spawnersSvc.tryPickSpawner(
        this.sceneSvc.mouse,
        this.sceneSvc.camera,
        this.sceneSvc.raycaster,
      );
      if (picked) {
        this.selectSpawner(picked);
        return;
      }
      const point = this.objectsSvc.raycastTerrain(e);
      if (point) {
        this.spawnersSvc.doSpawnSpawner(point);
        const id = this.spawnersSvc.selectedSpawnerId();
        const spawner = id ? this.spawnersSvc.placedSpawners.find((s) => s.id === id) : null;
        if (spawner) {
          this.sceneSvc.transformControls.attach(spawner.marker);
          this.sceneSvc.transformControls.getHelper().visible = true;
        }
        this.tilesSvc.pushSnapshot();
      }
    } else {
      this.isPainting = true;
      if (tool === "sculpt") this.tilesSvc.sculpt(e);
      else if (tool === "paint") {
        const texId = this.selectedTextureId();
        if (texId) this.tilesSvc.paintColors(e, texId);
      }
    }
  }

  onMouseMove(e: MouseEvent): void {
    if (this.isRightDragging) this.fpsRotate(e);
    this.updateBrushCursor(e);
    this.updateArrowTooltip(e);
    this.updateSelectHover(e);

    // Drag-spawn ghost preview.
    const dragged = this.dragSpawnSvc.dragging();
    if (dragged) {
      const point = this.objectsSvc.raycastTerrain(e);
      if (point) {
        if (!this._ghostShownForId) {
          this.objectsSvc.showGhost(dragged);
          this._ghostShownForId = dragged.id;
        }
        this.objectsSvc.moveGhost(point);
      }
      return;
    }

    if (!this.isPainting) return;
    const tool = this.activeTool();
    if (tool === "sculpt") this.tilesSvc.sculpt(e);
    else if (tool === "paint") {
      const texId = this.selectedTextureId();
      if (texId) this.tilesSvc.paintColors(e, texId);
    }
  }

  onCanvasLeave(): void {
    this.tilesSvc.hideBrushRing();
    this.tilesSvc.clearArrowHover();
    this.arrowTipVisible.set(false);
    this.hoverLabel.set(null);
    // Hide ghost when leaving canvas but keep drag alive — onDocumentMouseUp handles cancel.
    if (!this.dragSpawnSvc.dragging()) {
      this.onMouseUp();
    }
  }

  onMouseUp(e?: MouseEvent): void {
    if (e?.button === 2) {
      this.isRightDragging = false;
      return;
    }

    // Drag-spawn drop.
    const dragged = this.dragSpawnSvc.dragging();
    if (dragged) {
      const point = e ? this.objectsSvc.raycastTerrain(e) : null;
      this.objectsSvc.clearGhost();
      this._ghostShownForId = null;
      document.body.style.cursor = "";
      this.dragSpawnSvc.endDrag();
      if (point) { this.objectsSvc.doSpawn(dragged, point); this.tilesSvc.pushSnapshot(); }
      return;
    }

    if (this.isPainting) {
      const tool = this.activeTool();
      if (tool === "sculpt" || tool === "paint") this.tilesSvc.pushSnapshot();
      this.sceneSvc.hasChanges.set(true);
    }
    this.isPainting = false;
  }

  @HostListener("document:mousemove", ["$event"])
  onDocumentMouseMove(e: MouseEvent): void {
    if (!this.dragSpawnSvc.dragging()) return;
    document.body.style.cursor = "grabbing";
    // If the event target is the canvas, onMouseMove handles the ghost.
    // Otherwise just update the cursor; no terrain hit possible outside the canvas.
  }

  @HostListener("document:mouseup", ["$event"])
  onDocumentMouseUp(e: MouseEvent): void {
    document.body.style.cursor = "";
    // Cancel drag if released outside the canvas.
    if (e.button === 0 && this.dragSpawnSvc.dragging()) {
      this.objectsSvc.clearGhost();
      this._ghostShownForId = null;
      this.dragSpawnSvc.endDrag();
    }
  }

  // ─── File Drop ───────────────────────────────────────────────────────────────

  @HostListener("dragover", ["$event"])
  onDragOver(e: DragEvent): void {
    e.preventDefault();
    e.stopPropagation();
  }

  @HostListener("drop", ["$event"])
  onDrop(e: DragEvent): void {
    e.preventDefault();
    e.stopPropagation();
    const files = e.dataTransfer?.files;
    if (!files?.length) return;

    const supportedExts = [".blend", ".fbx", ".obj", ".glb", ".gltf"];
    const modelFiles = Array.from(files).filter((f) =>
      supportedExts.includes(f.name.slice(f.name.lastIndexOf(".")).toLowerCase()),
    );

    if (modelFiles.length > 0) {
      this.fileDrop.emit(modelFiles[0]);
    }
  }

  private readonly gizmoModes: GizmoMode[] = ["translate", "rotate", "scale"];

  @HostListener("document:keydown", ["$event"])
  onKeyDown(e: KeyboardEvent): void {
    if (e.ctrlKey && e.key === "z" && !e.shiftKey) {
      e.preventDefault();
      this.tilesSvc.undo();
    }
    if (e.ctrlKey && (e.key === "y" || (e.key === "z" && e.shiftKey))) {
      e.preventDefault();
      this.tilesSvc.redo();
    }
    // Tool shortcuts (V/S/O/P/E) — skip when typing in inputs or while flying
    // the camera (right-drag / nav mode), where WASD drives movement.
    if (!e.ctrlKey && !e.altKey && !e.metaKey &&
        !this.isRightDragging && !this.navMode() &&
        !(e.target instanceof HTMLInputElement) &&
        !(e.target instanceof HTMLTextAreaElement) &&
        !(e.target instanceof HTMLSelectElement)) {
      const toolMap: Record<string, EditorTool> = { v: "select", s: "sculpt", p: "paint", o: "spawn", e: "spawner" };
      const tool = toolMap[e.key.toLowerCase()];
      if (tool) { e.preventDefault(); this.toolChangeRequest.emit(tool); }
    }

    // Ctrl+P → LOD Preview dialog.
    if (e.ctrlKey && e.key === "p") {
      e.preventDefault();
      this.showPreviewDialog.set(true);
    }

    if (e.key === "Tab") {
      e.preventDefault();
      if (this.activeTool() === "sculpt" && this.objectsSvc.selectedIds().size === 0 && !this.spawnersSvc.selectedSpawnerId()) {
        const modes: BrushMode[] = ["raise", "lower", "smooth"];
        const current = this.tilesSvc.brushMode();
        const next = modes[(modes.indexOf(current) + 1) % modes.length];
        this.setBrushMode(next);
      } else if (this.objectsSvc.selectedIds().size > 0 || this.spawnersSvc.selectedSpawnerId()) {
        const current = this.objectsSvc.gizmoMode();
        const modes: GizmoMode[] = this.spawnersSvc.selectedSpawnerId()
          ? ["translate", "rotate"]
          : this.gizmoModes;
        const next = modes[(modes.indexOf(current) + 1) % modes.length];
        this.setGizmoMode(next);
      }
    }
    if (e.key === "Delete") {
      if (this.objectsSvc.selectedIds().size > 0) {
        this.deleteSelected();
      } else if (this.spawnersSvc.selectedSpawnerId()) {
        this.deleteSelectedSpawner();
      }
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
    this.sceneSvc.camera.getWorldDirection(dir);
    const delta = e.deltaY * 0.02;
    this.sceneSvc.camera.position.addScaledVector(dir, -delta);
    this.sceneSvc.controls.target.addScaledVector(dir, -delta);
  }

  // ─── Animate ─────────────────────────────────────────────────────────────────

  private animate(): void {
    this.animId = requestAnimationFrame(this.animate.bind(this));

    if ((this.navMode() || this.isRightDragging) && this.keys.size > 0) {
      const sprint = this.keys.has("ShiftLeft") || this.keys.has("ShiftRight");
      const speed = sprint ? 0.36 : 0.12;
      const fwd = new THREE.Vector3();
      this.sceneSvc.camera.getWorldDirection(fwd);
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

      this.sceneSvc.camera.position.add(delta);
      this.sceneSvc.controls.target.add(delta);
    }

    this.sceneSvc.controls.update();

    // Update animation mixers
    const now = performance.now();
    const delta = Math.min((now - (this._lastAnimTime ?? now)) / 1000, 0.1);
    this._lastAnimTime = now;
    this.objectsSvc.updateAnimations(delta);

    const water = this.sceneSvc.water;
    if (water) {
      water.mesh.visible = this.sceneSvc.waterSvc.enabled();
      water.update(performance.now() / 1000);
    }
    this.sceneSvc.render();
  }

  private fpsRotate(e: MouseEvent): void {
    const dx = e.clientX - this.lastMouseX;
    const dy = e.clientY - this.lastMouseY;
    this.lastMouseX = e.clientX;
    this.lastMouseY = e.clientY;

    const sensitivity = 0.003;
    const yawQ = new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(0, 1, 0),
      -dx * sensitivity,
    );
    this.sceneSvc.camera.quaternion.premultiply(yawQ);

    const euler = new THREE.Euler().setFromQuaternion(
      this.sceneSvc.camera.quaternion,
      "YXZ",
    );
    euler.x = Math.max(
      -Math.PI * 0.45,
      Math.min(Math.PI * 0.45, euler.x - dy * sensitivity),
    );
    euler.z = 0;
    this.sceneSvc.camera.quaternion.setFromEuler(euler);

    const dir = new THREE.Vector3();
    this.sceneSvc.camera.getWorldDirection(dir);
    this.sceneSvc.controls.target
      .copy(this.sceneSvc.camera.position)
      .addScaledVector(dir, 10);
  }

  ngOnDestroy(): void {
    document.body.style.cursor = "";
    cancelAnimationFrame(this.animId);
    this.objectsSvc.clearGhost();
    this.dragSpawnSvc.endDrag();
    this.objectsSvc.disposeAllPlaced();
    this.spawnersSvc.disposeAllSpawners();
    this.tilesSvc.disposeAll();
    this.sceneSvc.dispose();
  }
}
