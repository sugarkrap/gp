import { Component, computed, effect, inject, input, output, signal } from "@angular/core";
import { AssetRegistryService } from "../../../../common/services/asset-registry.service";
import { PlacedObjectInfo } from "../../../../common/models/game-object.model";
import type { SpawnerInfo } from "../../../../common/models/spawner.model";
import { ENTITY_TYPES } from "../../../../common/models/spawner.model";
import { ValueSliderComponent } from "../value-slider/value-slider.component";
import { PropAnimationService } from "../terrain-editor/services/prop-animation.service";
import type { PropAnimation } from "../../../../common/models/prop-animation.model";
import type { DecalLayerInfo } from "../terrain-editor/services/terrain-decal.service";
import type { PlacedPrefabInstance } from "../terrain-editor/services/terrain-objects.service";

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
  private readonly propSvc = inject(PropAnimationService);

  /** Prop-tool clips saved for the selected model (by its defId). */
  readonly propClips = signal<PropAnimation[]>([]);

  constructor() {
    // Load prop-tool clips for the selected model so they appear in the Set list.
    // Re-runs when clips are created/deleted in the Prop tab (clipsVersion).
    effect(() => {
      this.propSvc.clipsVersion(); // dependency: refresh on create/delete
      const obj = this.selectedObject();
      if (obj?.kind === "mesh" && obj.defId) {
        void this.propSvc.listAnimations(obj.defId).then((list) => this.propClips.set(list));
      } else {
        this.propClips.set([]);
      }
    });
  }

  placed = input<PlacedObjectInfo[]>([]);
  prefabInstances = input<PlacedPrefabInstance[]>([]);
  spawners = input<SpawnerInfo[]>([]);
  decalLayers = input<DecalLayerInfo[]>([]);
  selectedObjectId = input<string | null>(null);
  selectedIds = input<Set<string> | undefined>(undefined);
  selectedSpawnerId = input<string | null>(null);
  selectedDecalLayerId = input<string | null>(null);
  selectedPrefabInstanceId = input<string | null>(null);
  gizmoMode = input<GizmoMode>("translate");

  // Object outputs
  selectObjectId = output<string | null>();
  toggleObjectId = output<string>();
  objectContextMenu = output<{ id: string; x: number; y: number; ctrl: boolean }>();
  positionChange = output<AxisVec>();
  rotationChange = output<AxisVec>();
  scaleChange = output<AxisVec>();
  colorChange = output<string>();
  textureChange = output<string | null>();
  nameChange = output<string>();
  intensityChange = output<number>();
  lightRangeChange = output<number>();
  rimLightChange = output<boolean>();
  rimColorChange = output<string>();
  rimIntensityChange = output<number>();
  lightTypeChange = output<"light-point" | "light-directional">();
  physicChange = output<boolean>();
  physicWeightChange = output<number>();
  shadowChange = output<boolean>();
  shadowTypeChange = output<"simple" | "teardrop">();
  shadowColorChange = output<string>();
  shadowDirectionChange = output<number>();
  shadowOpacityChange = output<number>();
  shadowDistanceChange = output<number>();
  shadowBakedChange = output<boolean>();
  shadowBlurChange = output<number>();
  shadowAutoDirectionChange = output<boolean>();
  shadowLightIdChange = output<string | null>();
  physicsPositionChange = output<boolean>();
  physicsRotationChange = output<boolean>();
  physicsWeightChange = output<number>();
  animationIdChange = output<string | null>();
  animationClipChange = output<string | null>();
  propAnimationChange = output<string | null>();
  deleteObject = output<void>();

  // Decal layer outputs
  selectDecalLayerId = output<string>();
  decalLayerIndexChange = output<{ id: string; index: number }>();
  deleteDecalLayer = output<string>();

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

  // Prefab instance outputs
  selectPrefabInstance = output<string>();
  removePrefabInstance = output<string>();

  // Shared
  gizmoModeChange = output<GizmoMode>();

  objectsOpen = signal(true);
  spawnersOpen = signal(true);
  decalsOpen = signal(true);

  protected readonly ENTITY_TYPES = ENTITY_TYPES;
  protected readonly axes: ("x" | "y" | "z")[] = ["x", "y", "z"];

  readonly standalonePlaced = computed(() =>
    this.placed().filter((p) => !p.prefabInstanceId)
  );

  readonly sortedDecalLayers = computed<DecalLayerInfo[]>(() =>
    [...this.decalLayers()].sort((a, b) => a.layerIndex - b.layerIndex)
  );

  readonly selectedDecalLayer = computed<DecalLayerInfo | null>(() => {
    const id = this.selectedDecalLayerId();
    return id ? (this.decalLayers().find(l => l.id === id) ?? null) : null;
  });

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

  /** Route the unified Set dropdown to a registry pack, a prop clip, or none. */
  onAnimationSetChange(value: string): void {
    if (value.startsWith("prop:")) this.propAnimationChange.emit(value.slice(5));
    else if (value.startsWith("pack:")) this.animationIdChange.emit(value.slice(5));
    else this.animationIdChange.emit(null); // "none" clears both pack + prop
  }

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

  onDecalLayerIndex(ev: Event, id: string): void {
    const v = parseInt((ev.target as HTMLInputElement).value, 10);
    if (!Number.isNaN(v) && v >= 0) {
      this.decalLayerIndexChange.emit({ id, index: v });
    }
  }

  onObjectClick(id: string, ev: MouseEvent): void {
    if (ev.ctrlKey || ev.shiftKey) {
      this.toggleObjectId.emit(id);
    } else {
      this.selectObjectId.emit(id);
    }
  }

  onObjectContextMenu(ev: MouseEvent, id: string): void {
    ev.preventDefault();
    this.objectContextMenu.emit({ id, x: ev.clientX, y: ev.clientY, ctrl: ev.ctrlKey });
  }

  onPrefabContextMenu(ev: MouseEvent, id: string): void {
    ev.preventDefault();
    this.objectContextMenu.emit({ id, x: ev.clientX, y: ev.clientY, ctrl: ev.ctrlKey });
  }

  onPhysicToggle(ev: Event): void {
    this.physicChange.emit((ev.target as HTMLInputElement).checked);
  }

  onPhysicWeight(ev: Event): void {
    const v = parseFloat((ev.target as HTMLInputElement).value);
    if (!Number.isNaN(v)) this.physicWeightChange.emit(Math.max(0, Math.min(1, v)));
  }
}
