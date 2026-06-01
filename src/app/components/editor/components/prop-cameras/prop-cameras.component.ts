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
import { ContextMenuComponent } from "../../../shared/context-menu/context-menu.component";
import type { ContextMenuItem } from "../../../shared/context-menu/context-menu.component";
import { PropCamerasService } from "../terrain-editor/services/prop-cameras.service";

@Component({
  selector: "app-prop-cameras",
  standalone: true,
  imports: [FormsModule, ContextMenuComponent],
  templateUrl: "./prop-cameras.component.html",
  styleUrl: "./prop-cameras.component.css",
})
export class PropCamerasComponent implements OnDestroy {
  readonly svc = inject(PropCamerasService);

  readonly contextMenuVisible = signal(false);
  readonly contextMenuX = signal(0);
  readonly contextMenuY = signal(0);
  private contextMenuTargetId: string | null = null;

  readonly contextMenuItems: ContextMenuItem[] = [
    { label: "Rename", value: "rename" },
    { label: "Duplicate", value: "duplicate" },
    { label: "Delete", value: "delete", danger: true },
  ];

  @ViewChildren("nameInput") nameInputs!: QueryList<
    ElementRef<HTMLInputElement>
  >;

  /** Id currently being renamed inline (null = none). */
  readonly editingId = signal<string | null>(null);
  /** Uncommitted text while renaming. */
  editingText = "";

  ngOnDestroy(): void {
    this.svc.clear();
  }

  selectCamera(id: string): void {
    this.commitRename();
    this.svc.selectedId.set(id);
  }

  startRename(id: string, currentName: string, event: Event): void {
    event.stopPropagation();
    this.commitRename();
    this.editingId.set(id);
    this.editingText = currentName;
    // Focus the input after Angular renders it.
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
    if (text) this.svc.rename(id, text);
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

  openContextMenu(e: MouseEvent, id: string): void {
    e.preventDefault();
    e.stopPropagation();
    this.contextMenuTargetId = id;
    this.contextMenuX.set(e.clientX);
    this.contextMenuY.set(e.clientY);
    this.contextMenuVisible.set(true);
  }

  onContextMenuSelect(value: string): void {
    this.contextMenuVisible.set(false);
    const id = this.contextMenuTargetId;
    if (!id) return;
    if (value === "delete") {
      this.svc.selectedId.set(id);
      this.svc.deleteSelected();
    } else if (value === "duplicate") {
      this.svc.duplicateCamera(id);
    } else if (value === "rename") {
      const cam = this.svc.cameras().find((c) => c.id === id);
      if (cam) {
        const el = this.nameInputs.find((_, i) => {
          const cams = this.svc.cameras();
          return cams[i]?.id === id;
        });
        this.startRename(id, cam.name, new MouseEvent("click"));
      }
    }
  }

  @HostListener("document:keydown", ["$event"])
  onKeyDown(e: KeyboardEvent): void {
    if (e.key === "Delete" && this.svc.selectedId() && !this.editingId()) {
      e.preventDefault();
      this.svc.deleteSelected();
    }
    if (e.key === "F2" && this.svc.selectedId() && !this.editingId()) {
      const cam = this.svc.selected();
      if (cam) this.startRename(cam.id, cam.name, new MouseEvent("click"));
    }
  }
}
