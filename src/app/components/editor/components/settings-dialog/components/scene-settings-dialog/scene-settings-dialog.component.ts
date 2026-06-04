import { Component, input, output, signal } from "@angular/core";
import { DialogComponent } from "../../../../../shared/dialog/dialog.component";
import { TerrainTabComponent } from "./components/terrain-tab/terrain-tab.component";
import { MoonTabComponent } from "./components/moon-tab/moon-tab.component";
import { ColorsTabComponent } from "./components/colors-tab/colors-tab.component";
import { GraphicsTabComponent } from "../graphics-tab/graphics-tab.component";

export type SceneSettingsTab = "terrain" | "moon" | "colors" | "graphics";

@Component({
  selector: "app-scene-settings-dialog",
  standalone: true,
  imports: [
    DialogComponent,
    TerrainTabComponent,
    MoonTabComponent,
    ColorsTabComponent,
    GraphicsTabComponent,
  ],
  templateUrl: "./scene-settings-dialog.component.html",
  styleUrl: "./scene-settings-dialog.component.scss",
})
export class SceneSettingsDialogComponent {
  readonly currentSegments = input<number>(64);

  readonly cancel = output<void>();
  readonly segmentsChange = output<number>();

  protected readonly activeTab = signal<SceneSettingsTab>("terrain");
}
