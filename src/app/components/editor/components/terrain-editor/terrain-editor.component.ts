import {
  Component,
  ElementRef,
  ViewChild,
  AfterViewInit,
  OnDestroy,
  HostListener,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
} from "@angular/core";
import { ToastService } from "../../../shared/toast/toast.service";
import { ToastComponent } from "../../../shared/toast/toast.component";
import * as THREE from "three";
import { LoadingOverlayComponent } from "../../../shared/loading-overlay/loading-overlay.component";
import { PreviewDialogComponent } from "../preview-dialog/preview-dialog.component";
import { ContextMenuComponent } from "../../../shared/context-menu/context-menu.component";
import type { ContextMenuItem } from "../../../shared/context-menu/context-menu.component";
import { EditorTool } from "../../editor.types";
import type { BrushMode, BrushShape, GizmoMode, PaintBrushType, PlacedObject } from "./terrain.types";
import type { GameObject } from "../../../../common/models/game-object.model";
import { TerrainSceneService } from "./services/terrain-scene.service";
import { TerrainGridService } from "./services/terrain-grid.service";
import { TerrainHistoryService } from "./services/terrain-history.service";
import { TerrainSculptService } from "./services/terrain-sculpt.service";
import { TerrainPaintService } from "./services/terrain-paint.service";
import { TerrainDecalService } from "./services/terrain-decal.service";
import { TerrainObjectsService } from "./services/terrain-objects.service";
import { TerrainSpawnersService } from "./services/terrain-spawners.service";
import { TerrainSaveService } from "./services/terrain-save.service";
import { StyleShaderService } from "../../../../three/style-shader.service";
import { DragSpawnService } from "../../../../common/services/drag-spawn.service";
import { AnimationTimelineComponent } from "../animation-timeline/animation-timeline.component";
import { PropCamerasComponent } from "../prop-cameras/prop-cameras.component";
import { PropMountsComponent } from "../prop-mounts/prop-mounts.component";
import { PropCollisionsComponent } from "../prop-collisions/prop-collisions.component";
import { PropLightsComponent } from "../prop-lights/prop-lights.component";
import { PropWaterZonesComponent } from "../prop-water-zones/prop-water-zones.component";
import { PropAnimationService } from "./services/prop-animation.service";
import { BoundsService } from "./services/bounds.service";
import { PropCamerasService } from "./services/prop-cameras.service";
import { PropMountsService } from "./services/prop-mounts.service";
import { PropLightsService } from "./services/prop-lights.service";
import { PropWaterZonesService } from "./services/prop-water-zones.service";
import { SkeletonOverlay } from "./skeleton-overlay";
import { BoundsOverlay } from "./bounds-overlay";
import { CameraOverlay } from "./camera-overlay";
import { MountOverlay } from "./mount-overlay";
import { LightOverlay } from "./light-overlay";
import { WaterZoneOverlay } from "./water-zone-overlay";
import { BoneMatchDialogComponent } from "../bone-match-dialog/bone-match-dialog.component";
import {
  loadFbxClip,
  autoMatchBones,
  buildPropAnimationFromFbx,
  normalizeBone,
  canonicalBone,
} from "../../../../three/fbx-anim";
import type { FbxAnimData } from "../../../../three/fbx-anim";
import { TerrainGhostService } from "./services/terrain-ghost.service";
import { TerrainRoadService } from "./services/terrain-road.service";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { AssetRegistryService } from "../../../../common/services/asset-registry.service";
import type { Prefab } from "../../../../common/models/prefab.model";

@Component({
  selector: "app-terrain-editor",
  standalone: true,
  imports: [
    LoadingOverlayComponent,
    PreviewDialogComponent,
    ContextMenuComponent,
    AnimationTimelineComponent,
    BoneMatchDialogComponent,
    PropCamerasComponent,
    PropMountsComponent,
    PropCollisionsComponent,
    PropLightsComponent,
    PropWaterZonesComponent,
    ToastComponent,
  ],
  templateUrl: "./terrain-editor.component.html",
  styleUrl: "./terrain-editor.component.css",
  providers: [
    TerrainSceneService,
    TerrainGridService,
    TerrainHistoryService,
    TerrainDecalService,
    TerrainSculptService,
    TerrainPaintService,
    TerrainObjectsService,
    TerrainSpawnersService,
    TerrainSaveService,
    TerrainGhostService,
    TerrainRoadService,
  ],
})
export class TerrainEditorComponent implements AfterViewInit, OnDestroy {
  @ViewChild("canvas") canvasRef!: ElementRef<HTMLCanvasElement>;

  readonly sceneSvc = inject(TerrainSceneService);
  readonly gridSvc = inject(TerrainGridService);
  readonly historySvc = inject(TerrainHistoryService);
  readonly sculpt = inject(TerrainSculptService);
  readonly paintSvc = inject(TerrainPaintService);
  readonly decalSvc = inject(TerrainDecalService);
  readonly objectsSvc = inject(TerrainObjectsService);
  readonly spawnersSvc = inject(TerrainSpawnersService);
  readonly saveSvc = inject(TerrainSaveService);
  readonly styleSvc = inject(StyleShaderService);
  readonly dragSpawnSvc = inject(DragSpawnService);
  private readonly assetRegistry = inject(AssetRegistryService);
  readonly propSvc = inject(PropAnimationService);
  readonly boundsSvc = inject(BoundsService);
  readonly camerasSvc = inject(PropCamerasService);
  readonly mountsSvc = inject(PropMountsService);
  readonly lightsSvc = inject(PropLightsService);
  readonly waterZonesSvc = inject(PropWaterZonesService);
  readonly ghostSvc = inject(TerrainGhostService);
  readonly roadSvc = inject(TerrainRoadService);

  // inputs from parent
  activeTool = input<EditorTool>("sculpt");
  selectedTextureId = input<string | null>(null);
  paintBrushType = input<PaintBrushType>("paint");
  selectedObjectId = input<string | null>(null);
  currentMapName = input<string | null>(null);
  propActiveTool = input<string | null>(null);
  /** When 'prefab', terrain editor ignores document-level key and drag events. */
  editorViewMode = input<"scene" | "prop" | "prefab">("scene");

  // file menu outputs
  openNew = output<void>();
  openLoad = output<void>();
  openLoadProp = output<void>();
  openSave = output<void>();
  openSaveAs = output<void>();
  openSettings = output<void>();
  fileDrop = output<File>();
  toolChangeRequest = output<EditorTool>();
  viewTabChange = output<"scene" | "prop">();
  prefabTabClick = output<void>();
  /** Ask the parent to set the active prop tool (e.g. 'animate' after an FBX-anim drop). */
  requestPropTool = output<string | null>();
  /** Fired when the user requests deletion of selected placed objects (Del key).
   *  The parent shows a confirmation dialog before calling deleteSelected(). */
  sceneDeleteRequest = output<void>();

  fileMenuOpen = signal(false);
  sceneMenuOpen = signal(false);

  readonly bottomPanelHeight = signal(200);
  private _panelDragStartY = 0;
  private _panelDragStartHeight = 0;
  private readonly _onPanelMouseMove = (e: MouseEvent): void => {
    const delta = this._panelDragStartY - e.clientY;
    this.bottomPanelHeight.set(Math.max(80, this._panelDragStartHeight + delta));
  };
  private readonly _onPanelMouseUp = (): void => {
    window.removeEventListener("mousemove", this._onPanelMouseMove);
    window.removeEventListener("mouseup", this._onPanelMouseUp);
  };
  onPanelResizeStart(e: MouseEvent): void {
    e.preventDefault();
    this._panelDragStartY = e.clientY;
    this._panelDragStartHeight = this.bottomPanelHeight();
    window.addEventListener("mousemove", this._onPanelMouseMove);
    window.addEventListener("mouseup", this._onPanelMouseUp);
  }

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

  private readonly toastSvc = inject(ToastService);
  private _decalPaintInterval: ReturnType<typeof setInterval> | null = null;
  private _lastMousePos = { x: 0, y: 0 };
  readonly availableLods = computed(() => {
    const seg = this.gridSvc.currentSegments;
    return [16, 32, 64, 128, 256].filter((n) => n <= seg && seg % n === 0);
  });

  // forwarded signals
  readonly hasChanges = this.sceneSvc.hasChanges;
  readonly placedList = this.objectsSvc.placedList;
  readonly selectedId = this.objectsSvc.selectedId;
  readonly selectedIds = this.objectsSvc.selectedIds;
  readonly selectedInfo = this.objectsSvc.selectedInfo;
  readonly selectedHasRig = computed<boolean>(() => {
    const direct = this._directPropEntry();
    if (direct) return this.propSvc.collectBones(direct.model).length > 0;
    return this.objectsSvc.selectedHasRig();
  });
  readonly selectedPlacedObject = this.objectsSvc.selectedPlacedObject;
  /** Placed object fed to the animation timeline — includes the direct-entry
   *  model (opened via dialog) which is not in the placed array. */
  readonly timelinePlacedObject = computed<PlacedObject | null>(() => {
    const direct = this._directPropEntry();
    if (direct) {
      return { id: `direct:${direct.defId}`, defId: direct.defId, modelGroup: direct.model } as unknown as PlacedObject;
    }
    return this.objectsSvc.selectedPlacedObject();
  });
  readonly spawnerList = this.spawnersSvc.spawnerList;
  readonly selectedSpawnerId = this.spawnersSvc.selectedSpawnerId;
  readonly loadingProgress = computed(
    () =>
      this.saveSvc.loadingProgress() ?? this.objectsSvc.spawnProgress(),
  );
  readonly gizmoMode = this.objectsSvc.gizmoMode;
  readonly gizmoDragging = this.objectsSvc.gizmoDragging;
  readonly brushSize = this.sculpt.brushSize;
  readonly brushStrength = this.sculpt.brushStrength;
  readonly brushMode = this.sculpt.brushMode;
  readonly brushShape = this.sculpt.brushShape;
  readonly wireframe = this.gridSvc.wireframe;
  readonly gridVisible = this.gridSvc.gridVisible;
  readonly canUndo = this.historySvc.canUndo;
  readonly canRedo = this.historySvc.canRedo;
  readonly gridMinCol = this.gridSvc.gridMinCol;
  readonly gridMaxCol = this.gridSvc.gridMaxCol;
  readonly gridMinRow = this.gridSvc.gridMinRow;
  readonly gridMaxRow = this.gridSvc.gridMaxRow;
  readonly gridCols = this.gridSvc.gridCols;
  readonly gridRows = this.gridSvc.gridRows;

  readonly navMode = signal(false);

  // View tabs: scene / prop
  readonly activeViewTab = signal<"scene" | "prop">("scene");
  /** A model loaded directly into the prop scene (no map placement). */
  private readonly _directPropEntry = signal<{
    model: THREE.Group;
    defId: string;
  } | null>(null);
  readonly hasSelection = computed(
    () =>
      this.selectedId() !== null ||
      this.selectedSpawnerId() !== null ||
      this._directPropEntry() !== null,
  );
  /** Set once the WebGPU scene has finished init (prop-scene effect guards on it). */
  private readonly sceneReady = signal(false);
  /** Bone names of the model currently in the prop scene. */
  readonly propModelBones = signal<string[]>([]);
  /** Model-local positions of bones (used to snap mounts to bone origins). */
  readonly propModelBonePositions = signal<Map<string, { x: number; y: number; z: number }>>(new Map());
  /** Preview model group currently mounted in the prop scene. */
  private previewModelGroup: THREE.Group | null = null;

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

    // Enter/exit the isolated prop scene as the tab and selection change.
    // Only models (with a loaded modelGroup) are isolated; the terrain scene
    // stays alive in the background either way.
    effect(() => {
      if (!this.sceneReady()) return;
      const onProp = this.activeViewTab() === "prop";
      const direct = this._directPropEntry();
      const model = direct?.model ?? this.selectedPlacedObject()?.modelGroup;
      if (onProp && model) this.enterProp(model);
      else this.exitProp();
    });

    // Reflect the shared hovered-bone (set by 3D hover OR a timeline label) onto
    // the overlay, so hovering a bone name in the timeline highlights it in 3D.
    effect(() => {
      const name = this.propSvc.hoveredBoneName();
      this.propOverlay?.setHoverByName(name);
    });

