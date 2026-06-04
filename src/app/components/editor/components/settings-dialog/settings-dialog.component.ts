import { Component, inject, input, output, signal } from "@angular/core";
import { AssetRegistryService } from "../../../../common/services/asset-registry.service";
import { WaterService } from "../../../../three/world/water.service";
import { FogService } from "../../../../three/world/fog.service";
import { CloudService } from "../../../../three/world/cloud.service";
import { MoonService } from "../../../../three/world/moon.service";
import { ValueSliderComponent } from "../value-slider/value-slider.component";
import { GameTexture } from "../../../../common/models/texture.model";

export type SettingsTab = "terrain" | "moon" | "colors";
export type SettingsMode = "game" | "scene";
@Component({
  selector: "app-settings-dialog",
  standalone: true,
  imports: [ValueSliderComponent],
  templateUrl: "./settings-dialog.component.html",
  styleUrl: "./settings-dialog.component.css",
})
export class SettingsDialogComponent {
  readonly registry = inject(AssetRegistryService);
  readonly waterSvc = inject(WaterService);
  readonly fogSvc = inject(FogService);
  readonly cloudSvc = inject(CloudService);
  readonly moonSvc = inject(MoonService);

  protected readonly settingsMode = input<SettingsMode>("scene");

  currentSegments = input<number>(64);

  cancel = output<void>();
  segmentsChange = output<number>();

  activeTab = signal<SettingsTab>("terrain");

  readonly resolutions = [64, 128, 256];

  // New custom-color form state.
  newColorName = signal("");
  newColorHex = signal("#cc8844");

  /** Custom (user-defined) paint colors registered so far. */
  customColors = () => this.registry.textures().filter((t) => t.custom);

  addCustomColor(): void {
    const name = this.newColorName().trim() || "Custom";
    this.registry.addCustomColor(name, this.newColorHex());
    this.newColorName.set("");
  }

  removeCustomColor(id: string): void {
    this.registry.removeCustomColor(id);
  }

  /** CSS background-image for a texture swatch (its map image, when present). */
  swatchBg(tex: GameTexture): string {
    const src = tex.url ?? tex.dataUrl;
    return src ? `url('${src}')` : "none";
  }

  onBackdropClick(e: MouseEvent) {
    if ((e.target as HTMLElement).classList.contains("backdrop")) {
      this.cancel.emit();
    }
  }
}
