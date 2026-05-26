import { Component, computed, input } from "@angular/core";

@Component({
  selector: "app-loading-overlay",
  standalone: true,
  templateUrl: "./loading-overlay.component.html",
  styleUrl: "./loading-overlay.component.css",
})
export class LoadingOverlayComponent {
  /** null = hidden. 0–100 = visible with progress bar. */
  progress = input<number | null>(null);

  visible = computed(() => this.progress() !== null);
  pct = computed(() => Math.round(this.progress() ?? 0));
}
