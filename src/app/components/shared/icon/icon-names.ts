/** Single source of truth for all available icon names.
 *  Add a new entry here whenever a PNG is added to assets/images/icons/. */
export const ICON_NAMES = ["interactive", "hidden"] as const;

export type IconName = (typeof ICON_NAMES)[number];
