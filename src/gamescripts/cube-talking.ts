import type { GameScript, GameScriptAPI } from '../api/game-api.types';
import { UI, CONVERSATION, GameInput } from '../api/game-api.types';
import { CROSSHAIR } from '../app/components/game/crosshair/crosshair.component';

/**
 * Manages the full interaction lifecycle with the object named "dummyCube".
 *
 * Proximity detection (update):
 *   - Facing cube within 2 m → CROSSHAIR.INTERACTIVE
 *   - Not facing → CROSSHAIR.DEFAULT
 *
 * Interaction start (onKeyPressed E):
 *   - Freeze FPS controller, show conversation, hide crosshair.
 *
 * Interaction end (onInputEvent CLOSE, sent by ConversationComponent):
 *   - Unfreeze FPS controller, reset state so update() re-evaluates.
 */
export class CubeTalkingScript implements GameScript {
   private _prevFacingName: string | null = null;
   private _interacting = false;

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
         game.output(UI.CROSSHAIR, CROSSHAIR.INTERACTIVE);
      } else {
         game.output(UI.CROSSHAIR, CROSSHAIR.DEFAULT);
      }
   }

   onKeyPressed(key: string, game: GameScriptAPI): void {
      if (key !== 'KeyE' || this._interacting) return;
      if (this._prevFacingName !== 'dummyCube') return;

      this._interacting = true;
      game.freezeController();
      game.output(UI.CROSSHAIR, CROSSHAIR.HIDDEN);
      game.output(UI.CONVERSATION, CONVERSATION.DUMMY_CUBE);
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

export default CubeTalkingScript;
