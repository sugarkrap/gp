import { Component, input, output } from "@angular/core";

@Component({
  selector: "app-context-menu",
  standalone: true,
  templateUrl: "./context-menu.component.html",
  styleUrl: "./context-menu.component.css",
})
export class ContextMenuComponent {
  x = input.required<number>();
  y = input.required<number>();

  edit = output<void>();
  delete = output<void>();
  close = output<void>();

  onBackdropClick(e: MouseEvent): void {
    this.close.emit();
  }
}
