import {
  Component,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
} from "@angular/core";
import type { GameTexture } from "../../../../common/models/texture.model";
import { RouterLink } from "@angular/router";
import { AssetRegistryService } from "../../../../common/services/asset-registry.service";
import { ModelPreviewService } from "../../../../three/model-preview.service";
import { DragSpawnService } from "../../../../common/services/drag-spawn.service";
import { BrushControlsComponent } from "../brush-controls/brush-controls.component";
import { GizmoSelectorComponent } from "../gizmo-selector/gizmo-selector.component";
import { TooltipDirective } from "../../../../common/directives/tooltip.directive";
import { Select, type SelectOption } from "../select/select.component";
import { PropAnimationService } from "../terrain-editor/services/prop-animation.service";
import { BoundsService } from "../terrain-editor/services/bounds.service";
import { PropCamerasService } from "../terrain-editor/services/prop-cameras.service";
import { PropMountsService } from "../terrain-editor/services/prop-mounts.service";
import { PropWaterZonesService } from "../terrain-editor/services/prop-water-zones.service";
import { EditorTool } from "../../editor.types";
import { BrushMode, BrushShape, PaintBrushType } from "../terrain-editor/terrain.types";
import {
  GameObject,
  GameObjectCategory,
} from "../../../../common/models/game-object.model";
import { RoadToolComponent } from "../road-tool/road-tool.component";
import { PropPaletteComponent } from "../prop-palette/prop-palette.component";
import { PrefabRegistryService } from "../../../../common/services/prefab-registry.service";
import type { Prefab } from "../../../../common/models/prefab.model";
import { ContextMenuComponent, type ContextMenuItem } from "../../../shared/context-menu/context-menu.component";

@Component({
  selector: "app-editor-toolbar",
  standalone: true,
  imports: [
    RouterLink,
    BrushControlsComponent,
    GizmoSelectorComponent,
    TooltipDirective,
    RoadToolComponent,
    Select,
    PropPaletteComponent,
    ContextMenuComponent,
  ],
  templateUrl: "./editor-toolbar.component.html",
  styleUrl: "./editor-toolbar.component.css",
})
export class EditorToolbarComponent {
  registry = inject(AssetRegistryService);
  previewSvc = inject(ModelPreviewService);
  dragSpawn = inject(DragSpawnService);
  propSvc = inject(PropAnimationService);
  boundsSvc = inject(BoundsService);
  camerasSvc = inject(PropCamerasService);
  mountsSvc = inject(PropMountsService);
  waterZonesSvc = inject(PropWaterZonesService);
  prefabRegistry = inject(PrefabRegistryService);

  /** Color-only textures paint as localized per-vertex decals. */
  readonly colorTextures = computed(() =>
    this.registry.textures().filter((t) => !t.url),
  );
  /** Image textures apply as the tile's material map (whole-tile). */
  readonly imageTextures = computed(() =>
    this.registry.textures().filter((t) => !!t.url),
  );
  /** Decal textures from the decals folder — distinct registry. */
  readonly decalTextures = computed(() => this.registry.decalTextures());

  activeTool = input.required<EditorTool>();
  viewMode = input<"scene" | "prop" | "prefab">("scene");
  selectedHasRig = input<boolean>(false);
  propActiveTool = input<string | null>(null);
  selectedTextureId = input<string | null>(null);
  selectedObjectId = input<string | null>(null);
  currentSegments = input<number>(64);
  brushMode = input<BrushMode>("raise");
  brushSize = input<number>(4);
  brushStrength = input<number>(0.5);
  brushShape = input<BrushShape>("round");
  paintBrushType = input<PaintBrushType>("paint");
  canUndo = input<boolean>(false);
  canRedo = input<boolean>(false);
  roadActivePieceId = input<string>("straight");
  roadActiveStyleId = input<string>("generated");
  toolChange = output<EditorTool>();
  roadPieceChange = output<string>();
  roadStyleChange = output<string>();
  propToolChange = output<string | null>();
  textureSelect = output<string>();
  /** Emitted when a texture from the Decals group is selected. */
  decalTextureSelect = output<string>();
  objectSelect = output<string>();
  segmentsChange = output<number>();
  addDecalLayerClick = output<void>();
  brushModeChange = output<BrushMode>();
  brushSizeChange = output<number>();
  brushStrengthChange = output<number>();
  brushShapeChange = output<BrushShape>();
  paintBrushTypeChange = output<PaintBrushType>();
  undoClick = output<void>();
  redoClick = output<void>();
  fillAll = output<void>();

  readonly tools: {
    id: EditorTool;
    label: string;
    icon: string;
    shortcut: string;
  }[] = [
    { id: "select", label: "Select", icon: "🖱", shortcut: "V" },
    { id: "sculpt", label: "Sculpt", icon: "⛰️", shortcut: "S" },
    { id: "paint", label: "Paint", icon: "🎨", shortcut: "P" },
    { id: "spawn", label: "Spawn", icon: "📦", shortcut: "O" },
    { id: "spawner", label: "Spawner", icon: "🧿", shortcut: "E" },
    { id: "road", label: "Road", icon: "🛣️", shortcut: "R" },
  ];

