import { Component, inject } from "@angular/core";
import { MoonService } from "../../../../../../../../three/world/moon.service";
import { AssetRegistryService } from "../../../../../../../../common/services/asset-registry.service";
import { ValueSliderComponent } from "../../../../../value-slider/value-slider.component";
import type { GameTexture } from "../../../../../../../../common/models/texture.model";

@Component({
  selector: "app-moon-tab",
  standalone: true,
  imports: [ValueSliderComponent],
  templateUrl: "./moon-tab.component.html",
  styleUrl: "./moon-tab.component.scss",
})
export class MoonTabComponent {
  protected readonly moonSvc  = inject(MoonService);
  protected readonly registry = inject(AssetRegistryService);

  protected swatchBg(tex: GameTexture): string {
    const src = tex.url ?? tex.dataUrl;
    return src ? `url('${src}')` : "none";
  }
}
