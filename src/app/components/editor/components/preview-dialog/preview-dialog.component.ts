import { Component, input, output } from "@angular/core";

@Component({
  selector: "app-preview-dialog",
  standalone: true,
  templateUrl: "./preview-dialog.component.html",
  styleUrl: "./preview-dialog.component.css",
})
export class PreviewDialogComponent {
  availableLods = input<number[]>([]);
  currentLod = input<number | null>(null);
  currentSegments = input<number>(64);

  lodChange = output<number | null>();
  cancelled = output<void>();

  onBackdropClick(e: MouseEvent): void {
    if ((e.target as HTMLElement).classList.contains("backdrop")) {
      this.cancelled.emit();
    }
  }
}
