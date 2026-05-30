import { Component, input, output } from "@angular/core";
import { BrushMode } from "../terrain-editor/terrain.types";
import { ValueSliderComponent } from "../value-slider/value-slider.component";

/**
 * Shared brush controls — mode buttons (optional), size & strength sliders with
 * mouse-wheel adjustment, and undo/redo. Reused by the Sculpt and Paint panels.
 */
@Component({
  selector: "app-brush-controls",
  standalone: true,
  imports: [ValueSliderComponent],
  templateUrl: "./brush-controls.component.html",
  styleUrl: "./brush-controls.component.css",
})
export class BrushControlsComponent {
  /** Show the raise/lower/smooth/flatten buttons (sculpt only). */
  showModes = input<boolean>(false);
  brushMode = input<BrushMode>("raise");
  brushSize = input<number>(4);
  brushStrength = input<number>(0.5);
  canUndo = input<boolean>(false);
  canRedo = input<boolean>(false);

  brushModeChange = output<BrushMode>();
  brushSizeChange = output<number>();
  brushStrengthChange = output<number>();
  undo = output<void>();
  redo = output<void>();

  readonly brushModes: { id: BrushMode; label: string }[] = [
    { id: "raise",   label: "▲ Raise" },
    { id: "lower",   label: "▼ Lower" },
    { id: "smooth",  label: "~ Smooth" },
    { id: "flatten", label: "⬜ Flatten" },
  ];
}
