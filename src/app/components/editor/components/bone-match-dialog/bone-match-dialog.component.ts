import { Component, computed, effect, input, output, signal } from "@angular/core";
import { Select } from "../select/select.component";
import type { SelectOption } from "../select/select.component";

/**
 * Maps each of the target rig's bones to one of an imported clip's (normalized)
 * bones. The confirm button is disabled while any clip bone is chosen twice.
 */
@Component({
  selector: "app-bone-match-dialog",
  standalone: true,
  imports: [Select],
  templateUrl: "./bone-match-dialog.component.html",
  styleUrl: "./bone-match-dialog.component.css",
})
export class BoneMatchDialogComponent {
  /** The target model's rig bones (one row each). */
  rigBones = input<string[]>([]);
  /** The imported clip's bones (dropdown options). */
  clipBones = input<string[]>([]);
  /** Initial rig→clip mapping (e.g. from auto-match or a remembered mapping). */
  initialMap = input<Record<string, string>>({});
  clipName = input<string>("");

  confirmed = output<Record<string, string>>();
  cancelled = output<void>();

  /** rigBone → clipBone ("" = unmapped). */
  readonly mapping = signal<Record<string, string>>({});
  private seeded = false;

  readonly options = computed<SelectOption[]>(() => [
    { value: "", label: "— none —" },
    ...this.clipBones().map((b) => ({ value: b, label: b })),
  ]);

  /** clipBones picked by more than one rig bone — blocks confirmation. */
  readonly duplicates = computed<Set<string>>(() => {
    const counts = new Map<string, number>();
    for (const v of Object.values(this.mapping())) {
      if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    return new Set([...counts].filter(([, n]) => n > 1).map(([v]) => v));
  });
  readonly canConfirm = computed(() => this.duplicates().size === 0);

  constructor() {
    // Seed the editable mapping once the inputs arrive.
    effect(() => {
      const rig = this.rigBones();
      if (this.seeded || !rig.length) return;
      const init = this.initialMap();
      const seed: Record<string, string> = {};
      for (const r of rig) seed[r] = init[r] ?? "";
      this.mapping.set(seed);
      this.seeded = true;
    });
  }

  set(rigBone: string, clipBone: string): void {
    this.mapping.update((m) => ({ ...m, [rigBone]: clipBone }));
  }

  isDup(rigBone: string): boolean {
    const v = this.mapping()[rigBone];
    return !!v && this.duplicates().has(v);
  }

  confirm(): void {
    if (!this.canConfirm()) return;
    const out: Record<string, string> = {};
    for (const [r, c] of Object.entries(this.mapping())) if (c) out[r] = c;
    this.confirmed.emit(out);
  }

  onBackdropClick(e: MouseEvent): void {
    if ((e.target as HTMLElement).classList.contains("backdrop")) this.cancelled.emit();
  }
}
