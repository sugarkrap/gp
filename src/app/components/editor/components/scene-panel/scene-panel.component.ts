import { Component, computed, inject, input, output, signal } from "@angular/core";
import { AssetRegistryService } from "../../../../common/services/asset-registry.service";
import { PlacedObjectInfo } from "../../../../common/models/game-object.model";
import type { SpawnerInfo } from "../../../../common/models/spawner.model";
import { ENTITY_TYPES } from "../../../../common/models/spawner.model";
import { ValueSliderComponent } from "../value-slider/value-slider.component";

export type AxisVec = { axis: "x" | "y" | "z"; value: number };
export type GizmoMode = "translate" | "rotate" | "scale";

@Component({
  selector: "app-scene-panel",
  standalone: true,
  imports: [ValueSliderComponent],
  templateUrl: "./scene-panel.component.html",
  styleUrl: "./scene-panel.component.css",
})
export class ScenePanelComponent {
  registry = inject(AssetRegistryService);

  placed = input<PlacedObjectInfo[]>([]);
  spawners = input<SpawnerInfo[]>([]);
  selectedObjectId = input<string | null>(null);
  selectedIds = input<Set<string> | undefined>(undefined);
  selectedSpawnerId = input<string | null>(null);
  gizmoMode = input<GizmoMode>("translate");

  // Object outputs
  selectObjectId = output<string | null>();
  toggleObjectId = output<string>();
  positionChange = output<AxisVec>();
  rotationChange = output<AxisVec>();
  scaleChange = output<AxisVec>();
  colorChange = output<string>();
  textureChange = output<string | null>();
  nameChange = output<string>();
  intensityChange = output<number>();
  rimLightChange = output<boolean>();
  rimColorChange = output<string>();
  rimIntensityChange = output<number>();
  lightTypeChange = output<"light-point" | "light-directional">();
  shadowChange = output<boolean>();
  shadowColorChange = output<string>();
  shadowDirectionChange = output<number>();
  shadowOpacityChange = output<number>();
  shadowDistanceChange = output<number>();
  shadowBakedChange = output<boolean>();
  shadowBlurChange = output<number>();
  shadowAutoDirectionChange = output<boolean>();
  shadowLightIdChange = output<string | null>();
  animationIdChange = output<string | null>();
  animationClipChange = output<string | null>();
  deleteObject = output<void>();

  // Spawner outputs
  selectSpawnerId = output<string>();
  addSpawner = output<void>();
  spawnerNameChange = output<string>();
  entityTypeChange = output<string>();
  spawnerPositionChange = output<{ axis: "x" | "y" | "z"; value: number }>();
  rotationYChange = output<number>();
  spawnerRimLightChange = output<boolean>();
  spawnerRimColorChange = output<string>();
  spawnerRimIntensityChange = output<number>();
  deleteSpawner = output<void>();

  // Shared
  gizmoModeChange = output<GizmoMode>();

  objectsOpen = signal(true);
  spawnersOpen = signal(true);

  protected readonly ENTITY_TYPES = ENTITY_TYPES;
  protected readonly axes: ("x" | "y" | "z")[] = ["x", "y", "z"];

  readonly selectedObject = computed<PlacedObjectInfo | null>(() => {
    const id = this.selectedObjectId();
    return id ? (this.placed().find((p) => p.id === id) ?? null) : null;
  });

  readonly selectedCount = computed(() => this.selectedIds()?.size ?? 0);

  readonly selectedSpawner = computed<SpawnerInfo | null>(() => {
    const id = this.selectedSpawnerId();
    return id ? (this.spawners().find((s) => s.id === id) ?? null) : null;
  });

  readonly rotationDeg = computed(() => {
    const s = this.selectedObject();
    if (!s) return { x: 0, y: 0, z: 0 };
    const r = 180 / Math.PI;
    return { x: s.rotation.x * r, y: s.rotation.y * r, z: s.rotation.z * r };
  });

  readonly canEditTexture = computed(() => this.selectedObject()?.kind === "mesh");

  readonly hasAnimations = computed(() => {
    const obj = this.selectedObject();
    return obj?.kind === "mesh";
  });

  readonly selectedAnimationClips = computed<string[]>(() => {
    const obj = this.selectedObject();
    if (!obj?.animationId) return [];
    const entry = this.registry.animations().find((a) => a.id === obj.animationId);
    return entry?.clips ?? [];
  });

  readonly placedLights = computed(() => this.placed().filter((p) => p.kind === "light"));

  categoryIcon(cat: string): string {
    switch (cat) {
      case "static": return "📦";
      case "particle": return "✨";
      case "light": return "💡";
      default: return "·";
    }
  }

  onObjPos(axis: "x" | "y" | "z", ev: Event): void {
    const v = parseFloat((ev.target as HTMLInputElement).value);
    if (!Number.isNaN(v)) this.positionChange.emit({ axis, value: v });
  }

  onObjRot(axis: "x" | "y" | "z", ev: Event): void {
    const v = parseFloat((ev.target as HTMLInputElement).value);
    if (!Number.isNaN(v)) this.rotationChange.emit({ axis, value: v });
  }

  onObjScale(axis: "x" | "y" | "z", ev: Event): void {
    const v = parseFloat((ev.target as HTMLInputElement).value);
    if (!Number.isNaN(v)) this.scaleChange.emit({ axis, value: v });
  }

  onObjColor(ev: Event): void {
    this.colorChange.emit((ev.target as HTMLInputElement).value);
  }

  onObjName(ev: Event): void {
    const v = (ev.target as HTMLInputElement).value.trim();
    if (v) this.nameChange.emit(v);
  }

  onSpawnerPos(axis: "x" | "y" | "z", ev: Event): void {
    const value = parseFloat((ev.target as HTMLInputElement).value);
    if (!Number.isNaN(value)) this.spawnerPositionChange.emit({ axis, value });
  }

  onSpawnerRot(ev: Event): void {
    const deg = parseFloat((ev.target as HTMLInputElement).value);
    if (!Number.isNaN(deg)) this.rotationYChange.emit((deg * Math.PI) / 180);
  }

  getSpawnerPos(axis: "x" | "y" | "z"): number {
    const sel = this.selectedSpawner();
    if (!sel) return 0;
    return parseFloat(sel.position[axis].toFixed(3));
  }

  toDeg(rad: number): number {
    return parseFloat(((rad * 180) / Math.PI).toFixed(1));
  }

  onShadowDir(ev: Event): void {
    const deg = parseFloat((ev.target as HTMLInputElement).value);
    if (!Number.isNaN(deg)) this.shadowDirectionChange.emit(deg);
  }

  onObjectClick(id: string, ev: MouseEvent): void {
    if (ev.ctrlKey || ev.shiftKey) {
      this.toggleObjectId.emit(id);
    } else {
      this.selectObjectId.emit(id);
    }
  }
}
