import { Component, input, output } from "@angular/core";

@Component({
  selector: "app-dialog",
  standalone: true,
  templateUrl: "./dialog.component.html",
  styleUrl: "./dialog.component.scss",
})
export class DialogComponent {
  readonly title  = input<string>("");
  readonly width  = input<string>("320px");
  readonly height = input<string | null>(null);
  readonly zIndex = input<number>(1000);
  readonly role   = input<string>("dialog");

  readonly close = output<void>();

  protected onBackdropClick(e: MouseEvent): void {
    if ((e.target as HTMLElement).classList.contains("dialog-backdrop")) {
      this.close.emit();
    }
  }
}
