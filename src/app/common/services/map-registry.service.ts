import { Injectable } from "@angular/core";

/** A map entry in the roster. */
export interface MapEntry {
  id: string;
  name: string;
  /** Path relative to the public root — served from assets/maps/. */
  url: string;
}

/** Hardcoded roster of maps shipped with the application. */
@Injectable({ providedIn: "root" })
export class MapRegistryService {
  readonly maps: MapEntry[] = [
    { id: "test", name: "Test", url: "/maps/test.zip" },
  ];
}
