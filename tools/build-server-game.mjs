// Bundles the game server script into a single CommonJS file: build/server-game.cjs
import { build } from "esbuild";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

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
  entryPoints: [path.join(ROOT, "server", "server-game.ts")],
  outfile: path.join(ROOT, "build", "server-game.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  packages: "external",
  plugins: [tsSpecifierResolver],
  logLevel: "info",
});

console.log("[build-server-game] wrote build/server-game.mjs");
