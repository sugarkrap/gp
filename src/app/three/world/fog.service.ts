import { Injectable, signal } from "@angular/core";

@Injectable({ providedIn: "root" })
export class FogService {
  readonly enabled = signal(false);
  readonly color = signal("#b0c8e0");
}
