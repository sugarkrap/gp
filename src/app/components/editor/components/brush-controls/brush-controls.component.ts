import { Component, input, output } from "@angular/core";
import { BrushMode, BrushShape, PaintBrushType } from "../terrain-editor/terrain.types";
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
  brushShape = input<BrushShape>("round");
  canUndo = input<boolean>(false);
  canRedo = input<boolean>(false);
  /** When set to "decal", shows the Add Layer button. */
  paintBrushType = input<PaintBrushType | null>(null);
  /** When true, Strength slider and Round/Square shape buttons are disabled (decal-group selected). */
  decalGroupActive = input<boolean>(false);

  brushModeChange = output<BrushMode>();
  brushSizeChange = output<number>();
  brushStrengthChange = output<number>();
  brushShapeChange = output<BrushShape>();
  undo = output<void>();
  redo = output<void>();
  addDecalLayer = output<void>();

  readonly brushModes: { id: BrushMode; label: string }[] = [
    { id: "raise",   label: "▲ Raise" },
    { id: "lower",   label: "▼ Lower" },
    { id: "smooth",  label: "~ Smooth" },
    { id: "flatten", label: "⬜ Flatten" },
  ];

  readonly brushShapes: { id: BrushShape; label: string }[] = [
    { id: "round",  label: "● Round" },
    { id: "square", label: "■ Square" },
  ];
}
