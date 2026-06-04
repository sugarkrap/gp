import { Component, OnInit, input, output, signal } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { DialogComponent } from "../../../shared/dialog/dialog.component";

@Component({
  selector: "app-import-dialog",
  standalone: true,
  imports: [FormsModule, DialogComponent],
  templateUrl: "./import-dialog.component.html",
  styleUrl: "./import-dialog.component.scss",
})
export class ImportDialogComponent implements OnInit {
  fileName    = input.required<string>();
  previewUrl  = input<string | null>(null);
  canSimplify = input<boolean>(false);

  cancelled = output<void>();
  confirmed = output<{ name: string; simplify: boolean }>();

  readonly name     = signal("");
  readonly simplify = signal(true);

  ngOnInit(): void {
    const base = this.fileName().replace(/\.[^.]+$/, "");
    this.name.set(base);
  }

  onConfirm(): void {
    this.confirmed.emit({ name: this.name().trim() || this.fileName(), simplify: this.simplify() });
  }
}
