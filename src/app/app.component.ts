import { Component, inject } from "@angular/core";
import { RouterOutlet } from "@angular/router";
import { AppHeaderComponent } from "./components/app-header/app-header.component";
import { IconPreloadService } from "./components/shared/icon/icon-preload.service";

@Component({
  selector: "app-root",
  standalone: true,
  imports: [RouterOutlet, AppHeaderComponent],
  templateUrl: "./app.component.html",
})
export class AppComponent {
  constructor() {
    inject(IconPreloadService);
  }
}
