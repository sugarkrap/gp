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
/**
 * Grab decision window: after the first mouse-down we wait this long for a
 * second mouse-down (double click → grab straightened). If the original
 * press is still held when the window closes, it's a normal grab.
 */
const DOUBLE_CLICK_MS = 500;

/**
 * Classic physics-grab item pickup (Amnesia / Viscera Cleanup style), plus
 * the generic interactible facing/tooltip handling (and the dormant
 * dummyCube conversation flow it grew out of).
 *
 * With empty hands as the selected item:
 *   - Mouse down on a facing object within reach arms a grab on it, and the
 *     decision is deferred by DOUBLE_CLICK_MS:
 *       · a second mouse-down within the window = double click → grab and
 *         tween the object's rotation to (0, 0, 0) relative to the player
 *         (the mount lag itself smooths the straightening);
 *       · the same press still held when the window closes → normal grab;
 *       · pressed and released with no second click → no grab.
 *   - The grab mounts the object to the midpoint between the player's two
 *     hands with a lagged mount (weight 0.5), so it tweens from where it
 *     was to the carry spot and floats after the hands while held.
 *   - Mouse up while holding releases it: physics objects resume simulation
 *     (and fall if released mid-air); static objects stay where they were
 *     left, pickable again later.
 */
export class PickupScript implements GameScript {
   private _prevFacingName: string | null = null;
   private _interacting = false;
   private currentlyFacingInteractive: INTERACTIBLE | null = null;

   /** Spawn id of the currently held object, or null. */
   private _heldId: string | null = null;
   /** The selected inventory item — only EMPTY_HAND can grab. */
   private _currentWeapon: WEAPON = WEAPON.EMPTY_HAND;
   /** Whether the left mouse button is currently down. */
   private _leftHeld = false;
   /** Armed grab awaiting the single/double-click decision. */
   private _pendingGrab: {
      targetId: string;
      timer: ReturnType<typeof setTimeout>;
   } | null = null;

   onLoad(game: GameScriptAPI): void {
      game.onEvent<{ weapon: WEAPON }>('player:weaponChange', ({ weapon }) => {
         // Switching items while carrying drops the carried object (and
         // cancels any grab still waiting on its click decision).
         if (weapon !== WEAPON.EMPTY_HAND) {
            this.cancelPendingGrab();
            if (this._heldId) this.release(game);
         }
         this._currentWeapon = weapon;
      });
   }

   private cancelPendingGrab(): void {
      if (!this._pendingGrab) return;
      clearTimeout(this._pendingGrab.timer);
      this._pendingGrab = null;
   }

   private grab(game: GameScriptAPI, targetId: string, straighten: boolean) {
      game.prop.mountTo(targetId, 'Rose FBX', {
         targetBonesMidpoint: ['J_Bip_L_Hand', 'J_Bip_R_Hand'],
         // Anchor space only yaws with the player, so -Y is world-down:
         // carry the object a bit under the hands rather than between them.
         position: [0, -0.4, 0],
         lag: { weight: 0.5 },
      });
      this._heldId = targetId;
      if (straighten) game.prop.setMountRotation(targetId, [0, 0, 0]);
   }

   private release(game: GameScriptAPI): void {
      if (!this._heldId) return;
      game.prop.unmount(this._heldId);
      this._heldId = null;
   }

   private onGrabMouseDown(game: GameScriptAPI): void {
      // Second mouse-down inside the window → double click: grab straightened.
      if (this._pendingGrab) {
         const targetId = this._pendingGrab.targetId;
         this.cancelPendingGrab();
         this.grab(game, targetId, true);
         return;
      }

      // First mouse-down: arm a grab on the faced object and defer the
      // decision until the window closes.
      const obj = game.get('fps.controller').getFacingObject(PICKUP_RANGE);
      if (!obj) return;
      const targetId = obj.id;
      this._pendingGrab = {
         targetId,
         timer: setTimeout(() => {
            this._pendingGrab = null;
            // Same press still held → it was a single click-and-hold.
            // Released with no second click → it was a tap; do nothing.
            if (this._leftHeld) this.grab(game, targetId, false);
         }, DOUBLE_CLICK_MS),
      };
   }

   onControllerEvent(event: ControllerEvent, game: GameScriptAPI): void {
      if (event.type === CONTROLLER_EVENT_TYPE.MOUSE_DOWN) {
         const leftPressed = event.mouse?.press.includes(0) ?? false;
         if (!leftPressed) return;
         this._leftHeld = true;
         if (this._currentWeapon !== WEAPON.EMPTY_HAND || this._heldId) return;
         this.onGrabMouseDown(game);
      }

      if (event.type === CONTROLLER_EVENT_TYPE.MOUSE_UP) {
         const leftStillPressed = event.mouse?.press.includes(0) ?? false;
         if (leftStillPressed) return;
         this._leftHeld = false;
         // A pending grab stays armed across this up — a second down within
         // the window completes the double click.
         this.release(game);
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
