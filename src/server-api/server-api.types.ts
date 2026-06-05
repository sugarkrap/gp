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
}

/** Configuration for the game server. Merged across all server scripts. */
export interface ServerConfig {
  port?: number;
  title?: string;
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
  onPlayerDisconnect?(player: PlayerInfo, api: ServerAPI): void | Promise<void>;
  /** Called when a player spawns in the world. */
  onPlayerSpawn?(player: PlayerInfo, api: ServerAPI): void | Promise<void>;
  /** Called when a player moves. */
  onPlayerMove?(
    player: PlayerInfo,
    position: { x: number; y: number; z: number },
    api: ServerAPI,
  ): void | Promise<void>;
}
