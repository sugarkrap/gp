import { Component, OnDestroy, output, signal } from "@angular/core";

export interface BoxSelectRect {
  /** Left/top in the container's local coordinate space (CSS pixels). */
  left: number;
  top: number;
  width: number;
  height: number;
  /** Right/bottom convenience, recomputed each emit. */
  right: number;
  bottom: number;
  /** Whether the user actually dragged past the threshold (vs a single click). */
  dragged: boolean;
  /** True if the originating mousedown carried Shift (for additive selection). */
  shift: boolean;
}

/**
 * Reusable marquee/box-select overlay. Host calls `begin(event, container)`
 * from a mousedown handler; the component then owns global mousemove/up,
 * draws the rectangle inside `container` (so it scrolls with the content),
 * and emits start/change/end with rects in container-local coordinates.
 */
@Component({
  selector: "app-box-select",
  standalone: true,
  templateUrl: "./box-select.component.html",
  styleUrl: "./box-select.component.css",
})
export class BoxSelectComponent implements OnDestroy {
  /** Pixels the mouse must travel before we consider it a drag (not a click). */
  static readonly DRAG_THRESHOLD = 3;

  readonly visible = signal(false);
  readonly rectLeft = signal(0);
  readonly rectTop = signal(0);
  readonly rectWidth = signal(0);
  readonly rectHeight = signal(0);

  readonly selectionStart = output<BoxSelectRect>();
  readonly selectionChange = output<BoxSelectRect>();
  readonly selectionEnd = output<BoxSelectRect>();

  private container: HTMLElement | null = null;
  private originX = 0;
  private originY = 0;
  private dragged = false;
  private shift = false;

  private readonly boundMove = this.onMove.bind(this);
  private readonly boundUp = this.onUp.bind(this);

  /**
   * Begin a box-select. `container` is the element whose local coordinate
   * system the rect is reported in; the marquee div is positioned inside it,
   * so the container should be `position: relative` (or already contain
   * absolutely-positioned children, like a scrollable inner content div).
   */
  begin(e: MouseEvent, container: HTMLElement): void {
    this.container = container;
    const p = this.toLocal(e);
    this.originX = p.x;
    this.originY = p.y;
    this.dragged = false;
    this.shift = e.shiftKey;
    this.rectLeft.set(p.x);
    this.rectTop.set(p.y);
    this.rectWidth.set(0);
    this.rectHeight.set(0);
    this.visible.set(false);
    window.addEventListener("mousemove", this.boundMove);
    window.addEventListener("mouseup", this.boundUp);
    this.selectionStart.emit(this.currentRect());
  }

  ngOnDestroy(): void {
    window.removeEventListener("mousemove", this.boundMove);
    window.removeEventListener("mouseup", this.boundUp);
  }

  private onMove(e: MouseEvent): void {
    if (!this.container) return;
    const p = this.toLocal(e);
    const dx = p.x - this.originX;
    const dy = p.y - this.originY;
    if (
      !this.dragged &&
      Math.abs(dx) < BoxSelectComponent.DRAG_THRESHOLD &&
      Math.abs(dy) < BoxSelectComponent.DRAG_THRESHOLD
    ) {
      return;
    }
    this.dragged = true;
    this.visible.set(true);
    this.rectLeft.set(Math.min(this.originX, p.x));
    this.rectTop.set(Math.min(this.originY, p.y));
    this.rectWidth.set(Math.abs(dx));
    this.rectHeight.set(Math.abs(dy));
    this.selectionChange.emit(this.currentRect());
  }

  private onUp(_e: MouseEvent): void {
    window.removeEventListener("mousemove", this.boundMove);
    window.removeEventListener("mouseup", this.boundUp);
    const rect = this.currentRect();
    this.visible.set(false);
    this.container = null;
    this.selectionEnd.emit(rect);
  }

  private currentRect(): BoxSelectRect {
    const left = this.rectLeft();
    const top = this.rectTop();
    const width = this.rectWidth();
    const height = this.rectHeight();
    return {
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
      dragged: this.dragged,
      shift: this.shift,
    };
  }

  private toLocal(e: MouseEvent): { x: number; y: number } {
    const r = this.container!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
}
