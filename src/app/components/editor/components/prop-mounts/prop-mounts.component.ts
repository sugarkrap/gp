import {
  Component,
  ElementRef,
  HostListener,
  OnDestroy,
  ViewChildren,
  QueryList,
  computed,
  inject,
  input,
  signal,
} from "@angular/core";
import { FormsModule } from "@angular/forms";
import { ContextMenuComponent } from "../../../shared/context-menu/context-menu.component";
import type { ContextMenuItem } from "../../../shared/context-menu/context-menu.component";
import { Select, type SelectOption } from "../select/select.component";
import { PropMountsService } from "../terrain-editor/services/prop-mounts.service";

@Component({
  selector: "app-prop-mounts",
  standalone: true,
  imports: [FormsModule, ContextMenuComponent, Select],
  templateUrl: "./prop-mounts.component.html",
  styleUrl: "./prop-mounts.component.css",
})
export class PropMountsComponent implements OnDestroy {
  readonly svc = inject(PropMountsService);

  /** Bone names from the current prop model (passed from terrain-editor). */
  bones = input<string[]>([]);
  /** Model-local positions of each bone (passed from terrain-editor). */
  bonePositions = input<Map<string, { x: number; y: number; z: number }>>(new Map());

  readonly boneOptions = computed<SelectOption[]>(() => {
    const opts: SelectOption[] = [{ value: "", label: "— None —" }];
    for (const b of this.bones()) {
      opts.push({ value: b, label: b });
    }
    return opts;
  });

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

  selectMount(id: string): void {
    this.commitRename();
    this.svc.selectedId.set(id);
  }

  setBone(id: string, boneName: string): void {
    const pos = boneName ? this.bonePositions().get(boneName) : undefined;
    this.svc.setBone(id, boneName || null, pos);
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
      this.svc.duplicateMount(id);
    } else if (value === "rename") {
      const mount = this.svc.mounts().find((m) => m.id === id);
      if (mount) {
        this.startRename(id, mount.name, new MouseEvent("click"));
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
      const mount = this.svc.selected();
      if (mount) this.startRename(mount.id, mount.name, new MouseEvent("click"));
    }
  }
}
