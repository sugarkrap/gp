import { WebSocketServer, type WebSocket } from "ws";
import { RTCPeerConnection } from "werift";
import type { ServerScript, ServerAPI, ServerConfig } from "../src/server-api/server-api.types.js";
import { serverScripts } from "../src/server-api/server-loader.js";

const scripts: ServerScript[] = serverScripts;

// Merge config from all scripts.
const config: ServerConfig = scripts.reduce<ServerConfig>((acc, s) => {
  if (s.config?.port !== undefined) acc.port = s.config.port;
  if (s.config?.title !== undefined) acc.title = s.config.title;
  return acc;
}, {});

const PORT = config.port ?? 3002;
const TITLE = config.title ?? "Game Server";

// ── Server-side event bus ─────────────────────────────────────────────────────

const serverEventBus = new Map<string, Set<(data: unknown, playerId: string) => void>>();

// ── Player registry ───────────────────────────────────────────────────────────

interface PlayerConn {
  id: string;
  name?: string;
  pc: RTCPeerConnection;
  /** Reliable, ordered — game events (spawn, chat, pickups, etc.). */
  eventsChannel:   import("werift").RTCDataChannel | null;
  /** Unreliable, unordered — high-frequency position updates. */
  positionChannel: import("werift").RTCDataChannel | null;
}

const players = new Map<string, PlayerConn>();

// ── Dead reckoning ────────────────────────────────────────────────────────────

interface DeadReckonState {
  position:  { x: number; y: number; z: number };
  velocity:  { x: number; y: number; z: number };
  rotation:  { x: number; y: number; z: number; w: number };
  timestamp: number;
}

const deadReckon = new Map<string, DeadReckonState>();

function updateDeadReckon(
  playerId: string,
  pos: { x: number; y: number; z: number },
  rot: { x: number; y: number; z: number; w: number },
  ts: number,
): void {
  const prev = deadReckon.get(playerId);
  const dt = prev ? (ts - prev.timestamp) / 1000 : 0;
  const velocity = prev && dt > 0
    ? {
        x: (pos.x - prev.position.x) / dt,
        y: (pos.y - prev.position.y) / dt,
        z: (pos.z - prev.position.z) / dt,
      }
    : (prev?.velocity ?? { x: 0, y: 0, z: 0 });
  deadReckon.set(playerId, { position: pos, velocity, rotation: rot, timestamp: ts });
}

function sendOnChannel(
  channel: import("werift").RTCDataChannel | null,
  event: string,
  data: unknown,
): void {
  if (channel?.readyState === "open") {
    channel.send(JSON.stringify({ type: event, data }));
  }
}

/** Broadcast the current player list to all connected clients. */
function broadcastPlayerList(): void {
  const ids = Array.from(players.keys());
  for (const conn of players.values()) {
    sendOnChannel(conn.eventsChannel, "server:players", ids);
  }
}

const serverApi: ServerAPI = {
  get port()  { return PORT; },
  get title() { return TITLE; },
  broadcast(event, data) {
    for (const conn of players.values()) sendOnChannel(conn.eventsChannel, event, data);
  },
  sendTo(playerId, event, data) {
    const conn = players.get(playerId);
    if (conn) sendOnChannel(conn.eventsChannel, event, data);
  },
  kick(playerId, reason) {
    const conn = players.get(playerId);
    if (!conn) return;
    console.log(`[server-game] Kick ${playerId}${reason ? `: ${reason}` : ""}`);
    conn.pc.close();
    players.delete(playerId);
  },
  emitEvent(event, data?, targetPlayerId?) {
    if (targetPlayerId) {
      const conn = players.get(targetPlayerId);
      if (conn) sendOnChannel(conn.eventsChannel, event, data);
    } else {
      for (const conn of players.values()) sendOnChannel(conn.eventsChannel, event, data);
    }
  },
  onEvent(event, handler) {
    let set = serverEventBus.get(event);
    if (!set) { set = new Set(); serverEventBus.set(event, set); }
    set.add(handler);
    return () => set!.delete(handler);
  },
  predictPosition(playerId, atTime = Date.now()) {
    const state = deadReckon.get(playerId);
    if (!state) return null;
    const dt = Math.min((atTime - state.timestamp) / 1000, 1);
    return {
      x: state.position.x + state.velocity.x * dt,
      y: state.position.y + state.velocity.y * dt,
      z: state.position.z + state.velocity.z * dt,
    };
  },
};

// ── Signaling (WebSocket) ─────────────────────────────────────────────────────

const wss = new WebSocketServer({ port: PORT });

