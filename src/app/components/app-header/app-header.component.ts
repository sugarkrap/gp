import { Component, inject } from "@angular/core";
import { RouterLink, RouterLinkActive } from "@angular/router";
import { StyleShaderService } from "../../three/style-shader.service";
import { WaterService } from "../../three/world/water.service";

@Component({
  selector: "app-header",
  standalone: true,
  imports: [RouterLink, RouterLinkActive],
  templateUrl: "./app-header.component.html",
  styleUrl: "./app-header.component.css",
})
export class AppHeaderComponent {
  readonly style = inject(StyleShaderService);
  readonly water = inject(WaterService);
}
