import { Component, HostListener, ViewChild, signal } from "@angular/core";
import { EditorToolbarComponent } from "./components/editor-toolbar/editor-toolbar.component";
import { TerrainEditorComponent } from "./components/terrain-editor/terrain-editor.component";
import {
  ScenePanelComponent,
  AxisVec,
  GizmoMode,
} from "./components/scene-panel/scene-panel.component";
import {
  FilePickerDialogComponent,
  FilePickerMode,
} from "./components/file-picker-dialog/file-picker-dialog.component";
import { EditorTool } from "./editor.types";
import { HasUnsavedChanges } from "../../terrain-unsaved.guard";

@Component({
  selector: "app-editor",
  standalone: true,
  imports: [
    EditorToolbarComponent,
    TerrainEditorComponent,
    ScenePanelComponent,
    FilePickerDialogComponent,
  ],
  templateUrl: "./editor.component.html",
  styleUrl: "./editor.component.css",
})
export class EditorComponent implements HasUnsavedChanges {
  @ViewChild(TerrainEditorComponent) terrain!: TerrainEditorComponent;

  activeTool = signal<EditorTool>("sculpt");
  selectedTextureId = signal<string | null>("tex-ground034");
  selectedObjectId = signal<string | null>(null);
  terrainSegments = signal(64);
  previewLod = signal<number | null>(null);

  currentMapName = signal<string | null>(null);
  filePickerMode = signal<FilePickerMode | null>(null);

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

  onOpenLoad(): void {
    this.filePickerMode.set("load");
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
    }
  }

  onFilePickerCancel(): void {
    this.filePickerMode.set(null);
  }

  // ── Properties panel handlers ──────────────────────────────────────────────

  onSelectPlaced(id: string | null): void {
    this.terrain?.selectObject(id);
  }
  onPosChange(e: AxisVec): void {
    this.terrain?.updateSelectedPosition(e.axis, e.value);
  }
  onRotChange(e: AxisVec): void {
    this.terrain?.updateSelectedRotationDeg(e.axis, e.value);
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
  onRimLightChange(enabled: boolean): void {
    this.terrain?.updateSelectedRimLight(enabled);
  }
  onRimColorChange(hex: string): void {
    this.terrain?.updateSelectedRimColor(hex);
  }
  onRimIntensityChange(v: number): void {
    this.terrain?.updateSelectedRimIntensity(v);
  }
  onDeleteSelected(): void {
    this.terrain?.deleteSelected();
  }
  onGizmoModeChange(mode: GizmoMode): void {
    this.terrain?.setGizmoMode(mode);
  }

  onToolChange(tool: EditorTool): void {
    if (this.activeTool() === "preview" && tool !== "preview") {
      this.previewLod.set(null);
      this.terrain?.setPreviewLod(null);
    }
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
}
