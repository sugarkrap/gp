import type { ServerScript } from "./server-api.types";
import { readdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const scriptsDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "../serverscripts");
const files = readdirSync(scriptsDirectory).filter((file) => file.endsWith(".ts"));

const modules = await Promise.all(
  files.map((file) => import(pathToFileURL(resolve(scriptsDirectory, file)).href)),
);

export const serverScripts: ServerScript[] = modules.map((m) => {
  return typeof m.default === "function" ? (new m.default() as ServerScript) : (m.default as ServerScript);
});
