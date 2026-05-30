import { Component, input, output, signal } from "@angular/core";
import { FormsModule } from "@angular/forms";

@Component({
  selector: "app-import-dialog",
  standalone: true,
  imports: [FormsModule],
  templateUrl: "./import-dialog.component.html",
  styleUrl: "./import-dialog.component.css",
})
export class ImportDialogComponent {
  fileName = input.required<string>();
  previewUrl = input<string | null>(null);
  canSimplify = input<boolean>(false);

  cancelled = output<void>();
  confirmed = output<{ name: string; simplify: boolean }>();

  readonly name = signal("");
  readonly simplify = signal(true);

  ngOnInit(): void {
    // default name is filename without extension
    const base = this.fileName().replace(/\\.[^.]+$/, "");
    this.name.set(base);
  }

  onBackdropClick(e: MouseEvent): void {
    if ((e.target as HTMLElement).classList.contains("backdrop")) {
      this.cancelled.emit();
    }
  }

  onConfirm(): void {
    this.confirmed.emit({ name: this.name().trim() || this.fileName(), simplify: this.simplify() });
  }
}
