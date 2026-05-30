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

export type FilePickerMode = "load" | "save";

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

  mode = input.required<FilePickerMode>();
  initialName = input<string>("");

  confirm = output<string>();
  cancel = output<void>();

  protected readonly maps = this.mapRegistry.maps;
  protected readonly loading = this.mapRegistry.loading;
  protected readonly error = this.mapRegistry.error;
  protected readonly fileTypes = FILE_TYPES;

  selectedName = signal("");
  fileType = signal<(typeof FILE_TYPES)[number]>(".zip");

  readonly title = computed(() =>
    this.mode() === "load" ? "Open Map" : "Save Map As",
  );
  readonly confirmLabel = computed(() =>
    this.mode() === "load" ? "Open" : "Save",
  );
  readonly canConfirm = computed(() => this.selectedName().trim().length > 0);

  ngOnInit(): void {
    this.selectedName.set(this.initialName());
    void this.mapRegistry.refresh();
  }

  protected selectMap(name: string): void {
    this.selectedName.set(name);
    if (this.mode() === "load") {
      // double-click to open handled separately; single click just selects
    }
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