wss.on("connection", (ws: WebSocket) => {
  let conn: PlayerConn | null = null;

  ws.on("message", async (raw) => {
    let msg: Record<string, unknown>;
    try { msg = JSON.parse(raw.toString()); }
    catch { return; }

    // ── Offer: client initiates a new WebRTC connection ───────────────────────
    if (msg["type"] === "offer") {
      const id   = typeof msg["id"]   === "string" ? msg["id"]   : crypto.randomUUID();
      const name = typeof msg["name"] === "string" ? msg["name"] : undefined;
      const sdp  = msg["sdp"] as { type: string; sdp: string };

      const pc = new RTCPeerConnection({
        iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
      });

      conn = { id, name, pc, eventsChannel: null, positionChannel: null };
      players.set(id, conn);

      // Forward ICE candidates to the client over the signaling socket.
      pc.onicecandidate = ({ candidate }) => {
        if (candidate) ws.send(JSON.stringify({ type: "ice", candidate }));
      };

      // Connection lifecycle.
      pc.onconnectionstatechange = async () => {
        const state = pc.connectionState;
        if (state === "disconnected" || state === "failed" || state === "closed") {
          if (conn && players.has(conn.id)) {
            players.delete(conn.id);
            deadReckon.delete(conn.id);
            broadcastPlayerList();
            const player = { id: conn.id, name: conn.name };
            for (const s of scripts) await s.onPlayerDisconnect?.(player, serverApi);
          }
        }
      };

      // Data channels opened by the client.
      pc.ondatachannel = ({ channel }) => {
        if (!conn) return;
        const readyConns = conn;

        if (channel.label === "position") {
          readyConns.positionChannel = channel;
          channel.onmessage = async ({ data: raw }) => {
            try {
              const transform = JSON.parse(raw as string) as {
                position: { x: number; y: number; z: number };
                rotation: { x: number; y: number; z: number; w: number };
                timestamp?: number;
              };
              const ts = transform.timestamp ?? Date.now();
              updateDeadReckon(readyConns.id, transform.position, transform.rotation, ts);
              const player = { id: readyConns.id, name: readyConns.name };
              for (const s of scripts) await s.onPlayerMove?.(player, { ...transform, timestamp: ts }, serverApi);

              // Broadcast predicted position to all other clients over the UDP channel.
              const predicted = serverApi.predictPosition(readyConns.id, Date.now());
              if (predicted) {
                const state = deadReckon.get(readyConns.id);
                const payload = {
                  playerId: readyConns.id,
                  position: predicted,
                  rotation: state?.rotation ?? transform.rotation,
                };
                for (const conn of players.values()) {
                  if (conn.id !== readyConns.id) {
                    sendOnChannel(conn.positionChannel, "server:onPlayerMove", payload);
                  }
                }
              }
            } catch {}
          };

        } else if (channel.label === "events") {
          readyConns.eventsChannel = channel;

          channel.onopen = async () => {
            // Fire onPlayerConnect once the reliable channel is open, then
            // push the updated player list to all clients.
            const player = { id: readyConns.id, name: readyConns.name };
            for (const s of scripts) await s.onPlayerConnect?.(player, serverApi);
            broadcastPlayerList();
          };

          channel.onmessage = async ({ data: raw }) => {
            try {
              const msg = JSON.parse(raw as string) as { type: string; data?: unknown };
              const player = { id: readyConns.id, name: readyConns.name };
              if (msg.type === "client:spawn") {
                const transform = msg.data as import("../src/server-api/server-api.types.js").Transform;
                for (const s of scripts) await s.onPlayerSpawn?.(player, transform, serverApi);
              }
              // Route all client:* events to the server event bus.
              const handlers = serverEventBus.get(msg.type);
              if (handlers) {
                for (const h of handlers) h(msg.data, readyConns.id);
              }
            } catch {}
          };
        }
      };

      await pc.setRemoteDescription({ type: sdp.type as RTCSdpType, sdp: sdp.sdp });
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      ws.send(JSON.stringify({ type: "answer", id, sdp: answer }));

    // ── ICE: trickle candidate from client ────────────────────────────────────
    } else if (msg["type"] === "ice" && conn) {
      await conn.pc.addIceCandidate(msg["candidate"] as RTCIceCandidateInit);
    }
  });

  ws.on("close", () => {
    if (conn) conn.pc.close();
  });
});

// ── Bootstrap ─────────────────────────────────────────────────────────────────

async function start() {
  for (const s of scripts) await s.init?.(serverApi);
  console.log(`[server-game] "${TITLE}" signaling on ws://localhost:${PORT}`);
}

start().catch(console.error);
