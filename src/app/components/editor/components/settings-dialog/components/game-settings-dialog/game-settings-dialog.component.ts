import { Component, output, signal } from "@angular/core";
import { DialogComponent } from "../../../../../shared/dialog/dialog.component";
import { GraphicsTabComponent } from "../../graphics-tab/graphics-tab.component";

export type GameSettingsTab = "graphics";

@Component({
  selector: "app-game-settings-dialog",
  standalone: true,
  imports: [DialogComponent, GraphicsTabComponent],
  templateUrl: "./game-settings-dialog.component.html",
  styleUrl: "./game-settings-dialog.component.scss",
})
export class GameSettingsDialogComponent {
  readonly cancel = output<void>();

  protected readonly activeTab = signal<GameSettingsTab>("graphics");
}
