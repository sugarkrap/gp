/**
 * server/dev-broadcast.ts
 *
 * Lightweight development helper that:
 *   1. Keeps a set of SSE connections open (game tabs listening at
 *      GET /api/dev/events) and pushes a "reload" event whenever
 *      editor tools mutate shared asset files.
 *   2. Debounces a re-run of tools/generate-api-types.js so TypeScript
 *      IntelliSense stays in sync after every save.
 *
 * Only used in development; production never calls triggerRefresh().
 */

import type { Response } from "express";
import { spawn } from "child_process";
import path from "path";
import { moduleDir } from "./module-dir.js";

const ROOT = path.resolve(moduleDir(import.meta.url), "..");
const CODEGEN_SCRIPT = path.join(ROOT, "tools", "generate-api-types.js");

// ── SSE client registry ───────────────────────────────────────────────────────

const clients = new Set<Response>();

/** Register an Express response as an SSE stream. Cleans itself up on close. */
export function addDevClient(res: Response): void {
  clients.add(res);
  res.on("close", () => clients.delete(res));
}

// ── Debounced codegen ─────────────────────────────────────────────────────────

let codegenTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleCodegen(): void {
  // The packaged/standalone Electron app has no `tools/` scripts to run and no
  // `node` on PATH — the Electron main sets this flag to skip codegen there.
  if (process.env["GAME_DISABLE_CODEGEN"]) return;
  if (codegenTimer) clearTimeout(codegenTimer);
  codegenTimer = setTimeout(() => {
    codegenTimer = null;
    const child = spawn("node", [CODEGEN_SCRIPT], {
      cwd: ROOT,
      stdio: "inherit",
    });
    child.on("error", (err) =>
      console.error("[dev] generate-api-types failed:", err.message),
    );
  }, 500);
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Call after any mutation that changes the asset catalog:
 * - prop-animation create / rename / delete
 * - collision bounds save
 * - camera add / rename / delete / move
 *
 * Effects (both are non-blocking):
 * - Sends a `reload` SSE event to every connected game tab so it
 *   reinitialises with the fresh asset data.
 * - Schedules a debounced re-run of generate-api-types.js (500 ms window)
 *   so TypeScript types stay up to date.
 */
export function triggerRefresh(): void {
  // Broadcast reload to all open game tabs
  const msg = "event: reload\ndata: {}\n\n";
  for (const res of clients) {
    try {
      res.write(msg);
    } catch {
      /* client already gone */
    }
  }

  // Regenerate TS types (debounced — rapid saves share one run)
  scheduleCodegen();
}
