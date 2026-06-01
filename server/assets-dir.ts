import path from "path";
import { fileURLToPath } from "url";

/**
 * Project-relative fallback, used only when GAME_ASSETS_DIR is not set.
 *
 * Wrapped in a function so `import.meta.url` is evaluated lazily: the CJS
 * bundle produced for the packaged Electron app empties `import.meta.url`, but
 * that build always sets GAME_ASSETS_DIR, so this branch never runs there.
 */
function projectAssetsDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "../assets");
}

/**
 * Single source of truth for the game's asset folder.
 *
 * Defaults to the project-root `assets/` directory — the same folder the Vite
 * dev server exposes via `publicDir` and that every API route reads and writes.
 * That shared default is what lets us switch between `pnpm dev` (browser) and
 * the Electron app while editing one project.
 *
 * Override with GAME_ASSETS_DIR so a bundled / packaged server can point at a
 * relocated, writable copy (e.g. Electron's resources folder). The Electron
 * main process sets this before loading the bundled API.
 */
export const ASSETS_DIR = process.env["GAME_ASSETS_DIR"]
  ? path.resolve(process.env["GAME_ASSETS_DIR"])
  : projectAssetsDir();
