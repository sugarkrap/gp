import {
  Component,
  ElementRef,
  HostListener,
  OnDestroy,
  ViewChildren,
  QueryList,
  inject,
  signal,
} from "@angular/core";
import { FormsModule } from "@angular/forms";
import { PropLightsService } from "../terrain-editor/services/prop-lights.service";
import { LightAnimDialogComponent } from "./light-anim-dialog.component";
import type { PropLight } from "../../../../common/models/prop-light.model";

@Component({
  selector: "app-prop-lights",
  standalone: true,
  imports: [FormsModule, LightAnimDialogComponent],
  templateUrl: "./prop-lights.component.html",
  styleUrl: "./prop-lights.component.css",
})
export class PropLightsComponent implements OnDestroy {
  readonly svc = inject(PropLightsService);

  @ViewChildren("nameInput") nameInputs!: QueryList<
    ElementRef<HTMLInputElement>
  >;

  /** Id currently being renamed inline (null = none). */
  readonly editingId = signal<string | null>(null);
  /** Id of the light whose animation dialog is open (null = closed). */
  readonly animDialogId = signal<string | null>(null);
  /** Uncommitted text while renaming. */
  editingText = "";

  ngOnDestroy(): void {
    this.svc.clear();
  }

  selectLight(id: string): void {
    this.commitRename();
    this.svc.selectedId.set(id);
  }

  startRename(id: string, currentName: string, event: Event): void {
    event.stopPropagation();
    this.commitRename();
    this.editingId.set(id);
    this.editingText = currentName;
    setTimeout(() => {
      const input = this.nameInputs.first;
      if (input) {
        input.nativeElement.focus();
        input.nativeElement.select();
      }
    });
  }

  commitRename(): void {
    const id = this.editingId();
    if (!id) return;
    const text = this.editingText.trim();
    if (text) this.svc.updateLight(id, { name: text });
    this.editingId.set(null);
  }

  onRenameKeyDown(e: KeyboardEvent): void {
    if (e.key === "Enter") {
      e.preventDefault();
      this.commitRename();
    }
    if (e.key === "Escape") {
      this.editingId.set(null);
    }
  }

  onColorChange(id: string, value: string): void {
    this.svc.updateLight(id, { color: value });
  }

  onIntensityChange(id: string, value: string): void {
    this.svc.updateLight(id, { intensity: +value });
  }

  onAnimationChange(id: string, value: string): void {
    this.svc.updateLight(id, { intensityAnimation: value as 'none' | 'flame' });
  }

  openAnimDialog(id: string, event: Event): void {
    event.stopPropagation();
    this.commitRename();
    this.animDialogId.set(id);
  }

  onAnimDialogChange(changes: Partial<PropLight>): void {
    const id = this.animDialogId();
    if (id) this.svc.updateLight(id, changes);
  }

  @HostListener("document:keydown", ["$event"])
  onKeyDown(e: KeyboardEvent): void {
    if (e.key === "Delete" && this.svc.selectedId() && !this.editingId()) {
      e.preventDefault();
      this.svc.deleteSelected();
    }
  }
}
