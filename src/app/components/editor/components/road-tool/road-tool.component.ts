import { Component, inject } from "@angular/core";
import { TerrainRoadService } from "../terrain-editor/services/terrain-road.service";
import { ROAD_PIECE_DEFS } from "../../../../common/models/road.model";

@Component({
  selector: "app-road-tool",
  standalone: true,
  templateUrl: "./road-tool.component.html",
  styleUrl: "./road-tool.component.scss",
})
export class RoadToolComponent {
  protected readonly roadSvc = inject(TerrainRoadService);
  protected readonly pieceDefs = ROAD_PIECE_DEFS;
}
