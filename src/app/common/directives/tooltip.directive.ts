import { Directive, ElementRef, HostListener, Input, OnDestroy } from "@angular/core";

@Directive({
  selector: "[appTooltip]",
  standalone: true,
})
export class TooltipDirective implements OnDestroy {
  @Input() appTooltip = "";
  @Input() appTooltipShortcut = "";

  private el: HTMLElement | null = null;

  constructor(private host: ElementRef<HTMLElement>) {}

  @HostListener("mouseenter")
  show(): void {
    if (!this.appTooltip) return;
    this.hide();

    const tip = document.createElement("div");
    tip.className = "platinum-tooltip";

    const label = document.createElement("span");
    label.textContent = this.appTooltip;
    tip.appendChild(label);

    if (this.appTooltipShortcut) {
      const key = document.createElement("span");
      key.className = "platinum-tooltip-key";
      key.textContent = this.appTooltipShortcut;
      tip.appendChild(key);
    }

    document.body.appendChild(tip);
    this.el = tip;

    const rect = this.host.nativeElement.getBoundingClientRect();
    const tipW = tip.offsetWidth;
    const tipH = tip.offsetHeight;
    let left = rect.right + 8;
    let top = rect.top + (rect.height - tipH) / 2;
    if (left + tipW > window.innerWidth) left = rect.left - tipW - 8;
    if (top < 4) top = 4;
    if (top + tipH > window.innerHeight - 4) top = window.innerHeight - tipH - 4;
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  }

  @HostListener("mouseleave")
  hide(): void {
    this.el?.remove();
    this.el = null;
  }

  ngOnDestroy(): void {
    this.hide();
  }
}
