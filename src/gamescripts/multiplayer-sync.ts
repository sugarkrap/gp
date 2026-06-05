import { GameScript, GameScriptAPI, PreloadAPI } from '../api/game-api.types';
import { PlayerInfo, Transform } from '../server-api/server-api.types';

interface PlayerData {
   info: PlayerInfo;
   transform: Transform;
   meshID: string;
}
class MultiplayerSync implements GameScript {
   private players = new Map<string, Partial<PlayerData>>();
   preload(loader: PreloadAPI): void {
      loader.loadModel('Rose FBX');
   }

   onLoad(game: GameScriptAPI): void {
      const controller = game.get('fps.controller');
      if (!controller) {
         console.error('FPS controller API not available');
         return;
      }
      game
         .connectTo('ws://localhost:3002', 'george')
         .then(({ playerId, players }) => {
            console.log(
               'Connected to server as',
               playerId,
               '— online:',
               players,
            );

            game.emitEvent('client:enteredGame', {
               position: controller.get('position'),
               rotation: controller.get('quaternion'),
            });
            game.onEvent<{ id: string; name: string }>(
               'server:onPlayerConnect',
               (player) => {
                  if (player.id !== playerId) {
                     console.log(
                        `Player connected: ${player.id} (${player.name ?? 'Unnamed'})`,
                     );
                  }
               },
            );

            game.onEvent<{
               player: { id: string; name: string };
               transform: {
                  position: { x: number; y: number; z: number };
                  rotation: { x: number; y: number; z: number; w: number };
               };
            }>('server:spawn', async (data) => {
               console.log(
                  `Spawning player ${data.player.id} (${data.player.name ?? 'Unnamed'}) at`,
                  data.transform,
               );
               const meshID = await game.spawnProp('Rose FBX', {
                  position: data.transform.position,
                  rotation: data.transform.rotation,
               });
               this.players.set(data.player.id, {
                  info: data.player,
                  transform: data.transform,
                  meshID,
               });
            });
         })
         .catch((err) => {
            console.error('Failed to connect to server:', err);
         });
   }
   update(): void {}
}

export default MultiplayerSync;
