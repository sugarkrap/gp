import {
   AnimateOptions,
   AnimationClipsFor,
   CONTROLLER_EVENT_TYPE,
   PLAYER_ACTION,
   ProceduralCameraOptions,
   UI,
   type ControllerEvent,
   type GameScript,
   type GameScriptAPI,
   type PreloadAPI,
} from '../api/game-api.types';
import bonesCamera from './definitions/bone-camera-registry.model';
import { WEAPON, weapons } from './definitions/weapon-registry';
import {
   fpsCarryAnimations,
   fpsCarryClips,
   playFPS,
   ROSE_CENTER_BONES,
} from './animations';

enum PlayerSpecialAction {
   WALK_CROUCH = `${PLAYER_ACTION.CROUCHING}${PLAYER_ACTION.WALKING}`,
   PICKUP = 'pickup',
}

export const animationsTPS: Partial<
   Record<PLAYER_ACTION | PlayerSpecialAction, AnimationClipsFor<'Rose FBX'>>
> = {
   [PLAYER_ACTION.IDLE]: 'Android Rest',
   [PLAYER_ACTION.CROUCHING]: 'Android Crouch Rest',
   [PLAYER_ACTION.WALKING]: 'Android Walk',
   [PLAYER_ACTION.JUMPING]: 'Android Jump',
   [PLAYER_ACTION.FALLING]: 'Android Jump',
   [PlayerSpecialAction.WALK_CROUCH]: 'Android Crouch Walk',
   [PlayerSpecialAction.PICKUP]: 'FPS picking up',
};

export class PlayerScript implements GameScript {
   private currentTPSAnimation: AnimationClipsFor<'Rose FBX'> | null = null;
   private currentWeapon: WEAPON = WEAPON.EMPTY_HAND; // this really shouldn't be here...
   /** Whether the lantern hangs from the left hand — fed by lantern.ts. */
   private lanternHeld = false;

   private get fpsIdleAnim(): AnimationClipsFor<'Rose FBX'> {
      return fpsCarryAnimations.free.idle;
   }

   animateForOthers(
      game: GameScriptAPI,
      animation: AnimationClipsFor<'Rose FBX'>,
      options?: AnimateOptions,
   ) {
      // game.animate('Rose FBX', animation, options);

      if (game.isConnected) {
         game.emitEvent('client:animationChange', {
            animation,
            options,
         });
      }
   }

   // Re-apply the layered FPS composition (see gamescripts/animations.ts)
   // for the current movement clip, weapon, and carry state. Empty hands are
   // composed like any other weapon.
   private playCurrentFPS(game: GameScriptAPI) {
      if (!this.currentTPSAnimation) return;
      playFPS(game, {
         tps: this.currentTPSAnimation,
         weapon: this.currentWeapon,
         lanternHeld: this.lanternHeld,
      });
   }

   // Weapon use (e.g. swinging the mop): same layered split but with the
   // weapon's action animation in the weapon slot instead of its idle pose.
   // Weapons without a use animation (empty hands) compose to nothing.
   private onPlayerWeaponUseStart(game: GameScriptAPI, weapon: WEAPON) {
      if (!this.currentTPSAnimation) return;
      playFPS(
         game,
         {
            tps: this.currentTPSAnimation,
            weapon,
            action: 'use',
            lanternHeld: this.lanternHeld,
         },
         {
            duration: 200,
            loop: true,
            mustCompleteOnce: true,
         },
      );
   }

   private onPlayerWeaponUse(game: GameScriptAPI, weapon: WEAPON) {
      // Gameplay tick hook only; animation state is controlled by
      // weaponUseStart (enter looping use) and weaponUseStop (return idle/equipped).
      void game;
      void weapon;
   }

   private onPlayerWeaponUseStop(game: GameScriptAPI, weapon: WEAPON) {
      void weapon; // composition reads this.currentWeapon
      this.playCurrentFPS(game);
   }

   onWeaponChange(game: GameScriptAPI, weapon: WEAPON) {
      // TODO: maybe weapons can manage the mounting logic? but at the same time... what if we want to animate... yeah nah this needs to stay for now
      // I'VE GOT IT! i want player.ts to be the consumer of a mount event, so it can animate, NOT the emitter!

      // this is where we would trigger weapon change animations, sounds, etc.
      this.currentWeapon = weapon;
      this.playCurrentFPS(game);
      if (weapons[weapon]?.model) {
         game.emitEvent('weapon:mount', {
            model: 'Rose FBX',
            weapon, // we may need the weapon to know which mount point to use
         });
      } else {
         game.emitEvent('weapon:unmount', {
            model: 'Rose FBX',
         });
      }
   }

