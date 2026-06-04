import { Component, inject } from "@angular/core";
import {
  GraphicsService,
  RENDER_SCALES,
  TEXTURE_SCALES,
} from "../../../../../../three/world/graphics.service";

@Component({
  selector: "app-graphics-tab",
  standalone: true,
  templateUrl: "./graphics-tab.component.html",
  styleUrl: "./graphics-tab.component.scss",
})
export class GraphicsTabComponent {
  protected readonly gfx = inject(GraphicsService);

  protected readonly renderScales  = RENDER_SCALES;
  protected readonly textureScales = TEXTURE_SCALES;

  protected renderLabel(v: number): string  { return `${v * 100}%`; }
  protected textureLabel(v: number): string {
    if (v === 1)    return "Full";
    if (v === 0.5)  return "Half";
    if (v === 0.25) return "Quarter";
    return `${v * 100}%`;
  }
}
