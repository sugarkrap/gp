import { Component, input, output } from "@angular/core";
import type { GizmoMode } from "../terrain-editor/terrain.types";

/**
 * Reusable Move / Rotate / Scale gizmo-mode selector.
 *
 * Presentational only: it renders the current `mode` and emits `modeChange` on
 * click. State lives with the host (e.g. a signal also driven by the Tab cycle),
 * so the buttons stay in sync however the mode changes.
 */
@Component({
  selector: "app-gizmo-selector",
  standalone: true,
  template: `
    <div class="gizmo-modes">
      <button [class.active]="mode() === 'translate'" (click)="modeChange.emit('translate')">↔ Move</button>
      <button [class.active]="mode() === 'rotate'" (click)="modeChange.emit('rotate')">⟳ Rotate</button>
      <button [class.active]="mode() === 'scale'" (click)="modeChange.emit('scale')">⤢ Scale</button>
    </div>
  `,
  styleUrl: "./gizmo-selector.component.css",
})
export class GizmoSelectorComponent {
  mode = input<GizmoMode>("translate");
  modeChange = output<GizmoMode>();
}
