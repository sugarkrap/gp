import { Component, inject, computed } from "@angular/core";
import { GameBridgeService } from "../../../../api/game-bridge.service";
import { toSignal } from "@angular/core/rxjs-interop";
import { UI } from "../../../../api/game-api.types";
import { filter, map } from "rxjs";
import { IconComponent } from "../../shared/icon/icon.component";

export enum CROSSHAIR {
  DEFAULT = "default",
  INTERACTIVE = "interactive",
  SNEAK = "sneak",
  HIDDEN = "hidden",
}

@Component({
  selector: "app-crosshair",
  standalone: true,
  imports: [IconComponent],
  templateUrl: "./crosshair.component.html",
  styleUrl: "./crosshair.component.css",
})
export class CrosshairComponent {
  private readonly bridge = inject(GameBridgeService);
  protected readonly CROSSHAIR = CROSSHAIR;

  private readonly _type = toSignal(
    this.bridge.stream$.pipe(
      filter((evt) => evt.event === UI.CROSSHAIR),
      map((evt) => evt.payload as CROSSHAIR),
    ),
    { initialValue: CROSSHAIR.DEFAULT },
  );

  private readonly _crouching = toSignal(
    this.bridge.stream$.pipe(
      filter((evt) => evt.event === UI.CROUCH),
      map((evt) => evt.payload as boolean),
    ),
    { initialValue: false },
  );

  protected readonly crosshair = computed(() => {
    const type = this._type();
    if (type === CROSSHAIR.DEFAULT && this._crouching()) return CROSSHAIR.SNEAK;
    return type;
  });
}
