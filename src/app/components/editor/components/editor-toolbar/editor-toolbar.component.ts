import {
  Component,
  computed,
  inject,
  input,
  output,
  signal,
} from "@angular/core";
import { RouterLink } from "@angular/router";
import { AssetRegistryService } from "../../../../common/services/asset-registry.service";
import { MapRegistryService } from "../../../../common/services/map-registry.service";
import { EditorTool } from "../../editor.types";
import {
  GameObject,
  GameObjectCategory,
} from "../../../../common/models/game-object.model";

@Component({
  selector: "app-editor-toolbar",
  standalone: true,
  imports: [RouterLink],
  templateUrl: "./editor-toolbar.component.html",
  styleUrl: "./editor-toolbar.component.css",
})
export class EditorToolbarComponent {
  registry = inject(AssetRegistryService);
  mapRegistry = inject(MapRegistryService);

  activeTool = input.required<EditorTool>();
  selectedTextureId = input<string | null>(null);
  selectedObjectId = input<string | null>(null);
  currentSegments = input<number>(64);
  previewLod = input<number | null>(null);

  toolChange = output<EditorTool>();
  textureSelect = output<string>();
  objectSelect = output<string>();
  segmentsChange = output<number>();
  previewLodChange = output<number | null>();
  saveMesh = output<void>();
  mapLoad = output<string>();

  showSettings = signal(false);

  readonly tools: { id: EditorTool; label: string; icon: string }[] = [
    { id: "sculpt", label: "Sculpt", icon: "⛰️" },
    { id: "paint", label: "Paint", icon: "🎨" },
    { id: "spawn", label: "Spawn", icon: "📦" },
    { id: "spawner", label: "Spawner", icon: "🧿" },
    { id: "preview", label: "Preview", icon: "👁️" },
  ];

  readonly resolutions = [64, 128, 256];

  readonly categoryOrder: GameObjectCategory[] = [
    "static",
    "particle",
    "light",
  ];
  readonly categoryLabels: Record<GameObjectCategory, string> = {
    static: "📦 Static",
    particle: "✨ Particle",
    light: "💡 Light",
  };

  /** Group registry objects by category, then by subcategory. */
  readonly groupedObjects = computed(() => {
    const out: Array<{
      category: GameObjectCategory;
      subgroups: Array<{ subcategory: string; items: GameObject[] }>;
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
      out.push({
        category: cat,
        subgroups: Array.from(bySub.entries()).map(([subcategory, items]) => ({
          subcategory,
          items,
        })),
      });
    }
    return out;
  });

  /** Available preview LODs: powers-of-2 from 16 up to currentSegments */
  availableLods(): number[] {
    const seg = this.currentSegments();
    return [16, 32, 64, 128, 256].filter((n) => n <= seg && seg % n === 0);
  }
}
