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

interface RemotePropSnapshot {
   name: string;
   position: { x: number; y: number; z: number };
   rotation: { x: number; y: number; z: number };
}

interface BucketState {
   name: string;
   dirtiness: number;
   isFull: boolean;
}

export class MainServerScript implements ServerScript {
   players = new Map<string, Partial<PlayerData>>();
   /** Latest known physics-prop snapshots, keyed by sender player ID. */
   private propSnapshots = new Map<string, RemotePropSnapshot[]>();
   /** Latest known bucket states, keyed by prop name. */
   private bucketStates = new Map<string, BucketState>();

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

      // Relay physics-prop position/rotation snapshots from one client to all others.
      server.onEvent<{ props: RemotePropSnapshot[] }>(
         'client:propSync',
         (data, playerId) => {
            this.propSnapshots.set(playerId, data.props);
            server.emitEvent('server:propSync', { playerId, props: data.props });
         },
      );

      // Relay bucket state changes so all clients stay in sync.
      server.onEvent<BucketState>(
         'client:bucketState',
         (data, playerId) => {
            this.bucketStates.set(data.name, data);
            server.emitEvent('server:bucketState', { ...data, playerId });
         },
      );
   }

   /**
    * Broadcast accumulated prop snapshots on each server tick.
    * If the runtime does not call onTick, clients still sync via direct relay above.
    */
   onTick(tick: number, server: ServerAPI): void {
      // Every 3rd tick: re-broadcast latest known prop state so late-joining clients
      // can catch up even if the owning client is silent.
      if (tick % 3 === 0) {
         for (const [playerId, props] of this.propSnapshots) {
            server.emitEvent('server:propSync', { playerId, props });
         }
      }
      // Re-broadcast bucket states so late joiners always receive the current state.
      if (tick % 10 === 0 && this.bucketStates.size > 0) {
         for (const state of this.bucketStates.values()) {
            server.emitEvent('server:bucketState', { ...state, playerId: 'server' });
         }
      }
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
