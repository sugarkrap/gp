export interface GameTexture {
  id: string;
  name: string;
  /** Representative hex color shown in UI swatches and used as vertex-color tint */
  color: string;
  /** Path to the color/diffuse texture map (relative to vite publicDir) */
  url?: string;
  /** Path to the OpenGL-convention normal map */
  normalUrl?: string;
  /** Path to the roughness map */
  roughnessUrl?: string;
  /** Optional data URL from a canvas-generated texture */
  dataUrl?: string;
  /** True if this texture was created inside the editor */
  editorGenerated?: boolean;
  /** True if this is a user-defined custom color (persisted in localStorage) */
  custom?: boolean;
  /** True if this texture comes from the decals folder (distinct registry) */
  isDecal?: boolean;
}
