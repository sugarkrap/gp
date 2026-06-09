import { Component, computed, effect, inject, input, output } from "@angular/core";
import { AssetRegistryService } from "../../../../common/services/asset-registry.service";
import { ModelPreviewService } from "../../../../three/model-preview.service";
import { DragSpawnService } from "../../../../common/services/drag-spawn.service";
import type { GameObject, GameObjectCategory } from "../../../../common/models/game-object.model";

@Component({
  selector: "app-prop-palette",
  standalone: true,
  templateUrl: "./prop-palette.component.html",
  styleUrl: "./prop-palette.component.css",
})
export class PropPaletteComponent {
  protected readonly registry = inject(AssetRegistryService);
  protected readonly previewSvc = inject(ModelPreviewService);
  protected readonly dragSpawn = inject(DragSpawnService);

  /** If provided, this object id shows as highlighted. */
  selectedId = input<string | null>(null);

  /** Emitted when user clicks a thumbnail (non-drag). */
  objectSelect = output<string>();

  /** Emitted when the × delete button is clicked on a model. */
  deleteRequest = output<string>();

  private readonly categoryOrder: GameObjectCategory[] = [
    "static",
    "particle",
    "light",
    "camera",
  ];
  private readonly categoryLabels: Record<GameObjectCategory, string> = {
    static: "📦 Static",
    particle: "✨ Particle",
    light: "💡 Light",
    camera: "📷 Camera",
  };

  readonly flatSubgroups = computed(() => {
    const out: Array<{
      key: string;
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

  constructor() {
    // Pre-generate thumbnails whenever this component is alive.
    effect(() => {
      for (const obj of this.registry.objects()) {
        if (obj.modelUrl) {
          this.previewSvc.request(obj.modelUrl);
        } else {
          this.previewSvc.requestPrimitive(obj.type, obj.defaultColor ?? "#ffffff");
        }
      }
    });
  }

  getPreviewUrl(obj: GameObject): string {
    const map = this.previewSvc.previews();
    if (obj.modelUrl) return map.get(obj.modelUrl) ?? obj.previewUrl ?? "";
    return map.get(this.previewSvc.primitiveKey(obj.type, obj.defaultColor ?? "#ffffff")) ?? "";
  }

  onThumbMouseDown(e: MouseEvent, obj: GameObject): void {
    if (e.button !== 0) return;
    e.preventDefault();
    this.dragSpawn.startDrag(obj);
  }

  onThumbClick(e: MouseEvent, id: string): void {
    if (e.button !== 0 || e.ctrlKey || e.shiftKey) return;
    this.objectSelect.emit(id);
  }
}
