import { Injectable, signal } from "@angular/core";
import type { GameObject } from "../models/game-object.model";

@Injectable({ providedIn: "root" })
export class DragSpawnService {
  /** The object currently being dragged from the palette, or null. */
  readonly dragging = signal<GameObject | null>(null);

  /** True when the user is dragging a connecting-point item (prefab editor only). */
  readonly draggingConnectingPoint = signal(false);

  startDrag(obj: GameObject): void {
    this.draggingConnectingPoint.set(false);
    this.dragging.set(obj);
  }

  startDragConnectingPoint(): void {
    this.dragging.set(null);
    this.draggingConnectingPoint.set(true);
  }

  endDrag(): void {
    this.dragging.set(null);
    this.draggingConnectingPoint.set(false);
  }
}
