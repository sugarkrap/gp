import { Injectable } from "@angular/core";
import { Subject } from "rxjs";
import type {
  GameOutputEvent,
  GameInputEvent,
  UI,
  GameInput,
} from "./game-api.types";

/**
 * Angular bridge between game scripts and UI components.
 * Scripts call output() → Angular components subscribe to stream$.
 * UI components call sendInput() → game scripts receive via onInputEvent().
 */
@Injectable({ providedIn: "root" })
export class GameBridgeService {
  private readonly _stream = new Subject<GameOutputEvent>();
  private readonly _input$ = new Subject<GameInputEvent>();

  /** Observable stream of all events emitted by game scripts. */
  readonly stream$ = this._stream.asObservable();

  /** Observable stream of input events sent from UI components to game scripts. */
  readonly gameInput$ = this._input$.asObservable();

  emit(event: UI, payload: unknown): void {
    this._stream.next({ event, payload });
  }

  sendInput(action: GameInput, payload?: unknown): void {
    this._input$.next({ action, payload });
  }
}
