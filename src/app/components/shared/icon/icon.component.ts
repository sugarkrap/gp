import { Component, input, computed } from "@angular/core";
import type { IconName } from "./icon-names";

@Component({
  selector: "app-icon",
  standalone: true,
  template: `<img
    [src]="src()"
    [alt]="name()"
    class="icon"
    [style.width.px]="size()"
    [style.height.px]="size()" />`,
  styles: [
    `
      :host {
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }
      .icon {
        object-fit: contain;
      }
    `,
  ],
})
export class IconComponent {
  name = input.required<IconName>();
  size = input<number>(24);
  src = computed(() => `/images/icons/${this.name()}.png`);
}
