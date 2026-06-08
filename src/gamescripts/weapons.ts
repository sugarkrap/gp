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
import { WEAPON, weapons } from './definitions/weapon-registry';

const WEAPON_SWITCH_COOLDOWN = 150; // ms
const MOP_STEP = 5;

enum MopTextures {
   CLEAN = 'mop_clean',
   SLIGHTLY_DIRTY = 'mop_slightly_dirty',
   DIRTY = 'mop_dirty',
   VERY_DIRTY = 'mop_very_dirty',
}

class Weapons implements GameScript {
   private weaponModelRegistry = new Map<WEAPON, SpawnedProp>();
   // we may process the picking up action here too, unsure, we'll see
   // picking up is only available when current is null

   // oh right and multiplayer... maybe a distinct script simplified since we only need to
   // display actions? not process them? we'll see

   private current: WEAPON = WEAPON.EMPTY_HAND;
   private mountedProp: SpawnedProp | null = null;
   private leftHandLantern = false; // this is going to be a hassle for the animation blending, and overall for animating from one state to another

   private switchCooldownTimer: ReturnType<typeof setTimeout> | null = null;
   private actionCooldownTimer: ReturnType<typeof setTimeout> | null = null;
   private isPrimaryActionHeld = false;

   private mopDirtiness = 0; // just an example of a weapon state, this is going to be fun to manage - oi thank you copilot you lad
   private mopCurrentTexture: MopTextures = MopTextures.CLEAN;
   private mopTextureRegistry = new Map<
      MopTextures,
      CanvasRenderingContext2D
   >();

   private canSwitch() {
      return this.switchCooldownTimer === null;
   }

   private startCooldown() {
      this.switchCooldownTimer = setTimeout(() => {
         this.switchCooldownTimer = null;
      }, WEAPON_SWITCH_COOLDOWN);
   }

   private prepareMopTextures(game: GameScriptAPI) {
      const prop = this.weaponModelRegistry.get(WEAPON.MOP);
      if (prop) {
         const context = prop.get('texture', 'sponge');
         if (context) {
            const canvas = context.canvas;

            Object.values(MopTextures)
               .filter((texture) => texture !== MopTextures.CLEAN)
               .forEach((texture) => {
                  const textureCanvas = document.createElement('canvas');
                  textureCanvas.width = canvas.width;
                  textureCanvas.height = canvas.height;

                  const textureContext = textureCanvas.getContext('2d')!;
                  textureContext.drawImage(canvas, 0, 0);

                  textureContext.fillStyle = 'rgba(238, 83, 83, 0.25)';
                  textureContext.fillRect(0, 0, canvas.width, canvas.height);
                  this.mopTextureRegistry.set(texture, textureContext);
               }); // this should be baked into the model ideally, but like copilot is saying, for now it's fair game
         }
      }
   }

   private changeMopTexture(game: GameScriptAPI, texture: MopTextures) {
      const prop = this.weaponModelRegistry.get(WEAPON.MOP);
      if (prop) {
         const newTexture = this.mopTextureRegistry.get(texture);
         if (newTexture) {
            prop.set('texture', 'sponge', newTexture);

            this.mopCurrentTexture = texture;
         }
      }
   }

   private changeToWeapon(game: GameScriptAPI, weapon: WEAPON) {
      if (this.canSwitch()) {
         this.stopWeaponActionLoop();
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

   private startWeaponAction(game: GameScriptAPI) {
      game.emitEvent('player:weaponUseStart', { weapon: this.current });
   }

   private stopWeaponActionLoop() {
      this.isPrimaryActionHeld = false;
      if (this.actionCooldownTimer) {
         clearTimeout(this.actionCooldownTimer);
         this.actionCooldownTimer = null;
      }
   }

   private performWeaponAction(game: GameScriptAPI) {
      game.emitEvent('player:weaponUse', { weapon: this.current });

      switch (this.current) {
         case WEAPON.EMPTY_HAND:
            console.log('Performing empty hand action');
            break;
         case WEAPON.MOP:
            game
               .call<boolean>('dirt', 'clean')
               .then((hadDirt) => {
                  if (!hadDirt) {
                     console.log('No dirt cleaned');
                     return;
                  }
                  console.log('dirty!');

                  this.mopDirtiness += MOP_STEP;
                  if (this.mopDirtiness >= 100) {
                     this.mopDirtiness = 100;
                  }

                  if (this.mopDirtiness < 20) {
                     this.changeMopTexture(game, MopTextures.CLEAN);
                  } else if (this.mopDirtiness < 50) {
                     this.changeMopTexture(game, MopTextures.SLIGHTLY_DIRTY);
                  } else if (this.mopDirtiness < 80) {
                     this.changeMopTexture(game, MopTextures.DIRTY);
                  } else {
                     this.changeMopTexture(game, MopTextures.VERY_DIRTY);
                  }
               })
               .catch((err) => {
                  console.warn('[weapons] dirt.clean failed:', err);
               });
            break;
      }
   }

   private startWeaponActionLoop(game: GameScriptAPI) {
      if (this.actionCooldownTimer) return;

      this.startWeaponAction(game);

      const getCooldownMs = () => {
         const weaponCooldown = weapons[this.current]?.cooldown;
         if (weaponCooldown?.type !== 'time') return 0;
         return weaponCooldown.duration ?? 0;
      };

      const run = () => {
         if (!this.isPrimaryActionHeld) {
            this.actionCooldownTimer = null;
            return;
         }

         this.performWeaponAction(game);

         const cooldownMs = getCooldownMs();
         if (cooldownMs > 0) {
            this.startWeaponAction(game);
            this.actionCooldownTimer = setTimeout(run, cooldownMs);
         } else {
            this.actionCooldownTimer = null;
         }
      };

      const initialCooldownMs = getCooldownMs();
      if (initialCooldownMs > 0) {
         this.actionCooldownTimer = setTimeout(run, initialCooldownMs);
      } else {
         run();
      }
   }

   async onLoad(game: GameScriptAPI): Promise<void> {
      await Promise.all(
         Object.keys(weapons).map(async (weapon) => {
            const modelName = weapons[weapon as WEAPON]!.model;
            const prop = await game.prop.spawn(modelName, {
               position: { x: 0, y: 0, z: -100 },
               collision: false,
            });
            this.weaponModelRegistry.set(weapon as WEAPON, prop);
         }),
      );

      this.prepareMopTextures(game);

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
         if (event.mouse?.press.indexOf(0) !== -1) {
            // left click, we really need an input manager lol
            console.log('Left click detected');
            this.isPrimaryActionHeld = true;
            this.startWeaponActionLoop(game);
         }
         // then we'll have to cooldown etc
      }

      if (event.type === CONTROLLER_EVENT_TYPE.MOUSE_UP) {
         const isPrimaryStillPressed = event.mouse?.press.includes(0) ?? false;
         if (!isPrimaryStillPressed) {
            this.stopWeaponActionLoop();
         }
      }
   }
}

export default Weapons;
