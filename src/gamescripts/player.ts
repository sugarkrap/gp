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

enum PlayerSpecialAction {
  WALK_CROUCH = `${PLAYER_ACTION.CROUCHING}${PLAYER_ACTION.WALKING}`,
}

export class PlayerScript implements GameScript {
  private wasCrouching = false;

  private ANIMATIONS: Partial<
    Record<PLAYER_ACTION | PlayerSpecialAction, AnimationClipsFor<"Rose FBX">>
  > = {
    [PLAYER_ACTION.IDLE]: "Android Rest",
    [PLAYER_ACTION.CROUCHING]: "Android Crouch Rest",
    [PLAYER_ACTION.WALKING]: "Android Walk",
    [PLAYER_ACTION.JUMPING]: "Android Jump",
    [PLAYER_ACTION.FALLING]: "Android Jump",
    [PlayerSpecialAction.WALK_CROUCH]: "Android Crouch Walk",
  };

  preload(game: PreloadAPI): void {
    game.loadModel("Rose FBX");
    game.loadAnimation("Rose FBX", Object.values(this.ANIMATIONS));

    game.camera.create("playerCamera");
  }

  onLoad(game: GameScriptAPI): void {
    game.disableCrouchCamera(); // yeah won't work with our Rose
    game.camera.attachBone("playerCamera", "Rose FBX/J_Bip_C_Head");
    game.camera.attachBone("playerCamera", "Rose FBX/J_Bip_C_Head", {
      // Position and quaternion from Rose FBX.collision.json "head" camera, in bone-local space.
      position: [0.0054, 0.0251, -0.1157],
      quaternion: [
        -0.0010991650307090326, -0.8616867118065731, 0.00047766275877838876,
        0.5074392321948511,
      ],
    });
    game.set({
      "fps.controller": {
        model: "Rose FBX",
        speed: 5,
        crouch: {
          speedMultiplier: 0.6,
        },
      },
      model: {
        "Rose FBX": {
          scale: [0.3, 0.3, 0.3],
        },
        "Rose FBX/J_Bip_C_Head": {
          visibility: {
            visible: false,
            shadow: true,
          },
        },
      },
      camera: "playerCamera",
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
      let actionKey: PLAYER_ACTION | PlayerSpecialAction = event.action;
      if (event.isCrouching && event.action === PLAYER_ACTION.WALKING) {
        actionKey = PlayerSpecialAction.WALK_CROUCH;
      }
    if (event.type !== CONTROLLER_EVENT_TYPE.ACTION_CHANGE) return;

    let actionKey: PLAYER_ACTION | PlayerSpecialAction = event.action;
    if (event.isCrouching && event.action === PLAYER_ACTION.WALKING) {
      actionKey = PlayerSpecialAction.WALK_CROUCH;
    }

      const targetAnimation = this.ANIMATIONS[actionKey];
      if (targetAnimation) {
        game.animate("Rose FBX", targetAnimation, {
          duration: 400,
          easing: "bezier",
        });
      }
    const targetAnimation = this.ANIMATIONS[actionKey];
    if (targetAnimation) {
      game.animate("Rose FBX", targetAnimation, {
        duration: 400,
        easing: "bezier",
      });
    }
  }
}

export default PlayerScript;
