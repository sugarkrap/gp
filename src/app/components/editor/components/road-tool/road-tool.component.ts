import { Component, input, output } from "@angular/core";
import { ROAD_PIECE_DEFS } from "../../../../common/models/road.model";

@Component({
  selector: "app-road-tool",
  standalone: true,
  templateUrl: "./road-tool.component.html",
  styleUrl: "./road-tool.component.scss",
})
export class RoadToolComponent {
  readonly activePieceId = input<string>("straight");
  readonly pieceChange = output<string>();
  protected readonly pieceDefs = ROAD_PIECE_DEFS;
}
