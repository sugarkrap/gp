import { Component, input, output } from "@angular/core";
import { ROAD_PIECE_DEFS, ROAD_STYLE_DEFS } from "../../../../common/models/road.model";

@Component({
  selector: "app-road-tool",
  standalone: true,
  templateUrl: "./road-tool.component.html",
  styleUrl: "./road-tool.component.scss",
})
export class RoadToolComponent {
  readonly activePieceId = input<string>("straight");
  readonly activeStyleId = input<string>("generated");
  readonly pieceChange = output<string>();
  readonly styleChange = output<string>();
  protected readonly pieceDefs = ROAD_PIECE_DEFS;
  protected readonly styleDefs = ROAD_STYLE_DEFS;
}
