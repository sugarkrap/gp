import { Component, inject, computed, signal } from '@angular/core';
import { GameBridgeService } from '../../../../api/game-bridge.service';
import { toSignal } from '@angular/core/rxjs-interop';
import { UI } from '../../../../api/game-api.types';
import { filter, map } from 'rxjs';
import { IconComponent } from '../../shared/icon/icon.component';

export enum CROSSHAIR {
   DEFAULT = 'default',
   INTERACTIVE = 'interactive',
   SNEAK = 'sneak',
   HIDDEN = 'hidden',
}

export enum Action {
   SHOW_TOOLTIP = 'SHOW_TOOLTIP',
   HIDE_TOOLTIP = 'HIDE_TOOLTIP',
}

@Component({
   selector: 'app-crosshair',
   standalone: true,
   imports: [IconComponent],
   templateUrl: './crosshair.component.html',
   styleUrl: './crosshair.component.css',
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

   protected readonly tooltipText = signal<string | null>(null);

   protected readonly crosshair = computed(() => {
      const type = this._type();
      if (type === CROSSHAIR.DEFAULT && this._crouching())
         return CROSSHAIR.SNEAK;
      return type;
   });

   ngOnInit() {
      this.bridge.stream$
         .pipe(filter((event) => event.event === UI.CROSSHAIR))
         .subscribe((event) => {
            const payload = event.payload as {
               action: Action;
               text?: string;
            };

            if (payload.action === Action.SHOW_TOOLTIP) {
               this.tooltipText.set(payload.text || 'Press E to interact');
            } else if (payload.action === Action.HIDE_TOOLTIP) {
               this.tooltipText.set(null);
            }
         });
   }
}
