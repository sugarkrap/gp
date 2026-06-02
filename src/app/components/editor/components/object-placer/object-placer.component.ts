import { Component, inject, signal } from "@angular/core";
import { AssetRegistryService } from "../../../../common/services/asset-registry.service";
import { GameObjectType } from "../../../../common/models/game-object.model";

@Component({
  selector: "app-object-placer",
  standalone: true,
  templateUrl: "./object-placer.component.html",
  styleUrl: "./object-placer.component.css",
})
export class ObjectPlacerComponent {
  registry = inject(AssetRegistryService);

  newName = signal("");
  newType = signal<GameObjectType>("cube");

  readonly objectTypes: GameObjectType[] = ["cube", "sphere"];

  addObject(): void {
    if (!this.newName().trim()) return;
    this.registry.addObject({
      id: "obj-" + Date.now(),
      name: this.newName().trim(),
      type: this.newType(),
      category: "static",
      kind: "mesh",
    });
    this.newName.set("");
  }

  removeObject(id: string): void {
    this.registry.removeObject(id);
  }
}
