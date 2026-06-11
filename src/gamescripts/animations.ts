// Centralised FPS animation composition for the player model.
//
// The first-person rig is layered in three slots:
//   • lower body                          → current TPS movement clip
//   • left arm + centre chain (carry slot) → free hands, or holding the lantern
//   • right arm (weapon slot)              → the equipped weapon's idle/use clip
//
// Empty hands are a weapon like any other (see WEAPON.EMPTY_HAND in the
// registry) — when the carry and weapon slots resolve to the same clip the
// two layers collapse into a single full-upper-body layer.

import {
   AnimateOptions,
   AnimationClipsFor,
   GameScriptAPI,
   PLAYER_ACTION,
} from '../api/game-api.types';
import { WEAPON, weapons } from './definitions/weapon-registry';

export type RoseClip = AnimationClipsFor<'Rose FBX'>;

export const PLAYER_MODEL = 'Rose FBX' as const;

// Glob pattern that matches Rose FBX's centre-chain bones (J_Bip_C_*):
// Spine, Chest, UpperChest, Neck, Head.  Combined with upperLeftAnimation
// this gives us "full upper body minus the right arm" from a single clip.
export const ROSE_CENTER_BONES = ['J_Bip_C_*'];

/**
 * Carry-slot (left arm + centre) clips, keyed by carry state. Per-action
 * variants (e.g. `[PLAYER_ACTION.WALKING]: ...`) can be added next to `idle`
 * and are selected via `FPSAnimationState.playerAction`, falling back to
 * `idle`. The weapon slot's per-action variants live in the weapon registry.
 */
export const fpsCarryAnimations: Record<
   'free' | 'lantern',
   { idle: RoseClip } & Partial<Record<PLAYER_ACTION, RoseClip>>
> = {
   free: {
      idle: 'FPS idle 3',
   },
   lantern: {
      idle: 'FPS holding lantern',
   },
};

/** Every carry-slot clip — preload these alongside the weapon clips. */
export function fpsCarryClips(): RoseClip[] {
   const out = new Set<RoseClip>();
   for (const variants of Object.values(fpsCarryAnimations)) {
      for (const clip of Object.values(variants)) out.add(clip);
   }
   return [...out];
}

export interface FPSAnimationState {
   /** Current TPS movement clip — drives the lower body. */
   tps: RoseClip;
   /** Equipped weapon — its registry clips drive the right arm. */
   weapon: WEAPON;
   /** Weapon-slot variant: resting pose or use action. Defaults to 'idle'. */
   action?: 'idle' | 'use';
   /** Whether the lantern hangs from the left hand. */
   lanternHeld?: boolean;
   /** Movement action for per-action carry variants (falls back to idle). */
   playerAction?: PLAYER_ACTION;
}

/**
 * Compose and play the layered FPS animation for the given state.
 * `options` overrides the default 400 ms bezier cross-fade (e.g. for the
 * faster looping weapon-use transition).
 *
 * Returns false when the state cannot be composed (e.g. `action: 'use'` with
 * a weapon that has no use animation) and nothing was played.
 */
export function playFPS(
   game: GameScriptAPI,
   state: FPSAnimationState,
   options?: AnimateOptions,
): boolean {
   const carrySet = state.lanternHeld
      ? fpsCarryAnimations.lantern
      : fpsCarryAnimations.free;
   const carryClip =
      (state.playerAction && carrySet[state.playerAction]) || carrySet.idle;

   const weaponAnims = weapons[state.weapon]?.animations;
   const weaponClip =
      state.action === 'use' ? weaponAnims?.fpsUse : weaponAnims?.fpsIdle;
   if (state.action === 'use' && !weaponClip) return false;

   const base: AnimateOptions = {
      duration: 400,
      easing: 'bezier',
      lazyApply: true,
      ...options,
   };

   if (!weaponClip || weaponClip === carryClip) {
      // Carry and weapon slots share one clip (e.g. free empty hands) —
      // drive the full upper body with it.
      game.animate(PLAYER_MODEL, [state.tps, carryClip], {
         ...base,
         blending: {
            [state.tps]: { lowerBodyAnimation: true },
            [carryClip]: { upperBodyAnimation: true },
         },
      });
      return true;
   }

   game.animate(PLAYER_MODEL, [state.tps, carryClip, weaponClip], {
      ...base,
      blending: {
         [state.tps]: { lowerBodyAnimation: true },
         [carryClip]: {
            upperLeftAnimation: true, // left arm — the carry slot
            include: ROSE_CENTER_BONES, // merged: also drives spine/head
         },
         [weaponClip]: { upperRightAnimation: true },
      },
   });
   return true;
}