    // Attach/detach the gizmo as the selected bone changes — driven by a
    // 3D joint click OR a timeline label click (single source of truth).
    // Bounding tool: the gizmo follows the selected OBB via a holder Object3D
    // (see boundsHolder + bounds-selected effect below), so when that tool is
    // active we leave bone-driven attachment alone.
    effect(() => {
      const bone = this.propSvc.selectedBone();
      this.propOverlay?.setSelected(bone);
      if (this.propActiveTool() === "bounding") return;
      const tc = this.sceneSvc.propTransform;
      if (!tc) return;
      if (bone) {
        tc.attach(bone);
        tc.getHelper().visible = true;
      } else {
        tc.detach();
        tc.getHelper().visible = false;
      }
    });

    // Apply the bone-gizmo mode (selector / Tab cycle) to the prop gizmo.
    effect(() => {
      const mode = this.propSvc.boneGizmoMode();
      if (this.sceneSvc.propActive() && this.propActiveTool() !== "bounding") {
        this.sceneSvc.propTransform?.setMode(mode);
      }
    });

    // Swap overlays when the prop tool changes within the prop tab. Triggered
    // by `propActiveTool` and re-runs after `enterProp` flips `propActive`.
    effect(() => {
      const tool = this.propActiveTool();
      if (!this.sceneSvc.propActive() || !this.propModelRef) {
        this.tearDownOverlays();
        return;
      }
      if (tool === "bounding") this.activateBoundsOverlay();
      else if (tool === "cameras") this.activateCamerasOverlay();
      else if (tool === "mounting") this.activateMountsOverlay();
      else if (tool === "lighting") this.activateLightsOverlay();
      else if (tool === "water") this.activateWaterZonesOverlay();
      else this.activateSkeletonOverlay();
    });

    // Bounding overlay: keep meshes in sync with the service's shapes list.
    effect(() => {
      const shapes = this.boundsSvc.shapes();
      this.boundsOverlay?.setShapes(shapes);
      // If the gizmo is attached and the selected box's underlying data
      // changed externally (delete, server reload), refresh the holder pose.
      this.syncBoundsHolderToSelection();
    });

    // Bounding overlay: drive the gizmo holder + overlay highlight from selection.
    effect(() => {
      const id = this.boundsSvc.selectedId();
      this.boundsOverlay?.setSelected(id);
      this.syncBoundsHolderToSelection();
    });

    // Bounding overlay: re-route the gizmo mode signal when the tool is active.
    effect(() => {
      const mode = this.boundsSvc.gizmoMode();
      if (this.sceneSvc.propActive() && this.propActiveTool() === "bounding") {
        this.sceneSvc.propTransform?.setMode(mode);
      }
    });

    // Camera overlay: keep markers in sync with service cameras list.
    effect(() => {
      const cameras = this.camerasSvc.cameras();
      this.camerasOverlay?.setMarkers(cameras);
      this.syncCameraHolderToSelection();
    });

    // Camera overlay: drive gizmo + highlight from selection.
    effect(() => {
      const id = this.camerasSvc.selectedId();
      this.camerasOverlay?.setSelected(id);
      this.syncCameraHolderToSelection();
    });

    // Camera overlay: re-route gizmo mode when tool is active.
    effect(() => {
      const mode = this.camerasSvc.gizmoMode();
      if (this.sceneSvc.propActive() && this.propActiveTool() === "cameras") {
        this.sceneSvc.propTransform?.setMode(mode);
      }
    });

    // Mount overlay: keep markers in sync with service mounts list.
    effect(() => {
      const mounts = this.mountsSvc.mounts();
      this.mountsOverlay?.setMarkers(mounts);
      this.syncMountHolderToSelection();
    });

    // Mount overlay: drive gizmo + highlight from selection.
    effect(() => {
      const id = this.mountsSvc.selectedId();
      this.mountsOverlay?.setSelected(id);
      this.syncMountHolderToSelection();
    });

    // Mount overlay: re-route gizmo mode when tool is active.
    effect(() => {
      const mode = this.mountsSvc.gizmoMode();
      if (this.sceneSvc.propActive() && this.propActiveTool() === "mounting") {
        this.sceneSvc.propTransform?.setMode(mode);
      }
    });

    // Lights overlay: keep markers in sync with service lights list.
    effect(() => {
      const lights = this.lightsSvc.lights();
      this.lightsOverlay?.setMarkers(lights);
      this.syncLightHolderToSelection();
    });

    // Lights overlay: drive gizmo + highlight from selection.
    effect(() => {
      const id = this.lightsSvc.selectedId();
      this.lightsOverlay?.setSelected(id);
      this.syncLightHolderToSelection();
    });

    // Water zones overlay: keep plane meshes in sync with service zones list.
    effect(() => {
      const zones = this.waterZonesSvc.zones();
      this.waterZonesOverlay?.setMarkers(zones);
      this.syncWaterZoneHolderToSelection();
    });

    // Water zones overlay: drive gizmo + highlight from selection.
    effect(() => {
      const id = this.waterZonesSvc.selectedId();
      this.waterZonesOverlay?.setSelected(id);
      this.syncWaterZoneHolderToSelection();
    });

    // Water zones overlay: re-route gizmo mode when tool is active.
    effect(() => {
      const mode = this.waterZonesSvc.gizmoMode();
      if (this.sceneSvc.propActive() && this.propActiveTool() === "water") {
        this.sceneSvc.propTransform?.setMode(mode);
      }
    });

    // Mount preview: load/unload a secondary model when the toolbar preview
    // dropdowns change or when the mount data is edited. Guards on prop scene
    // + mounting tool.
    effect(() => {
      const modelDefId = this.mountsSvc.previewModelDefId();
      const mountId = this.mountsSvc.previewMountId();
      const _ = this.mountsSvc.mounts(); // re-run when mounts are edited
      const _b = this.propSvc.previewBindMode();
      if (!this.sceneSvc.propActive() || this.propActiveTool() !== "mounting" || !this.propModelRef) {
        // Don't clear while the animate tool is managing its own preview.
        if (this.propActiveTool() !== "animate") this._clearPreviewModel();
        return;
      }
      if (modelDefId && mountId) {
        void this._updatePreviewModel(modelDefId, mountId);
      } else {
        this._clearPreviewModel();
      }
    });

    // Animation-tool mount preview: same load/unload logic as the mounting
    // tool preview but driven by signals on PropAnimationService.
    effect(() => {
      const modelDefId = this.propSvc.previewModelDefId();
      const mountId = this.propSvc.previewMountId();
      const _m = this.mountsSvc.mounts(); // re-run when mounts are edited
      const _p = this.propSvc.previewPosition();
      const _e = this.propSvc.previewEuler();
      const _s = this.propSvc.previewScale();
      const _b = this.propSvc.previewBindMode();
      if (!this.sceneSvc.propActive() || this.propActiveTool() !== "animate" || !this.propModelRef) {
        this._clearPreviewModel();
        return;
      }
      if (modelDefId && mountId) {
        void this._updatePreviewModel(modelDefId, mountId);
      } else {
        this._clearPreviewModel();
      }
    });

