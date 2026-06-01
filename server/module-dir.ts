import path from "path";
import { fileURLToPath } from "url";

/**
 * Directory of the calling module, given its `import.meta.url`.
 *
 * `import.meta.url` is empty when this code is bundled into the CommonJS file
 * used by the packaged Electron app, so fall back to `process.cwd()` there.
 * Only dev-only code paths (editor tooling, codegen) rely on the result, and
 * those never run in the packaged build.
 */
export function moduleDir(metaUrl: string | undefined): string {
  return metaUrl ? path.dirname(fileURLToPath(metaUrl)) : process.cwd();
}
