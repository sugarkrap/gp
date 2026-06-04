import { Injectable, inject } from "@angular/core";
import { ThreeService } from "../../../app/three/three.service";
import type { SettingValue } from "../../game-api.types";

@Injectable({ providedIn: "root" })
export class ControllerService {
  private readonly three = inject(ThreeService);

  freeze(): void   { this.three.freezeController(); }
  unfreeze(): void { this.three.unfreezeController(); }

  disableCrouchCamera(): void { this.three.disableCrouchCamera(); }
  enableCrouchCamera(): void  { this.three.enableCrouchCamera(); }

  /** Handle all `fps.controller.*` and related setting keys. */
  apply(key: string, value: SettingValue): void {
    switch (key) {
      case "fps.controller.model":
        this.three.setFollowModel(this._asStringOrNull(key, value));
        break;
      case "fps.controller.spawnAt": {
        const spawnerName = this._asStringOrNull(key, value);
        if (spawnerName && !this.three.teleportToSpawner(spawnerName)) {
          throw new Error(`[set] Spawner '${spawnerName}' not found in the scene.`);
        }
        break;
      }
      case "fps.controller.crouch.cooldown":
        if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
          throw new Error(
            `[set] '${key}' expects a non-negative number (ms), got: ${value}`,
          );
        }
        this.three.setCrouchCooldown(value);
        break;
      case "fps.controller.speed":
        this.three.setControllerSpeed(this._asNonNeg(key, value));
        break;
      case "fps.controller.crouch.speedMultiplier":
        this.three.setCrouchSpeedFactor(this._asNonNeg(key, value));
        break;
      default:
        throw new Error(`[ControllerService] Unknown controller key: '${key}'`);
    }
  }

  private _asStringOrNull(key: string, value: SettingValue): string | null {
    if (value === null || typeof value === "string") return value;
    throw new Error(`[set] '${key}' expects a string or null, got: ${value}`);
  }

  private _asNonNeg(key: string, value: SettingValue): number {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      throw new Error(`[set] '${key}' expects a non-negative number, got: ${value}`);
    }
    return value;
  }
}
