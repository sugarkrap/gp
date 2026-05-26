import { Injectable, signal } from "@angular/core";

@Injectable({ providedIn: "root" })
export class WaterService {
  readonly enabled = signal(true);
  toggle(): void {
    this.enabled.update((v) => !v);
  }
}