  readonly categoryOrder: GameObjectCategory[] = [
    "static",
    "particle",
    "light",
    "camera",
  ];
  readonly categoryLabels: Record<GameObjectCategory, string> = {
    static: "📦 Static",
    particle: "✨ Particle",
    light: "💡 Light",
    camera: "📷 Camera",
  };

  /** Models available for mount preview (must have a modelUrl). */
  readonly previewModelOptions = computed<SelectOption[]>(() => {
    const opts: SelectOption[] = [{ value: "", label: "— Model —" }];
    for (const o of this.registry.objects()) {
      if (o.modelUrl) opts.push({ value: o.id, label: o.name });
    }
    return opts;
  });

  readonly previewMountOptions = computed<SelectOption[]>(() => {
    const opts: SelectOption[] = [{ value: "", label: "— Mount —" }];
    for (const m of this.mountsSvc.mounts()) {
      opts.push({ value: m.id, label: m.name });
    }
    return opts;
  });

  private previewDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  onAnimMountChange(value: string): void {
    this.propSvc.previewMountId.set(value || null);
    this.propSvc.resetPreviewTransform();
  }

  onAnimPropChange(value: string): void {
    this.propSvc.previewModelDefId.set(value || null);
    this.propSvc.resetPreviewTransform();
  }

  onAnimPreviewPosition(axis: 0 | 1 | 2, value: number): void {
    const v = this.propSvc.previewPosition() as [number, number, number];
    v[axis] = value;
    this.propSvc.previewPosition.set([...v]);
  }

  onAnimPreviewEuler(axis: 0 | 1 | 2, value: number): void {
    const v = this.propSvc.previewEuler() as [number, number, number];
    v[axis] = value;
    this.propSvc.previewEuler.set([...v]);
  }

  onAnimPreviewScale(axis: 0 | 1 | 2, value: number): void {
    const v = this.propSvc.previewScale() as [number, number, number];
    v[axis] = value;
    this.propSvc.previewScale.set([...v]);
  }

  readonly showPreviewJson = signal(false);

  readonly previewJson = computed(() => {
    const r = (n: number) => Math.round(n * 10000) / 10000;
    return JSON.stringify({
      position: this.propSvc.previewPosition().map(r),
      rotation: this.propSvc.previewEuler().map(r),
      scale: this.propSvc.previewScale().map(r),
    }, null, 2);
  });

  copyPreviewJson(): void {
    void navigator.clipboard.writeText(this.previewJson());
  }

  onPreviewModelChange(value: string): void {
    this._schedulePreviewUpdate(value, this.mountsSvc.previewMountId() ?? "");
  }

  onPreviewMountChange(value: string): void {
    this._schedulePreviewUpdate(this.mountsSvc.previewModelDefId() ?? "", value);
  }

  private _schedulePreviewUpdate(modelDefId: string, mountId: string): void {
    if (this.previewDebounceTimer) {
      clearTimeout(this.previewDebounceTimer);
      this.previewDebounceTimer = null;
    }
    this.mountsSvc.previewLoading.set(true);
    this.previewDebounceTimer = setTimeout(() => {
      this.previewDebounceTimer = null;
      this.mountsSvc.previewModelDefId.set(modelDefId || null);
      this.mountsSvc.previewMountId.set(mountId || null);
      this.mountsSvc.previewLoading.set(false);
    }, 250);
  }

  /** Flat list of subgroups — avoids nested @for reconciliation issues. */
  readonly flatSubgroups = computed(() => {
    const out: Array<{
      key: string; // unique track key: "category/subcategory"
      categoryLabel: string;
      firstInCategory: boolean;
      subcategory: string;
      items: GameObject[];
    }> = [];

    for (const cat of this.categoryOrder) {
      const inCat = this.registry.objects().filter((o) => o.category === cat);
      if (!inCat.length) continue;

      const bySub = new Map<string, GameObject[]>();
      for (const o of inCat) {
        const sub = o.subcategory ?? "general";
        if (!bySub.has(sub)) bySub.set(sub, []);
        bySub.get(sub)!.push(o);
      }

      let first = true;
      for (const [subcategory, items] of bySub.entries()) {
        out.push({
          key: cat + "/" + subcategory,
          categoryLabel: this.categoryLabels[cat],
          firstInCategory: first,
          subcategory,
          items,
        });
        first = false;
      }
    }
    return out;
  });

  textureSyncing = signal(false);
  decalSyncing = signal(false);

  /** True when the currently-selected texture comes from the Decals group. */
  readonly decalGroupActive = computed(() => {
    const id = this.selectedTextureId();
    if (!id) return false;
    return this.decalTextures().some((t) => t.id === id);
  });

