import { Component, computed, inject, input } from "@angular/core";
import { AssetRegistryService } from "../../../../common/services/asset-registry.service";
import type { PlacedObjectInfo } from "../../../../common/models/game-object.model";

@Component({
  selector: "app-prop-panel",
  standalone: true,
  templateUrl: "./prop-panel.component.html",
  styleUrl: "./prop-panel.component.css",
})
export class PropPanelComponent {
  registry = inject(AssetRegistryService);

  prop = input<PlacedObjectInfo | null>(null);

  readonly rotationDeg = computed(() => {
    const p = this.prop();
    if (!p) return { x: 0, y: 0, z: 0 };
    const r = 180 / Math.PI;
    return { x: p.rotation.x * r, y: p.rotation.y * r, z: p.rotation.z * r };
  });

  readonly textureName = computed(() => {
    const texId = this.prop()?.textureId;
    if (!texId) return "None";
    return this.registry.textures().find((t) => t.id === texId)?.name ?? texId;
  });

  readonly animationName = computed(() => {
    const p = this.prop();
    if (!p) return null;
    if (p.propAnimationId) {
      return `Prop: ${p.propAnimationId}`;
    }
    if (p.animationId) {
      const entry = this.registry.animations().find((a) => a.id === p.animationId);
      return entry?.name ?? p.animationId;
    }
    return null;
  });

  readonly defName = computed(() => {
    const defId = this.prop()?.defId;
    if (!defId) return "—";
    return this.registry.objects().find((o) => o.id === defId)?.name ?? defId;
  });

  categoryIcon(cat: string): string {
    switch (cat) {
      case "static": return "📦";
      case "particle": return "✨";
      case "light": return "💡";
      case "camera": return "📷";
      default: return "·";
    }
  }
}
