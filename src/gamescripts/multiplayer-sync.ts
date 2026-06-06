import {
   GameScript,
   GameScriptAPI,
   PreloadAPI,
   SpawnedProp,
} from '../api/game-api.types';
import { PlayerInfo, Transform } from '../server-api/server-api.types';
import { Quaternion, Euler } from 'three';
import { PlayerAnimation } from '../serverscripts/main';

interface PlayerData {
   info: PlayerInfo;
   transform: Transform;
   mesh: SpawnedProp;
}

/** Convert a server quaternion (object or array) to Euler angles for spawnProp. */
function toEulerRotation(
   rot: { x: number; y: number; z: number; w: number } | number[],
): { x: number; y: number; z: number } {
   const [x, y, z, w] = Array.isArray(rot) ? rot : [rot.x, rot.y, rot.z, rot.w];
   const q = new Quaternion(x, y, z, w);
   const euler = new Euler().setFromQuaternion(q);
   return { x: euler.x, y: euler.y, z: euler.z };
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
               position: controller.get('body.position'),
               rotation: controller.get('body.rotation'),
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

            game.onEvent<Record<string, PlayerData>>(
               'server:spawn',
               async (players) => {
                  console.log('Spawning players:', players);
                  for (const [id, player] of Object.entries(players)) {
                     if (id === playerId) continue;
                     if (this.players.has(id)) {
                        console.log(`Player ${id} already spawned — skipping.`);
                        continue;
                     }
                     const prop = await game.spawnProp('Rose FBX', {
                        position: player.transform.position,
                        rotation: toEulerRotation(player.transform.rotation),
                     });
                     this.players.set(id, {
                        info: player?.info ?? {},
                        transform: player.transform,
                        mesh: prop,
                     });
                  }
               },
            );

            game.onEvent<{
               playerId: string;
               position: { x: number; y: number; z: number };
               rotation: { x: number; y: number; z: number; w: number };
            }>('server:onPlayerMove', (data) => {
               if (data.playerId === playerId) return;
               const existingPlayer = this.players.get(data.playerId);
               if (existingPlayer?.mesh) {
                  console.log('yes');
                  existingPlayer.mesh.set('position', data.position);
                  existingPlayer.mesh.set(
                     'rotation',
                     toEulerRotation(data.rotation),
                  );
               }
            });

            game.onEvent<PlayerAnimation & { playerId: string }>(
               'server:animationChange',
               (data) => {
                  console.log(data);
                  const player = this.players.get(data.playerId);
                  if (player?.mesh) {
                     console.log(
                        'Animating player',
                        data.playerId,
                        'with',
                        data.animation,
                     );
                     game.animate(player.mesh.id, data.animation, data.options);
                  }
               },
            );
         })
         .catch((err) => {
            console.error('Failed to connect to server:', err);
         });
   }
   update(): void {}
}

export default MultiplayerSync;
