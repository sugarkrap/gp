import { Component, inject, input, OnInit, signal } from '@angular/core';
import { GameBridgeService } from '../../../api/game-bridge.service';
import { InventoryAction, ModelIcon, UI } from '../../../api/game-api.types';
import {
   WEAPON,
   weapons,
} from '../../../gamescripts/definitions/weapon-registry';

export enum INVENTORY_MODE {
   ALWAYS_VISIBLE,
   ON_ITEM_CHANGE,
}

const INVENTORY_ICONS: Record<WEAPON, string> = {
   [WEAPON.EMPTY_HAND]: 'images/icons/hand.png',
   [WEAPON.MOP]: 'images/icons/tmp-mop.png',
};

@Component({
   selector: 'app-inventory-bar',
   templateUrl: './inventory-bar.component.html',
   styleUrls: ['./inventory-bar.component.scss'],
})
export class InventoryBarComponent implements OnInit {
   private readonly bridge = inject(GameBridgeService);
   // public readonly inventorySlotAmount = input<number>(4);
   public readonly inventoryMode = input<INVENTORY_MODE>(
      INVENTORY_MODE.ON_ITEM_CHANGE,
   );

   protected readonly lanternEquipped = signal<boolean>(false);
   protected readonly selectedItem = signal<WEAPON>(WEAPON.EMPTY_HAND);

   protected readonly INVENTORY_MODE = INVENTORY_MODE; // expose enum to template thanks cocopilot
   protected readonly INVENTORY_ICONS = INVENTORY_ICONS; // expose icons to template
   protected readonly INVENTORY_WEAPONS = Object.values(WEAPON); // get weapon list from enum
   protected readonly weapons = weapons;

   // that would be cool to simply take a Weapons instance and extract its content
   // but then what about other kind of game?
   // so for now, let's keep it simple lol

   ngOnInit(): void {
      this.bridge.stream$.subscribe(({ event, payload }) => {
         if (event === UI.INVENTORY) {
            // let's not steal other's event lol
            const { action, item: targetItem } = payload as {
               action: InventoryAction;
               item: string;
            };

            if (action === InventoryAction.CHANGE_ITEM) {
               this.selectedItem.set(targetItem as WEAPON);
            }
         }
      });
   }
}
