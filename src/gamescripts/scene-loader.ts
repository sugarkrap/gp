import type { GameScript, GameScriptAPI, LoadedScene, PreloadAPI } from "../api/game-api.types";

export class SceneLoaderScript implements GameScript {
  priority = true;

  private scene: LoadedScene | null = null;

  async preload(api: PreloadAPI): Promise<void> {
    this.scene = await api.loadScene("/maps/test.zip");
  }

  async onLoad(game: GameScriptAPI): Promise<void> {
    if (this.scene) await game.setScene(this.scene);
  }

  update(_game: GameScriptAPI): void {}
}

export default SceneLoaderScript;
