import { Component, computed, inject, input, output } from "@angular/core";
import { AssetRegistryService } from "../../../../common/services/asset-registry.service";
import { PlacedObjectInfo } from "../../../../common/models/game-object.model";

export type AxisVec = { axis: "x" | "y" | "z"; value: number };
export type GizmoMode = "translate" | "rotate" | "scale";

@Component({
  selector: "app-properties-panel",
  standalone: true,
  templateUrl: "./properties-panel.component.html",
  styleUrl: "./properties-panel.component.css",
})
export class PropertiesPanelComponent {
  registry = inject(AssetRegistryService);

  placed = input<PlacedObjectInfo[]>([]);
  selectedId = input<string | null>(null);
  gizmoMode = input<GizmoMode>("translate");

  selectId = output<string | null>();
  positionChange = output<AxisVec>();
  rotationChange = output<AxisVec>(); // value in degrees
  colorChange = output<string>();
  textureChange = output<string | null>();
  gizmoModeChange = output<GizmoMode>();
  nameChange = output<string>();
  intensityChange = output<number>();
  rimLightChange = output<boolean>();
  rimColorChange = output<string>();
  rimIntensityChange = output<number>();
  delete = output<void>();

  readonly selected = computed<PlacedObjectInfo | null>(() => {
    const id = this.selectedId();
    return id ? (this.placed().find((p) => p.id === id) ?? null) : null;
  });

  readonly rotationDeg = computed(() => {
    const s = this.selected();
    if (!s) return { x: 0, y: 0, z: 0 };
    const r = 180 / Math.PI;
    return { x: s.rotation.x * r, y: s.rotation.y * r, z: s.rotation.z * r };
  });

  readonly canEditTexture = computed(() => this.selected()?.kind === "mesh");

  categoryIcon(cat: string): string {
    switch (cat) {
      case "static":
        return "📦";
      case "particle":
        return "✨";
      case "light":
        return "💡";
      default:
        return "·";
    }
  }

  onPos(axis: "x" | "y" | "z", ev: Event): void {
    const v = parseFloat((ev.target as HTMLInputElement).value);
    if (!Number.isNaN(v)) this.positionChange.emit({ axis, value: v });
  }

  onRot(axis: "x" | "y" | "z", ev: Event): void {
    const v = parseFloat((ev.target as HTMLInputElement).value);
    if (!Number.isNaN(v)) this.rotationChange.emit({ axis, value: v });
  }

  onColor(ev: Event): void {
    this.colorChange.emit((ev.target as HTMLInputElement).value);
  }

  onName(ev: Event): void {
    const v = (ev.target as HTMLInputElement).value.trim();
    if (v) this.nameChange.emit(v);
  }
}
