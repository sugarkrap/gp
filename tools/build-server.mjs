// Bundles the API server into a single CommonJS file for the packaged Electron
// app: build/api.cjs, exporting `createApiApp`.
//
// Strategy:
//   • Bundle OUR TypeScript (server/** + the tools/*.js it imports) into one
//     file so no .ts loader (tsx) is needed at runtime.
//   • Keep npm packages external (`packages: "external"`) — Electron resolves
//     them from node_modules at runtime. This avoids bundling the wasm/native
//     bits of draco3dgltf and @gltf-transform/*.

import { build } from "esbuild";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Our sources use NodeNext-style ".js" import specifiers that actually point at
// ".ts" files. esbuild won't rewrite those on its own, so map a relative
// "*.js" import to its "*.ts" sibling when one exists (real .js files, like
// tools/collision-bounds.js, fall through to the default resolver).
const tsSpecifierResolver = {
  name: "ts-js-specifier",
  setup(b) {
    b.onResolve({ filter: /\.js$/ }, (args) => {
      if (args.kind === "entry-point" || !args.path.startsWith(".")) return;
      const tsCandidate = path.resolve(
        args.resolveDir,
        args.path.replace(/\.js$/, ".ts"),
      );
      return fs.existsSync(tsCandidate) ? { path: tsCandidate } : undefined;
    });
  },
};

await build({
  entryPoints: [path.join(ROOT, "server", "app.ts")],
  outfile: path.join(ROOT, "build", "api.cjs"),
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  packages: "external",
  plugins: [tsSpecifierResolver],
  logLevel: "info",
});

console.log("[build-server] wrote build/api.cjs");
