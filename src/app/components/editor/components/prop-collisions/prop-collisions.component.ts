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
import { BoundsService } from "../terrain-editor/services/bounds.service";
import type { BoundingShape } from "../../../../common/models/bounding-box.model";

@Component({
  selector: "app-prop-collisions",
  standalone: true,
  imports: [FormsModule, ContextMenuComponent],
  templateUrl: "./prop-collisions.component.html",
  styleUrl: "./prop-collisions.component.css",
})
export class PropCollisionsComponent implements OnDestroy {
  readonly svc = inject(BoundsService);

  readonly contextMenuVisible = signal(false);
  readonly contextMenuX = signal(0);
  readonly contextMenuY = signal(0);
  private contextMenuTargetId: string | null = null;

  readonly contextMenuItems: ContextMenuItem[] = [
    { label: "Rename", value: "rename" },
    { label: "Delete", value: "delete", danger: true },
  ];

  @ViewChildren("nameInput") nameInputs!: QueryList<
    ElementRef<HTMLInputElement>
  >;

  readonly editingId = signal<string | null>(null);
  editingText = "";

  ngOnDestroy(): void {
    this.svc.clear();
  }

  iconFor(shape: BoundingShape): string {
    if (shape.type === "capsule") return "⬭";
    if (shape.type === "cylinder") return "⊙";
    if (shape.type === "triangle") return "△";
    return "□";
  }

  selectShape(id: string): void {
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

  toggleEnabled(id: string, event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    this.svc.setEnabled(id, checked);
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
    } else if (value === "rename") {
      const shape = this.svc.shapes().find((s) => s.id === id);
      if (shape) this.startRename(id, shape.name ?? "", new MouseEvent("click"));
    }
  }

  @HostListener("document:keydown", ["$event"])
  onKeyDown(e: KeyboardEvent): void {
    if (e.key === "Delete" && this.svc.selectedId() && !this.editingId()) {
      e.preventDefault();
      this.svc.deleteSelected();
    }
    if (e.key === "F2" && this.svc.selectedId() && !this.editingId()) {
      const shape = this.svc.selected();
      if (shape) this.startRename(shape.id, shape.name ?? "", new MouseEvent("click"));
    }
  }
}
