import { Component, computed, effect, input, output, signal } from "@angular/core";
import { Select } from "../select/select.component";
import type { SelectOption } from "../select/select.component";
import { DialogComponent } from "../../../shared/dialog/dialog.component";

@Component({
  selector: "app-bone-match-dialog",
  standalone: true,
  imports: [Select, DialogComponent],
  templateUrl: "./bone-match-dialog.component.html",
  styleUrl: "./bone-match-dialog.component.scss",
})
export class BoneMatchDialogComponent {
  rigBones   = input<string[]>([]);
  clipBones  = input<string[]>([]);
  initialMap = input<Record<string, string>>({});
  clipName   = input<string>("");

  confirmed = output<Record<string, string>>();
  cancelled = output<void>();

  readonly mapping = signal<Record<string, string>>({});
  private seeded = false;

  readonly options = computed<SelectOption[]>(() => [
    { value: "", label: "— none —" },
    ...this.clipBones().map((b) => ({ value: b, label: b })),
  ]);

  readonly duplicates = computed<Set<string>>(() => {
    const counts = new Map<string, number>();
    for (const v of Object.values(this.mapping())) {
      if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    return new Set([...counts].filter(([, n]) => n > 1).map(([v]) => v));
  });

  readonly canConfirm = computed(() => this.duplicates().size === 0);

  constructor() {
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
}
