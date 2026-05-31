import { Component, ElementRef, computed, inject, input, output, signal } from "@angular/core";

export interface SelectOption {
  value: string;
  label: string;
}

/**
 * Platinum-styled custom select.
 *  • Click the trigger to open a dropdown of options (+ an optional "create" item).
 *  • When `editable`, double-clicking the trigger renames the current selection
 *    inline; Enter (or blur) commits, Escape cancels.
 */
@Component({
  selector: "app-select",
  standalone: true,
  templateUrl: "./select.component.html",
  styleUrls: ["./select.component.scss"],
})
export class Select {
  options = input<SelectOption[]>([]);
  value = input<string | null>(null);
  placeholder = input<string>("— None —");
  editable = input<boolean>(false);
  /** When set, shows a trailing action item that emits `create`. */
  createLabel = input<string | null>(null);

  valueChange = output<string>();
  create = output<void>();
  rename = output<string>();

  private readonly el = inject(ElementRef<HTMLElement>);

  readonly open = signal(false);
  /** True when the list opens upward (not enough room below the trigger). */
  readonly dropUp = signal(false);
  /** Fixed-position coords for the dropdown (escapes clipping ancestors). */
  readonly pos = signal<{ left: number; width: number; top: number | null; bottom: number | null } | null>(null);
  readonly editing = signal(false);
  readonly draft = signal("");
  /** Approx row height (px) used to estimate the list height before render. */
  private static readonly ROW_H = 24;
  private static readonly MAX_LIST_H = 224;

  readonly selectedLabel = computed(() => {
    const v = this.value();
    return this.options().find((o) => o.value === v)?.label ?? null;
  });

  toggle(): void {
    if (this.editing()) return;
    if (!this.open()) {
      // Decide drop direction + fixed coords from the trigger's viewport rect.
      const rect = this.el.nativeElement.getBoundingClientRect();
      const count = this.options().length + (this.createLabel() ? 1 : 0);
      const listH = Math.min(count * Select.ROW_H + 4, Select.MAX_LIST_H);
      const below = window.innerHeight - rect.bottom;
      const up = below < listH && rect.top > below;
      this.dropUp.set(up);
      this.pos.set({
        left: rect.left,
        width: rect.width,
        top: up ? null : rect.bottom,
        bottom: up ? window.innerHeight - rect.top : null,
      });
    }
    this.open.update((o) => !o);
  }

  pick(value: string): void {
    this.open.set(false);
    this.valueChange.emit(value);
  }

  onCreate(): void {
    this.open.set(false);
    this.create.emit();
  }

  beginEdit(): void {
    if (!this.editable() || this.value() == null) return;
    this.open.set(false);
    this.draft.set(this.selectedLabel() ?? "");
    this.editing.set(true);
  }

  commitEdit(): void {
    if (!this.editing()) return;
    const name = this.draft().trim();
    this.editing.set(false);
    if (name) this.rename.emit(name);
  }

  cancelEdit(): void {
    this.editing.set(false);
  }
}
