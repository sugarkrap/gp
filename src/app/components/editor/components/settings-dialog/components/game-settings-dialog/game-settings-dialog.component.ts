import { Component, output } from "@angular/core";
import { DialogComponent } from "../../../../../shared/dialog/dialog.component";

@Component({
  selector: "app-game-settings-dialog",
  standalone: true,
  imports: [DialogComponent],
  templateUrl: "./game-settings-dialog.component.html",
  styleUrl: "./game-settings-dialog.component.scss",
})
export class GameSettingsDialogComponent {
  readonly cancel = output<void>();
}
