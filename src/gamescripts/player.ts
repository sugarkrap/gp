import {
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

  preload(api: PreloadAPI): void {
    api.loadModel("Rose FBX");
    api.loadAnimation("Rose FBX", [
      "Rose Idle",
      "Sneaky crouch",
      "Rose Walking",
    ]);
  }

  onLoad(api: GameScriptAPI): void {
    api.disableCrouchCamera(); // yeah won't work with our Rose
    api.player.set({
      "fps.controller.model": "Rose FBX",
      camera: "Rose FBX/head",
    });
    api.animate("Rose FBX", "Rose Idle");
  }

  update(_api: GameScriptAPI): void {
    // per-frame logic here
  }

  onControllerEvent(
    event: ControllerEvent,
    api: GameScriptAPI,
  ): void | Promise<void> {
    if (event.type === CONTROLLER_EVENT_TYPE.ACTION_CHANGE) {
      if (
        event.action === PLAYER_ACTION.CROUCHING &&
        this.oldAction !== PLAYER_ACTION.CROUCHING
      ) {
        api.animate("Rose FBX", "Sneaky idle", {
          duration: 1000,
          easing: "bezier",
        });

        api.player.set("camera", "Rose FBX/head_crouch", {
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
        api.animate("Rose FBX", "Rose Idle", {
          duration: 1000,
          easing: "bezier",
        });
        api.player.set("camera", "Rose FBX/head", {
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
