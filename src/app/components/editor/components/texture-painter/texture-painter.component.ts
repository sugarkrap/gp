import { Component, inject, signal } from "@angular/core";
import { AssetRegistryService } from "../../../../common/services/asset-registry.service";

@Component({
  selector: "app-texture-painter",
  standalone: true,
  templateUrl: "./texture-painter.component.html",
  styleUrl: "./texture-painter.component.css",
})
export class TexturePainterComponent {
  registry = inject(AssetRegistryService);

  newName = signal("");
  newColor = signal("#4caf50");
  selectedId = signal<string | null>(null);

  createTexture(): void {
    if (!this.newName().trim()) return;
    this.registry.addTexture({
      id: "tex-" + Date.now(),
      name: this.newName().trim(),
      color: this.newColor(),
      editorGenerated: true,
    });
    this.newName.set("");
  }

  selectTexture(id: string): void {
    this.selectedId.set(this.selectedId() === id ? null : id);
  }

  removeTexture(id: string): void {
    this.registry.removeTexture(id);
    if (this.selectedId() === id) this.selectedId.set(null);
  }
}
