import { Component, inject, signal } from "@angular/core";
import { AssetRegistryService } from "../../../../../../../../common/services/asset-registry.service";

@Component({
  selector: "app-colors-tab",
  standalone: true,
  templateUrl: "./colors-tab.component.html",
  styleUrl: "./colors-tab.component.scss",
})
export class ColorsTabComponent {
  protected readonly registry = inject(AssetRegistryService);

  protected readonly newColorName = signal("");
  protected readonly newColorHex  = signal("#cc8844");

  protected customColors = () => this.registry.textures().filter((t) => t.custom);

  protected addCustomColor(): void {
    const name = this.newColorName().trim() || "Custom";
    this.registry.addCustomColor(name, this.newColorHex());
    this.newColorName.set("");
  }

  protected removeCustomColor(id: string): void {
    this.registry.removeCustomColor(id);
  }
}
