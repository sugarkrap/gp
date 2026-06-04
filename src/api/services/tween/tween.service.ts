import { Injectable } from "@angular/core";
import type { TweenOptions, EasingType } from "../../game-api.types";

@Injectable({ providedIn: "root" })
export class TweenService {
  wait(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  tween(
    from: number,
    to: number,
    options: TweenOptions,
    onUpdate: (value: number) => void,
  ): Promise<void> {
    return new Promise<void>((resolve) => {
      const start = performance.now();
      const { duration, easing = "linear" } = options;
      const tick = (now: number): void => {
        const t = Math.min((now - start) / duration, 1);
        onUpdate(from + (to - from) * this.ease(easing, t));
        if (t < 1) requestAnimationFrame(tick);
        else resolve();
      };
      requestAnimationFrame(tick);
    });
  }

  ease(type: EasingType, t: number): number {
    switch (type) {
      case "easeIn":  return t * t;
      case "easeOut": return 1 - (1 - t) * (1 - t);
      case "bezier":  return t * t * (3 - 2 * t);
      default:        return t;
    }
  }
}
