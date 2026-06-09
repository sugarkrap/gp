import { Component, HostListener, ViewChild, computed, inject, signal } from "@angular/core";
import { EditorToolbarComponent } from "./components/editor-toolbar/editor-toolbar.component";
import { TerrainEditorComponent } from "./components/terrain-editor/terrain-editor.component";
import { ConfirmDialogComponent } from "./components/confirm-dialog/confirm-dialog.component";
import { ImportDialogComponent } from "./components/import-dialog/import-dialog.component";
import { AssetRegistryService } from "../../common/services/asset-registry.service";
import {
  ScenePanelComponent,
  AxisVec,
  GizmoMode,
} from "./components/scene-panel/scene-panel.component";
import { PropPanelComponent } from "./components/prop-panel/prop-panel.component";
import { PrefabEditorComponent } from "./components/prefab-editor/prefab-editor.component";
import { PrefabPanelComponent } from "./components/prefab-panel/prefab-panel.component";
import {
  FilePickerDialogComponent,
  FilePickerMode,
} from "./components/file-picker-dialog/file-picker-dialog.component";
import { SceneSettingsDialogComponent } from "./components/settings-dialog/components/scene-settings-dialog/scene-settings-dialog.component";
import { EditorTool } from "./editor.types";
import { HasUnsavedChanges } from "../../terrain-unsaved.guard";
import type { Prefab } from "../../common/models/prefab.model";

@Component({
  selector: "app-editor",
  standalone: true,
  imports: [
    EditorToolbarComponent,
    TerrainEditorComponent,
    ScenePanelComponent,
    PropPanelComponent,
    PrefabEditorComponent,
    PrefabPanelComponent,
    FilePickerDialogComponent,
    SceneSettingsDialogComponent,
    ConfirmDialogComponent,
    ImportDialogComponent,
  ],
  templateUrl: "./editor.component.html",
  styleUrl: "./editor.component.css",
})
export class EditorComponent implements HasUnsavedChanges {
  @ViewChild(TerrainEditorComponent) terrain!: TerrainEditorComponent;
  @ViewChild(EditorToolbarComponent) toolbar?: EditorToolbarComponent;
  @ViewChild(PrefabEditorComponent) prefabEditor?: PrefabEditorComponent;

