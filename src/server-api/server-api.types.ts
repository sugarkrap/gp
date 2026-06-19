/** Information about a connected player. */
export interface PlayerInfo {
   id: string;
   name?: string;
}

/** API passed to every server-script callback. */
export interface ServerAPI {
   /** The port the server is listening on. */
   readonly port: number;
   /** The game title. */
   readonly title: string;
   /** Broadcast an event to all connected players. */
   broadcast(event: string, data: unknown): void;
   /** Send an event to a specific player. */
   sendTo(playerId: string, event: string, data: unknown): void;
   /** Disconnect a player with an optional reason. */
   kick(playerId: string, reason?: string): void;
   /**
    * Push an event to all clients (or one client) over the reliable events channel.
    * Use `'server:'` prefix so clients can listen with `game.onEvent('server:...')`.
    *
    * @example
    * serverApi.emitEvent('server:nicknameBroadcast', name);            // all clients
    * serverApi.emitEvent('server:welcome', 'Hello!', player.id);      // one client
    */
   emitEvent(event: string, data?: unknown, targetPlayerId?: string): void;
   /**
    * Listen for events sent by clients via `game.emitEvent('client:...')`.
    * The handler receives the payload and the sending player's ID.
    * Returns an unsubscribe function.
    *
    * @example
    * serverApi.onEvent('client:enteredName', (name, playerId) => {
    *   serverApi.emitEvent('server:nicknameBroadcast', { playerId, name });
    * });
    */
   onEvent<T = unknown>(
      event: string,
      handler: (data: T, playerId: string) => void,
   ): () => void;
   /**
    * Predict a player's current world position using dead reckoning from the
    * last received position update. Returns `null` if no update has arrived yet.
    * @param atTime - Unix ms to predict at (defaults to `Date.now()`).
    */
   predictPosition(
      playerId: string,
      atTime?: number,
   ): { x: number; y: number; z: number } | null;
}

/** Configuration for the game server. Merged across all server scripts. */
export interface ServerConfig {
   port?: number;
   title?: string;
}

export interface Transform {
   position: { x: number; y: number; z: number };
   rotation: { x: number; y: number; z: number; w: number };
   /** Unix ms timestamp from the sender. Present on position-channel packets. */
   timestamp?: number;
}

/** Interface every server script must implement. */
export interface ServerScript {
   /** Static config for the server (port, title, etc.). */
   config?: ServerConfig;
   /** Called once when the server starts. */
   init?(api: ServerAPI): void | Promise<void>;
   /** Called when a player connects. */
   onPlayerConnect?(player: PlayerInfo, api: ServerAPI): void | Promise<void>;
   /** Called when a player disconnects. */
   onPlayerDisconnect?(
      player: PlayerInfo,
      api: ServerAPI,
   ): void | Promise<void>;
   /** Called when a player spawns in the world. */
   onPlayerSpawn?(
      player: PlayerInfo,
      transform: Transform,
      api: ServerAPI,
   ): void | Promise<void>;
   /** Called when a player moves. */
   onPlayerMove?(
      player: PlayerInfo,
      transform: Transform,
      api: ServerAPI,
   ): void | Promise<void>;
   /**
    * Called at a regular server interval (if supported by the runtime).
    * `tick` is a monotonically increasing integer starting at 0.
    * Use it to throttle server-side broadcasts — e.g. `tick % 3 === 0`.
    */
   onTick?(tick: number, api: ServerAPI): void | Promise<void>;
}
