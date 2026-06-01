import {
  AnimationClipsFor,
  CONTROLLER_EVENT_TYPE,
  PLAYER_ACTION,
  UI,
  type ControllerEvent,
  type GameScript,
  type GameScriptAPI,
  type PreloadAPI,
} from "../api/game-api.types";

export class PlayerScript implements GameScript {
  private oldAction: PLAYER_ACTION | null = null;

  private ANIMATIONS: Partial<
    Record<PLAYER_ACTION, AnimationClipsFor<"Rose FBX">>
  > = {
    [PLAYER_ACTION.IDLE]: "Android Rest",
    [PLAYER_ACTION.CROUCHING]: "Android Crouch Rest",
  };

  preload(game: PreloadAPI): void {
    game.loadModel("Rose FBX");
    game.loadAnimation("Rose FBX", Object.values(this.ANIMATIONS));
  }

  onLoad(game: GameScriptAPI): void {
    game.disableCrouchCamera(); // yeah won't work with our Rose
    game.set({
      "fps.controller": {
        model: "Rose FBX",
        "crouch.cooldown": 300, // debounce crouch-spam
      },
      camera: "Rose FBX/head",
    });
    game.animate("Rose FBX", "Android Rest");
  }

  update(_game: GameScriptAPI): void {
    // per-frame logic here
  }

  onControllerEvent(
    event: ControllerEvent,
    game: GameScriptAPI,
  ): void | Promise<void> {
    if (event.type === CONTROLLER_EVENT_TYPE.ACTION_CHANGE) {
      const targetAnimation = this.ANIMATIONS[event.action]!;
      if (
        event.action === PLAYER_ACTION.CROUCHING &&
        this.oldAction !== PLAYER_ACTION.CROUCHING
      ) {
        game.animate("Rose FBX", targetAnimation, {
          duration: 400,
          easing: "bezier",
        });

        game.set("camera", "Rose FBX/head_crouch", {
          tween: {
            position: true,
            rotation: false,
          },
        });
      }

      if (
        event.action !== PLAYER_ACTION.CROUCHING &&
        this.oldAction === PLAYER_ACTION.CROUCHING
      ) {
        game.animate("Rose FBX", targetAnimation, {
          duration: 500,
          easing: "bezier",
        });
        game.set("camera", "Rose FBX/head", {
          tween: {
            position: true,
            rotation: false,
          },
        });
      }

      this.oldAction = event.action;
    }
  }
}

export default PlayerScript;
