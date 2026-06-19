import {
   GameScript,
   GameScriptAPI,
   PhysicsPropState,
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

/** Convert a server quaternion (object or array) to Euler angles for game.prop.spawn. */
function toEulerRotation(
   rot: { x: number; y: number; z: number; w: number } | number[],
): { x: number; y: number; z: number } {
   const [x, y, z, w] = Array.isArray(rot) ? rot : [rot.x, rot.y, rot.z, rot.w];
   const q = new Quaternion(x, y, z, w);
   const euler = new Euler().setFromQuaternion(q);
   return { x: euler.x, y: euler.y - Math.PI / 1.5, z: euler.z };
}

/** How many update() ticks between physics-prop sync broadcasts. */
const PROP_SYNC_TICKS = 6;
/**
 * Expected ms between prop sync packets — used as the tween duration so
 * remote objects glide smoothly between received snapshots.
 */
const PROP_SYNC_INTERVAL_MS = 120;

interface PropTween {
   prop: SpawnedProp;
   fromPos: { x: number; y: number; z: number };
   toPos: { x: number; y: number; z: number };
   startTime: number;
   duration: number;
}

class MultiplayerSync implements GameScript {
   private players = new Map<string, Partial<PlayerData>>();
   private _myPlayerId: string | null = null;
   private _connected = false;
   private _tick = 0;

   /** Live lerp targets for remote physics props, keyed by prop name. */
   private _propTweens = new Map<string, PropTween>();
   /** Cached SpawnedProp handles for local physics props, keyed by name. */
   private _propCache = new Map<string, SpawnedProp>();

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
            this._myPlayerId = playerId;
            this._connected = true;

            game.emitEvent('client:enteredGame', {
               position: controller.get('body.position'),
               rotation: controller.get('body.rotation'),
            });

            // ── Player presence ─────────────────────────────────────────────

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
               async (spawnList) => {
                  console.log('Spawning players:', spawnList);
                  for (const [id, player] of Object.entries(spawnList)) {
                     if (id === playerId) continue;
                     if (this.players.has(id)) {
                        console.log(`Player ${id} already spawned — skipping.`);
                        continue;
                     }
                     const prop = await game.prop.spawn('Rose FBX', {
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
               const existingPlayer = this.players.get(data.playerId);
               if (existingPlayer?.mesh) {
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

            // ── Physics prop sync ────────────────────────────────────────────

            game.onEvent<{
               playerId: string;
               props: Array<{
                  name: string;
                  position: { x: number; y: number; z: number };
                  rotation: { x: number; y: number; z: number };
               }>;
            }>('server:propSync', (data) => {
               if (data.playerId === this._myPlayerId) return;
               const now = performance.now();

               // Rebuild local prop cache on first use or after a scene reload.
               const allProps = game.getAllPhysicsProps();
               for (const p of allProps) {
                  if (!this._propCache.has(p.name)) this._propCache.set(p.name, p.prop);
               }

               for (const remote of data.props) {
                  const localProp = this._propCache.get(remote.name);
                  if (!localProp) continue;
                  const localState = allProps.find(p => p.name === remote.name);
                  const fromPos = localState?.position ?? remote.position;
                  this._propTweens.set(remote.name, {
                     prop: localProp,
                     fromPos: { ...fromPos },
                     toPos: remote.position,
                     startTime: now,
                     duration: PROP_SYNC_INTERVAL_MS,
                  });
               }
            });

            // ── Bucket state sync ────────────────────────────────────────────

            // Relay local bucket state changes to the server.
            game.onEvent<{ name: string; dirtiness: number; isFull: boolean }>(
               'bucket:stateChange',
               (state) => {
                  game.emitEvent('client:bucketState', state);
               },
            );

            // Apply bucket state that arrived from another client.
            game.onEvent<{ name: string; dirtiness: number; isFull: boolean; playerId: string }>(
               'server:bucketState',
               (data) => {
                  if (data.playerId === this._myPlayerId) return;
                  // Forward into weapons.ts where the bucket state lives.
                  game.emitEvent('bucket:remoteState', {
                     name: data.name,
                     dirtiness: data.dirtiness,
                     isFull: data.isFull,
                  });
               },
            );
         })
         .catch((err) => {
            console.error('Failed to connect to server:', err);
         });
   }

   update(game: GameScriptAPI): void {
      this._tick++;
      const now = performance.now();

      // Step all active prop position tweens toward their targets.
      for (const [name, tween] of this._propTweens) {
         const t = Math.min(1, (now - tween.startTime) / tween.duration);
         const lerp = (a: number, b: number) => a + (b - a) * t;
         tween.prop.set('position', {
            x: lerp(tween.fromPos.x, tween.toPos.x),
            y: lerp(tween.fromPos.y, tween.toPos.y),
            z: lerp(tween.fromPos.z, tween.toPos.z),
         });
         if (t >= 1) this._propTweens.delete(name);
      }

      // Broadcast our local physics props every N ticks.
      if (this._connected && this._tick % PROP_SYNC_TICKS === 0) {
         const props = game.getAllPhysicsProps().map(p => ({
            name: p.name,
            position: p.position,
            rotation: p.rotation,
         }));
         if (props.length > 0) {
            game.emitEvent('client:propSync', { props });
         }
      }
   }
}

export default MultiplayerSync;
