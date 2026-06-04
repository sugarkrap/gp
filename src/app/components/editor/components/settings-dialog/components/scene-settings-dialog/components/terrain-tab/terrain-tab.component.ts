import { Component, inject, input, output } from "@angular/core";
import { WaterService } from "../../../../../../../../three/world/water.service";
import { FogService } from "../../../../../../../../three/world/fog.service";
import { CloudService } from "../../../../../../../../three/world/cloud.service";
import { ValueSliderComponent } from "../../../../../value-slider/value-slider.component";

@Component({
  selector: "app-terrain-tab",
  standalone: true,
  imports: [ValueSliderComponent],
  templateUrl: "./terrain-tab.component.html",
  styleUrl: "./terrain-tab.component.scss",
})
export class TerrainTabComponent {
  protected readonly waterSvc = inject(WaterService);
  protected readonly fogSvc   = inject(FogService);
  protected readonly cloudSvc = inject(CloudService);

  readonly currentSegments = input<number>(64);
  readonly segmentsChange  = output<number>();

  protected readonly resolutions = [64, 128, 256];
}
