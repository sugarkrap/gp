import { Component, inject } from "@angular/core";
import { ThreeService } from "../../../three/three.service";

@Component({
  selector: "app-fps-display",
  standalone: true,
  templateUrl: "./fps-display.component.html",
  styleUrl: "./fps-display.component.css",
})
export class FpsDisplayComponent {
  three = inject(ThreeService);
}
