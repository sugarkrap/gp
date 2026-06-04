import { Component, inject, output } from "@angular/core";
import { RouterLink, RouterLinkActive } from "@angular/router";
import { StyleShaderService } from "../../three/style-shader.service";

@Component({
  selector: "app-header",
  standalone: true,
  imports: [RouterLink, RouterLinkActive],
  templateUrl: "./app-header.component.html",
  styleUrl: "./app-header.component.scss",
})
export class AppHeaderComponent {
  readonly style = inject(StyleShaderService);

  public readonly onSettingMenuOpen = output<void>();

  protected openSettingsMenu(): void {
    this.onSettingMenuOpen.emit();
  }
}
