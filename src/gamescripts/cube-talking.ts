import type {
   GameScript,
   GameScriptAPI,
   PreloadAPI,
   SpawnedProp,
} from '../api/game-api.types';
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
   private currentlyFacingInteractive: INTERACTIBLE | null = null;
   private _lampProp: SpawnedProp | null = null;

   preload(game: PreloadAPI): void {
      // Park the preload singleton in the shadow realm alongside the weapons
      // (loadModel spawns a visible named instance — at origin by default,
      // which left a stray full-size Lamparina in the scene). The actual
      // mountable prop is spawned below through the shared GLTF cache.
      game.loadModel('Lamparina', { position: { x: 0, y: 0, z: -100 } });
   }

   async onLoad(game: GameScriptAPI): Promise<void> {
      this._lampProp = await game.prop.spawn('Lamparina', {
         position: { x: 0, y: 0, z: -100 },
         collision: false,
      });

      game.onEvent('lamp:mount', ({ model }: { model: string }) => {
         this._lampProp?.mountTo(model, {
            targetMountPointName: 'Lantern',
            position: [0, 0, 0],
            rotation: [0, 0, 0],
            scale: [0.1, 0.1, 0.1],
         });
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

   onKeyPressed(key: string, game: GameScriptAPI): void {
      if (key !== 'KeyE' || this._interacting) return;

      if (this.currentlyFacingInteractive === INTERACTIBLE.LAMP) {
         console.log('Interacted with lamp!');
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

export default CubeTalkingScript;
