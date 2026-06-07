import {
   AnimateOptions,
   AnimationClipsFor,
   CONTROLLER_EVENT_TYPE,
   PLAYER_ACTION,
   UI,
   type ControllerEvent,
   type GameScript,
   type GameScriptAPI,
   type PreloadAPI,
} from '../api/game-api.types';
import { WEAPON } from './weapons';

enum PlayerSpecialAction {
   WALK_CROUCH = `${PLAYER_ACTION.CROUCHING}${PLAYER_ACTION.WALKING}`,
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
};

export class PlayerScript implements GameScript {
   private wasCrouching = false;
   private currentTPSAnimation: AnimationClipsFor<'Rose FBX'> | null = null;
   private currentWeapon: WEAPON = WEAPON.EMPTY_HAND;

   private animationsFPS: Partial<
      Record<PLAYER_ACTION, AnimationClipsFor<'Rose FBX'>>
   > = {
      [PLAYER_ACTION.IDLE]: 'FPS idle 3',
   };

   private rightHandAnimationsFPS: Partial<
      Record<WEAPON, AnimationClipsFor<'Rose FBX'>>
   > = {
      [WEAPON.MOP]: 'FPS right arm mop idle',
   };

   private rightHandActionAnimationsFPS: Partial<
      Record<WEAPON, AnimationClipsFor<'Rose FBX'>>
   > = {
      [WEAPON.MOP]: 'FPS right arm mop action',
   };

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

   playFPSIdle(game: GameScriptAPI) {
      if (!this.currentTPSAnimation) return;
      const targetFPSAnimation = this.animationsFPS[
         PLAYER_ACTION.IDLE
      ] as string;
      game.animate('Rose FBX', [this.currentTPSAnimation, targetFPSAnimation], {
         duration: 400,
         easing: 'bezier',
         lazyApply: true,
         blending: {
            [this.currentTPSAnimation]: { lowerBodyAnimation: true },
            [targetFPSAnimation]: {
               upperBodyAnimation: true,
            },
         },
      });
   }

   private playFPSEquipped(game: GameScriptAPI, weapon: WEAPON) {
      const targetFPSAnimation = this.rightHandAnimationsFPS[weapon];
      if (targetFPSAnimation && this.currentTPSAnimation) {
         game.animate(
            'Rose FBX',
            [this.currentTPSAnimation, targetFPSAnimation],
            {
               duration: 400,
               easing: 'bezier',
               lazyApply: true,
               blending: {
                  [this.currentTPSAnimation]: { lowerBodyAnimation: true },
                  [targetFPSAnimation]: {
                     upperBodyAnimation: true,
                  }, // the lantern will also live here
               },
            },
         );
      }
   }

   private playFPSEquippedAction(game: GameScriptAPI, weapon: WEAPON) {
      const targetFPSAnimation = this.rightHandActionAnimationsFPS[weapon];
      if (targetFPSAnimation && this.currentTPSAnimation) {
         game.animate(
            'Rose FBX',
            [this.currentTPSAnimation, targetFPSAnimation],
            {
               duration: 200,
               easing: 'bezier',
               lazyApply: true,
               blending: {
                  [this.currentTPSAnimation]: { lowerBodyAnimation: true },
                  [targetFPSAnimation]: {
                     upperBodyAnimation: true,
                  }, // the lantern will also live here
               },
            },
         );
      }
   } // there must be a better way...

   onWeaponChange(game: GameScriptAPI, weapon: WEAPON) {
      // this is where we would trigger weapon change animations, sounds, etc.
      if (weapon === WEAPON.EMPTY_HAND) {
         this.playFPSIdle(game);
         game.emitEvent('weapon:unmount', {
            model: 'Rose FBX',
         });
      } else {
         this.playFPSEquipped(game, weapon);
         game.emitEvent('weapon:mount', {
            model: 'Rose FBX',
            weapon, // we may need the weapon to know which mount point to use
         });
      }
      this.currentWeapon = weapon;
   }

   preload(game: PreloadAPI): void {
      game.loadModel('Rose FBX');
      game.loadAnimation('Rose FBX', [
         ...Object.values(animationsTPS),
         ...Object.values(this.animationsFPS),
         ...Object.values(this.rightHandAnimationsFPS),
         ...Object.values(this.rightHandActionAnimationsFPS),
      ]);

      game.camera.create('playerCamera');
   }

   onLoad(game: GameScriptAPI): void {
      game.disableCrouchCamera(); // yeah won't work with our Rose
      game.camera.attachBone('playerCamera', 'Rose FBX/J_Bip_C_Head', {
         // Position and quaternion from Rose FBX.collision.json "head" camera, in bone-local space.
         position: [0.0054, 0.0251, -0.1157], // this will become a const i swear
         quaternion: [
            -0.0010991650307090326, -0.8616867118065731, 0.00047766275877838876,
            0.5074392321948511,
         ],
      });
      game.set({
         'fps.controller': {
            model: 'Rose FBX',
            speed: 5,
            crouch: {
               speedMultiplier: 0.6,
            },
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
      this.playFPSIdle(game);

      // let's register our events
      game.onEvent<{ weapon: WEAPON }>('player:weaponChange', ({ weapon }) => {
         this.onWeaponChange(game, weapon);
      });

      game.onEvent<{ weapon: WEAPON }>('weapon:use', ({ weapon }) => {
         this.playFPSEquippedAction(game, weapon);
      });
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

            this.currentTPSAnimation = targetAnimation;
            if (this.currentWeapon !== WEAPON.EMPTY_HAND) {
               this.playFPSEquipped(game, this.currentWeapon);
            } else {
               this.playFPSIdle(game);
            }
         }
      }

      if (event.type === CONTROLLER_EVENT_TYPE.MOUSE_DOWN) {
         const controller = game.get('fps.controller');

         game.decalMap.apply(
            'Layer 2',
            {
               position: controller.get('position'),
               quaternion: controller.get('quaternion'),
            },
            {
               strength: 0.8,
               size: 0.5,
               distanceLimit: 3,
            },
         );
      }
   }
}

export default PlayerScript;
