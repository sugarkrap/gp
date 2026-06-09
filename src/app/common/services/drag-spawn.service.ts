import { Injectable, signal } from "@angular/core";
import type { GameObject } from "../models/game-object.model";
import type { Prefab } from "../models/prefab.model";

@Injectable({ providedIn: "root" })
export class DragSpawnService {
  /** The object currently being dragged from the palette, or null. */
  readonly dragging = signal<GameObject | null>(null);

  /** A prefab being dragged from the spawn palette, or null. */
  readonly draggingPrefab = signal<Prefab | null>(null);

  /** True when the user is dragging a connecting-point item (prefab editor only). */
  readonly draggingConnectingPoint = signal(false);

  startDrag(obj: GameObject): void {
    this.draggingPrefab.set(null);
    this.draggingConnectingPoint.set(false);
    this.dragging.set(obj);
  }

  startDragPrefab(prefab: Prefab): void {
    this.dragging.set(null);
    this.draggingConnectingPoint.set(false);
    this.draggingPrefab.set(prefab);
  }

  startDragConnectingPoint(): void {
    this.dragging.set(null);
    this.draggingPrefab.set(null);
    this.draggingConnectingPoint.set(true);
  }

  endDrag(): void {
    this.dragging.set(null);
    this.draggingPrefab.set(null);
    this.draggingConnectingPoint.set(false);
  }
}
