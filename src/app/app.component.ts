import { Component, computed, inject, signal } from "@angular/core";
import { NavigationEnd, Router, RouterOutlet } from "@angular/router";
import { toSignal } from "@angular/core/rxjs-interop";
import { filter, map, startWith } from "rxjs";
import { AppHeaderComponent } from "./components/app-header/app-header.component";
import { IconPreloadService } from "./components/shared/icon/icon-preload.service";
import { GameSettingsDialogComponent } from "./components/editor/components/settings-dialog/components/game-settings-dialog/game-settings-dialog.component";

@Component({
  selector: "app-root",
  standalone: true,
  imports: [RouterOutlet, AppHeaderComponent, GameSettingsDialogComponent],
  templateUrl: "./app.component.html",
})
export class AppComponent {
  private readonly router = inject(Router);
  protected readonly settingsDialogOpen = signal<boolean>(false);

  private readonly url = toSignal(
    this.router.events.pipe(
      filter((e) => e instanceof NavigationEnd),
      map((e) => (e as NavigationEnd).urlAfterRedirects),
      startWith(this.router.url),
    ),
    { initialValue: this.router.url },
  );

  readonly showHeader = computed(() => !this.url().startsWith("/editor"));

  constructor() {
    inject(IconPreloadService);
  }

  protected openSettingsMenu(): void {
    this.settingsDialogOpen.set(true);
  }
}
