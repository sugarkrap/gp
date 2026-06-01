import { Component, input, output } from "@angular/core";
import type { GizmoMode } from "../terrain-editor/terrain.types";

/**
 * Reusable Move / Rotate / Scale gizmo-mode selector.
 *
 * Presentational only: it renders the current `mode` and emits `modeChange` on
 * click. State lives with the host (e.g. a signal also driven by the Tab cycle),
 * so the buttons stay in sync however the mode changes.
 *
 * Pass `disable` to hide specific mode buttons (e.g. `['scale']` for tools
 * where scale is not meaningful).
 */
@Component({
  selector: "app-gizmo-selector",
  standalone: true,
  template: `
    <div class="gizmo-modes">
      @if (!disable().includes("translate")) {
        <button
          [class.active]="mode() === 'translate'"
          (click)="modeChange.emit('translate')">
          ↔ Move
        </button>
      }
      @if (!disable().includes("rotate")) {
        <button
          [class.active]="mode() === 'rotate'"
          (click)="modeChange.emit('rotate')">
          ⟳ Rotate
        </button>
      }
      @if (!disable().includes("scale")) {
        <button
          [class.active]="mode() === 'scale'"
          (click)="modeChange.emit('scale')">
          ⤢ Scale
        </button>
      }
    </div>
  `,
  styleUrl: "./gizmo-selector.component.css",
})
export class GizmoSelectorComponent {
  mode = input<GizmoMode>("translate");
  modeChange = output<GizmoMode>();
  /** List of mode names to hide from the selector. */
  disable = input<GizmoMode[]>([]);
}
