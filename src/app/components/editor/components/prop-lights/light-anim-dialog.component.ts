import { Component, computed, input, output } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { DialogComponent } from "../../../shared/dialog/dialog.component";
import { ValueSliderComponent } from "../value-slider/value-slider.component";
import type { IntensityAnimation, PropLight } from "../../../../common/models/prop-light.model";

@Component({
  selector: "app-light-anim-dialog",
  standalone: true,
  imports: [DialogComponent, FormsModule, ValueSliderComponent],
  templateUrl: "./light-anim-dialog.component.html",
  styleUrl: "./light-anim-dialog.component.scss",
})
export class LightAnimDialogComponent {
  readonly light = input.required<PropLight>();

  readonly change = output<Partial<PropLight>>();
  readonly close  = output<void>();

  protected readonly animation = computed<IntensityAnimation>(
    () => this.light().intensityAnimation ?? 'none',
  );

  protected readonly animMin = computed<number>(
    () => this.light().intensityAnimMin ?? 0,
  );

  protected readonly animMax = computed<number>(
    () => this.light().intensityAnimMax ?? +(this.light().intensity * 2.5).toFixed(2),
  );

  protected readonly animSpeed = computed<number>(
    () => this.light().intensityAnimSpeed ?? 1.0,
  );

  protected onAnimationChange(value: string): void {
    const anim = value as IntensityAnimation;
    const patch: Partial<PropLight> = { intensityAnimation: anim };
    // Seed defaults when switching to an animation for the first time.
    if (anim !== 'none' && this.light().intensityAnimMax === undefined) {
      patch.intensityAnimMin   = 0;
      patch.intensityAnimMax   = +(this.light().intensity * 2.5).toFixed(2);
      patch.intensityAnimSpeed = 1.0;
    }
    this.change.emit(patch);
  }

  protected setMin(v: number): void   { this.change.emit({ intensityAnimMin:   v }); }
  protected setMax(v: number): void   { this.change.emit({ intensityAnimMax:   v }); }
  protected setSpeed(v: number): void { this.change.emit({ intensityAnimSpeed: v }); }
}
