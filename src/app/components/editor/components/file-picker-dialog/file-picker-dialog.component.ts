import {
  Component,
  OnInit,
  computed,
  inject,
  input,
  output,
  signal,
} from "@angular/core";
import { FormsModule } from "@angular/forms";
import { MapRegistryService } from "../../../../common/services/map-registry.service";
import { AssetRegistryService } from "../../../../common/services/asset-registry.service";
import { ModelPreviewService } from "../../../../three/model-preview.service";
import type { GameObject } from "../../../../common/models/game-object.model";

export type FilePickerMode = "load" | "save" | "load-prop";

const FILE_TYPES = [".zip"] as const;

@Component({
  selector: "app-file-picker-dialog",
  standalone: true,
  imports: [FormsModule],
  templateUrl: "./file-picker-dialog.component.html",
  styleUrl: "./file-picker-dialog.component.css",
})
export class FilePickerDialogComponent implements OnInit {
  private mapRegistry = inject(MapRegistryService);
  protected readonly assetRegistry = inject(AssetRegistryService);
  private readonly previewSvc = inject(ModelPreviewService);

  mode = input.required<FilePickerMode>();
  initialName = input<string>("");

  confirm = output<string>();
  cancel = output<void>();

  protected readonly maps = this.mapRegistry.maps;
  protected readonly loading = this.mapRegistry.loading;
  protected readonly error = this.mapRegistry.error;
  protected readonly fileTypes = FILE_TYPES;

  /** Model objects only — used in "load-prop" mode. */
  protected readonly propObjects = computed(() =>
    this.assetRegistry
      .objects()
      .filter((o) => o.kind === "mesh" && o.type === "model" && o.modelUrl),
  );

  selectedName = signal("");
  fileType = signal<(typeof FILE_TYPES)[number]>(".zip");

  readonly title = computed(() => {
    if (this.mode() === "load-prop") return "Open Prop";
    return this.mode() === "load" ? "Open Map" : "Save Map As";
  });
  readonly confirmLabel = computed(() =>
    this.mode() === "load" || this.mode() === "load-prop" ? "Open" : "Save",
  );
  readonly canConfirm = computed(() => this.selectedName().trim().length > 0);

  ngOnInit(): void {
    this.selectedName.set(this.initialName());
    if (this.mode() !== "load-prop") void this.mapRegistry.refresh();
  }

  protected selectMap(name: string): void {
    this.selectedName.set(name);
  }

  protected selectProp(id: string): void {
    this.selectedName.set(id);
  }

  protected getPreviewUrl(obj: GameObject): string {
    if (obj.modelUrl) {
      const url = this.previewSvc.previews().get(obj.modelUrl);
      if (!url) this.previewSvc.request(obj.modelUrl);
      return url ?? obj.previewUrl ?? "";
    }
    return obj.previewUrl ?? "";
  }

  protected onConfirm(): void {
    const name = this.selectedName().trim();
    if (!name) return;
    this.confirm.emit(name);
  }

  protected onBackdropClick(event: MouseEvent): void {
    if ((event.target as HTMLElement).classList.contains("backdrop")) {
      this.cancel.emit();
    }
  }
}
