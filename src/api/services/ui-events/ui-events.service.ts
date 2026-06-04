import { Injectable, inject } from "@angular/core";
import { GameBridgeService } from "../../game-bridge.service";
import type { UI } from "../../game-api.types";

@Injectable({ providedIn: "root" })
export class UIEventService {
  private readonly bridge = inject(GameBridgeService);

  output(event: UI, payload: unknown): void {
    this.bridge.emit(event, payload);
  }
}
