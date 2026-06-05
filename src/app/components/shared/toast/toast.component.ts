import { Component, inject } from "@angular/core";
import { ToastService } from "./toast.service";

@Component({
  selector: "app-toast",
  standalone: true,
  templateUrl: "./toast.component.html",
  styleUrl: "./toast.component.css",
})
export class ToastComponent {
  readonly toastSvc = inject(ToastService);
}
