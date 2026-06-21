import {
   CONTROLLER_EVENT_TYPE,
   UI,
   CONVERSATION,
   GameInput,
   type ControllerEvent,
   type GameScript,
   type GameScriptAPI,
} from '../api/game-api.types';
import {
   Action,
   CROSSHAIR,
} from '../app/components/game/crosshair/crosshair.component';
import {
   INTERACTIBLE,
   INTERACTIBLES,
} from './definitions/interactibles-registry';
import { WEAPON } from './definitions/weapon-registry';

/** How far the player can reach to grab an object, in metres. */
const PICKUP_RANGE = 2.5;
/** Degrees per mouse-wheel notch when rotating a held object. */
const WHEEL_ROTATE_STEP_DEG = 15;

/**
 * Classic physics-grab item pickup (Amnesia / Viscera Cleanup style), plus
 * the generic interactible facing/tooltip handling (and the dormant
 * dummyCube conversation flow it grew out of).
 *
 * With empty hands as the selected item:
 *   - Mouse down on a facing object within reach grabs it: the object is
 *     mounted to the midpoint between the player's two hands with a lagged
 *     mount (weight 0.5), so it tweens from where it was to the carry spot
 *     and floats after the hands while the button stays pressed.
 *   - Scrolling the wheel while carrying rotates the object about the
 *     vertical axis (the lag smooths each step). Weapon cycling is
 *     suppressed while carrying via the `pickup:held` event.
 *   - Mouse up releases it: physics objects resume simulation (and fall if
 *     released mid-air); static objects stay where they were left, pickable
 *     again later.
 */
export class PickupScript implements GameScript {
   public disabled = true;

   private _prevFacingName: string | null = null;
   private _interacting = false;
   private currentlyFacingInteractive: INTERACTIBLE | null = null;

   /** Spawn id of the currently held object, or null. */
   private _heldId: string | null = null;
   /** The selected inventory item — only EMPTY_HAND can grab. */
   private _currentWeapon: WEAPON = WEAPON.EMPTY_HAND;

   onLoad(game: GameScriptAPI): void {
      game.onEvent<{ weapon: WEAPON }>('player:weaponChange', ({ weapon }) => {
         // Switching items while carrying drops the carried object.
         if (this._heldId && weapon !== WEAPON.EMPTY_HAND) {
            this.release(game);
         }
         this._currentWeapon = weapon;
      });
   }

   private grab(game: GameScriptAPI): void {
      const obj = game.get('fps.controller').getFacingObject(PICKUP_RANGE);
      if (!obj) return;

      game.prop.mountTo(obj.id, 'Rose FBX', {
         targetBonesMidpoint: ['J_Bip_L_Hand', 'J_Bip_R_Hand'],
         // Anchor space only yaws with the player, so -Y is world-down:
         // carry the object a bit under the hands rather than between them.
         position: [0, -0.4, 0],
         lag: { weight: 0.1 },
      });
      this._heldId = obj.id;
      game.emitEvent('pickup:held', { held: true });
   }

   private release(game: GameScriptAPI): void {
      if (!this._heldId) return;
      game.prop.unmount(this._heldId);
      this._heldId = null;
      game.emitEvent('pickup:held', { held: false });
   }

   onControllerEvent(event: ControllerEvent, game: GameScriptAPI): void {
      if (event.type === CONTROLLER_EVENT_TYPE.MOUSE_DOWN) {
         const buttons = event.mouse?.press ?? [];

         // Middle mouse while carrying: tween the held object's rotation back to zero.
         if (buttons.includes(1) && this._heldId) {
            game.prop.setMountRotation(this._heldId, [0, 0, 0]);
         }

         if (!buttons.includes(0) || this._currentWeapon !== WEAPON.EMPTY_HAND)
            return;
         if (!this._heldId) this.grab(game);
      }

      if (event.type === CONTROLLER_EVENT_TYPE.MOUSE_UP) {
         const leftStillPressed = event.mouse?.press.includes(0) ?? false;
         if (!leftStillPressed) this.release(game);
      }

      // Wheel while carrying: rotate the held object about the vertical axis.
      if (
         event.type === CONTROLLER_EVENT_TYPE.MOUSE_WHEEL_SCROLL &&
         this._heldId &&
         event.wheelDelta
      ) {
         const step =
            event.wheelDelta.y > 0
               ? WHEEL_ROTATE_STEP_DEG
               : -WHEEL_ROTATE_STEP_DEG;
         game.prop.rotateMount(this._heldId, [0, step, 0]);
      }
   }

   update(game: GameScriptAPI): void {
      // While interaction is active, the conversation component owns the UI state.
      if (this._interacting) return;

      const obj = game.get('fps.controller').getFacingObject(2);
      const currentName = obj?.name ?? null;

      // Only emit when the facing target changes to avoid flooding the bridge.
      if (currentName === this._prevFacingName) return;
      this._prevFacingName = currentName;

      console.log('Facing object changed:', currentName);

      if (currentName?.includes('INTERACTIVE_')) {
         const interactibleKey = currentName.replace('INTERACTIVE_', '');
         const interactible =
            INTERACTIBLE[interactibleKey as keyof typeof INTERACTIBLE];
         if (interactible) {
            this.currentlyFacingInteractive = interactible;
            const name = INTERACTIBLES[interactible].name;
            game.output(UI.CROSSHAIR, {
               action: Action.SHOW_TOOLTIP,
               text: name,
            });
         }
         game.output(UI.CROSSHAIR, CROSSHAIR.INTERACTIVE);
      } else {
         game.output(UI.CROSSHAIR, {
            action: Action.HIDE_TOOLTIP,
         });
         this.currentlyFacingInteractive = null;
         game.output(UI.CROSSHAIR, CROSSHAIR.DEFAULT);
      }
   }

   onKeyPressed(_key: string, _game: GameScriptAPI): void {
      /* if (this._prevFacingName !== 'dummyCube') return;

      this._interacting = true;
      game.freezeController();
      game.output(UI.CROSSHAIR, CROSSHAIR.HIDDEN);
      game.output(UI.CONVERSATION, CONVERSATION.DUMMY_CUBE); */
   }

   onInputEvent(action: GameInput, game: GameScriptAPI): void {
      if (action !== GameInput.CLOSE || !this._interacting) return;

      this._interacting = false;
      game.unfreezeController();
      // Emit null so activeConversation transitions null→DUMMY_CUBE on the next
      // open, which lets the ConversationComponent effect reset its dismissed state.
      game.output(UI.CONVERSATION, null);
      // Use a sentinel so update() re-emits the correct crosshair on the next tick
      // regardless of whether the player is still facing the cube.
      this._prevFacingName = '__reset__';
   }
}

export default PickupScript;
