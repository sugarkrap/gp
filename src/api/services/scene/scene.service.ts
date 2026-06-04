import { Injectable, inject } from "@angular/core";
import { ThreeService } from "../../../app/three/three.service";

@Injectable({ providedIn: "root" })
export class SceneService {
  private readonly three = inject(ThreeService);

  /**
   * Apply a `model` settings map.
   * - Model-level key `'<Model>'`: supports `{ scale: [x, y, z] }`.
   * - Node-level key `'<Model>/<Node>'`: supports `{ visibility: ... }`.
   */
  applyModelSettings(model: Record<string, unknown>): void {
    for (const [nodePath, cfg] of Object.entries(model)) {
      const slash = nodePath.indexOf("/");

      // ── Model-level settings (no slash) ─────────────────────────────────────
      if (slash < 0) {
        const modelName = nodePath;
        const settings  = cfg as Record<string, unknown> | null;
        if (settings?.["scale"] !== undefined) {
          const s = settings["scale"];
          if (!Array.isArray(s) || s.length !== 3 || s.some((v) => typeof v !== "number")) {
            throw new Error(`[set] model '${modelName}' scale must be [x, y, z] numbers.`);
          }
          if (!this.three.setModelScale(modelName, s[0] as number, s[1] as number, s[2] as number)) {
            throw new Error(`[set] Model '${modelName}' not found in the scene.`);
          }
        }
        continue;
      }

      const modelName = nodePath.slice(0, slash);
      const nodeName  = nodePath.slice(slash + 1);

      const vis =
        typeof cfg === "boolean"
          ? cfg
          : ((cfg as { visibility?: unknown } | null)?.visibility ?? undefined);
      let visible = true;
      let shadow  = true;
      if (typeof vis === "boolean") {
        visible = vis;
        shadow  = vis;
      } else if (vis && typeof vis === "object") {
        const v = vis as { visible?: boolean; shadow?: boolean };
        visible = v.visible ?? true;
        shadow  = v.shadow ?? visible;
      }
      this.three.setModelNodeVisibility(modelName, nodeName, visible, shadow);
    }
  }

  setCollisionEnabled(modelName: string, shapeName: string, enabled: boolean): boolean {
    return this.three.setCollisionEnabled(modelName, shapeName, enabled);
  }
}
