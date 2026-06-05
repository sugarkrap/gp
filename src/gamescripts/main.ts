import {
  UI,
  type GameScript,
  type GameScriptAPI,
  type LoadedScene,
  type PreloadAPI,
} from "../api/game-api.types";
import { Action as LoaderAction } from "../app/components/game/loading/loading.component";

export class SceneLoaderScript implements GameScript {
  priority = true;

  private scene: LoadedScene | null = null;

  async preload(api: PreloadAPI): Promise<void> {
    this.scene = await api.loadScene("/maps/test.zip");
  }

  async onLoad(game: GameScriptAPI): Promise<void> {
    if (this.scene) {
      await game.setScene(this.scene);
      game.output(UI.LOADING, {
        action: LoaderAction.HIDE,
      });
    }
  }

  update(_game: GameScriptAPI): void {}
}

export default SceneLoaderScript;
