import { Component, inject, OnInit, signal } from "@angular/core";
import { GameBridgeService } from "../../../../api/game-bridge.service";
import { UI } from "../../../../api/game-api.types";

export type LoadingMode = "fullscreen" | "minimal";

export enum Action {
  DISPLAY = "display",
  HIDE = "hide",
  UPDATE = "update",
  MODE = "mode",
}

@Component({
  selector: "app-loading",
  standalone: true,
  templateUrl: "./loading.component.html",
  styleUrls: ["./loading.component.scss"],
})
export class LoadingComponent implements OnInit {
  private readonly bridge = inject(GameBridgeService);
  protected readonly visible = signal<boolean>(true);
  protected readonly percent = signal<number>(0);
  protected readonly mode = signal<LoadingMode>("fullscreen");

  ngOnInit(): void {
    this.bridge.stream$.subscribe(({ event, payload }) => {
      if (event === UI.LOADING) {
        const { action, value } = payload as {
          action: Action;
          value?: unknown;
        };
        switch (action) {
          case Action.DISPLAY:
            this.visible.set(true);
            break;
          case Action.HIDE:
            this.visible.set(false);
            break;
          case Action.UPDATE:
            if (typeof value === "number") {
              this.percent.set(value);
            }
            break;
          case Action.MODE:
            if (value === "fullscreen" || value === "minimal") {
              this.mode.set(value);
            }
            break;
        }
      }
    });
  }
}
