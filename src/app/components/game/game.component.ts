import { Component, ElementRef, ViewChild, AfterViewInit } from "@angular/core";
import { ThreeService } from "../../three/three.service";
import { FpsDisplayComponent } from "./fps-display/fps-display.component";
import { LoadingOverlayComponent } from "../shared/loading-overlay/loading-overlay.component";
import { ConversationComponent } from "./conversation/conversation.component";
import { CrosshairComponent } from "./crosshair/crosshair.component";

@Component({
  selector: "app-game",
  standalone: true,
  imports: [
    FpsDisplayComponent,
    LoadingOverlayComponent,
    ConversationComponent,
    CrosshairComponent,
  ],
  templateUrl: "./game.component.html",
  styleUrl: "./game.component.css",
})
export class GameComponent implements AfterViewInit {
  @ViewChild("canvas") canvasRef!: ElementRef<HTMLCanvasElement>;

  constructor(private three: ThreeService) {}

  ngAfterViewInit(): void {
    void this.three.init(this.canvasRef.nativeElement);
  }
}
