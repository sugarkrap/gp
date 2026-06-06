/** Types of events emitted by the FPS controller. */
export enum CONTROLLER_EVENT_TYPE {
  KEY_DOWN = "key_down",
  KEY_UP = "key_up",
  MOUSE_MOVE = "mouse_move",
  MOUSE_DOWN = "mouse_down",
  MOUSE_UP = "mouse_up",
  MOUSE_WHEEL_SCROLL = "mouse_wheel_scroll",
  ACTION_CHANGE = "action_change",
}

/** High-level player action state derived from controller physics each frame. */
export enum PLAYER_ACTION {
  IDLE = "idle",
  WALKING = "walking",
  RUNNING = "running", // reserved — e.g. sprint key held
  CROUCHING = "crouching",
  JUMPING = "jumping", // airborne, velocity.y > 0
  FALLING = "falling", // airborne, velocity.y < 0
}

/** Snapshot of mouse state attached to every controller event. */
export interface ControllerMouseState {
  /** Horizontal movement delta since last frame (pixels). */
  x: number;
  /** Vertical movement delta since last frame (pixels). */
  y: number;
  /** Currently pressed mouse button indices (0 = left, 1 = middle, 2 = right). */
  press: number[];
}

/**
 * Emitted by the FPS controller for key presses, mouse input, and player
 * action transitions.  Delivered to `GameScript.onControllerEvent()`.
 */
export interface ControllerEvent {
  type: CONTROLLER_EVENT_TYPE;
  /**
   * Key code (e.g. `'KeyW'`, `'Space'`) — present for
   * `KEY_DOWN` and `KEY_UP` events.
   */
  key?: string;
  /**
   * Mouse snapshot — present for `MOUSE_MOVE`, `MOUSE_DOWN`, `MOUSE_UP`.
   * `x`/`y` are the movement deltas for the current frame.
   */
  mouse?: ControllerMouseState;
  /**
   * Current player action — always present.
   * On `ACTION_CHANGE` events this is the *new* action.
   */
  action: PLAYER_ACTION;
  /**
   * Scroll delta — present for `MOUSE_WHEEL_SCROLL` events.
   * `y` > 0 means scroll down/out; `y` < 0 means scroll up/in
   * (matches DOM `WheelEvent.deltaY`).
   */
  wheelDelta?: { x: number; y: number; z: number };
  /**
   * Whether the player is in a crouching stance — always present.
   * Independent of `action`: WALKING can occur while crouching.
   */
  isCrouching: boolean;
}