    // Register the Del-key bridge so the editor-level handler can delete the
    // currently-selected box without reaching into our internals.
    this.boundsSvc.editing = {
      hasSelection: () => this.boundsSvc.selectedId() !== null,
      deleteSelected: () => this.boundsSvc.deleteSelected(),
    };
  }

  // ── Prop scene: skeleton overlay + bone gizmo ────────────────────────────────

  private propOverlay: SkeletonOverlay | null = null;
  private boundsOverlay: BoundsOverlay | null = null;
  /** Empty Object3D the transform gizmo attaches to while editing a box. */
  private boundsHolder: THREE.Object3D | null = null;
  private camerasOverlay: CameraOverlay | null = null;
  /** Empty Object3D the gizmo attaches to while editing a camera mount. */
  private cameraHolder: THREE.Object3D | null = null;
  private mountsOverlay: MountOverlay | null = null;
  /** Empty Object3D the gizmo attaches to while editing a mount anchor. */
  private mountHolder: THREE.Object3D | null = null;
  private lightsOverlay: LightOverlay | null = null;
  /** Empty Object3D the gizmo attaches to while editing a light position. */
  private lightHolder: THREE.Object3D | null = null;
  private waterZonesOverlay: WaterZoneOverlay | null = null;
  /** Empty Object3D the gizmo attaches to while editing a water zone. */
  private waterZoneHolder: THREE.Object3D | null = null;
  private propModelRef: THREE.Group | null = null;
  private readonly onPropGizmoDrag = (e: { value: boolean }): void => {
    if (e.value) {
      // Bounding: keep overlay visible — objectChange updates it live on mousemove.
      if (this.propActiveTool() === "cameras") {
        const sel = this.camerasSvc.selected();
        if (sel) this.camerasOverlay?.setVisible(sel.id, false);
      }
      return;
    }
    if (this.propActiveTool() === "bounding") {
      this.commitBoundsHolderToBox();
      return;
    }
    if (this.propActiveTool() === "cameras") {
      const sel = this.camerasSvc.selected();
      if (sel) {
        this.camerasOverlay?.setVisible(sel.id, true);
        this.commitCameraHolder();
      }
      return;
    }
    if (this.propActiveTool() === "mounting") {
      const sel = this.mountsSvc.selected();
      if (sel) {
        this.mountsOverlay?.setVisible(sel.id, true);
        this.commitMountHolder();
      }
      return;
    }
    if (this.propActiveTool() === "lighting") {
      const sel = this.lightsSvc.selected();
      if (sel) {
        this.lightsOverlay?.setVisible(sel.id, true);
        this.commitLightHolder();
      }
      return;
    }
    if (this.propActiveTool() === "water") {
      const sel = this.waterZonesSvc.selected();
      if (sel) {
        this.waterZonesOverlay?.setVisible(sel.id, true);
        this.commitWaterZoneHolder();
      }
      return;
    }
    const bone = this.propSvc.selectedBone();
    if (bone && this.propSvc.editing?.hasClip()) {
      this.propSvc.editing.commitBoneKeyframe(bone.name);
    }
  };

  private readonly onPropGizmoChange = (): void => {
    if (this.propActiveTool() === "bounding") {
      this.updateBoundsOverlayFromHolder();
    } else if (this.propActiveTool() === "cameras") {
      this.updateCameraMarkerFromHolder();
    } else if (this.propActiveTool() === "mounting") {
      this.updateMountMarkerFromHolder();
    } else if (this.propActiveTool() === "lighting") {
      this.updateLightMarkerFromHolder();
    } else if (this.propActiveTool() === "water") {
      this.updateWaterZoneMarkerFromHolder();
    }
  };

  private enterProp(model: THREE.Group): void {
    if (this.propModelRef === model) return; // already isolating this model
    this.exitProp(); // switch models cleanly if a different one was active
    this.propModelRef = model;
    const bones = this.propSvc.collectBones(model);
    this.propModelBones.set(bones.map((b) => b.name));
    const bonePosMap = new Map<string, { x: number; y: number; z: number }>();
    const invModelWorld = new THREE.Matrix4().copy(model.matrixWorld).invert();
    for (const bone of bones) {
      const worldPos = new THREE.Vector3();
      bone.getWorldPosition(worldPos);
      const localPos = worldPos.clone().applyMatrix4(invModelWorld);
      bonePosMap.set(bone.name, { x: localPos.x, y: localPos.y, z: localPos.z });
    }
    this.propModelBonePositions.set(bonePosMap);
    this.sceneSvc.enterPropScene(model);
    this.sceneSvc.propTransform?.addEventListener(
      "dragging-changed",
      this.onPropGizmoDrag,
    );
    this.sceneSvc.propTransform?.addEventListener(
      "objectChange",
      this.onPropGizmoChange,
    );
    // The tool effect (`propActiveTool`) decides which overlay to mount.
  }

  private exitProp(): void {
    this._directPropEntry.set(null);
    if (!this.propModelRef && !this.sceneSvc.propActive()) return;
    this.sceneSvc.propTransform?.removeEventListener(
      "dragging-changed",
      this.onPropGizmoDrag,
    );
    this.sceneSvc.propTransform?.removeEventListener(
      "objectChange",
      this.onPropGizmoChange,
    );
    this.tearDownOverlays();
    this._clearPreviewModel();
    this.propModelRef = null;
    this.propModelBones.set([]);
    this.propModelBonePositions.set(new Map());
    this.propSvc.selectedBone.set(null);
    this.propSvc.hoveredBoneName.set(null);
    this.boundsSvc.clear();
    this.mountsSvc.clear();
    this.waterZonesSvc.clear();
    this.sceneSvc.exitPropScene();
    // Restore terrain orbit state (prop entry forced it off).
    this.sceneSvc.controls.enabled = this.navMode();
  }

  /**
   * Load a model directly into the prop editor without placing it on the map.
   * Called by File > Open Prop.
   */
  async openPropByDefId(defId: string): Promise<void> {
    const def = this.assetRegistry.objects().find((o) => o.id === defId);
    if (!def?.modelUrl) return;
    const loader = new GLTFLoader();
    const gltf = await loader.loadAsync(def.modelUrl);
    const model = gltf.scene as THREE.Group;
    // Fix materials mis-flagged as transparent by the FBX→glTF pipeline
    // (without this, textured meshes render with dark Z-fighting artifacts).
    this.objectsSvc.fixModelMaterials(model);
    // Enter the prop scene BEFORE setting _directPropEntry.
    // enterProp() calls exitProp() internally to clean up any previous prop,
    // and exitProp() unconditionally clears _directPropEntry.  By entering
    // first (while _directPropEntry is still null) we avoid having the value
    // we're about to set get cleared immediately.
    this.enterProp(model);
    // Now commit the state — effects and hasSelection() will see both signals
    // in their final state, keeping the Prop tab active.
    this._directPropEntry.set({ model, defId });
    this.activeViewTab.set("prop");
  }

  // ── Overlay activation ──────────────────────────────────────────────────────

  private activateSkeletonOverlay(): void {
    if (!this.propModelRef || !this.sceneSvc.propScene) return;
    this.tearDownBoundsOverlay();
    this.tearDownCamerasOverlay();
    this.tearDownMountsOverlay();
    this.tearDownLightsOverlay();
    if (this.propOverlay) return; // already active

    const model = this.propModelRef;
    const bones = this.propSvc.collectBones(model);
    const size = new THREE.Vector3();
    new THREE.Box3().setFromObject(model).getSize(size);
    const radius = Math.max(Math.max(size.x, size.y, size.z) * 0.012, 0.01);
    this.propOverlay = new SkeletonOverlay(bones, radius);
    this.sceneSvc.propScene.add(this.propOverlay.group);
    this.propTick = () =>
      this.propOverlay?.update(this.sceneSvc.propCamera ?? undefined);
    this.sceneSvc.propTransform?.setMode(this.propSvc.boneGizmoMode());
  }

  private activateBoundsOverlay(): void {
    if (!this.propModelRef || !this.sceneSvc.propScene) return;
    this.tearDownSkeletonOverlay();
    this.tearDownCamerasOverlay();
    this.tearDownMountsOverlay();
    this.tearDownLightsOverlay();
    if (!this.boundsOverlay) {
      this.boundsOverlay = new BoundsOverlay();
      this.propModelRef.add(this.boundsOverlay.group);
      this.propModelRef.add((this.boundsHolder = new THREE.Object3D()));
      this.boundsHolder.name = "bounds-holder";
      this.boundsHolder.visible = false; // invisible carrier for the gizmo
    }
    // Push the current model's boxes into the overlay; load if first time.
    const defId =
      this._directPropEntry()?.defId ?? this.selectedPlacedObject()?.defId;
    if (defId && this.boundsSvc.defId() !== defId) {
      void this.boundsSvc.load(defId);
    } else {
      this.boundsOverlay.setShapes(this.boundsSvc.shapes());
    }
    this.sceneSvc.propTransform?.setMode(this.boundsSvc.gizmoMode());
    this.syncBoundsHolderToSelection();
  }

  private tearDownSkeletonOverlay(): void {
    if (!this.propOverlay) return;
    this.propOverlay.dispose();
    this.propOverlay = null;
    this.propTick = null;
  }

  private tearDownBoundsOverlay(): void {
    const tc = this.sceneSvc.propTransform;
    if (tc) {
      tc.detach();
      tc.getHelper().visible = false;
    }
    if (this.boundsHolder?.parent)
      this.boundsHolder.parent.remove(this.boundsHolder);
    this.boundsHolder = null;
    if (this.boundsOverlay) {
      this.boundsOverlay.dispose();
      this.boundsOverlay = null;
    }
  }

  private activateCamerasOverlay(): void {
    if (!this.propModelRef || !this.sceneSvc.propScene) return;
    this.tearDownSkeletonOverlay();
    this.tearDownBoundsOverlay();
    this.tearDownMountsOverlay();
    this.tearDownLightsOverlay();
    if (!this.camerasOverlay) {
      this.camerasOverlay = new CameraOverlay();
      this.propModelRef.add(this.camerasOverlay.group);
      this.cameraHolder = new THREE.Object3D();
      this.cameraHolder.name = "camera-holder";
      this.cameraHolder.visible = false;
      this.propModelRef.add(this.cameraHolder);
    }
    const defId2 =
      this._directPropEntry()?.defId ?? this.selectedPlacedObject()?.defId;
    if (defId2 && this.camerasSvc.defId() !== defId2) {
      void this.camerasSvc.load(defId2);
    } else {
      this.camerasOverlay.setMarkers(this.camerasSvc.cameras());
    }
    this.sceneSvc.propTransform?.setMode(this.camerasSvc.gizmoMode());
    this.syncCameraHolderToSelection();
  }

  private tearDownCamerasOverlay(): void {
    const tc = this.sceneSvc.propTransform;
    if (tc) {
      tc.detach();
      tc.getHelper().visible = false;
    }
    if (this.cameraHolder?.parent)
      this.cameraHolder.parent.remove(this.cameraHolder);
    this.cameraHolder = null;
    if (this.camerasOverlay) {
      this.camerasOverlay.dispose();
      this.camerasOverlay = null;
    }
  }

  private activateMountsOverlay(): void {
    if (!this.propModelRef || !this.sceneSvc.propScene) return;
    this.tearDownSkeletonOverlay();
    this.tearDownBoundsOverlay();
    this.tearDownCamerasOverlay();
    if (!this.mountsOverlay) {
      this.mountsOverlay = new MountOverlay();
      this.propModelRef.add(this.mountsOverlay.group);
      this.mountHolder = new THREE.Object3D();
      this.mountHolder.name = "mount-holder";
      this.mountHolder.visible = false;
      this.propModelRef.add(this.mountHolder);
    }
    const defId3 =
      this._directPropEntry()?.defId ?? this.selectedPlacedObject()?.defId;
    if (defId3 && this.mountsSvc.defId() !== defId3) {
      void this.mountsSvc.load(defId3);
    } else {
      this.mountsOverlay.setMarkers(this.mountsSvc.mounts());
    }
    this.sceneSvc.propTransform?.setMode(this.mountsSvc.gizmoMode());
    this.syncMountHolderToSelection();
  }

  private tearDownMountsOverlay(): void {
    const tc = this.sceneSvc.propTransform;
    if (tc) {
      tc.detach();
      tc.getHelper().visible = false;
    }
    if (this.mountHolder?.parent)
      this.mountHolder.parent.remove(this.mountHolder);
    this.mountHolder = null;
    if (this.mountsOverlay) {
      this.mountsOverlay.dispose();
      this.mountsOverlay = null;
    }
  }

  private syncMountHolderToSelection(): void {
    if (!this.mountsOverlay || !this.mountHolder) return;
    const sel = this.mountsSvc.selected();
    const tc = this.sceneSvc.propTransform;
    if (!sel || !tc) {
      tc?.detach();
      if (tc) tc.getHelper().visible = false;
      return;
    }
    this.mountHolder.position.set(
      sel.position[0],
      sel.position[1],
      sel.position[2],
    );
    if (sel.quaternion) {
      this.mountHolder.quaternion.set(
        sel.quaternion[0],
        sel.quaternion[1],
        sel.quaternion[2],
        sel.quaternion[3],
      );
    } else {
      this.mountHolder.quaternion.identity();
    }
    this.mountHolder.scale.setScalar(1);
    tc.attach(this.mountHolder);
    tc.getHelper().visible = true;
  }

  private commitMountHolder(): void {
    const sel = this.mountsSvc.selected();
    const holder = this.mountHolder;
    if (!sel || !holder) return;
    this.mountsSvc.setFromObject(sel.id, holder);
  }

  private updateMountMarkerFromHolder(): void {
    const sel = this.mountsSvc.selected();
    const holder = this.mountHolder;
    if (!sel || !holder || !this.mountsOverlay) return;
    const mesh = this.mountsOverlay["meshes"].get(sel.id);
    if (mesh) {
      mesh.position.copy(holder.position);
      mesh.quaternion.copy(holder.quaternion);
    }
  }

  private activateLightsOverlay(): void {
    if (!this.propModelRef || !this.sceneSvc.propScene) return;
    this.tearDownSkeletonOverlay();
    this.tearDownBoundsOverlay();
    this.tearDownCamerasOverlay();
    this.tearDownMountsOverlay();
    this.tearDownLightsOverlay();
    if (!this.lightsOverlay) {
      this.lightsOverlay = new LightOverlay();
      this.propModelRef.add(this.lightsOverlay.group);
      this.lightHolder = new THREE.Object3D();
      this.lightHolder.name = "light-holder";
      this.lightHolder.visible = false;
      this.propModelRef.add(this.lightHolder);
    }
    const defId = this._directPropEntry()?.defId ?? this.selectedPlacedObject()?.defId;
    if (defId && this.lightsSvc.defId() !== defId) {
      void this.lightsSvc.load(defId);
    } else {
      this.lightsOverlay.setMarkers(this.lightsSvc.lights());
    }
    this.sceneSvc.propTransform?.setMode("translate");
    this.syncLightHolderToSelection();
  }

  private tearDownLightsOverlay(): void {
    const tc = this.sceneSvc.propTransform;
    if (tc) {
      tc.detach();
      tc.getHelper().visible = false;
    }
    if (this.lightHolder?.parent)
      this.lightHolder.parent.remove(this.lightHolder);
    this.lightHolder = null;
    if (this.lightsOverlay) {
      this.lightsOverlay.dispose();
      this.lightsOverlay = null;
    }
  }

  private syncLightHolderToSelection(): void {
    if (!this.lightsOverlay || !this.lightHolder) return;
    const sel = this.lightsSvc.selected();
    const tc = this.sceneSvc.propTransform;
    if (!sel || !tc) {
      tc?.detach();
      if (tc) tc.getHelper().visible = false;
      return;
    }
    this.lightHolder.position.set(sel.position[0], sel.position[1], sel.position[2]);
    this.lightHolder.quaternion.identity();
    this.lightHolder.scale.setScalar(1);
    tc.attach(this.lightHolder);
    tc.getHelper().visible = true;
  }

  private commitLightHolder(): void {
    const sel = this.lightsSvc.selected();
    const holder = this.lightHolder;
    if (!sel || !holder) return;
    this.lightsSvc.setFromObject(sel.id, holder);
  }

  private updateLightMarkerFromHolder(): void {
    const sel = this.lightsSvc.selected();
    const holder = this.lightHolder;
    if (!sel || !holder || !this.lightsOverlay) return;
    const mesh = this.lightsOverlay["meshes"].get(sel.id);
    if (mesh) mesh.position.copy(holder.position);
  }

  private activateWaterZonesOverlay(): void {
    if (!this.propModelRef || !this.sceneSvc.propScene) return;
    this.tearDownSkeletonOverlay();
    this.tearDownBoundsOverlay();
    this.tearDownCamerasOverlay();
    this.tearDownMountsOverlay();
    this.tearDownLightsOverlay();
    this.tearDownWaterZonesOverlay();
    this.waterZonesOverlay = new WaterZoneOverlay();
    this.propModelRef.add(this.waterZonesOverlay.group);
    this.waterZoneHolder = new THREE.Object3D();
    this.waterZoneHolder.name = "water-zone-holder";
    this.waterZoneHolder.visible = false;
    this.propModelRef.add(this.waterZoneHolder);
    const defId = this._directPropEntry()?.defId ?? this.selectedPlacedObject()?.defId;
    if (defId && this.waterZonesSvc.defId() !== defId) {
      void this.waterZonesSvc.load(defId);
    } else {
      this.waterZonesOverlay.setMarkers(this.waterZonesSvc.zones());
    }
    this.sceneSvc.propTransform?.setMode("translate");
    this.syncWaterZoneHolderToSelection();
  }

  private tearDownWaterZonesOverlay(): void {
    const tc = this.sceneSvc.propTransform;
    if (tc) {
      tc.detach();
      tc.getHelper().visible = false;
    }
    if (this.waterZoneHolder?.parent)
      this.waterZoneHolder.parent.remove(this.waterZoneHolder);
    this.waterZoneHolder = null;
    if (this.waterZonesOverlay) {
      this.waterZonesOverlay.dispose();
      this.waterZonesOverlay = null;
    }
  }

  private syncWaterZoneHolderToSelection(): void {
    if (!this.waterZonesOverlay || !this.waterZoneHolder) return;
    const sel = this.waterZonesSvc.selected();
    const tc = this.sceneSvc.propTransform;
    if (!sel || !tc) {
      tc?.detach();
      if (tc) tc.getHelper().visible = false;
      return;
    }
    this.waterZoneHolder.position.set(sel.position[0], sel.position[1], sel.position[2]);
    this.waterZoneHolder.rotation.set(0, sel.rotation, 0);
    this.waterZoneHolder.scale.set(sel.size[0], 1, sel.size[1]);
    tc.attach(this.waterZoneHolder);
    tc.getHelper().visible = true;
  }

  private commitWaterZoneHolder(): void {
    const sel = this.waterZonesSvc.selected();
    const holder = this.waterZoneHolder;
    if (!sel || !holder) return;
    this.waterZonesSvc.setFromObject(sel.id, holder);
  }

  private updateWaterZoneMarkerFromHolder(): void {
    const sel = this.waterZonesSvc.selected();
    const holder = this.waterZoneHolder;
    if (!sel || !holder || !this.waterZonesOverlay) return;
    const entry = this.waterZonesOverlay["entries"].get(sel.id) as { group: THREE.Group } | undefined;
    if (entry) {
      entry.group.position.copy(holder.position);
      entry.group.rotation.y = holder.rotation.y;
      entry.group.scale.set(holder.scale.x, 1, holder.scale.z);
    }
  }

  private syncCameraHolderToSelection(): void {
    if (!this.camerasOverlay || !this.cameraHolder) return;
    const sel = this.camerasSvc.selected();
    const tc = this.sceneSvc.propTransform;
    if (!sel || !tc) {
      tc?.detach();
      if (tc) tc.getHelper().visible = false;
      return;
    }
    this.cameraHolder.position.set(
      sel.position[0],
      sel.position[1],
      sel.position[2],
    );
    if (sel.quaternion) {
      this.cameraHolder.quaternion.set(
        sel.quaternion[0],
        sel.quaternion[1],
        sel.quaternion[2],
        sel.quaternion[3],
      );
    } else {
      this.cameraHolder.quaternion.identity();
    }
    this.cameraHolder.scale.setScalar(1);
    tc.attach(this.cameraHolder);
    tc.getHelper().visible = true;
  }

  private commitCameraHolder(): void {
    const sel = this.camerasSvc.selected();
    const holder = this.cameraHolder;
    if (!sel || !holder) return;
    this.camerasSvc.setFromObject(sel.id, holder);
  }

  private updateCameraMarkerFromHolder(): void {
    const sel = this.camerasSvc.selected();
    const holder = this.cameraHolder;
    if (!sel || !holder || !this.camerasOverlay) return;
    const mesh = this.camerasOverlay["meshes"].get(sel.id);
    if (mesh) {
      mesh.position.copy(holder.position);
      mesh.quaternion.copy(holder.quaternion);
    }
  }

  private tearDownOverlays(): void {
    this.tearDownSkeletonOverlay();
    this.tearDownBoundsOverlay();
    this.tearDownCamerasOverlay();
    this.tearDownMountsOverlay();
    this.tearDownLightsOverlay();
    this.tearDownWaterZonesOverlay();
  }

  // ── Mount preview model ─────────────────────────────────────────────────────

  private async _updatePreviewModel(modelDefId: string, mountId: string): Promise<void> {
    if (!this.propModelRef) return;
    const mount = this.mountsSvc.mounts().find((m) => m.id === mountId);
    if (!mount) {
      this._clearPreviewModel();
      return;
    }

    // If the preview model is already loaded and it's the same def, just reposition.
    const currentPreviewDefId = this.previewModelGroup?.userData["previewDefId"] as string | undefined;
    if (currentPreviewDefId !== modelDefId) {
      this._clearPreviewModel();
      const def = this.assetRegistry.objects().find((o) => o.id === modelDefId);
      if (!def?.modelUrl) return;
      const loader = new GLTFLoader();
      try {
        const gltf = await loader.loadAsync(def.modelUrl);
        const model = gltf.scene as THREE.Group;
        this.objectsSvc.fixModelMaterials(model);
        model.userData["previewDefId"] = modelDefId;
        model.userData["isPreview"] = true;
        this.previewModelGroup = model;
      } catch (err) {
        console.warn(`[mount preview] Failed to load model '${modelDefId}':`, err);
        return;
      }
    }

    if (!this.previewModelGroup) return;

    // Determine parent and local transform.
    let parentObj: THREE.Object3D = this.propModelRef;
    const localPos = new THREE.Vector3(
      mount.position[0],
      mount.position[1],
      mount.position[2],
    );
    const localQuat = new THREE.Quaternion(
      mount.quaternion?.[0] ?? 0,
      mount.quaternion?.[1] ?? 0,
      mount.quaternion?.[2] ?? 0,
      mount.quaternion?.[3] ?? 1,
    );

    if (mount.boneName) {
      const bone =
        this.propModelRef.getObjectByName(mount.boneName) ??
        this.propSvc.collectBones(this.propModelRef).find((b) => b.name === mount.boneName);
      if (bone) {
        parentObj = bone;
        if (this.propSvc.previewBindMode()) {
          // Bind mode: use boneInverses (same formula as the game's propMountTo).
          // Find the skeleton that owns this bone.
          let boneBindInv: THREE.Matrix4 | undefined;
          this.propModelRef.traverse((node) => {
            const sm = node as THREE.SkinnedMesh;
            if (!sm.isSkinnedMesh || !sm.skeleton || boneBindInv !== undefined) return;
            const idx = sm.skeleton.bones.indexOf(bone as THREE.Bone);
            if (idx >= 0) boneBindInv = sm.skeleton.boneInverses[idx];
          });
          if (boneBindInv !== undefined) {
            localPos.applyMatrix4(boneBindInv);
            const boneBindInvQuat = new THREE.Quaternion().setFromRotationMatrix(boneBindInv);
            localQuat.premultiply(boneBindInvQuat);
          } else {
            // No skeleton found — fall back to animated formula.
            const mountWorld = localPos.clone().applyMatrix4(this.propModelRef.matrixWorld);
            const boneInvWorld = new THREE.Matrix4().copy(bone.matrixWorld).invert();
            localPos.copy(mountWorld.applyMatrix4(boneInvWorld));
            const modelWorldQuat = this.propModelRef.getWorldQuaternion(new THREE.Quaternion());
            localQuat.premultiply(modelWorldQuat);
            const boneWorldQuat = bone.getWorldQuaternion(new THREE.Quaternion());
            localQuat.premultiply(new THREE.Quaternion().copy(boneWorldQuat).invert());
          }
        } else {
          // Animated mode (default): use current bone world matrix.
          const mountWorld = localPos.clone().applyMatrix4(this.propModelRef.matrixWorld);
          const boneInvWorld = new THREE.Matrix4().copy(bone.matrixWorld).invert();
          localPos.copy(mountWorld.applyMatrix4(boneInvWorld));
          const modelWorldQuat = this.propModelRef.getWorldQuaternion(new THREE.Quaternion());
          localQuat.premultiply(modelWorldQuat);
          const boneWorldQuat = bone.getWorldQuaternion(new THREE.Quaternion());
          localQuat.premultiply(new THREE.Quaternion().copy(boneWorldQuat).invert());
        }
      } else {
        console.warn(`[mount preview] Bone '${mount.boneName}' not found.`);
      }
    }

    if (this.previewModelGroup.parent !== parentObj) {
      if (this.previewModelGroup.parent) {
        this.previewModelGroup.parent.remove(this.previewModelGroup);
      }
      parentObj.add(this.previewModelGroup);
    }
    const pos = this.propSvc.previewPosition();
    const euler = this.propSvc.previewEuler();
    const scale = this.propSvc.previewScale();
    localPos.add(new THREE.Vector3(pos[0], pos[1], pos[2]));
    localQuat.multiply(
      new THREE.Quaternion().setFromEuler(
        new THREE.Euler(
          THREE.MathUtils.degToRad(euler[0]),
          THREE.MathUtils.degToRad(euler[1]),
          THREE.MathUtils.degToRad(euler[2]),
        ),
      ),
    );
    this.previewModelGroup.position.copy(localPos);
    this.previewModelGroup.quaternion.copy(localQuat);
    this.previewModelGroup.scale.set(scale[0], scale[1], scale[2]);
    this.previewModelGroup.updateMatrix();
    this.previewModelGroup.updateWorldMatrix(true, false);
  }

  private _clearPreviewModel(): void {
    if (!this.previewModelGroup) return;
    if (this.previewModelGroup.parent) {
      this.previewModelGroup.parent.remove(this.previewModelGroup);
    }
    // Dispose geometries/materials to avoid leaks.
    this.previewModelGroup.traverse((child: THREE.Object3D) => {
      const mesh = child as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      if (mesh.material) {
        if (Array.isArray(mesh.material)) {
          for (const m of mesh.material) m.dispose();
        } else {
          (mesh.material as THREE.Material).dispose();
        }
      }
    });
    this.previewModelGroup = null;
  }

  /** Position/orient the holder at the selected shape; attach the gizmo to it. */
  private syncBoundsHolderToSelection(): void {
    if (!this.boundsOverlay || !this.boundsHolder) return;
    const sel = this.boundsSvc.selected();
    const tc = this.sceneSvc.propTransform;
    if (!sel || !tc) {
      tc?.detach();
      if (tc) tc.getHelper().visible = false;
      return;
    }
    this.boundsHolder.position.set(sel.center[0], sel.center[1], sel.center[2]);
    this.boundsHolder.quaternion.set(
      sel.quaternion[0],
      sel.quaternion[1],
      sel.quaternion[2],
      sel.quaternion[3],
    );
    if (sel.type === "capsule") {
      // Capsule scale semantics: x = radius, y = half-height, z = radius (mirrors x).
      this.boundsHolder.scale.set(
        Math.max(0.001, sel.radius),
        Math.max(0.001, sel.height * 0.5),
        Math.max(0.001, sel.radius),
      );
    } else {
      // Box scale carries the half-extents so the Scale gizmo edits size directly.
      this.boundsHolder.scale.set(
        Math.max(0.001, sel.halfExtents[0]),
        Math.max(0.001, sel.halfExtents[1]),
        Math.max(0.001, sel.halfExtents[2]),
      );
    }
    tc.attach(this.boundsHolder);
    tc.getHelper().visible = true;
  }

  /** Write the gizmo holder's pose back into the selected shape's data. */
  private commitBoundsHolderToBox(): void {
    const sel = this.boundsSvc.selected();
    const holder = this.boundsHolder;
    if (!sel || !holder) return;
    this.boundsSvc.setShapeFromObject(sel.id, holder);
  }

  /** Live-update the overlay mesh from the gizmo holder (used during drag). */
  private updateBoundsOverlayFromHolder(): void {
    const sel = this.boundsSvc.selected();
    const holder = this.boundsHolder;
    if (!sel || !holder || !this.boundsOverlay) return;

    const center: [number, number, number] = [
      holder.position.x,
      holder.position.y,
      holder.position.z,
    ];
    const quaternion: [number, number, number, number] = [
      holder.quaternion.x,
      holder.quaternion.y,
      holder.quaternion.z,
      holder.quaternion.w,
    ];

    if (sel.type === "capsule") {
      const shape: import("../../../../common/models/bounding-box.model").BoundingCapsuleData =
        {
          ...sel,
          center,
          quaternion,
          radius: Math.max(0.01, Math.abs(holder.scale.x)),
          height: Math.max(0.01, Math.abs(holder.scale.y)) * 2,
        };
      this.boundsOverlay.updateShapeMesh(sel.id, shape);
    } else {
      const shape: import("../../../../common/models/bounding-box.model").BoundingBoxData =
        {
          ...sel,
          center,
          quaternion,
          halfExtents: [
            Math.max(0.01, Math.abs(holder.scale.x)),
            Math.max(0.01, Math.abs(holder.scale.y)),
            Math.max(0.01, Math.abs(holder.scale.z)),
          ],
        };
      this.boundsOverlay.updateShapeMesh(sel.id, shape);
    }
  }

  // ── FBX animation import ─────────────────────────────────────────────────────
  readonly boneMatchOpen = signal(false);
  readonly boneMatchRigBones = signal<string[]>([]);
  readonly boneMatchClipBones = signal<string[]>([]);
  readonly boneMatchInitial = signal<Record<string, string>>({});
  readonly boneMatchClipName = signal("");
  private pendingFbx: {
    data: FbxAnimData;
    defId: string;
    model: THREE.Group;
  } | null = null;

  /** Drop an FBX (Maximo etc.) on a rigged model in the Prop tab → import its clip. */
  private async importFbxAnimation(file: File): Promise<void> {
    const sel = this.selectedPlacedObject();
    if (!sel?.modelGroup) return;
    // Ensure the Animate tool is active so the new clip is visible in the timeline.
    this.requestPropTool.emit("animate");

    const data = await loadFbxClip(file);
    if (!data) {
      this.showSaveStatus("No animation in FBX");
      return;
    }

    const rigBones = this.propSvc
      .collectBones(sel.modelGroup)
      .map((b) => b.name);
    this.pendingFbx = { data, defId: sel.defId, model: sel.modelGroup };

    // 1) A remembered mapping for this model wins outright.
    const remembered = this.loadBoneMap(sel.defId);
    if (remembered) {
      this.finishFbxImport(remembered);
      return;
    }

    // 2) Auto-match (exact names + canonical humanoid mapping across conventions).
    const auto = autoMatchBones(rigBones, data.boneNames);
    // Skip the dialog only when the clip's bones line up by NAME (same-rig clip).
    const rigNorm = new Set(rigBones.map(normalizeBone));
    const sameRig =
      auto.size > 0 &&
      data.boneNames.every(
        (b) => rigNorm.has(normalizeBone(b)) || canonicalBone(b) === null,
      );
    if (sameRig) {
      void this.finishFbxImport(Object.fromEntries(auto));
      return;
    }

    // 3) Cross-rig: open the dialog PRE-FILLED with the canonical auto-match.
    this.boneMatchRigBones.set(rigBones);
    this.boneMatchClipBones.set(data.boneNames);
    this.boneMatchInitial.set(Object.fromEntries(auto));
    this.boneMatchClipName.set(data.name);
    this.boneMatchOpen.set(true);
  }

  onBoneMatchConfirm(map: Record<string, string>): void {
    this.boneMatchOpen.set(false);
    if (this.pendingFbx) this.saveBoneMap(this.pendingFbx.defId, map);
    void this.finishFbxImport(map);
  }

  onBoneMatchCancel(): void {
    this.boneMatchOpen.set(false);
    this.pendingFbx = null;
  }

  private async finishFbxImport(
    rigToFbx: Record<string, string>,
  ): Promise<void> {
    const ctx = this.pendingFbx;
    this.pendingFbx = null;
    if (!ctx) return;
    const anim = buildPropAnimationFromFbx(
      ctx.data,
      new Map(Object.entries(rigToFbx)),
      ctx.model,
      ctx.defId,
      ctx.data.name,
      30,
      this.propSvc.loadRootYaw(ctx.defId), // default facing remembered for this model
    );
    try {
      await this.propSvc.saveAnimation(anim);
    } catch (err) {
      this.showSaveStatus(`Import failed: ${(err as Error).message}`);
      return;
    }
    // Tell the timeline to reload and select the imported clip.
    this.propSvc.focusClipId.set(anim.id);
    this.propSvc.clipsVersion.update((v) => v + 1);
    this.showSaveStatus(`Imported "${anim.name}"`);
  }

  private boneMapKey(defId: string): string {
    return `propBoneMap:${defId}`;
  }
  private loadBoneMap(defId: string): Record<string, string> | null {
    try {
      const raw = localStorage.getItem(this.boneMapKey(defId));
      return raw ? (JSON.parse(raw) as Record<string, string>) : null;
    } catch {
      return null;
    }
  }
  private saveBoneMap(defId: string, map: Record<string, string>): void {
    try {
      localStorage.setItem(this.boneMapKey(defId), JSON.stringify(map));
    } catch {
      /* ignore */
    }
  }

  /** Prop scene: hover-highlight the joint or bounding box under the cursor. */
  private onPropMouseMove(e: MouseEvent): void {
    if (!this.sceneSvc.propCamera) return;
    this.sceneSvc.setMouse(e);
    this.sceneSvc.raycaster.setFromCamera(
      this.sceneSvc.mouse,
      this.sceneSvc.propCamera,
    );

    if (this.propActiveTool() === "bounding") {
      const id = this.boundsOverlay?.pick(this.sceneSvc.raycaster) ?? null;
      this.boundsOverlay?.setHover(id);
      this.canvasRef.nativeElement.style.cursor = id ? "pointer" : "";
      return;
    }
    if (this.propActiveTool() === "mounting") {
      const id = this.mountsOverlay?.pick(this.sceneSvc.raycaster) ?? null;
      this.mountsOverlay?.setHover(id);
      this.canvasRef.nativeElement.style.cursor = id ? "pointer" : "";
      return;
    }
    if (this.propActiveTool() === "lighting") {
      const id = this.lightsOverlay?.pick(this.sceneSvc.raycaster) ?? null;
      this.lightsOverlay?.setHover(id);
      this.canvasRef.nativeElement.style.cursor = id ? "pointer" : "";
      return;
    }
    if (this.propActiveTool() === "water") {
      const id = this.waterZonesOverlay?.pick(this.sceneSvc.raycaster) ?? null;
      this.waterZonesOverlay?.setHover(id);
      this.canvasRef.nativeElement.style.cursor = id ? "pointer" : "";
      return;
    }
    if (!this.propOverlay) return;
    const bone = this.propOverlay.pick(this.sceneSvc.raycaster);
    this.propSvc.hoveredBoneName.set(bone?.name ?? null);
    this.canvasRef.nativeElement.style.cursor = bone ? "pointer" : "";
  }

  /** Prop scene: select the joint / bounding box under the cursor. */
  private onPropMouseDown(e: MouseEvent): void {
    if (e.button !== 0) return;
    if (!this.sceneSvc.propCamera) return;
    this.sceneSvc.setMouse(e);
    this.sceneSvc.raycaster.setFromCamera(
      this.sceneSvc.mouse,
      this.sceneSvc.propCamera,
    );

    if (this.propActiveTool() === "bounding") {
      // If the user clicked on the gizmo handle, don't treat it as a deselect.
      // Only check when the helper is visible — Three.js intersectObject recurses
      // into children regardless of the parent's visible flag, so invisible gizmo
      // children would falsely eat the click otherwise.
      const gizmoHelper = this.sceneSvc.propTransform?.getHelper();
      if (gizmoHelper?.visible) {
        const gizmoHits = this.sceneSvc.raycaster.intersectObject(
          gizmoHelper,
          true,
        );
        if (gizmoHits.length > 0) return;
      }
      const id = this.boundsOverlay?.pick(this.sceneSvc.raycaster) ?? null;
      // Click on empty space deselects (matches the timeline's behaviour).
      this.boundsSvc.selectedId.set(id);
      return;
    }
    if (this.propActiveTool() === "mounting") {
      const gizmoHelper = this.sceneSvc.propTransform?.getHelper();
      if (gizmoHelper?.visible) {
        const gizmoHits = this.sceneSvc.raycaster.intersectObject(
          gizmoHelper,
          true,
        );
        if (gizmoHits.length > 0) return;
      }
      const id = this.mountsOverlay?.pick(this.sceneSvc.raycaster) ?? null;
      this.mountsSvc.selectedId.set(id);
      return;
    }
    if (this.propActiveTool() === "lighting") {
      const gizmoHelper = this.sceneSvc.propTransform?.getHelper();
      if (gizmoHelper?.visible) {
        const gizmoHits = this.sceneSvc.raycaster.intersectObject(gizmoHelper, true);
        if (gizmoHits.length > 0) return;
      }
      const id = this.lightsOverlay?.pick(this.sceneSvc.raycaster) ?? null;
      this.lightsSvc.selectedId.set(id);
      return;
    }
    if (this.propActiveTool() === "water") {
      const gizmoHelper = this.sceneSvc.propTransform?.getHelper();
      if (gizmoHelper?.visible) {
        const gizmoHits = this.sceneSvc.raycaster.intersectObject(gizmoHelper, true);
        if (gizmoHits.length > 0) return;
      }
      const id = this.waterZonesOverlay?.pick(this.sceneSvc.raycaster) ?? null;
      this.waterZonesSvc.selectedId.set(id);
      return;
    }
    if (!this.propOverlay) return;
    // Per design: a clip must exist before posing.
    if (!this.propSvc.editing?.hasClip()) return;
    const bone = this.propOverlay.pick(this.sceneSvc.raycaster);
    if (!bone) return;
    this.propSvc.selectedBone.set(bone);
  }

  private animId = 0;
  private _lastAnimTime: number | undefined;
  /** Per-frame hook used by the prop scene (e.g. skeleton overlay refresh). */
  private propTick: (() => void) | null = null;
  private isPainting = false;
  private isRightDragging = false;
  private _ghostShownForId: string | null = null;
  private lastMouseX = 0;
  private lastMouseY = 0;
  /** Object id queued for context-menu on right-mouse-up (so drag doesn't trigger it). */
  private pendingContextMenuId: string | null = null;
  private rightClickStartX = 0;
  private rightClickStartY = 0;
  private readonly keys = new Set<string>();

  ngAfterViewInit(): void {
    setTimeout(() => {
      void this.sceneSvc.init(this.canvasRef.nativeElement).then(() => {
        this.gridSvc.buildTileGrid(0, 0, 0, 0);

        // Wire history extras so snapshots include object/spawner state.
        this.historySvc.snapshotExtras = () => ({
          objects: this.objectsSvc.captureSnapshot(),
          spawners: this.spawnersSvc.captureSnapshot(),
        });
        this.historySvc.applyExtras = (objects, spawners) => {
          this.objectsSvc.applyHistorySnapshot(objects);
          this.spawnersSvc.applyHistorySnapshot(spawners);
          // Re-attach gizmo to selection if it still exists after restore.
          const selObj = this.objectsSvc.selectedId();
          const selSpawner = this.spawnersSvc.selectedSpawnerId();
          if (selObj) this.objectsSvc.updateGizmoAttachment(selObj, null);
          else if (selSpawner) {
            const sp = this.spawnersSvc.placedSpawners.find(
              (s) => s.id === selSpawner,
            );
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

        this.historySvc.pushSnapshot();

        // Wire the objects service: re-enable nav-mode after gizmo drag ends
        this.sceneSvc.transformControls.addEventListener(
          "dragging-changed",
          (e: { value: boolean }) => {
            this.objectsSvc.gizmoDragging.set(e.value);
            if (e.value) {
              this.sceneSvc.controls.enabled = false;
              this.isPainting = false;
              // Snapshot the prefab group's pose so objectChange can compute incremental deltas.
              this.objectsSvc.snapshotPrefabGroupPose();
            } else {
              this.sceneSvc.controls.enabled = this.navMode();
              this._snapSelectedPrefabToNearestCp();
              this.objectsSvc.refreshPlacedList();
              this.spawnersSvc.refreshSpawnerList();
              this.sceneSvc.hasChanges.set(true);
              this.historySvc.pushSnapshot(); // gizmo move/rotate/scale
            }
          },
        );
        this.sceneSvc.transformControls.addEventListener("objectChange", () => {
          for (const h of this.objectsSvc.selectionHelpers) h.update();
          const sel = this.objectsSvc.findSelected();
          if (sel?.light)
            sel.picker.position.copy((sel.light as THREE.Object3D).position);
          // Propagate parentGroup movement to all props in the selected prefab instance.
          this.objectsSvc.syncPrefabGroupDelta();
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

        this.sceneSvc.watchResize(this.canvasRef.nativeElement.parentElement!);
        this.objectsSvc.spawnDefaultLight();
        this.sceneReady.set(true);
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

  /** Clicking the Scene tab always emits so the parent can exit prefab mode even
   *  when activeViewTab was already 'scene' (signal wouldn't change → effect silent). */
  onSceneTabClick(): void {
    this.activeViewTab.set('scene');
    this.viewTabChange.emit('scene');
  }

  toggleGrid(): void {
    this.gridSvc.toggleGrid();
  }

  toggleWireframe(): void {
    this.gridSvc.toggleWireframe();
  }

  setBrushMode(mode: BrushMode): void {
    this.sculpt.brushMode.set(mode);
    if (this.navMode()) {
      this.navMode.set(false);
      this.sceneSvc.controls.enabled = false;
    }
  }

  setBrushSize(size: number): void {
    this.sculpt.brushSize.set(size);
  }

  setBrushStrength(strength: number): void {
    this.sculpt.brushStrength.set(strength);
  }

  setBrushShape(shape: BrushShape): void {
    this.sculpt.brushShape.set(shape);
  }

  setPaintBrushType(type: PaintBrushType): void {
    this.paintSvc.paintBrushType.set(type);
  }

  /** Called when a decal-group texture is selected in the toolbar. */
  onDecalTextureSelected(texId: string): void {
    const tex = this.assetRegistry.decalTextures().find((t) => t.id === texId);
    if (tex?.url) {
      void this.sculpt.loadDecalOutline(tex.url);
    }
  }

  /** Called when a non-decal texture is selected — resets the decal brush shape. */
  onRegularTextureSelected(): void {
    this.sculpt.clearDecalOutline();
  }

  clearTerrain(): void {
    this.objectsSvc.disposeAllPlaced();
    this.paintSvc.clearTerrain();
  }

  fillAll(): void {
    const texId = this.selectedTextureId();
    if (texId) {
      this.paintSvc.fillAll(texId);
      this.historySvc.pushSnapshot();
      this.sceneSvc.hasChanges.set(true);
    }
  }

  undo(): void {
    this.historySvc.undo();
  }

  redo(): void {
    this.historySvc.redo();
  }

  expandGrid(dir: "left" | "right" | "top" | "bottom"): void {
    this.gridSvc.expandGrid(dir);
    this.historySvc.pushSnapshot();
  }

  newTerrain(): boolean {
    if (
      this.hasChanges() &&
      !window.confirm("Discard unsaved changes and start a new map?")
    ) {
      return false;
    }
    this.objectsSvc.disposeAllPlaced();
    this.spawnersSvc.disposeAllSpawners();
    this.gridSvc.buildTileGrid(0, 0, 0, 0);
    this.historySvc.resetHistory();
    this.historySvc.pushSnapshot();
    this.objectsSvc.spawnDefaultLight();
    this.sceneSvc.hasChanges.set(false);
    return true;
  }

  resizeTerrain(segments: number): void {
    this.objectsSvc.disposeAllPlaced();
    this.historySvc.resetHistory();
    this.gridSvc.currentSegments = segments;
    this.gridSvc.buildTileGrid(
      this.gridSvc.gridMinCol(),
      this.gridSvc.gridMaxCol(),
      this.gridSvc.gridMinRow(),
      this.gridSvc.gridMaxRow(),
    );
    this.historySvc.pushSnapshot();
    this.sceneSvc.hasChanges.set(false);
  }

  setPreviewLod(seg: number | null): void {
    this.activeLod.set(seg);
    this.gridSvc.setPreviewLod(seg);
  }

  private updateSelectHover(e: MouseEvent): void {
    if (this.activeTool() !== "select") {
      if (this.hoverLabel() !== null) this.hoverLabel.set(null);
      return;
    }
    const obj = this.objectsSvc.pickPlacedAt(e);
    if (obj) {
      this.hoverLabel.set(obj.name);
      return;
    }
    this.sceneSvc.setMouse(e);
    const spId = this.spawnersSvc.tryPickSpawner(
      this.sceneSvc.mouse,
      this.sceneSvc.camera,
      this.sceneSvc.raycaster,
    );
    if (spId) {
      const sp = this.spawnersSvc.placedSpawners.find((s) => s.id === spId);
      this.hoverLabel.set(sp ? `${sp.name} (spawner)` : null);
      return;
    }
    this.hoverLabel.set(null);
  }

  private updateArrowTooltip(e: MouseEvent): void {
    const worldPos = this.gridSvc.updateArrowHover(e);
    if (!worldPos) {
      this.arrowTipVisible.set(false);
      return;
    }
    const canvas = this.canvasRef.nativeElement;
    const ndc = worldPos.clone().project(this.sceneSvc.camera);
    const x = ((ndc.x + 1) / 2) * canvas.offsetWidth;
    const y = ((1 - ndc.y) / 2) * canvas.offsetHeight;
    this.arrowTipX.set(x);
    this.arrowTipY.set(y);
    this.arrowTipVisible.set(true);
  }

  private updateBrushCursor(e: MouseEvent): void {
    const tool = this.activeTool();
    if (tool !== "sculpt" && tool !== "paint") {
      this.sculpt.hideBrushRing();
      return;
    }
    const hit = this.objectsSvc.raycastTerrain(e);
    if (!hit) {
      this.sculpt.hideBrushRing();
      return;
    }
    this.sculpt.showBrushRing(hit);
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
    this.historySvc.pushSnapshot();
  }

  toggleSelectObject(id: string): void {
    this.objectsSvc.toggleSelectObject(id);
  }

  readonly objectMenuItems: ContextMenuItem[] = [
    { label: "Edit", value: "edit" },
    { label: "Duplicate", value: "duplicate" },
    { label: "Delete", value: "delete", danger: true },
  ];

  readonly contextMenuItems = computed<ContextMenuItem[]>(() => {
    const id = this.contextMenuTargetId();
    if (id?.startsWith("pfb-inst-")) {
      return [{ label: "Remove", value: "remove-prefab", danger: true }];
    }
    return this.objectMenuItems;
  });

  onContextMenuSelect(value: string): void {
    if (value === "remove-prefab") {
      const id = this.contextMenuTargetId();
      if (id) {
        this.objectsSvc.removePrefabInstance(id);
        this.historySvc.pushSnapshot();
      }
      return;
    }
    if (value === "edit") this.onContextMenuEdit();
    else if (value === "duplicate") this.onContextMenuDuplicate();
    else if (value === "delete") this.onContextMenuDelete();
  }

  onContextMenuEdit(): void {
    const id = this.contextMenuTargetId();
    if (!id) return;
    // "Edit" opens the object in the Prop tab as the active target.
    this.selectObject(id);
    this.activeViewTab.set("prop");
  }

  onContextMenuDuplicate(): void {
    const id = this.contextMenuTargetId();
    if (id) this.duplicateObject(id);
  }

  onContextMenuDelete(): void {
    const id = this.contextMenuTargetId();
    if (id) {
      this.objectsSvc.deleteObject(id);
      this.historySvc.pushSnapshot();
    }
  }

  /** Duplicate an object (offset + "(n)" name) and snapshot for undo. */
  duplicateObject(id: string): void {
    const newId = this.objectsSvc.duplicateObject(id);
    if (newId) this.historySvc.pushSnapshot();
  }

  /** Open the object context menu at a screen position (used by the sidebar). */
  showContextMenuForObject(id: string, x: number, y: number): void {
    this.contextMenuTargetId.set(id);
    this.contextMenuX.set(x);
    this.contextMenuY.set(y);
    this.contextMenuVisible.set(true);
  }

  updateSelectedPosition(axis: "x" | "y" | "z", value: number): void {
    this.objectsSvc.updateSelectedPosition(axis, value);
    this.historySvc.pushSnapshot();
  }

  updateSelectedRotationDeg(axis: "x" | "y" | "z", degrees: number): void {
    this.objectsSvc.updateSelectedRotationDeg(axis, degrees);
    this.historySvc.pushSnapshot();
  }

  updateSelectedScale(axis: "x" | "y" | "z", value: number): void {
    this.objectsSvc.updateSelectedScale(axis, value);
    this.historySvc.pushSnapshot();
  }

  updateSelectedColor(hex: string): void {
    this.objectsSvc.updateSelectedColor(hex);
    this.historySvc.pushSnapshot();
  }

  updateSelectedName(name: string): void {
    this.objectsSvc.updateSelectedName(name);
    this.historySvc.pushSnapshot();
  }

  updateSelectedTexture(textureId: string | null): void {
    this.objectsSvc.updateSelectedTexture(textureId);
    this.historySvc.pushSnapshot();
  }

  updateSelectedIntensity(value: number): void {
    this.objectsSvc.updateSelectedIntensity(value);
    this.historySvc.pushSnapshot();
  }

  updateSelectedLightRange(value: number): void {
    this.objectsSvc.updateSelectedLightRange(value);
    this.historySvc.pushSnapshot();
  }

  updateSelectedLightType(type: "light-point" | "light-directional"): void {
    this.objectsSvc.updateSelectedLightType(type);
    this.historySvc.pushSnapshot();
  }

  updateSelectedRimLight(enabled: boolean): void {
    this.objectsSvc.updateSelectedRimLight(enabled);
    this.historySvc.pushSnapshot();
  }

  updateSelectedRimColor(hex: string): void {
    this.objectsSvc.updateSelectedRimColor(hex);
    this.historySvc.pushSnapshot();
  }

  updateSelectedRimIntensity(value: number): void {
    this.objectsSvc.updateSelectedRimIntensity(value);
    this.historySvc.pushSnapshot();
  }

  updateSelectedPhysic(enabled: boolean): void {
    this.objectsSvc.updateSelectedPhysic(enabled);
    this.historySvc.pushSnapshot();
  }

  updateSelectedPhysicWeight(weight: number): void {
    this.objectsSvc.updateSelectedPhysicWeight(weight);
    this.historySvc.pushSnapshot();
  }

  updateSelectedShadow(enabled: boolean): void {
    this.objectsSvc.updateSelectedShadow(enabled);
    this.historySvc.pushSnapshot();
  }

  updateSelectedShadowType(type: "simple" | "teardrop"): void {
    this.objectsSvc.updateSelectedShadowType(type);
    this.historySvc.pushSnapshot();
  }

  updateSelectedShadowColor(hex: string): void {
    this.objectsSvc.updateSelectedShadowColor(hex);
    this.historySvc.pushSnapshot();
  }

  updateSelectedShadowDirection(deg: number): void {
    this.objectsSvc.updateSelectedShadowDirection(deg);
    this.historySvc.pushSnapshot();
  }

  updateSelectedShadowOpacity(value: number): void {
    this.objectsSvc.updateSelectedShadowOpacity(value);
    this.historySvc.pushSnapshot();
  }

  updateSelectedShadowDistance(value: number): void {
    this.objectsSvc.updateSelectedShadowDistance(value);
    this.historySvc.pushSnapshot();
  }

  updateSelectedShadowBaked(baked: boolean): void {
    this.objectsSvc.updateSelectedShadowBaked(baked);
    this.historySvc.pushSnapshot();
  }

  updateSelectedShadowBlur(value: number): void {
    this.objectsSvc.updateSelectedShadowBlur(value);
    this.historySvc.pushSnapshot();
  }

  updateSelectedPhysicsPosition(enabled: boolean): void {
    this.objectsSvc.updateSelectedPhysicsPosition(enabled);
    this.historySvc.pushSnapshot();
  }

  updateSelectedPhysicsRotation(enabled: boolean): void {
    this.objectsSvc.updateSelectedPhysicsRotation(enabled);
    this.historySvc.pushSnapshot();
  }

  updateSelectedPhysicsWeight(weight: number): void {
    this.objectsSvc.updateSelectedPhysicsWeight(weight);
    this.historySvc.pushSnapshot();
  }

  updateSelectedShadowAutoDirection(enabled: boolean): void {
    this.objectsSvc.updateSelectedShadowAutoDirection(enabled);
    this.historySvc.pushSnapshot();
  }

  updateSelectedShadowLightId(id: string | null): void {
    this.objectsSvc.updateSelectedShadowLightId(id);
    this.historySvc.pushSnapshot();
  }

  updateSelectedAnimationId(animationId: string | null): void {
    this.objectsSvc.updateSelectedAnimationId(animationId);
    this.historySvc.pushSnapshot();
  }

  updateSelectedAnimationClip(clipName: string | null): void {
    this.objectsSvc.updateSelectedAnimationClip(clipName);
    this.historySvc.pushSnapshot();
  }

  updateSelectedPropAnimation(id: string | null): void {
    void this.objectsSvc.updateSelectedPropAnimation(id);
    this.historySvc.pushSnapshot();
  }

  // ─── Decal layers ────────────────────────────────────────────────────────────

  addDecalLayer(): void {
    this.decalSvc.addDecalLayer();
  }

  selectDecalLayer(id: string): void {
    this.decalSvc.activeLayerId.set(id);
  }

  setDecalLayerIndex(change: { id: string; index: number }): void {
    this.decalSvc.setDecalLayerIndex(change.id, change.index);
  }

  deleteDecalLayer(id: string): void {
    this.decalSvc.deleteDecalLayerById(id);
  }

  // ─── Spawners ────────────────────────────────────────────────────────────────

  selectSpawner(id: string | null): void {
    this.spawnersSvc.selectSpawner(id);
    const spawner = id
      ? this.spawnersSvc.placedSpawners.find((s) => s.id === id)
      : null;
    if (spawner) this.sceneSvc.transformControls.attach(spawner.marker);
    else this.sceneSvc.transformControls.detach();
    this.sceneSvc.transformControls.getHelper().visible = !!spawner;
  }

  addSpawner(): void {
    this.spawnersSvc.addSpawner();
    const id = this.spawnersSvc.selectedSpawnerId();
    const spawner = id
      ? this.spawnersSvc.placedSpawners.find((s) => s.id === id)
      : null;
    if (spawner) {
      this.sceneSvc.transformControls.attach(spawner.marker);
      this.sceneSvc.transformControls.getHelper().visible = true;
    }
    this.historySvc.pushSnapshot();
  }

  deleteSelectedSpawner(): void {
    this.spawnersSvc.deleteSelectedSpawner(() => {
      this.sceneSvc.transformControls.detach();
      this.sceneSvc.transformControls.getHelper().visible = false;
    });
    this.historySvc.pushSnapshot();
  }

  updateSpawnerName(name: string): void {
    this.spawnersSvc.updateSpawnerName(name);
    this.historySvc.pushSnapshot();
  }

  updateSpawnerEntityType(type: string): void {
    this.spawnersSvc.updateSpawnerEntityType(type);
    this.historySvc.pushSnapshot();
  }

  updateSpawnerPosition(axis: "x" | "y" | "z", value: number): void {
    this.spawnersSvc.updateSpawnerPosition(axis, value);
    this.historySvc.pushSnapshot();
  }

  updateSpawnerRotationY(rad: number): void {
    this.spawnersSvc.updateSpawnerRotationY(rad);
    this.historySvc.pushSnapshot();
  }

  updateSpawnerRimLight(enabled: boolean): void {
    this.spawnersSvc.updateSpawnerRimLight(enabled);
    this.historySvc.pushSnapshot();
  }

  updateSpawnerRimColor(hex: string): void {
    this.spawnersSvc.updateSpawnerRimColor(hex);
    this.historySvc.pushSnapshot();
  }

  updateSpawnerRimIntensity(value: number): void {
    this.spawnersSvc.updateSpawnerRimIntensity(value);
    this.historySvc.pushSnapshot();
  }

  // ─── Save / Load ─────────────────────────────────────────────────────────────

  async saveMesh(name: string): Promise<void> {
    await this.saveSvc.saveMesh(name);
    this.showSaveStatus(`✓ Saved "${name}"`);
  }

  showSaveStatus(message: string, durationMs = 2500): void {
    this.toastSvc.show(message, durationMs);
  }

  saveScene(): void {
    this.saveSvc.saveScene();
  }

  async loadMapFromUrl(url: string): Promise<void> {
    await this.saveSvc.loadMapFromUrl(url);
  }

  // ─── Mouse ───────────────────────────────────────────────────────────────────

  onMouseDown(e: MouseEvent): void {
    if (!this.sceneReady()) return;
    if (this.sceneSvc.propActive()) {
      this.onPropMouseDown(e);
      return;
    }
    if (e.button === 2 && this.activeTool() === "road") {
      this.roadSvc.onMouseDown(e);
      return;
    }
    if (e.button === 2) {
      // In select mode, right-click on an object queues a context menu for
      // mouse-up so that dragging the camera doesn't accidentally open it.
      if (this.activeTool() === "select") {
        const picked = this.objectsSvc.pickPlacedAt(e);
        if (picked) {
          e.preventDefault();
          // Ctrl+right-click is a shortcut to duplicate (skips the menu).
          if (e.ctrlKey) {
            this.duplicateObject(picked.id);
            return;
          }
          this.pendingContextMenuId = picked.id;
          this.rightClickStartX = e.clientX;
          this.rightClickStartY = e.clientY;
        }
      }
      this.isRightDragging = true;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
      return;
    }
    if (this.navMode() || e.button !== 0) return;
    if (this.objectsSvc.gizmoDragging()) return;
    if (this.activeTool() !== "preview") {
      const pickedDir = this.gridSvc.tryPickArrow(e);
      if (pickedDir) {
        this.gridSvc.expandGrid(pickedDir);
        this.historySvc.pushSnapshot();
        return;
      }
    }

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
        this.sceneSvc.mouse,
        this.sceneSvc.camera,
        this.sceneSvc.raycaster,
      );
      if (picked) {
        this.selectSpawner(picked);
        return;
      }
      // Nothing under cursor — clear selection unless adding to selection.
      if (!additive) {
        this.selectObject(null);
        this.selectSpawner(null);
      }
      return;
    }
    if (tool === "spawn") {
      const additive = e.ctrlKey || e.shiftKey;
      if (additive) {
        // Ctrl/Shift+click adds to / removes from selection; don't spawn.
        if (this.objectsSvc.tryTogglePickPlaced(e)) return;
      } else {
        if (this.objectsSvc.tryPickPlaced(e)) return;
        const point = this.objectsSvc.raycastTerrain(e);
        if (point) {
          const objId = this.selectedObjectId();
          if (objId) {
            const def = this.objectsSvc.registry
              .objects()
              .find((o: GameObject) => o.id === objId);
            if (def) {
              this.objectsSvc.doSpawn(def, point);
              this.historySvc.pushSnapshot();
            }
          }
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
        const spawner = id
          ? this.spawnersSvc.placedSpawners.find((s) => s.id === id)
          : null;
        if (spawner) {
          this.sceneSvc.transformControls.attach(spawner.marker);
          this.sceneSvc.transformControls.getHelper().visible = true;
        }
        this.historySvc.pushSnapshot();
      }
    } else if (tool === "road") {
      this.roadSvc.onMouseDown(e);
      return;
    } else {
      // In sculpt/paint, Ctrl+click adds to / removes from selection instead of painting.
      if (e.ctrlKey || e.shiftKey) {
        this.objectsSvc.tryTogglePickPlaced(e);
        return;
      }
      this.isPainting = true;
      if (tool === "sculpt") this.sculpt.sculpt(e);
      else if (tool === "paint") {
        const brushType = this.paintSvc.paintBrushType();
        if (brushType === "erase") {
          this.paintSvc.eraseAt(e);
        } else {
          const texId = this.selectedTextureId();
          if (!texId) return;
          const isImage = !!this.gridSvc.registry.textures().find(t => t.id === texId)?.url;
          this.paintSvc.resetDecalStroke();
          if (brushType === "decal") {
            this.paintSvc.paintDecal(e, texId);
            const isDecalGroupTex = this.gridSvc.registry.decalTextures().some(t => t.id === texId);
            if (!isDecalGroupTex) {
              // Non-decal-group canvas paint: throttle to 10 FPS while dragging.
              this._lastMousePos.x = e.clientX;
              this._lastMousePos.y = e.clientY;
              this._decalPaintInterval = setInterval(() => {
                this.paintSvc.paintDecalAt(this._lastMousePos.x, this._lastMousePos.y, texId);
              }, 100);
            }
          } else if (isImage) {
            this.paintSvc.paintTexture(e, texId);
          } else {
            this.paintSvc.paintColors(e, texId);
          }
        }
      }
    }
  }

  onMouseMove(e: MouseEvent): void {
    if (!this.sceneReady()) return;
    if (this.sceneSvc.propActive()) {
      this.onPropMouseMove(e);
      return;
    }
    if (this.activeTool() === "road") {
      this.roadSvc.onMouseMove(e);
      return;
    }
    if (this.isRightDragging) this.fpsRotate(e);
    this.updateBrushCursor(e);
    this.updateArrowTooltip(e);
    this.updateSelectHover(e);

    // Track latest mouse position for throttled decal painting.
    this._lastMousePos.x = e.clientX;
    this._lastMousePos.y = e.clientY;

    // Drag-spawn ghost preview.
    const dragged = this.dragSpawnSvc.dragging();
    if (dragged) {
      const point = this.objectsSvc.raycastTerrain(e);
      if (point) {
        if (!this._ghostShownForId) {
          this.ghostSvc.showGhost(dragged);
          this._ghostShownForId = dragged.id;
        }
        this.ghostSvc.moveGhost(point);
      }
      return;
    }

    const draggedPrefab = this.dragSpawnSvc.draggingPrefab();
    if (draggedPrefab) {
      const point = this.objectsSvc.raycastTerrain(e);
      if (point) {
        if (!this._ghostShownForId) {
          this.ghostSvc.showPrefabGhost(draggedPrefab);
          this._ghostShownForId = draggedPrefab.id;
        }
        const snapped = this._findNearestCpSnap(point, draggedPrefab);
        this.ghostSvc.moveGhost(snapped ?? point);
      }
      return;
    }

    if (!this.isPainting) return;
    const tool = this.activeTool();
    if (tool === "sculpt") this.sculpt.sculpt(e);
    else if (tool === "paint") {
      const brushType = this.paintSvc.paintBrushType();
      if (brushType === "erase") {
        this.paintSvc.eraseAt(e);
      } else if (brushType !== "decal") {
        // Decal stamps are applied only on click (mousedown); skip on drag.
        const texId = this.selectedTextureId();
        if (!texId) return;
        const isImage = !!this.gridSvc.registry.textures().find(t => t.id === texId)?.url;
        if (isImage) this.paintSvc.paintTexture(e, texId);
        else this.paintSvc.paintColors(e, texId);
      }
    }
  }

  onCanvasLeave(): void {
    this.roadSvc.onMouseLeave();
    this.sculpt.hideBrushRing();
    this.gridSvc.clearArrowHover();
    this.arrowTipVisible.set(false);
    this.hoverLabel.set(null);
    // Hide ghost when leaving canvas but keep drag alive — onDocumentMouseUp handles cancel.
    if (!this.dragSpawnSvc.dragging() && !this.dragSpawnSvc.draggingPrefab()) {
      this.onMouseUp();
    }
  }

  onMouseUp(e?: MouseEvent): void {
    if (this.sceneSvc.propActive()) return;
    if (e?.button === 2) {
      this.isRightDragging = false;
      // If we queued a context menu and the mouse barely moved, show it now.
      if (this.pendingContextMenuId) {
        const dx = e.clientX - this.rightClickStartX;
        const dy = e.clientY - this.rightClickStartY;
        if (Math.hypot(dx, dy) < 5) {
          this.contextMenuX.set(this.rightClickStartX);
          this.contextMenuY.set(this.rightClickStartY);
          this.contextMenuTargetId.set(this.pendingContextMenuId);
          this.contextMenuVisible.set(true);
        }
        this.pendingContextMenuId = null;
      }
      return;
    }

    // Drag-spawn drop.
    const dragged = this.dragSpawnSvc.dragging();
    if (dragged) {
      const point = e ? this.objectsSvc.raycastTerrain(e) : null;
      this.ghostSvc.clearGhost();
      this._ghostShownForId = null;
      document.body.style.cursor = "";
      this.dragSpawnSvc.endDrag();
      if (point) {
        this.objectsSvc.doSpawn(dragged, point);
        this.historySvc.pushSnapshot();
      }
      return;
    }

    // Prefab drag-spawn drop.
    const draggedPrefab = this.dragSpawnSvc.draggingPrefab();
    if (draggedPrefab) {
      const point = e ? this.objectsSvc.raycastTerrain(e) : null;
      this.ghostSvc.clearGhost();
      this._ghostShownForId = null;
      document.body.style.cursor = "";
      this.dragSpawnSvc.endDrag();
      if (point) {
        const snapped = this._findNearestCpSnap(point, draggedPrefab) ?? point;
        this._doSpawnPrefab(draggedPrefab, snapped);
        this.historySvc.pushSnapshot();
      }
      return;
    }

    if (this.isPainting) {
      const tool = this.activeTool();
      if (tool === "sculpt" || tool === "paint") {
        this.historySvc.pushSnapshot();
      }
      if (tool === "sculpt") this.roadSvc.rebuildSegments();
      this.sceneSvc.hasChanges.set(true);
    }
    if (this._decalPaintInterval) {
      clearInterval(this._decalPaintInterval);
      this._decalPaintInterval = null;
    }
    this.isPainting = false;
  }

  @HostListener("document:mousemove", ["$event"])
  onDocumentMouseMove(e: MouseEvent): void {
    if (this.editorViewMode() === "prefab") return;
    if (!this.dragSpawnSvc.dragging() && !this.dragSpawnSvc.draggingPrefab()) return;
    document.body.style.cursor = "grabbing";
  }

  @HostListener("document:mouseup", ["$event"])
  onDocumentMouseUp(e: MouseEvent): void {
    if (this.editorViewMode() === "prefab") return;
    document.body.style.cursor = "";
    // Cancel drag if released outside the canvas.
    if (e.button === 0 && (this.dragSpawnSvc.dragging() || this.dragSpawnSvc.draggingPrefab())) {
      this.ghostSvc.clearGhost();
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
      supportedExts.includes(
        f.name.slice(f.name.lastIndexOf(".")).toLowerCase(),
      ),
    );
    if (modelFiles.length === 0) return;

    const first = modelFiles[0];
    const isFbx = first.name.toLowerCase().endsWith(".fbx");
    // On the Prop tab, dropping an FBX onto a rigged model imports its animation.
    if (
      isFbx &&
      this.activeViewTab() === "prop" &&
      this.selectedPlacedObject()?.modelGroup
    ) {
      void this.importFbxAnimation(first);
      return;
    }
    this.fileDrop.emit(first);
  }

  private readonly gizmoModes: GizmoMode[] = ["translate", "rotate", "scale"];

  @HostListener("document:keydown", ["$event"])
  onKeyDown(e: KeyboardEvent): void {
    if (this.editorViewMode() === "prefab") return;
    if (e.ctrlKey && e.key === "z" && !e.shiftKey) {
      e.preventDefault();
      this.historySvc.undo();
    }
    if (e.ctrlKey && (e.key === "y" || (e.key === "z" && e.shiftKey))) {
      e.preventDefault();
      this.historySvc.redo();
    }
    // Ctrl+S in the Prop tab force-saves the active clip.
    if (e.ctrlKey && e.key === "s") {
      if (this.activeViewTab() === "prop") {
        e.preventDefault();
        this.propSvc.editing?.save();
      }
      return;
    }
    // Scene tool shortcuts (V/S/O/P/E) — disabled in the Prop tab, while typing
    // in inputs, or while flying the camera (right-drag / nav mode → WASD).
    if (
      this.activeViewTab() !== "prop" &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.metaKey &&
      !this.isRightDragging &&
      !this.navMode() &&
      !(e.target instanceof HTMLInputElement) &&
      !(e.target instanceof HTMLTextAreaElement) &&
      !(e.target instanceof HTMLSelectElement)
    ) {
      const toolMap: Record<string, EditorTool> = {
        v: "select",
        s: "sculpt",
        p: "paint",
        o: "spawn",
        e: "spawner",
        r: "road",
      };
      const tool = toolMap[e.key.toLowerCase()];
      if (tool) {
        e.preventDefault();
        this.toolChangeRequest.emit(tool);
      }
    }

    // Ctrl+P → LOD Preview dialog.
    if (e.ctrlKey && e.key === "p") {
      e.preventDefault();
      this.showPreviewDialog.set(true);
    }

    if (e.key === "Tab") {
      e.preventDefault();
      if (this.sceneSvc.propActive()) {
        if (this.propActiveTool() === "bounding") {
          // In the bounding tool, Tab cycles the shape gizmo mode.
          const cur = this.boundsSvc.gizmoMode();
          const next =
            this.gizmoModes[
              (this.gizmoModes.indexOf(cur) + 1) % this.gizmoModes.length
            ];
          this.boundsSvc.gizmoMode.set(next);
        } else if (this.propActiveTool() === "cameras") {
          // In the cameras tool, Tab cycles only translate / rotate (no scale).
          const camModes: GizmoMode[] = ["translate", "rotate"];
          const cur = this.camerasSvc.gizmoMode();
          const next = camModes[(camModes.indexOf(cur) + 1) % camModes.length];
          this.camerasSvc.gizmoMode.set(next);
        } else if (this.propActiveTool() === "mounting") {
          // In the mounting tool, Tab cycles only translate / rotate (no scale).
          const mountModes: GizmoMode[] = ["translate", "rotate"];
          const cur = this.mountsSvc.gizmoMode();
          const next = mountModes[(mountModes.indexOf(cur) + 1) % mountModes.length];
          this.mountsSvc.gizmoMode.set(next);
        } else {
          // In the prop scene, Tab cycles the bone gizmo mode.
          const cur = this.propSvc.boneGizmoMode();
          const next =
            this.gizmoModes[
              (this.gizmoModes.indexOf(cur) + 1) % this.gizmoModes.length
            ];
          this.propSvc.boneGizmoMode.set(next);
        }
      } else if (
        this.activeTool() === "sculpt" &&
        this.objectsSvc.selectedIds().size === 0 &&
        !this.spawnersSvc.selectedSpawnerId()
      ) {
        const modes: BrushMode[] = ["raise", "lower", "smooth"];
        const current = this.sculpt.brushMode();
        const next = modes[(modes.indexOf(current) + 1) % modes.length];
        this.setBrushMode(next);
      } else if (
        this.objectsSvc.selectedIds().size > 0 ||
        this.spawnersSvc.selectedSpawnerId()
      ) {
        const current = this.objectsSvc.gizmoMode();
        const modes: GizmoMode[] = this.spawnersSvc.selectedSpawnerId()
          ? ["translate", "rotate"]
          : this.gizmoModes;
        const next = modes[(modes.indexOf(current) + 1) % modes.length];
        this.setGizmoMode(next);
      }
    }
    if (e.key === "Delete") {
      // Prop tab: Del removes selected keyframes (Animate) or the selected
      // bounding box (Bounding). Object deletion stays Scene-only.
      if (this.activeViewTab() === "prop") {
        if (
          this.propActiveTool() === "animate" &&
          this.propSvc.editing?.hasSelection()
        ) {
          e.preventDefault();
          this.propSvc.editing.deleteSelected();
        } else if (
          this.propActiveTool() === "bounding" &&
          this.boundsSvc.editing?.hasSelection()
        ) {
          e.preventDefault();
          this.boundsSvc.editing.deleteSelected();
        } else if (
          this.propActiveTool() === "mounting" &&
          this.mountsSvc.selectedId()
        ) {
          e.preventDefault();
          this.mountsSvc.deleteSelected();
        }
      } else if (this.objectsSvc.selectedIds().size > 0) {
        this.deleteSelected();
      } else if (this.spawnersSvc.selectedSpawnerId()) {
        this.deleteSelectedSpawner();
      } else if (this.decalSvc.activeLayerId() && this.paintSvc.paintBrushType() === 'decal') {
        const layerId = this.decalSvc.activeLayerId();
        if (layerId) this.decalSvc.deleteDecalLayerById(layerId);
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
    // While dragging a prop or prefab, wheel rotates the ghost instead of zooming.
    if (this.dragSpawnSvc.dragging() || this.dragSpawnSvc.draggingPrefab()) {
      this.ghostSvc.rotateGhostY(e.deltaY * 0.005);
      return;
    }
    const dir = new THREE.Vector3();
    this.sceneSvc.camera.getWorldDirection(dir);
    const delta = e.deltaY * 0.02;
    this.sceneSvc.camera.position.addScaledVector(dir, -delta);
    this.sceneSvc.controls.target.addScaledVector(dir, -delta);
  }

  // ─── Prefab spawn ─────────────────────────────────────────────────────────────

  private _findNearestCpSnap(ghostOrigin: THREE.Vector3, prefab: Prefab): THREE.Vector3 | null {
    if (!prefab.connectingPoints.length) return null;

    const SNAP_DIST = 2;
    const ghostRotY = this.ghostSvc.ghostRotationY();
    const cos = Math.cos(ghostRotY);
    const sin = Math.sin(ghostRotY);

    // Pre-compute each dragged CP's current world position (ghost origin + rotated local offset).
    const draggedCpWorlds = prefab.connectingPoints.map((cp) => {
      const lx = cp.position[0];
      const lz = cp.position[2];
      return {
        cp,
        world: new THREE.Vector3(
          ghostOrigin.x + cos * lx - sin * lz,
          ghostOrigin.y + cp.position[1],
          ghostOrigin.z + sin * lx + cos * lz,
        ),
      };
    });

    let best: THREE.Vector3 | null = null;
    let bestDist = SNAP_DIST;

    for (const inst of this.objectsSvc.prefabInstanceList()) {
      inst.parentGroup.updateMatrixWorld(false);
      for (const targetCp of inst.connectingPoints) {
        const targetWorld = new THREE.Vector3(...targetCp.position).applyMatrix4(inst.parentGroup.matrixWorld);

        for (const { cp: draggedCp, world: draggedCpWorld } of draggedCpWorlds) {
          const d = targetWorld.distanceTo(draggedCpWorld);
          if (d < bestDist) {
            bestDist = d;
            // Move ghost origin so draggedCp aligns with targetCp.
            const rotOffset = new THREE.Vector3(
              cos * draggedCp.position[0] - sin * draggedCp.position[2],
              draggedCp.position[1],
              sin * draggedCp.position[0] + cos * draggedCp.position[2],
            );
            best = targetWorld.clone().sub(rotOffset);
            best.y = ghostOrigin.y;
          }
        }
      }
    }
    return best;
  }

  private _doSpawnPrefab(prefab: Prefab, dropPoint: THREE.Vector3): void {
    const ghostRot = this.ghostSvc.ghostRotationY();
    const instanceId = this.objectsSvc.doSpawnPrefabGroup(prefab, dropPoint, ghostRot);
    // Select the whole prefab group, not the last spawned individual prop.
    this.objectsSvc.selectPrefabInstance(instanceId);
  }

  /** After a gizmo drag ends, snap the selected prefab to the nearest CP pair. */
  private _snapSelectedPrefabToNearestCp(): void {
    const instId = this.objectsSvc.selectedPrefabInstanceId();
    if (!instId) return;
    const inst = this.objectsSvc.getPrefabInstance(instId);
    if (!inst || !inst.connectingPoints.length) return;

    const SNAP_DIST = 2;
    const rotY = inst.parentGroup.rotation.y;
    const cos = Math.cos(rotY);
    const sin = Math.sin(rotY);
    const origin = inst.parentGroup.position;

    const myCpWorlds = inst.connectingPoints.map((cp) => ({
      cp,
      world: new THREE.Vector3(
        origin.x + cos * cp.position[0] - sin * cp.position[2],
        origin.y + cp.position[1],
        origin.z + sin * cp.position[0] + cos * cp.position[2],
      ),
    }));

    let bestPos: THREE.Vector3 | null = null;
    let bestDist = SNAP_DIST;

    for (const other of this.objectsSvc.prefabInstanceList()) {
      if (other.id === instId) continue; // skip self
      other.parentGroup.updateMatrixWorld(false);
      for (const targetCp of other.connectingPoints) {
        const targetWorld = new THREE.Vector3(...targetCp.position).applyMatrix4(other.parentGroup.matrixWorld);
        for (const { cp, world: myCpWorld } of myCpWorlds) {
          const d = targetWorld.distanceTo(myCpWorld);
          if (d < bestDist) {
            bestDist = d;
            const rotOffset = new THREE.Vector3(
              cos * cp.position[0] - sin * cp.position[2],
              cp.position[1],
              sin * cp.position[0] + cos * cp.position[2],
            );
            bestPos = targetWorld.clone().sub(rotOffset);
            bestPos.y = origin.y;
          }
        }
      }
    }

    if (!bestPos) return;

    // Apply snap delta: syncPrefabGroupDelta reads _pfbPrevPos (last frame = current pos)
    // vs parentGroup.position (snapped), so children move by exactly the snap offset.
    inst.parentGroup.position.copy(bestPos);
    this.objectsSvc.syncPrefabGroupDelta();

    // Reattach TC so the gizmo renders at the snapped position.
    const tc = this.sceneSvc.transformControls;
    if (tc) tc.attach(inst.parentGroup);
  }

  // ─── Animate ─────────────────────────────────────────────────────────────────

  private animate(): void {
    this.animId = requestAnimationFrame(this.animate.bind(this));

    // Prop scene owns the canvas: drive its orbit camera, still tick mixers so
    // animation previews play, then render the isolated scene.
    if (this.sceneSvc.propActive()) {
      this.sceneSvc.propControls?.update();
      const tNow = performance.now();
      const tDelta = Math.min(
        (tNow - (this._lastAnimTime ?? tNow)) / 1000,
        0.1,
      );
      this._lastAnimTime = tNow;
      this.objectsSvc.updateAnimations(tDelta);
      this.propTick?.();
      this.sceneSvc.render();
      return;
    }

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

  private _disposeAllTerrain(): void {
    this.sculpt.dispose();
    this.decalSvc.dispose();
    this.gridSvc.dispose();
  }

  ngOnDestroy(): void {
    document.body.style.cursor = "";
    window.removeEventListener("mousemove", this._onPanelMouseMove);
    window.removeEventListener("mouseup", this._onPanelMouseUp);
    cancelAnimationFrame(this.animId);
    this.exitProp();
    this.roadSvc.dispose();
    this.ghostSvc.clearGhost();
    this.dragSpawnSvc.endDrag();
    this.objectsSvc.disposeAllPlaced();
    this.spawnersSvc.disposeAllSpawners();
    this._disposeAllTerrain();
    this.sceneSvc.dispose();
  }
}
