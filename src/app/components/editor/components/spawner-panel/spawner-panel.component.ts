import { Component, computed, input, output } from "@angular/core";
import type { SpawnerInfo } from "../../../../common/models/spawner.model";
import { ENTITY_TYPES } from "../../../../common/models/spawner.model";
import type { GizmoMode } from "../properties-panel/properties-panel.component";

@Component({
  selector: "app-spawner-panel",
  standalone: true,
  templateUrl: "./spawner-panel.component.html",
  styleUrl: "./spawner-panel.component.css",
})
export class SpawnerPanelComponent {
  list = input<SpawnerInfo[]>([]);
  selectedId = input<string | null>(null);
  gizmoMode = input<GizmoMode>("translate");

  selectId = output<string>();
  add = output<void>();
  gizmoModeChange = output<GizmoMode>();
  nameChange = output<string>();
  entityTypeChange = output<string>();
  positionChange = output<{ axis: "x" | "y" | "z"; value: number }>();
  rotationYChange = output<number>();
  rimLightChange = output<boolean>();
  rimColorChange = output<string>();
  rimIntensityChange = output<number>();
  delete = output<void>();

  protected readonly ENTITY_TYPES = ENTITY_TYPES;
  protected readonly axes: ("x" | "y" | "z")[] = ["x", "y", "z"];

  protected readonly selected = computed(
    () => this.list().find((s) => s.id === this.selectedId()) ?? null,
  );

  protected toDeg(rad: number): number {
    return parseFloat(((rad * 180) / Math.PI).toFixed(1));
  }

  protected getPos(axis: "x" | "y" | "z"): number {
    const sel = this.selected();
    if (!sel) return 0;
    return parseFloat(sel.position[axis].toFixed(3));
  }

  protected onPosChange(axis: "x" | "y" | "z", event: Event): void {
    const value = parseFloat((event.target as HTMLInputElement).value);
    if (isNaN(value)) return;
    this.positionChange.emit({ axis, value });
  }

  protected onRotationChange(event: Event): void {
    const deg = parseFloat((event.target as HTMLInputElement).value);
    if (isNaN(deg)) return;
    this.rotationYChange.emit((deg * Math.PI) / 180);
  }
}
