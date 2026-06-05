import { Injectable, signal } from "@angular/core";

export interface ToastMessage {
  id: number;
  text: string;
}

@Injectable({ providedIn: "root" })
export class ToastService {
  private _idCounter = 0;
  readonly messages = signal<ToastMessage[]>([]);

  show(text: string, durationMs = 4000): void {
    const id = ++this._idCounter;
    this.messages.update((list) => [...list, { id, text }]);
    setTimeout(() => {
      this.messages.update((list) => list.filter((m) => m.id !== id));
    }, durationMs);
  }

  dismiss(id: number): void {
    this.messages.update((list) => list.filter((m) => m.id !== id));
  }
}
