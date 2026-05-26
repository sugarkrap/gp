/** A scene object as returned by the game API. */
export interface SceneObject {
  id: string;
  name: string;
  type: string;
  position: { x: number; y: number; z: number };
  rotation: { x: number; y: number; z: number };
  color: string;
}

/** UI event types that game scripts can emit. */
export enum UI {
  CONVERSATION = "conversation",
  CROSSHAIR = "crosshair",
  CROUCH = "crouch",
}

/** Identifiers for available conversations. */
export enum CONVERSATION {
  DUMMY_CUBE = "dummy_cube",
}

/** Actions that UI components can send back to game scripts. */
export enum GameInput {
  CLOSE = "close",
  SELECT = "select",
}

/** A payload-typed input event sent from UI to game scripts. */
export interface GameInputEvent {
  action: GameInput;
  payload?: unknown;
}

/** A payload-typed output event emitted by a game script. */
export interface GameOutputEvent {
  event: UI;
  payload: unknown;
}

/** API surface passed to each game script's update() callback. */
export interface GameScriptAPI {
  getObjectByID(id: string): SceneObject | null;
  getObjectByName(name: string): SceneObject | null;
  getFacingObject(distance?: number): SceneObject | null;
  output(event: UI, payload: unknown): void;
  freezeController(): void;
  unfreezeController(): void;
}

/** Interface every game script must implement. */
export interface GameScript {
  update(api: GameScriptAPI): void;
  /** Called by ThreeService on keydown, only when the FPS controller is active (not frozen). */
  onKeyPressed?(key: string, api: GameScriptAPI): void;
  /** Called by ThreeService when a UI component sends an input event (e.g. conversation close). */
  onInputEvent?(action: GameInput, api: GameScriptAPI): void;
}
