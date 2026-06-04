import { Component, input, output } from "@angular/core";
import { DialogComponent } from "../../../shared/dialog/dialog.component";

@Component({
  selector: "app-preview-dialog",
  standalone: true,
  imports: [DialogComponent],
  templateUrl: "./preview-dialog.component.html",
  styleUrl: "./preview-dialog.component.scss",
})
export class PreviewDialogComponent {
  availableLods   = input<number[]>([]);
  currentLod      = input<number | null>(null);
  currentSegments = input<number>(64);

  lodChange = output<number | null>();
  cancelled = output<void>();
}
