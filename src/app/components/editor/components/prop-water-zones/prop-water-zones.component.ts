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
import { DecimalPipe } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { PropWaterZonesService } from "../terrain-editor/services/prop-water-zones.service";

@Component({
  selector: "app-prop-water-zones",
  standalone: true,
  imports: [DecimalPipe, FormsModule],
  templateUrl: "./prop-water-zones.component.html",
  styleUrl: "./prop-water-zones.component.css",
})
export class PropWaterZonesComponent implements OnDestroy {
  readonly svc = inject(PropWaterZonesService);

  @ViewChildren("nameInput") nameInputs!: QueryList<ElementRef<HTMLInputElement>>;

  readonly editingId = signal<string | null>(null);
  editingText = "";

  ngOnDestroy(): void {
    this.svc.clear();
  }

  selectZone(id: string): void {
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
    if (text) this.svc.update(id, { name: text });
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

  toggleEnabled(id: string, current: boolean, event: Event): void {
    event.stopPropagation();
    this.svc.update(id, { enabled: !current });
  }

  onWidthChange(id: string, value: string): void {
    const zone = this.svc.zones().find((z) => z.id === id);
    if (!zone) return;
    const w = Math.max(0.01, +value);
    this.svc.update(id, { size: [w, zone.size[1]] });
  }

  onDepthChange(id: string, value: string): void {
    const zone = this.svc.zones().find((z) => z.id === id);
    if (!zone) return;
    const d = Math.max(0.01, +value);
    this.svc.update(id, { size: [zone.size[0], d] });
  }

  onShapeChange(id: string, shape: 'rectangle' | 'circle'): void {
    this.svc.update(id, { shape });
  }

  @HostListener("document:keydown", ["$event"])
  onKeyDown(e: KeyboardEvent): void {
    if (e.key === "Delete" && this.svc.selectedId() && !this.editingId()) {
      e.preventDefault();
      this.svc.deleteSelected();
    }
  }
}
