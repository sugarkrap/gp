import type { GameScript, GameScriptAPI } from '../api/game-api.types';
import { UI, CONVERSATION, GameInput } from '../api/game-api.types';
import {
   Action,
   CROSSHAIR,
} from '../app/components/game/crosshair/crosshair.component';
import {
   INTERACTIBLE,
   INTERACTIBLES,
} from './definitions/interactibles-registry';

/**
 * Lantern pickup lifecycle, plus the generic interactible facing/tooltip
 * handling (and the dormant dummyCube conversation flow it grew out of).
 *
 * Owns the carried-lantern state: once `lamp:mount` reparents the lamp onto
 * the player, `lantern:held` is broadcast so player.ts can keep the left-arm
 * carry slot on the holding-lantern animation for as long as it is carried.
 *
 * Proximity detection (update):
 *   - Facing an INTERACTIVE_* object within 2 m → CROSSHAIR.INTERACTIVE
 *   - Not facing → CROSSHAIR.DEFAULT
 *
 * Interaction start (onKeyPressed E):
 *   - Lamp: play the pickup animation (player.ts) which fires `lamp:mount`.
 *
 * Interaction end (onInputEvent CLOSE, sent by ConversationComponent):
 *   - Unfreeze FPS controller, reset state so update() re-evaluates.
 */
export class LanternScript implements GameScript {
   private _prevFacingName: string | null = null;
   private _interacting = false;
   private currentlyFacingInteractive: INTERACTIBLE | null = null;
   private _lampPickedUp = false;

   /** Whether the lantern currently hangs from the player's hand. */
   get lanternHeld(): boolean {
      return this._lampPickedUp;
   }

   onLoad(game: GameScriptAPI): void {
      game.onEvent('lamp:mount', ({ model }: { model: string }) => {
         // Mount the editor-placed decoration lamp itself — no spawn needed,
         // and its GPU resources are already resident since it's on screen.
         // Its scale (and collision bounds, restored on unmount) carry over
         // from the editor placement.
         // The position offset is in J_Bip_L_Hand bone-local space, and this
         // rig's hand-bone axes are rotated: bone Z points world-UP in the
         // bind pose (so "hang below the hand" is -Z), bone X/Y are roughly
         // horizontal. The lantern model's origin is at its base and it is
         // ~0.56 m tall at this scale, so -0.52 on Z puts the top ring right
         // at the palm.
         game.prop.mountTo('INTERACTIVE_LAMP', model, {
            targetMountPointName: 'Lantern',
            position: [0, 0, -0.52],
            rotation: [0, 0, 0],
         });
         // Mounted: broadcast the carried state so player.ts switches the
         // left-arm carry animation (and keeps it for as long as it's held).
         game.emitEvent('lantern:held', { held: true });
      });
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

      // The mounted lamp dangles within facing range of the player forever —
      // stop treating it as interactive once picked up.
      const inertPickedUpLamp =
         this._lampPickedUp && currentName === 'INTERACTIVE_LAMP';

      if (currentName?.includes('INTERACTIVE_') && !inertPickedUpLamp) {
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

   onKeyPressed(key: string, game: GameScriptAPI): void {
      if (key !== 'KeyE' || this._interacting) return;

      if (
         this.currentlyFacingInteractive === INTERACTIBLE.LAMP &&
         !this._lampPickedUp
      ) {
         console.log('Interacted with lamp!');
         this._lampPickedUp = true;
         game.emitEvent('player:pickupLamp');
      }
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

export default LanternScript;
