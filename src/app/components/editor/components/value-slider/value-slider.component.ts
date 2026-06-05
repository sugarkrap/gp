import { Component, input, output } from "@angular/core";

/**
 * Shared Mac OS 9 Platinum range slider — label, purple track/thumb, value
 * readout, and mouse-wheel adjustment. Used by brush controls and the scene panel.
 */
@Component({
  selector: "app-value-slider",
  standalone: true,
  templateUrl: "./value-slider.component.html",
  styleUrl: "./value-slider.component.css",
})
export class ValueSliderComponent {
  label = input<string>("");
  value = input<number>(0);
  min = input<number>(0);
  max = input<number>(1);
  step = input<number>(0.05);
  /** Decimal places shown in the readout (and used to round wheel steps). */
  decimals = input<number>(1);
  disabled = input<boolean>(false);

  valueChange = output<number>();

  private clamp(v: number): number {
    const r = Math.max(this.min(), Math.min(this.max(), v));
    return +r.toFixed(this.decimals());
  }

  onInput(e: Event): void {
    if (this.disabled()) return;
    this.valueChange.emit(+(e.target as HTMLInputElement).value);
  }

  onWheel(e: WheelEvent): void {
    e.preventDefault();
    if (this.disabled()) return;
    const dir = e.deltaY < 0 ? 1 : -1;
    this.valueChange.emit(this.clamp(this.value() + dir * this.step()));
  }

  display(): string {
    return this.value().toFixed(this.decimals());
  }
}
