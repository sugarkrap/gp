import { Component, input, output } from "@angular/core";
import { DialogComponent } from "../../../shared/dialog/dialog.component";

@Component({
  selector: "app-confirm-dialog",
  standalone: true,
  imports: [DialogComponent],
  templateUrl: "./confirm-dialog.component.html",
  styleUrl: "./confirm-dialog.component.scss",
})
export class ConfirmDialogComponent {
  title        = input<string>("Confirm");
  message      = input<string>("");
  confirmLabel = input<string>("OK");
  destructive  = input<boolean>(false);

  confirmed = output<void>();
  cancelled = output<void>();
}
