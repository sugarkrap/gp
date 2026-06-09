import {
  Component,
  computed,
  inject,
  input,
  output,
  signal,
} from "@angular/core";
import { AssetRegistryService } from "../../../../common/services/asset-registry.service";
import type { PrefabConnectingPoint, PrefabObject } from "../../../../common/models/prefab.model";
import type { GizmoMode } from "../scene-panel/scene-panel.component";
import { ValueSliderComponent } from "../value-slider/value-slider.component";

@Component({
  selector: "app-prefab-panel",
  standalone: true,
  imports: [ValueSliderComponent],
  templateUrl: "./prefab-panel.component.html",
  styleUrl: "./prefab-panel.component.css",
})
export class PrefabPanelComponent {
  private readonly registry = inject(AssetRegistryService);

  objects = input<PrefabObject[]>([]);
  connectingPoints = input<PrefabConnectingPoint[]>([]);
  selectedId = input<string | null>(null);
  gizmoMode = input<GizmoMode>("translate");
  prefabName = input<string>("");
  saving = input<boolean>(false);

  nameChange = output<string>();
  selectObject = output<string | null>();
  removeObject = output<string>();
  removeConnectingPoint = output<string>();
  gizmoModeChange = output<GizmoMode>();
  saveClick = output<void>();
  exitClick = output<void>();

  readonly objectsOpen = signal(true);
  readonly cpsOpen = signal(true);

  readonly selectedObject = computed(() =>
    this.objects().find((o) => o.id === this.selectedId()) ?? null,
  );

  defName(defId: string): string {
    return this.registry.objects().find((o) => o.id === defId)?.name ?? defId;
  }

  onObjectClick(id: string): void {
    this.selectObject.emit(this.selectedId() === id ? null : id);
  }
}
