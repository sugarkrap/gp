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
   ModelName,
   PropAPI,
   SpawnedProp,
   UI,
} from '../api/game-api.types';

export enum WEAPON {
   EMPTY_HAND = 'empty_hand',
   MOP = 'mop',
}

const WEAPON_MODEL: Partial<Record<WEAPON, ModelName>> = {
   [WEAPON.MOP]: 'Mop',
};

const COOLDOWN = 150; // ms

class Weapons implements GameScript {
   private weaponModelRegistry = new Map<WEAPON, SpawnedProp>();
   // we may process the picking up action here too, unsure, we'll see
   // picking up is only available when current is null

   // oh right and multiplayer... maybe a distinct script simplified since we only need to
   // display actions? not process them? we'll see

   private current: WEAPON = WEAPON.EMPTY_HAND;
   private mountedProp: SpawnedProp | null = null;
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

   private onWeaponMountRequest(
      game: GameScriptAPI,
      weapon: WEAPON,
      model: string,
   ) {
      if (weapon === WEAPON.EMPTY_HAND) {
         // no-op, it should be an unmount request
      } else {
         // here we mount the thing
         const prop = this.weaponModelRegistry.get(weapon)!;

         prop.mountTo(model, {
            targetMountPointName: 'Mop too big',
            position: [-0.22, 0.055, 0.191],
            rotation: [0, -5, 53],
            scale: [0.5, 0.5, 0.5],
         });

         this.mountedProp = prop;
      }
   }

   private onWeaponUnmountRequest() {
      const prop = this.mountedProp;
      if (prop) {
         prop.unmount();
         this.mountedProp = null;
         prop.set('position', { x: 0, y: 0, z: -100 }); // back to the shadow realm
      }
   }

   async onLoad(game: GameScriptAPI): Promise<void> {
      await Promise.all(
         Object.keys(WEAPON_MODEL).map(async (weapon) => {
            const modelName = WEAPON_MODEL[weapon as WEAPON]!;
            const prop = await game.prop.spawn(modelName, {
               position: { x: 0, y: 0, z: -100 },
               collision: false,
            });
            this.weaponModelRegistry.set(weapon as WEAPON, prop);
         }),
      );

      // we may want to listen to player:weaponChange event here instead of player.ts, we'll see
      game.onEvent<{ weapon: WEAPON; model: string }>(
         'weapon:mount',
         ({ weapon, model }) => {
            this.onWeaponMountRequest(game, weapon, model);
         },
      );

      game.onEvent('weapon:unmount', () => {
         this.onWeaponUnmountRequest();
      });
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

      if (event.type === CONTROLLER_EVENT_TYPE.MOUSE_DOWN) {
         // this is where we have the fun, but let's debug first
         console.log('Mouse down event:', event);
         game.emitEvent('weapon:use', { weapon: this.current });
         // then we'll have to cooldown etc
      }
   }
}

export default Weapons;
