import { Injectable } from "@angular/core";
import { ICON_NAMES } from "./icon-names";

/** Eagerly preloads all registered icons via Image() so they are in the
 *  browser cache before first use. Instantiated once at app startup. */
@Injectable({ providedIn: "root" })
export class IconPreloadService {
  constructor() {
    for (const name of ICON_NAMES) {
      const img = new Image();
      img.src = `/images/icons/${name}.png`;
    }
  }
}