   preload(game: PreloadAPI): void {
      game.loadModel('Rose FBX');

      game.loadAnimation('Rose FBX', [
         ...Object.values(animationsTPS),
         ...fpsCarryClips(), // free + lantern carry-slot clips
      ]);

      // now load the animations for weapons
      Object.values(weapons).forEach((weapon) => {
         if (weapon.animations.fpsIdle) {
            game.loadAnimation('Rose FBX', weapon.animations.fpsIdle);
         }
         if (weapon.animations.fpsUse) {
            game.loadAnimation('Rose FBX', weapon.animations.fpsUse);
         }
      });

      game.camera.create('playerCamera');
   }

   onLoad(game: GameScriptAPI): void {
      game.disableCrouchCamera(); // yeah won't work with our Rose
      game.camera.attachBone(
         'playerCamera',
         'Rose FBX/J_Bip_C_Head',
         bonesCamera['Rose FBX/J_Bip_C_Head'] as ProceduralCameraOptions,
      );
      game.set({
         'fps.controller': {
            model: 'Rose FBX',
            speed: 5,
            crouch: {
               speedMultiplier: 0.6,
            },
            weight: 9,
         },
         model: {
            'Rose FBX': {
               scale: [1, 1, 1],
            },
            'Rose FBX/J_Bip_C_Head': {
               visibility: {
                  visible: false,
                  shadow: true,
               },
            },
         },
         camera: 'playerCamera',
      });
      this.currentTPSAnimation = animationsTPS[PLAYER_ACTION.IDLE]!;
      this.animateForOthers(game, this.currentTPSAnimation);
      this.playCurrentFPS(game);

      // let's register our events
      game.onEvent<{ weapon: WEAPON }>('player:weaponChange', ({ weapon }) => {
         this.onWeaponChange(game, weapon);
      });

      game.onEvent<{ weapon: WEAPON }>(
         'player:weaponUseStart',
         ({ weapon }) => {
            this.onPlayerWeaponUseStart(game, weapon);
         },
      );

      game.onEvent<{ weapon: WEAPON }>('player:weaponUse', ({ weapon }) => {
         this.onPlayerWeaponUse(game, weapon);
      });

      game.onEvent<{ weapon: WEAPON }>('player:weaponUseStop', ({ weapon }) => {
         this.onPlayerWeaponUseStop(game, weapon);
      });

      game.onEvent('player:pickupLamp', () => {
         if (!this.currentTPSAnimation) return;
         const pickupAnim = animationsTPS[PlayerSpecialAction.PICKUP]!;
         const fpsIdle = this.fpsIdleAnim;
         game.animate(
            'Rose FBX',
            [this.currentTPSAnimation, fpsIdle, pickupAnim],
            {
               duration: 300,
               easing: 'bezier',
               mustCompleteOnce: true,
               loop: false,
               blending: {
                  [this.currentTPSAnimation]: { lowerBodyAnimation: true },
                  [fpsIdle]: { upperRightAnimation: true },
                  [pickupAnim]: {
                     upperLeftAnimation: true,
                     include: ROSE_CENTER_BONES,
                  },
               },
            },
         );
      });

      // lantern.ts owns the carried state and reports it here so the carry
      // slot switches between free hands and the holding-lantern clip.
      game.onEvent<{ held: boolean }>('lantern:held', ({ held }) => {
         this.lanternHeld = held;
         this.playCurrentFPS(game);
      });

      game.animate.onEvent(
         animationsTPS[PlayerSpecialAction.PICKUP]!,
         'PickupMarker',
         () => {
            // lantern.ts mounts the lamp and emits lantern:held synchronously,
            // so the refresh below already composes with the lantern clip.
            game.emitEvent('lamp:mount', { model: 'Rose FBX' });
            this.onPlayerWeaponUseStop(game, this.currentWeapon);
         },
      );
   }

   update(_game: GameScriptAPI): void {
      // per-frame logic here
   }

   onControllerEvent(
      event: ControllerEvent,
      game: GameScriptAPI,
   ): void | Promise<void> {
      if (event.type === CONTROLLER_EVENT_TYPE.ACTION_CHANGE) {
         let actionKey: PLAYER_ACTION | PlayerSpecialAction = event.action;
         if (event.isCrouching) {
            if (event.action === PLAYER_ACTION.WALKING) {
               actionKey = PlayerSpecialAction.WALK_CROUCH;
            }
         }

         const targetAnimation = animationsTPS[actionKey];
         if (targetAnimation) {
            this.animateForOthers(game, targetAnimation, {
               duration: 400,
               easing: 'bezier',
            });

            this.currentTPSAnimation = targetAnimation; // this... works but it isn't pretty
            this.playCurrentFPS(game);
         }
      }

      if (
         event.type === CONTROLLER_EVENT_TYPE.KEY_DOWN &&
         event.key === 'Tab'
      ) {
         game.emitEvent('dirt:displayOverlay');
      }
   }
}

export default PlayerScript;
