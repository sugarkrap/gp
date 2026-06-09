import {
  Component,
  ElementRef,
  HostListener,
  OnDestroy,
  ViewChild,
  inject,
  input,
  output,
  signal,
} from "@angular/core";
import { DragSpawnService } from "../../../../common/services/drag-spawn.service";
import { PrefabSceneService } from "./prefab-scene.service";
import { PrefabRegistryService } from "../../../../common/services/prefab-registry.service";
import type { GizmoMode } from "../scene-panel/scene-panel.component";
import type { Prefab } from "../../../../common/models/prefab.model";
import * as THREE from "three";

const GIZMO_CYCLE: GizmoMode[] = ["translate", "rotate", "scale"];

@Component({
  selector: "app-prefab-editor",
  standalone: true,
  providers: [PrefabSceneService],
  templateUrl: "./prefab-editor.component.html",
  styleUrl: "./prefab-editor.component.css",
})
export class PrefabEditorComponent implements OnDestroy {
  private readonly dragSpawn = inject(DragSpawnService);
  readonly sceneSvc = inject(PrefabSceneService);
  private readonly prefabRegistry = inject(PrefabRegistryService);

  @ViewChild("canvas", { static: true })
  private canvasRef!: ElementRef<HTMLCanvasElement>;

  /** Currently open prefab (set from outside when entering prefab mode). */
  activePrefab = input<Prefab | null>(null);

  /** Emitted when the user clicks "Back" / saves. */
  exit = output<void>();
  prefabSaved = output<Prefab>();

  readonly sceneReady = signal(false);
  readonly saving = signal(false);
  readonly prefabName = signal("New Prefab");
  readonly prefabId = signal(
    `pfb-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
  );

  private _ghostShownForId: string | null = null;

  ngOnInit(): void {
    void this.sceneSvc.init(this.canvasRef.nativeElement).then(() => {
      this.sceneReady.set(true);
      const p = this.activePrefab();
      if (p) {
        this.prefabName.set(p.name);
        this.prefabId.set(p.id);
        void this.sceneSvc.loadPrefab(p);
      }
    });
  }

  ngOnDestroy(): void {
    this.sceneSvc.dispose();
  }

  // ── Mouse events ──────────────────────────────────────────────────────────────

  onMouseMove(e: MouseEvent): void {
    if (!this.sceneReady()) return;
    const dragged = this.dragSpawn.dragging();
    const draggingCp = this.dragSpawn.draggingConnectingPoint();

    if (dragged || draggingCp) {
      const pos = this.sceneSvc.raycastScene(e.clientX, e.clientY);
      if (pos) {
        if (dragged && !this._ghostShownForId) {
          this.sceneSvc.showGhost(dragged.id);
          this._ghostShownForId = dragged.id;
        }
        if (draggingCp && !this._ghostShownForId) {
          this.sceneSvc.showCpGhost();
          this._ghostShownForId = "cp";
        }
        if (dragged) this.sceneSvc.moveGhost(pos);
        if (draggingCp) this.sceneSvc.moveCpGhost(pos);
      }
      return;
    }
  }

  onMouseUp(e: MouseEvent): void {
    if (!this.sceneReady() || e.button !== 0) return;
    const dragged = this.dragSpawn.dragging();
    const draggingCp = this.dragSpawn.draggingConnectingPoint();

    if (dragged) {
      const pos = this.sceneSvc.raycastScene(e.clientX, e.clientY);
      this.sceneSvc.clearGhost();
      this._ghostShownForId = null;
      this.dragSpawn.endDrag();
      if (pos) void this.sceneSvc.addObject(dragged.id, pos);
      return;
    }

    if (draggingCp) {
      const pos = this.sceneSvc.raycastScene(e.clientX, e.clientY);
      this.sceneSvc.clearCpGhost();
      this._ghostShownForId = null;
      this.dragSpawn.endDrag();
      if (pos) this.sceneSvc.addConnectingPoint(pos);
      return;
    }

    // Normal click — pick object.
    const id = this.sceneSvc.pickObject(e.clientX, e.clientY);
    if (id !== null) {
      this.sceneSvc.selectObject(id);
    } else {
      this.sceneSvc.selectObject(null);
    }
  }

  onCanvasLeave(): void {
    if (this.dragSpawn.dragging() || this.dragSpawn.draggingConnectingPoint()) {
      this.sceneSvc.clearGhost();
      this.sceneSvc.clearCpGhost();
      this._ghostShownForId = null;
    }
  }

  onWheel(e: WheelEvent): void {
    e.preventDefault();
    if (this.dragSpawn.dragging() || this.dragSpawn.draggingConnectingPoint()) {
      // Rotate ghost along Y while dragging.
      const delta = e.deltaY * 0.005;
      this.sceneSvc.rotateGhost(delta);
      return;
    }
    // Default: dolly camera forward/back.
    const dir = new THREE.Vector3();
    this.sceneSvc.camera.getWorldDirection(dir);
    const d = e.deltaY * 0.02;
    this.sceneSvc.camera.position.addScaledVector(dir, -d);
    this.sceneSvc.controls.target.addScaledVector(dir, -d);
  }

  // ── Document-level events ─────────────────────────────────────────────────────

  @HostListener("document:mousemove", ["$event"])
  onDocMouseMove(e: MouseEvent): void {
    if (
      !this.dragSpawn.dragging() &&
      !this.dragSpawn.draggingConnectingPoint()
    )
      return;
    document.body.style.cursor = "grabbing";
  }

  @HostListener("document:mouseup", ["$event"])
  onDocMouseUp(e: MouseEvent): void {
    if (e.button !== 0) return;
    document.body.style.cursor = "";
    // Cancel drag if released outside canvas.
    if (
      this.dragSpawn.dragging() ||
      this.dragSpawn.draggingConnectingPoint()
    ) {
      this.sceneSvc.clearGhost();
      this.sceneSvc.clearCpGhost();
      this._ghostShownForId = null;
      this.dragSpawn.endDrag();
    }
  }

  @HostListener("document:keydown", ["$event"])
  onKeyDown(e: KeyboardEvent): void {
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

    if (e.key === "Tab") {
      e.preventDefault();
      this._cycleGizmoMode();
      return;
    }

    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      const id = this.sceneSvc.selectedId();
      if (id) {
        if (this.sceneSvc.connectingPoints().some((c) => c.id === id)) {
          this.sceneSvc.removeConnectingPoint(id);
        } else {
          this.sceneSvc.removeObject(id);
        }
      }
      return;
    }
  }

  private _cycleGizmoMode(): void {
    const cur = this.sceneSvc.gizmoMode();
    const next =
      GIZMO_CYCLE[(GIZMO_CYCLE.indexOf(cur) + 1) % GIZMO_CYCLE.length];
    this.sceneSvc.setGizmoMode(next);
  }

  // ── Save ──────────────────────────────────────────────────────────────────────

  async onSave(): Promise<void> {
    this.saving.set(true);
    try {
      const prefab = this.sceneSvc.buildPrefab(
        this.prefabId(),
        this.prefabName(),
      );
      await this.prefabRegistry.savePrefab(prefab);
      this.prefabSaved.emit(prefab);
    } finally {
      this.saving.set(false);
    }
  }

  onExit(): void {
    this.exit.emit();
  }

  // ── For scene-panel wiring ────────────────────────────────────────────────────

  get objects() {
    return this.sceneSvc.objects;
  }
  get connectingPoints() {
    return this.sceneSvc.connectingPoints;
  }
  get selectedId() {
    return this.sceneSvc.selectedId;
  }
  get gizmoMode() {
    return this.sceneSvc.gizmoMode;
  }
}
