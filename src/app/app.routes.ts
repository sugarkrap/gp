import { Routes } from "@angular/router";
import { GameComponent } from "./components/game/game.component";
import { EditorComponent } from "./components/editor/editor.component";
import { unsavedChangesGuard } from "./terrain-unsaved.guard";

export const routes: Routes = [
  { path: "", component: GameComponent },
  {
    path: "editor",
    title: "editor",
    component: EditorComponent,
    canDeactivate: [unsavedChangesGuard],
  },
];
