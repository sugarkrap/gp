import { Injectable } from "@angular/core";

/**
 * Manages the client-side WebRTC connection to the game server.
 * Signaling is done over a WebSocket; game data flows through two data channels:
 *   - "events"   (reliable, ordered)   — game events and server messages
 *   - "position" (unreliable, unordered) — high-frequency position updates
 */
@Injectable({ providedIn: "root" })
export class GameNetworkService {
  private _pc:              RTCPeerConnection | null = null;
  private _ws:              WebSocket         | null = null;
  private _eventsChannel:   RTCDataChannel    | null = null;
  private _positionChannel: RTCDataChannel    | null = null;
  private _connected = false;
  private _players: string[] = [];
  private _selfId: string | null = null;

  /**
   * Called by ThreeService each time a message arrives from the server.
   * ThreeService wires this to its own `_emitLocal()` so incoming `server:*`
   * events reach the script event bus without a circular dependency.
   */
  onServerMessage: ((type: string, data: unknown) => void) | null = null;

  get isConnected(): boolean            { return this._connected; }
  get players():     readonly string[]  { return this._players; }
  get selfId():      string | null      { return this._selfId; }

  /** Connect to a game server. Resolves once both data channels are open and the initial player list arrives. */
  async connectTo(url: string, nickname?: string): Promise<{ playerId: string; players: string[] }> {
    if (this._connected) this.disconnect();

    return new Promise<{ playerId: string; players: string[] }>((resolve, reject) => {
      const ws = new WebSocket(url);
      this._ws = ws;

      const pc = new RTCPeerConnection({
        iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
      });
      this._pc = pc;

      // Create both channels BEFORE the offer so the server receives them
      // via ondatachannel after WebRTC connects.
      const eventsChannel = pc.createDataChannel("events", {
        ordered: true,
      });
      const positionChannel = pc.createDataChannel("position", {
        ordered: false,
        maxRetransmits: 0,
      });
      this._eventsChannel   = eventsChannel;
      this._positionChannel = positionChannel;

      let eventsReady   = false;
      let positionReady = false;
      let playersReady  = false;
      let assignedId    = "";
      const checkReady  = () => {
        if (eventsReady && positionReady && playersReady) {
          this._connected = true;
          this._selfId = assignedId;
          resolve({ playerId: assignedId, players: [...this._players] });
        }
      };

      eventsChannel.onopen = () => { eventsReady = true; checkReady(); };
      positionChannel.onopen = () => { positionReady = true; checkReady(); };

      positionChannel.onmessage = ({ data: raw }) => {
        try {
          const msg = JSON.parse(raw as string) as { type: string; data: unknown };
          this.onServerMessage?.(msg.type, msg.data);
        } catch {}
      };

      eventsChannel.onmessage = ({ data: raw }) => {
        try {
          const msg = JSON.parse(raw as string) as { type: string; data: unknown };
          if (msg.type === "server:players") {
            this._players = (msg.data as string[]) ?? [];
            if (!playersReady) { playersReady = true; checkReady(); }
          }
          this.onServerMessage?.(msg.type, msg.data);
        } catch {}
      };

      // Trickle ICE → forward to server over signaling socket.
      pc.onicecandidate = ({ candidate }) => {
        if (candidate && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "ice", candidate }));
        }
      };

      pc.onconnectionstatechange = () => {
        const s = pc.connectionState;
        if (s === "disconnected" || s === "failed" || s === "closed") {
          this._connected = false;
          this._players   = [];
          this._selfId    = null;
          this.onServerMessage?.("server:connectionLost", null);
        }
      };

      // Buffer ICE candidates that arrive before the remote description is set.
      const iceQueue: RTCIceCandidateInit[] = [];
      let   remoteSet = false;

      ws.onopen = async () => {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        ws.send(JSON.stringify({ type: "offer", sdp: offer, name: nickname }));
      };

      ws.onmessage = async ({ data: raw }) => {
        const msg = JSON.parse(raw as string) as Record<string, unknown>;
        if (msg["type"] === "answer") {
          assignedId = (msg["id"] as string) ?? "";
          await pc.setRemoteDescription(
            msg["sdp"] as RTCSessionDescriptionInit,
          );
          remoteSet = true;
          for (const c of iceQueue) await pc.addIceCandidate(c);
          iceQueue.length = 0;
        } else if (msg["type"] === "ice") {
          const cand = msg["candidate"] as RTCIceCandidateInit;
          if (remoteSet) await pc.addIceCandidate(cand);
          else           iceQueue.push(cand);
        }
      };

      ws.onerror = () => reject(new Error(`[game.connectTo] WebSocket error connecting to ${url}`));
    });
  }

  /** Close the WebRTC connection and the signaling socket. */
  disconnect(): void {
    this._eventsChannel?.close();
    this._positionChannel?.close();
    this._pc?.close();
    this._ws?.close();
    this._connected       = false;
    this._players         = [];
    this._selfId          = null;
    this._pc              = null;
    this._ws              = null;
    this._eventsChannel   = null;
    this._positionChannel = null;
  }

  /** Send a game event to the server over the reliable events channel. */
  sendEvent(type: string, data: unknown): void {
    if (this._eventsChannel?.readyState === "open") {
      this._eventsChannel.send(JSON.stringify({ type, data }));
    }
  }

  /** Send a position + rotation update to the server over the unreliable position channel. */
  sendPosition(data: {
    position: { x: number; y: number; z: number };
    rotation: { x: number; y: number; z: number; w: number };
  }): void {
    if (this._positionChannel?.readyState === "open") {
      this._positionChannel.send(JSON.stringify({ ...data, timestamp: Date.now() }));
    }
  }
}
