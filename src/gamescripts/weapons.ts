// a player can equip stuff, that's my game lol
// but putting everything in player.ts would create a jumbo script
// so this here will manage the weapon selection state machine and
// maybe, just maybe, process some weapon logic

import {
   CONTROLLER_EVENT_TYPE,
   ControllerEvent,
   GameScript,
   GameScriptAPI,
   InventoryAction,
   UI,
} from '../api/game-api.types';

export enum WEAPON {
   EMPTY_HAND = 'empty_hand',
   MOP = 'mop',
}

const COOLDOWN = 500; // ms

class Weapons implements GameScript {
   // we may process the picking up action here too, unsure, we'll see
   // picking up is only available when current is null

   // oh right and multiplayer... maybe a distinct script simplified since we only need to
   // display actions? not process them? we'll see

   private current: WEAPON = WEAPON.EMPTY_HAND;
   private leftHandLantern = false; // this is going to be a hassle for the animation blending, and overall for animating from one state to another

   private cooldownTimer: ReturnType<typeof setTimeout> | null = null;

   private canSwitch() {
      return this.cooldownTimer === null;
   }

   private startCooldown() {
      this.cooldownTimer = setTimeout(() => {
         this.cooldownTimer = null;
      }, COOLDOWN);
   }

   private changeToWeapon(game: GameScriptAPI, weapon: WEAPON) {
      if (this.canSwitch()) {
         this.current = weapon;

         game.output(UI.INVENTORY, {
            action: InventoryAction.CHANGE_ITEM,
            item: this.current,
         });

         this.startCooldown();

         console.log('Current weapon:', this.current);
         game.emitEvent('player:weaponChange', { weapon: this.current });
      }
   }

   private cycleWeapon(game: GameScriptAPI, direction: 1 | -1) {
      if (this.canSwitch()) {
         const weapons = Object.values(WEAPON);

         const currentIndex = weapons.indexOf(this.current);
         const nextIndex =
            (currentIndex + direction + weapons.length) % weapons.length;
         this.current = weapons[nextIndex];

         this.changeToWeapon(game, this.current);
      }
   }

   update(): void {}

   onControllerEvent(event: ControllerEvent, game: GameScriptAPI): void {
      if (
         event.type === CONTROLLER_EVENT_TYPE.MOUSE_WHEEL_SCROLL &&
         event.wheelDelta!.y! < 0
      ) {
         // here, we'll go for the previous
         this.cycleWeapon(game, -1);
      } else if (
         event.type === CONTROLLER_EVENT_TYPE.MOUSE_WHEEL_SCROLL &&
         event.wheelDelta!.y! > 0
      ) {
         // here, we'll go for the next
         this.cycleWeapon(game, 1);
      }

      console.log('Controller event:', event.key);

      if (
         event.type === CONTROLLER_EVENT_TYPE.KEY_UP &&
         event.key === 'Digit1'
      ) {
         // we really need an input manager
         this.changeToWeapon(game, WEAPON.EMPTY_HAND);
      }

      if (
         event.type === CONTROLLER_EVENT_TYPE.KEY_UP &&
         event.key === 'Digit2'
      ) {
         this.changeToWeapon(game, WEAPON.MOP);
      }
   }
}

export default Weapons;