  activeTool = signal<EditorTool>("select");
  selectedTextureId = signal<string | null>("tex-ground034");
  selectedObjectId = signal<string | null>(null);
  terrainSegments = signal(64);
  previewLod = signal<number | null>(null);
  editorViewMode = signal<"scene" | "prop" | "prefab">("scene");
  activePrefab = signal<Prefab | null>(null);
  prefabName = signal("New Prefab");
  prefabId = signal(`pfb-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  propActiveTool = signal<string | null>(null);

  currentMapName = signal<string | null>(null);
  filePickerMode = signal<FilePickerMode | null>(null);
  showSettings = signal(false);

  // ── Import dialog ────────────────────────────────────────────────────────────
  importDialogOpen = signal(false);
  importFile = signal<File | null>(null);
  importFileName = signal("");
  importCanSimplify = signal(false);

  private readonly registry = inject(AssetRegistryService);

  // ── Scene placed-object deletion ────────────────────────────────────────────
  sceneDeletePending = signal(false);
  sceneDeleteMessage = computed(() => {
    if (!this.sceneDeletePending()) return "";
    const count = this.terrain?.objectsSvc.selectedIds().size ?? 0;
    if (count === 1) {
      const name = this.terrain?.objectsSvc.selectedInfo()?.name ?? "this object";
      return `Remove "${name}" from the scene?`;
    }
    return `Remove ${count} objects from the scene?`;
  });

  onDeleteSelected(): void {
    if ((this.terrain?.objectsSvc.selectedIds().size ?? 0) === 0) return;
    this.sceneDeletePending.set(true);
  }

  confirmSceneDelete(): void {
    this.terrain?.deleteSelected();
    this.sceneDeletePending.set(false);
  }

  // ── Palette bulk deletion ──────────────────────────────────────────────────
  deletePendingIds = signal<string[]>([]);
  deletePendingIdsMessage = computed(() => {
    const ids = this.deletePendingIds();
    if (!ids.length) return "";
    const totalInstances = ids.reduce(
      (sum, id) => sum + (this.terrain?.objectsSvc.countPlacedByDef(id) ?? 0),
      0,
    );
    const names = ids
      .map((id) => this.registry.objects().find((o) => o.id === id)?.name ?? id)
      .slice(0, 3)
      .join('", "');
    const ellipsis = ids.length > 3 ? ` and ${ids.length - 3} more` : "";
    let msg = `Delete ${ids.length} objects ("${names}"${ellipsis}) from the palette and remove their files from disk?`;
    if (totalInstances > 0) {
      msg += `\n\n⚠ ${totalInstances} placed instance${totalInstances > 1 ? "s" : ""} will also be removed from the scene.`;
    }
    return msg;
  });

  onDeleteMultiplePaletteRequest(ids: string[]): void {
    if (!ids.length) return;
    this.deletePendingIds.set(ids);
  }

  confirmDeleteMultiplePalette(): void {
    const ids = this.deletePendingIds();
    let hadInstances = false;
    for (const id of ids) {
      if ((this.terrain?.objectsSvc.countPlacedByDef(id) ?? 0) > 0) hadInstances = true;
      this.terrain?.objectsSvc.removePlacedByDef(id);
    }
    // Single bulk request — avoids concurrent-write corruption of objects.json.
    this.registry.removeObjects(ids);
    if (hadInstances) this.terrain?.historySvc.pushSnapshot();
    this.toolbar?.clearPaletteSelection();
    this.deletePendingIds.set([]);
  }

  // ── Palette object deletion ─────────────────────────────────────────────────
  deletePendingId = signal<string | null>(null);
  deleteMessage = computed(() => {
    const id = this.deletePendingId();
    if (!id) return "";
    const name = this.registry.objects().find((o) => o.id === id)?.name ?? id;
    const count = this.terrain?.objectsSvc.countPlacedByDef(id) ?? 0;
    let msg = `Delete "${name}" from the palette and remove its files from disk?`;
    if (count > 0) {
      msg += `\n\n⚠ ${count} instance${count > 1 ? "s" : ""} of this object ${count > 1 ? "are" : "is"} placed in the current scene and will also be removed.`;
    }
    return msg;
  });

  onDeleteObjectRequest(id: string): void {
    this.deletePendingId.set(id);
  }

  confirmDeleteObject(): void {
    const id = this.deletePendingId();
    if (id) {
      const hadInstances = (this.terrain?.objectsSvc.countPlacedByDef(id) ?? 0) > 0;
      this.terrain?.objectsSvc.removePlacedByDef(id);
      this.registry.removeObject(id);
      if (hadInstances) this.terrain?.historySvc.pushSnapshot();
    }
    this.deletePendingId.set(null);
  }

  canDeactivate(): boolean {
    if (!this.terrain?.hasChanges()) return true;
    return window.confirm("You have unsaved changes. Leave the editor anyway?");
  }

  @HostListener("document:keydown", ["$event"])
  onKeydown(event: KeyboardEvent): void {
    if (event.ctrlKey && event.key === "s") {
      event.preventDefault();
      this.onOpenSave();
    }
  }

  // ── File menu actions ──────────────────────────────────────────────────────

  onOpenNew(): void {
    if (this.terrain?.newTerrain()) {
      this.currentMapName.set(null);
    }
  }

  onOpenLoad(): void {
    this.filePickerMode.set("load");
  }

  onOpenLoadProp(): void {
    this.filePickerMode.set("load-prop");
  }

  onOpenSave(): void {
    const name = this.currentMapName();
    if (name) {
      void this.terrain?.saveMesh(name);
    } else {
      this.filePickerMode.set("save");
    }
  }

  onOpenSaveAs(): void {
    this.filePickerMode.set("save");
  }

  onFilePickerConfirm(name: string): void {
    const mode = this.filePickerMode();
    this.filePickerMode.set(null);
    if (mode === "load") {
      this.currentMapName.set(name);
      void this.terrain?.loadMapFromUrl(`/api/maps/${name}`);
    } else if (mode === "save") {
      this.currentMapName.set(name);
      void this.terrain?.saveMesh(name);
    } else if (mode === "load-prop") {
      void this.terrain?.openPropByDefId(name);
    }
  }

  onFilePickerCancel(): void {
    this.filePickerMode.set(null);
  }

  // ── Settings dialog ────────────────────────────────────────────────────────

  onOpenSettings(): void {
    this.showSettings.set(true);
  }

  // ── Properties panel handlers ──────────────────────────────────────────────

  onSelectPlaced(id: string | null): void {
    this.terrain?.selectObject(id);
  }
  onTogglePlaced(id: string): void {
    this.terrain?.toggleSelectObject(id);
  }
  onObjectContextMenu(e: { id: string; x: number; y: number; ctrl: boolean }): void {
    // Ctrl+right-click duplicates directly; otherwise open the context menu.
    if (e.ctrl) this.terrain?.duplicateObject(e.id);
    else this.terrain?.showContextMenuForObject(e.id, e.x, e.y);
  }
  onPosChange(e: AxisVec): void {
    this.terrain?.updateSelectedPosition(e.axis, e.value);
  }
  onRotChange(e: AxisVec): void {
    this.terrain?.updateSelectedRotationDeg(e.axis, e.value);
  }
  onScaleChange(e: AxisVec): void {
    this.terrain?.updateSelectedScale(e.axis, e.value);
  }
  onColorChange(hex: string): void {
    this.terrain?.updateSelectedColor(hex);
  }
  onNameChange(name: string): void {
    this.terrain?.updateSelectedName(name);
  }
  onTextureChange(id: string | null): void {
    this.terrain?.updateSelectedTexture(id);
  }
  onIntensityChange(v: number): void {
    this.terrain?.updateSelectedIntensity(v);
  }
  onLightRangeChange(v: number): void {
    this.terrain?.updateSelectedLightRange(v);
  }
  onRimLightChange(enabled: boolean): void {
    this.terrain?.updateSelectedRimLight(enabled);
  }
  onRimColorChange(hex: string): void {
    this.terrain?.updateSelectedRimColor(hex);
  }
  onRimIntensityChange(v: number): void {
    this.terrain?.updateSelectedRimIntensity(v);
  }
  onLightTypeChange(type: "light-point" | "light-directional"): void {
    this.terrain?.updateSelectedLightType(type);
  }
  onPhysicChange(enabled: boolean): void {
    this.terrain?.updateSelectedPhysic(enabled);
  }

  onPhysicWeightChange(weight: number): void {
    this.terrain?.updateSelectedPhysicWeight(weight);
  }

  onShadowChange(enabled: boolean): void {
    this.terrain?.updateSelectedShadow(enabled);
  }
  onShadowTypeChange(type: "simple" | "teardrop"): void {
    this.terrain?.updateSelectedShadowType(type);
  }
  onShadowColorChange(hex: string): void {
    this.terrain?.updateSelectedShadowColor(hex);
  }
  onShadowDirectionChange(deg: number): void {
    this.terrain?.updateSelectedShadowDirection(deg);
  }
  onShadowOpacityChange(v: number): void {
    this.terrain?.updateSelectedShadowOpacity(v);
  }
  onShadowDistanceChange(v: number): void {
    this.terrain?.updateSelectedShadowDistance(v);
  }
  onShadowBakedChange(baked: boolean): void {
    this.terrain?.updateSelectedShadowBaked(baked);
  }
  onShadowBlurChange(v: number): void {
    this.terrain?.updateSelectedShadowBlur(v);
  }
  onShadowAutoDirectionChange(enabled: boolean): void {
    this.terrain?.updateSelectedShadowAutoDirection(enabled);
  }
  onShadowLightIdChange(id: string | null): void {
    this.terrain?.updateSelectedShadowLightId(id);
  }
  onPhysicsPositionChange(enabled: boolean): void {
    this.terrain?.updateSelectedPhysicsPosition(enabled);
  }
  onPhysicsRotationChange(enabled: boolean): void {
    this.terrain?.updateSelectedPhysicsRotation(enabled);
  }
  onPhysicsWeightChange(weight: number): void {
    this.terrain?.updateSelectedPhysicsWeight(weight);
  }
  onAnimationIdChange(id: string | null): void {
    this.terrain?.updateSelectedAnimationId(id);
  }
  onAnimationClipChange(clip: string | null): void {
    this.terrain?.updateSelectedAnimationClip(clip);
  }
  onPropAnimationChange(id: string | null): void {
    this.terrain?.updateSelectedPropAnimation(id);
  }

  onGizmoModeChange(mode: GizmoMode): void {
    this.terrain?.setGizmoMode(mode);
  }

  onViewTabChange(tab: "scene" | "prop"): void {
    // If we were in the prefab editor, exit it cleanly (resets activePrefab, prefabId, etc.)
    // before switching to scene or prop view.
    if (this.editorViewMode() === 'prefab') {
      this.onPrefabExit();
    }
    this.editorViewMode.set(tab);
  }

  onEnterPrefab(prefab: Prefab | null = null): void {
    this.activePrefab.set(prefab);
    this.editorViewMode.set("prefab");
    if (prefab) {
      this.prefabName.set(prefab.name);
      this.prefabId.set(prefab.id);
    } else {
      this.prefabName.set("New Prefab");
      this.prefabId.set(`pfb-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
    }
  }

  onPrefabExit(): void {
    this.activePrefab.set(null);
    this.editorViewMode.set("scene");
    this.prefabName.set("New Prefab");
    this.prefabId.set(`pfb-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  }

  onPrefabSaved(prefab: Prefab): void {
    // Optionally could show a toast here.
    void prefab;
  }

  onSelectPrefabInstance(instanceId: string): void {
    this.terrain?.objectsSvc?.selectPrefabInstance(instanceId);
  }

  onRemovePrefabInstance(instanceId: string): void {
    this.terrain?.objectsSvc?.removePrefabInstance(instanceId);
    this.terrain?.historySvc?.pushSnapshot();
  }

  onPrefabGizmoModeChange(mode: GizmoMode): void {
    this.prefabEditor?.sceneSvc.setGizmoMode(mode);
  }

  onPrefabRemoveObject(id: string): void {
    this.prefabEditor?.sceneSvc.removeObject(id);
  }

  onPrefabRemoveConnectingPoint(id: string): void {
    this.prefabEditor?.sceneSvc.removeConnectingPoint(id);
  }

  onPrefabSelectObject(id: string | null): void {
    this.prefabEditor?.sceneSvc.selectObject(id);
  }

  onPropToolChange(tool: string | null): void {
    this.propActiveTool.set(tool);
  }

  onTextureSelect(texId: string): void {
    this.selectedTextureId.set(texId);
    this.terrain?.paintSvc.preloadTextureImages(texId);
  }

  onToolChange(tool: EditorTool): void {
    if (this.activeTool() === "preview" && tool !== "preview") {
      this.previewLod.set(null);
      this.terrain?.setPreviewLod(null);
    }
    // Switching tools clears any current selection.
    if (tool !== this.activeTool()) this.terrain?.deselectAll();
    this.activeTool.set(tool);
  }

  onPreviewLodChange(lod: number | null): void {
    this.previewLod.set(lod);
    this.terrain?.setPreviewLod(lod);
  }

  onSegmentsChange(segs: number): void {
    if (segs === this.terrainSegments()) return;
    if (this.terrain?.hasChanges()) {
      if (
        !window.confirm(
          `Changing to ${segs}×${segs} will reset the terrain. Continue?`,
        )
      )
        return;
    }
    this.terrainSegments.set(segs);
    this.previewLod.set(null);
    this.terrain.resizeTerrain(segs);
  }

  // ── Spawner panel handlers ─────────────────────────────────────────────────

  onAddSpawner(): void {
    this.terrain?.addSpawner();
  }
  onSelectSpawner(id: string): void {
    this.terrain?.selectSpawner(id);
  }
  onSpawnerNameChange(name: string): void {
    this.terrain?.updateSpawnerName(name);
  }
  onSpawnerEntityTypeChange(type: string): void {
    this.terrain?.updateSpawnerEntityType(type);
  }
  onSpawnerPositionChange(e: { axis: "x" | "y" | "z"; value: number }): void {
    this.terrain?.updateSpawnerPosition(e.axis, e.value);
  }
  onSpawnerRotationYChange(rad: number): void {
    this.terrain?.updateSpawnerRotationY(rad);
  }
  onSpawnerRimLightChange(enabled: boolean): void {
    this.terrain?.updateSpawnerRimLight(enabled);
  }
  onSpawnerRimColorChange(hex: string): void {
    this.terrain?.updateSpawnerRimColor(hex);
  }
  onSpawnerRimIntensityChange(v: number): void {
    this.terrain?.updateSpawnerRimIntensity(v);
  }
  onDeleteSpawner(): void {
    this.terrain?.deleteSelectedSpawner();
  }

  // ── File drop / import ───────────────────────────────────────────────────────

  onFileDrop(file: File): void {
    const ext = file.name.slice(file.name.lastIndexOf(".")).toLowerCase();
    this.importFile.set(file);
    this.importFileName.set(file.name);
    this.importCanSimplify.set(ext === ".gltf" || ext === ".glb");
    this.importDialogOpen.set(true);
  }

  async onImportConfirm({ name, simplify }: { name: string; simplify: boolean }): Promise<void> {
    const file = this.importFile();
    if (!file) return;

    const formData = new FormData();
    formData.append("file", file);
    formData.append("name", name);
    formData.append("simplify", String(simplify));

    try {
      const res = await fetch("/api/tools/import-model", { method: "POST", body: formData });
      const data = await res.json();
      if (data.ok && data.object) {
        this.registry.addObject(data.object);
        // Switch to spawn tool so the user can place the new object
        this.onToolChange("spawn");
        this.selectedObjectId.set(data.object.id);
      } else {
        alert(data.error || "Import failed");
      }
    } catch (err) {
      alert("Import failed: " + (err as Error).message);
    } finally {
      this.importDialogOpen.set(false);
      this.importFile.set(null);
    }
  }
}
