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

// Glob pattern that matches Rose FBX's centre-chain bones (J_Bip_C_*):
// Spine, Chest, UpperChest, Neck, Head.  Combined with upperLeftAnimation
// this gives us "full upper body minus the right arm" from a single clip.
const ROSE_CENTER_BONES = ['J_Bip_C_*'];

export class PlayerScript implements GameScript {
   private currentTPSAnimation: AnimationClipsFor<'Rose FBX'> | null = null;
   private currentWeapon: WEAPON = WEAPON.EMPTY_HAND; // this really shouldn't be here...

   private animationsFPS: Partial<
      Record<PLAYER_ACTION, AnimationClipsFor<'Rose FBX'>>
   > = {
      [PLAYER_ACTION.IDLE]: 'FPS idle 3',
   };

   private get fpsIdleAnim(): AnimationClipsFor<'Rose FBX'> {
      return this.animationsFPS[PLAYER_ACTION.IDLE]!;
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

   // Empty-hand idle: FPS idle 3 drives the full upper body (both arms + spine).
   // No right-arm isolation needed here since nothing else is competing for it.
   playFPSIdle(game: GameScriptAPI) {
      if (!this.currentTPSAnimation) return;
      const fpsIdle = this.fpsIdleAnim;
      game.animate('Rose FBX', [this.currentTPSAnimation, fpsIdle], {
         duration: 400,
         easing: 'bezier',
         lazyApply: true,
         blending: {
            [this.currentTPSAnimation]: { lowerBodyAnimation: true },
            [fpsIdle]: { upperBodyAnimation: true },
         },
      });
   }

   // Armed idle: 3-layer split.
   //   • Lower body  → TPS movement animation (walk, crouch, etc.)
   //   • Left arm + centre (spine/head) → FPS idle 3  (reserved for light-grabbing)
   //   • Right arm   → weapon-specific FPS idle animation
   private playFPSEquipped(game: GameScriptAPI, weapon: WEAPON) {
      const weaponIdleAnim = weapons[weapon]?.animations.fpsIdle;
      if (!weaponIdleAnim || !this.currentTPSAnimation) return;
      const fpsIdle = this.fpsIdleAnim;

      game.animate(
         'Rose FBX',
         [this.currentTPSAnimation, fpsIdle, weaponIdleAnim],
         {
            duration: 400,
            easing: 'bezier',
            lazyApply: true,
            blending: {
               [this.currentTPSAnimation]: { lowerBodyAnimation: true },
               [fpsIdle]: {
                  upperLeftAnimation: true, // left arm — reserved for lights
                  include: ROSE_CENTER_BONES, // merged with the above: also drives spine/head
               },
               [weaponIdleAnim]: { upperRightAnimation: true }, // right arm only
            },
         },
      );
   }

   // Armed use (e.g. swinging the mop): same 3-layer split as idle but with
   // the weapon's action animation on the right arm instead of its idle pose.
   private onPlayerWeaponUseStart(game: GameScriptAPI, weapon: WEAPON) {
      if (weapon === WEAPON.EMPTY_HAND) return;
      const weaponUseAnim = weapons[weapon]?.animations.fpsUse;
      if (!weaponUseAnim || !this.currentTPSAnimation) return;
      const fpsIdle = this.fpsIdleAnim;

      game.animate(
         'Rose FBX',
         [this.currentTPSAnimation, fpsIdle, weaponUseAnim],
         {
            duration: 200,
            easing: 'bezier',
            lazyApply: true,
            blending: {
               [this.currentTPSAnimation]: { lowerBodyAnimation: true },
               [fpsIdle]: {
                  upperLeftAnimation: true,
                  include: ROSE_CENTER_BONES,
               },
               [weaponUseAnim]: { upperRightAnimation: true },
            },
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
      if (weapon === WEAPON.EMPTY_HAND) {
         this.playFPSIdle(game);
      } else {
         this.playFPSEquipped(game, weapon);
      }
   }

   onWeaponChange(game: GameScriptAPI, weapon: WEAPON) {
      // TODO: maybe weapons can manage the mounting logic? but at the same time... what if we want to animate... yeah nah this needs to stay for now
      // I'VE GOT IT! i want player.ts to be the consumer of a mount event, so it can animate, NOT the emitter!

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
      this.playFPSIdle(game);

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

      game.animate.onEvent(
         animationsTPS[PlayerSpecialAction.PICKUP]!,
         'PickupMarker',
         () => {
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
            if (this.currentWeapon !== WEAPON.EMPTY_HAND) {
               this.playFPSEquipped(game, this.currentWeapon);
            } else {
               this.playFPSIdle(game);
            }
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
