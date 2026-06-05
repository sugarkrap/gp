import express from "express";
import type { ServerScript, ServerAPI, ServerConfig } from "../src/server-api/server-api.types.js";
import { serverScripts } from "../src/serverscripts/index.js";

const scripts: ServerScript[] = serverScripts;

// Merge config from all scripts.
const config: ServerConfig = scripts.reduce<ServerConfig>((acc, s) => {
  if (s.config?.port !== undefined) acc.port = s.config.port;
  if (s.config?.title !== undefined) acc.title = s.config.title;
  return acc;
}, {});

const PORT = config.port ?? 3002;
const TITLE = config.title ?? "Game Server";

// Simple in-memory player registry.
const players = new Map<string, { id: string; name?: string }>();

// Stub WebSocket-based send (replace with real WS library as needed).
const send = (_playerId: string, _event: string, _data: unknown): void => {
  // TODO: wire up real transport (WebSocket, Socket.IO, etc.)
};

const serverApi: ServerAPI = {
  get port() { return PORT; },
  get title() { return TITLE; },
  broadcast(event, data) {
    for (const id of players.keys()) send(id, event, data);
  },
  sendTo(playerId, event, data) {
    send(playerId, event, data);
  },
  kick(playerId, reason) {
    console.log(`[server-game] Kick player ${playerId}${reason ? `: ${reason}` : ""}`);
    players.delete(playerId);
  },
};

const app = express();
app.use(express.json());

// ── Player connect / disconnect hooks ─────────────────────────────────────────

app.post("/player/connect", async (req, res) => {
  const { id, name } = req.body as { id: string; name?: string };
  players.set(id, { id, name });
  for (const s of scripts) await s.onPlayerConnect?.({ id, name }, serverApi);
  res.json({ ok: true });
});

app.post("/player/disconnect", async (req, res) => {
  const { id } = req.body as { id: string };
  const player = players.get(id) ?? { id };
  players.delete(id);
  for (const s of scripts) await s.onPlayerDisconnect?.(player, serverApi);
  res.json({ ok: true });
});

app.post("/player/spawn", async (req, res) => {
  const { id } = req.body as { id: string };
  const player = players.get(id) ?? { id };
  for (const s of scripts) await s.onPlayerSpawn?.(player, serverApi);
  res.json({ ok: true });
});

app.post("/player/move", async (req, res) => {
  const { id, position } = req.body as {
    id: string;
    position: { x: number; y: number; z: number };
  };
  const player = players.get(id) ?? { id };
  for (const s of scripts) await s.onPlayerMove?.(player, position, serverApi);
  res.json({ ok: true });
});

// ── Bootstrap ─────────────────────────────────────────────────────────────────

async function start() {
  for (const s of scripts) await s.init?.(serverApi);
  app.listen(PORT, () => {
    console.log(`[server-game] "${TITLE}" listening on port ${PORT}`);
  });
}

start().catch(console.error);
