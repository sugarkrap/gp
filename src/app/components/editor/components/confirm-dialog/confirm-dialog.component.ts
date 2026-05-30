import { Component, input, output } from "@angular/core";

@Component({
  selector: "app-confirm-dialog",
  standalone: true,
  templateUrl: "./confirm-dialog.component.html",
  styleUrl: "./confirm-dialog.component.css",
})
export class ConfirmDialogComponent {
  title = input<string>("Confirm");
  message = input<string>("");
  confirmLabel = input<string>("OK");
  destructive = input<boolean>(false);

  confirmed = output<void>();
  cancelled = output<void>();

  onBackdropClick(e: MouseEvent): void {
    if ((e.target as HTMLElement).classList.contains("backdrop")) {
      this.cancelled.emit();
    }
  }
}