  constructor() {
    // Auto-generate previews (models + primitives) when spawn panel opens.
    effect(() => {
      if (this.activeTool() !== "spawn") return;
      for (const obj of this.registry.objects()) {
        if (obj.modelUrl) {
          this.previewSvc.request(obj.modelUrl);
        } else {
          this.previewSvc.requestPrimitive(
            obj.type,
            obj.defaultColor ?? "#ffffff",
          );
        }
      }
    });

    // Auto-discover new textures when paint panel opens.
    effect(() => {
      if (this.activeTool() !== "paint") return;
      this.textureSyncing.set(true);
      void this.registry
        .syncTextures()
        .finally(() => this.textureSyncing.set(false));
      // Also refresh decals on paint panel open.
      this.decalSyncing.set(true);
      void this.registry
        .syncDecalTextures()
        .finally(() => this.decalSyncing.set(false));
    });
  }

  async refreshTextures(): Promise<void> {
    this.textureSyncing.set(true);
    await this.registry
      .syncTextures()
      .finally(() => this.textureSyncing.set(false));
  }

  async refreshDecalTextures(): Promise<void> {
    this.decalSyncing.set(true);
    await this.registry
      .syncDecalTextures()
      .finally(() => this.decalSyncing.set(false));
  }

  onDecalTextureClick(tex: GameTexture): void {
    this.decalTextureSelect.emit(tex.id);
    // Auto-switch to decal mode if currently in paint mode.
    if (this.paintBrushType() === "paint") {
      this.paintBrushTypeChange.emit("decal");
    }
  }

  getPreviewUrl(obj: GameObject): string {
    const map = this.previewSvc.previews();
    // Model objects → live GLTF render (fallback to static file).
    if (obj.modelUrl) {
      return map.get(obj.modelUrl) ?? obj.previewUrl ?? "";
    }
    // Primitive objects → procedural render.
    return (
      map.get(
        this.previewSvc.primitiveKey(obj.type, obj.defaultColor ?? "#ffffff"),
      ) ?? ""
    );
  }

  onThumbMouseDown(e: MouseEvent, obj: GameObject): void {
    if (e.button !== 0) return;
    e.preventDefault(); // prevent text selection during drag
    this.dragSpawn.startDrag(obj);
  }

  onPrefabThumbMouseDown(e: MouseEvent, prefab: Prefab): void {
    if (e.button !== 0) return;
    e.preventDefault();
    this.dragSpawn.startDragPrefab(prefab);
  }

  prefabContextMenu = signal<{ x: number; y: number; prefab: Prefab } | null>(null);

  readonly prefabMenuItems: ContextMenuItem[] = [
    { label: '✏️ Edit', value: 'edit' },
    { label: '🗑 Delete', value: 'delete', danger: true },
  ];

  onPrefabContextMenu(e: MouseEvent, prefab: Prefab): void {
    e.preventDefault();
    this.prefabContextMenu.set({ x: e.clientX, y: e.clientY, prefab });
  }

  onPrefabMenuSelect(action: string): void {
    const ctx = this.prefabContextMenu();
    this.prefabContextMenu.set(null);
    if (!ctx) return;
    if (action === 'edit') {
      this.editPrefabRequest.emit(ctx.prefab);
    } else if (action === 'delete') {
      void this.prefabRegistry.deletePrefab(ctx.prefab.id);
    }
  }

  editPrefabRequest = output<Prefab>();

  deleteObjectRequest = output<string>();
  deleteMultipleRequest = output<string[]>();

  onCpMouseDown(e: MouseEvent): void {
    if (e.button !== 0) return;
    e.preventDefault();
    this.dragSpawn.startDragConnectingPoint();
  }

  /** IDs marked for bulk deletion via Ctrl+Click. */
  readonly paletteSelection = signal<Set<string>>(new Set());
  readonly paletteSelectionCount = computed(() => this.paletteSelection().size);

  requestDeleteObject(id: string): void {
    this.deleteObjectRequest.emit(id);
  }

  onThumbClick(e: MouseEvent, id: string): void {
    if (e.ctrlKey || e.shiftKey) {
      const next = new Set(this.paletteSelection());
      if (next.has(id)) next.delete(id);
      else next.add(id);
      this.paletteSelection.set(next);
    } else {
      this.objectSelect.emit(id);
    }
  }

  requestDeleteSelected(): void {
    const ids = [...this.paletteSelection()];
    if (!ids.length) return;
    this.deleteMultipleRequest.emit(ids);
  }

  clearPaletteSelection(): void {
    this.paletteSelection.set(new Set());
  }

  collisionStatus = signal<"idle" | "running" | "done" | "error">("idle");
  collisionLog = signal("");

  async generateCollisions(): Promise<void> {
    this.collisionStatus.set("running");
    this.collisionLog.set("");
    try {
      const r = await fetch("/api/tools/generate-collision", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const data = (await r.json()) as {
        ok: boolean;
        stdout: string;
        stderr: string;
      };
      this.collisionLog.set(data.stdout || data.stderr || "Done.");
      this.collisionStatus.set(data.ok ? "done" : "error");
    } catch (e) {
      this.collisionLog.set(String(e));
      this.collisionStatus.set("error");
    }
  }
}
