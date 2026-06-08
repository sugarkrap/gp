import { AnimateOptions } from '../api/game-api.types';
import type {
   ServerScript,
   ServerAPI,
   PlayerInfo,
   Transform,
} from '../server-api/server-api.types';

export interface PlayerAnimation {
   animation: string;
   options?: AnimateOptions;
}
interface PlayerData {
   info: PlayerInfo;
   transform: Transform;
   animation?: PlayerAnimation;
}

export enum PLAYER_ACTION_TYPE {
   CLEAN = 'clean',
}

export interface PlayerAction {
   type: PLAYER_ACTION_TYPE;
   timestamp: number;
   transform: Transform;
}

export class MainServerScript implements ServerScript {
   players = new Map<string, Partial<PlayerData>>();
   private preparePlayersSpawnList() {
      const list: Record<string, PlayerData> = {};
      console.log(this.players);
      for (const [id, data] of this.players.entries()) {
         if (data.transform) {
            list[id] = data as PlayerData;
         }
      }
      return list;
   }

   async init(server: ServerAPI): Promise<void> {
      server.onEvent('client:enteredName', (data, playerId) => {
         console.log(`Player ${playerId} set their name to: ${data}`);
      });

      server.onEvent<Transform>('client:enteredGame', (transform, playerId) => {
         console.log(
            `Player ${playerId} entered the game with data:`,
            transform.position,
         );
         this.players.set(playerId, { transform });

         server.emitEvent('server:spawn', this.preparePlayersSpawnList());
      });

      server.onEvent<PlayerAnimation>(
         'client:animationChange',
         (data, playerId) => {
            server.emitEvent('server:animationChange', { playerId, ...data });
         },
      );

      server.onEvent<PlayerAction>('client:playerAction', (data, playerId) => {
         if (data.type === PLAYER_ACTION_TYPE.CLEAN) {
            server.emitEvent('server:playerClean', {
               playerId,
               transform: data.transform,
            });
         }
      });
   }

   async onPlayerConnect(
      _player: PlayerInfo,
      server: ServerAPI,
   ): Promise<void> {
      console.log(
         `Player connected: ${_player.id} (${_player.name ?? 'Unnamed'})`,
      );
      this.players.set(_player.id, { info: _player });
   }

   async onPlayerDisconnect(
      _player: PlayerInfo,
      _api: ServerAPI,
   ): Promise<void> {
      console.log(
         `Player disconnected: ${_player.id} (${_player.name ?? 'Unnamed'})`,
      );
      this.players.delete(_player.id);
   }

   async onPlayerMove(
      player: PlayerInfo,
      transform: {
         position: { x: number; y: number; z: number };
         rotation: { x: number; y: number; z: number; w: number };
      },
      server: ServerAPI,
   ): Promise<void> {
      this.players.set(player.id, {
         ...this.players.get(player.id),
         transform,
      });
   }
}

export default MainServerScript;
