import { Component, input, output } from "@angular/core";

export interface ContextMenuItem {
  label: string;
  /** Value emitted on `select` when this item is clicked. */
  value: string;
  /** Renders in the danger style and separated from the items above it. */
  danger?: boolean;
}

/** Reusable right-click menu. Host supplies `items`; clicking emits `select`. */
@Component({
  selector: "app-context-menu",
  standalone: true,
  templateUrl: "./context-menu.component.html",
  styleUrl: "./context-menu.component.css",
})
export class ContextMenuComponent {
  x = input.required<number>();
  y = input.required<number>();
  items = input<ContextMenuItem[]>([]);

  select = output<string>();
  close = output<void>();
}
