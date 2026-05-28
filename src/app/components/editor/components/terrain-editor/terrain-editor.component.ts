import {
  Component,
  ElementRef,
  ViewChild,
  AfterViewInit,
  OnDestroy,
  HostListener,
  signal,
  inject,
  input,
  output,
} from "@angular/core";
import { DecimalPipe } from "@angular/common";
import * as THREE from "three";
import { LoadingOverlayComponent } from "../../../shared/loading-overlay/loading-overlay.component";
import { EditorTool } from "../../editor.types";
import type { BrushMode, GizmoMode } from "./terrain.types";
import type { GameObject } from "../../../../common/models/game-object.model";
import { TerrainSceneService } from "./services/terrain-scene.service";
import { TerrainTilesService } from "./services/terrain-tiles.service";
import { TerrainObjectsService } from "./services/terrain-objects.service";
import { TerrainSpawnersService } from "./services/terrain-spawners.service";
import { TerrainSaveService } from "./services/terrain-save.service";

@Component({
  selector: "app-terrain-editor",
  standalone: true,
  imports: [DecimalPipe, LoadingOverlayComponent],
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

  // inputs from parent
  activeTool = input<EditorTool>("sculpt");
  selectedTextureId = input<string | null>(null);
  selectedObjectId = input<string | null>(null);
  currentMapName = input<string | null>(null);

  // file menu outputs
  openLoad = output<void>();
  openSave = output<void>();
  openSaveAs = output<void>();

  fileMenuOpen = signal(false);

  // forwarded signals
  readonly hasChanges = this.sceneSvc.hasChanges;
  readonly placedList = this.objectsSvc.placedList;
  readonly selectedId = this.objectsSvc.selectedId;
  readonly selectedInfo = this.objectsSvc.selectedInfo;
  readonly spawnerList = this.spawnersSvc.spawnerList;
  readonly selectedSpawnerId = this.spawnersSvc.selectedSpawnerId;
  readonly loadingProgress = this.saveSvc.loadingProgress;
  readonly gizmoMode = this.objectsSvc.gizmoMode;
  readonly gizmoDragging = this.objectsSvc.gizmoDragging;
  readonly brushSize = this.tilesSvc.brushSize;
  readonly brushStrength = this.tilesSvc.brushStrength;
  readonly brushMode = this.tilesSvc.brushMode;
  readonly wireframe = this.tilesSvc.wireframe;
  readonly canUndo = this.tilesSvc.canUndo;
  readonly canRedo = this.tilesSvc.canRedo;
  readonly gridMinCol = this.tilesSvc.gridMinCol;
  readonly gridMaxCol = this.tilesSvc.gridMaxCol;
  readonly gridMinRow = this.tilesSvc.gridMinRow;
  readonly gridMaxRow = this.tilesSvc.gridMaxRow;
  readonly gridCols = this.tilesSvc.gridCols;
  readonly gridRows = this.tilesSvc.gridRows;

  readonly navMode = signal(false);

  readonly brushModes: { id: BrushMode; label: string }[] = [
    { id: "raise", label: "▲ Raise" },
    { id: "lower", label: "▼ Lower" },
    { id: "smooth", label: "~ Smooth" },
    { id: "flatten", label: "⬜ Flatten" },
  ];

  private animId = 0;
  private isPainting = false;
  private isRightDragging = false;
  private lastMouseX = 0;
  private lastMouseY = 0;
  private readonly keys = new Set<string>();

  ngAfterViewInit(): void {
    setTimeout(() => {
      void this.sceneSvc.init(this.canvasRef.nativeElement).then(() => {
        this.tilesSvc.buildTileGrid(0, 0, 0, 0);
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
            }
          },
        );
        this.sceneSvc.transformControls.addEventListener("objectChange", () => {
          this.objectsSvc.selectionHelper?.update();
          const sel = this.objectsSvc.findSelected();
          if (sel?.light)
            sel.picker.position.copy((sel.light as THREE.Object3D).position);
          this.objectsSvc.refreshPlacedList();
          this.spawnersSvc.refreshSpawnerList();
        });

        // Cross-service deselection callbacks
        this.spawnersSvc.onSpawnerSelected = () => {
          this.objectsSvc.selectedId.set(null);
          this.objectsSvc.updateSelectionHelper();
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

  clearTerrain(): void {
    this.objectsSvc.disposeAllPlaced();
    this.tilesSvc.clearTerrain();
  }

  fillAll(): void {
    const texId = this.selectedTextureId();
    if (texId) this.tilesSvc.fillAll(texId);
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
    this.tilesSvc.setPreviewLod(seg);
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

  deleteSelected(): void {
    this.objectsSvc.deleteSelected();
  }

  updateSelectedPosition(axis: "x" | "y" | "z", value: number): void {
    this.objectsSvc.updateSelectedPosition(axis, value);
  }

  updateSelectedRotationDeg(axis: "x" | "y" | "z", degrees: number): void {
    this.objectsSvc.updateSelectedRotationDeg(axis, degrees);
  }

  updateSelectedColor(hex: string): void {
    this.objectsSvc.updateSelectedColor(hex);
  }

  updateSelectedName(name: string): void {
    this.objectsSvc.updateSelectedName(name);
  }

  updateSelectedTexture(textureId: string | null): void {
    this.objectsSvc.updateSelectedTexture(textureId);
  }

  updateSelectedIntensity(value: number): void {
    this.objectsSvc.updateSelectedIntensity(value);
  }

  updateSelectedRimLight(enabled: boolean): void {
    this.objectsSvc.updateSelectedRimLight(enabled);
  }

  updateSelectedRimColor(hex: string): void {
    this.objectsSvc.updateSelectedRimColor(hex);
  }

  updateSelectedRimIntensity(value: number): void {
    this.objectsSvc.updateSelectedRimIntensity(value);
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
  }

  deleteSelectedSpawner(): void {
    this.spawnersSvc.deleteSelectedSpawner(() => {
      this.sceneSvc.transformControls.detach();
      this.sceneSvc.transformControls.getHelper().visible = false;
    });
  }

  updateSpawnerName(name: string): void {
    this.spawnersSvc.updateSpawnerName(name);
  }

  updateSpawnerEntityType(type: string): void {
    this.spawnersSvc.updateSpawnerEntityType(type);
  }

  updateSpawnerPosition(axis: "x" | "y" | "z", value: number): void {
    this.spawnersSvc.updateSpawnerPosition(axis, value);
  }

  updateSpawnerRotationY(rad: number): void {
    this.spawnersSvc.updateSpawnerRotationY(rad);
  }

  updateSpawnerRimLight(enabled: boolean): void {
    this.spawnersSvc.updateSpawnerRimLight(enabled);
  }

  updateSpawnerRimColor(hex: string): void {
    this.spawnersSvc.updateSpawnerRimColor(hex);
  }

  updateSpawnerRimIntensity(value: number): void {
    this.spawnersSvc.updateSpawnerRimIntensity(value);
  }

  // ─── Save / Load ─────────────────────────────────────────────────────────────

  async saveMesh(name: string): Promise<void> {
    await this.saveSvc.saveMesh(name);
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
      this.isRightDragging = true;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
      return;
    }
    if (this.navMode() || e.button !== 0) return;
    if (this.objectsSvc.gizmoDragging()) return;
    if (this.activeTool() !== "preview" && this.tilesSvc.tryPickArrow(e)) return;

    const tool = this.activeTool();
    if (tool === "spawn") {
      if (this.objectsSvc.tryPickPlaced(e)) return;
      const point = this.objectsSvc.raycastTerrain(e);
      if (point) {
        const objId = this.selectedObjectId();
        if (objId) {
          const def = this.objectsSvc.registry.objects().find((o: GameObject) => o.id === objId);
          if (def) this.objectsSvc.doSpawn(def, point);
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
    if (!this.isPainting) return;
    const tool = this.activeTool();
    if (tool === "sculpt") this.tilesSvc.sculpt(e);
    else if (tool === "paint") {
      const texId = this.selectedTextureId();
      if (texId) this.tilesSvc.paintColors(e, texId);
    }
  }

  onMouseUp(e?: MouseEvent): void {
    if (e?.button === 2) {
      this.isRightDragging = false;
      return;
    }
    if (this.isPainting) {
      if (this.activeTool() === "sculpt") this.tilesSvc.pushSnapshot();
      this.sceneSvc.hasChanges.set(true);
    }
    this.isPainting = false;
  }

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
      const speed = 0.12;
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
    cancelAnimationFrame(this.animId);
    this.objectsSvc.disposeAllPlaced();
    this.spawnersSvc.disposeAllSpawners();
    this.tilesSvc.dispose();
    this.sceneSvc.dispose();
  }
}
