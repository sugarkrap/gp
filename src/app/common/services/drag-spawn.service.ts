import { Injectable, signal } from "@angular/core";
import type { GameObject } from "../models/game-object.model";

@Injectable({ providedIn: "root" })
export class DragSpawnService {
  /** The object currently being dragged from the palette, or null. */
  readonly dragging = signal<GameObject | null>(null);

  startDrag(obj: GameObject): void {
    this.dragging.set(obj);
  }

  endDrag(): void {
    this.dragging.set(null);
  }
}
