import "zone.js";
import "@angular/compiler";
import { bootstrapApplication } from "@angular/platform-browser";
import { provideRouter } from "@angular/router";
import { GameComponent } from "./app/components/game/game.component";

bootstrapApplication(GameComponent, {
  providers: [
    provideRouter([{ path: "**", component: GameComponent }]),
  ],
}).catch(console.error);
