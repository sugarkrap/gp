import { Injectable, inject } from "@angular/core";
import { ThreeService } from "../../../app/three/three.service";
import type { AnimateOptions, LoadModelOptions } from "../../game-api.types";

@Injectable({ providedIn: "root" })
export class AnimationService {
  private readonly three = inject(ThreeService);

  animate(
    modelName: string,
    clipName: string | string[],
    options?: boolean | AnimateOptions,
  ): void {
    this.three.playAnimation(modelName, clipName, options);
  }

  onAnimationEvent(
    clipName: string,
    markerName: string,
    callback: () => void,
  ): () => void {
    return this.three.onAnimationEvent(clipName, markerName, callback);
  }

  async loadModel(
    name: string | string[],
    options?: LoadModelOptions,
  ): Promise<void> {
    const names = Array.isArray(name) ? name : [name];
    await Promise.all(names.map((n) => this.three.loadModel(n, options)));
  }
}
