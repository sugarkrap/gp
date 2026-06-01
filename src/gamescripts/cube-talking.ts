import type { GameScript, GameScriptAPI } from "../api/game-api.types";
import { UI, CONVERSATION, GameInput } from "../api/game-api.types";
import { CROSSHAIR } from "../app/components/game/crosshair/crosshair.component";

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

  update(api: GameScriptAPI): void {
    // While interaction is active, the conversation component owns the UI state.
    if (this._interacting) return;

    const obj = api.getFacingObject(2);
    const currentName = obj?.name ?? null;

    // Only emit when the facing target changes to avoid flooding the bridge.
    if (currentName === this._prevFacingName) return;
    this._prevFacingName = currentName;

    console.log("Facing object changed:", currentName);

    if (currentName === "dummyCube") {
      api.output(UI.CROSSHAIR, CROSSHAIR.INTERACTIVE);
    } else {
      api.output(UI.CROSSHAIR, CROSSHAIR.DEFAULT);
    }
  }

  onKeyPressed(key: string, api: GameScriptAPI): void {
    if (key !== "KeyE" || this._interacting) return;
    if (this._prevFacingName !== "dummyCube") return;

    this._interacting = true;
    api.freezeController();
    api.output(UI.CROSSHAIR, CROSSHAIR.HIDDEN);
    api.output(UI.CONVERSATION, CONVERSATION.DUMMY_CUBE);
  }

  onInputEvent(action: GameInput, api: GameScriptAPI): void {
    if (action !== GameInput.CLOSE || !this._interacting) return;

    this._interacting = false;
    api.unfreezeController();
    // Emit null so activeConversation transitions null→DUMMY_CUBE on the next
    // open, which lets the ConversationComponent effect reset its dismissed state.
    api.output(UI.CONVERSATION, null);
    // Use a sentinel so update() re-emits the correct crosshair on the next tick
    // regardless of whether the player is still facing the cube.
    this._prevFacingName = "__reset__";
  }
}

export default CubeTalkingScript;
