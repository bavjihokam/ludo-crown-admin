"use client";

/**
 * Zero-Dependency Browser MQTT 3.1.1 Client over TLS WebSocket (`wss://broker.emqx.io:8084/mqtt`).
 * Hardened v7.3.0:
 * - Parses ALL coalesced MQTT packets in a WebSocket frame respecting MQTT Remaining Length
 * - Strips adminPin before publishing config to public MQTT
 * - Room-scoped MATCH_CMD with cmdId deduplication
 * - Auto-reconnect with clean listener teardown (safe under React StrictMode)
 */
export class WebAdminMqttBridge {
  constructor({ onStatus, onConfigReceived, onTelemetryReceived, onLeaderboardReceived, onLiveMatchReceived }) {
    this.clientId = "lc_web_admin_" + Math.floor(100000 + Math.random() * 900000);
    this.onStatus = onStatus;
    this.onConfigReceived = onConfigReceived;
    this.onTelemetryReceived = onTelemetryReceived;
    this.onLeaderboardReceived = onLeaderboardReceived;
    this.onLiveMatchReceived = onLiveMatchReceived;
    this.ws = null;
    this.pid = 1;
    this.pingTimer = null;
    this.reconnectTimer = null;
    this.disposed = false;
  }

  connect() {
    if (typeof window === "undefined") return;
    this.disposed = false;
    clearTimeout(this.reconnectTimer);
    clearInterval(this.pingTimer);
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      old.onopen = null;
      old.onmessage = null;
      old.onclose = null;
      old.onerror = null;
      try { old.close(); } catch {}
    }

    try {
      const ws = new WebSocket("wss://broker.emqx.io:8084/mqtt", "mqtt");
      ws.binaryType = "arraybuffer";
      this.ws = ws;

      ws.onopen = () => {
        if (this.ws !== ws || this.disposed) return;
        ws.send(this._buildConnect(this.clientId));
      };

      ws.onmessage = (ev) => {
        if (this.ws !== ws || this.disposed) return;
        const arr = new Uint8Array(ev.data);
        let offset = 0;
        while (offset < arr.length) {
          const pkt = this._readNextPacket(arr, offset);
          if (!pkt) break;
          offset = pkt.nextOffset;
          const { pktType, payload } = pkt;

          if (pktType === 2) {
            this.onStatus?.(true, "🌐 Connected Live to Android Cloud");
            this._subscribe("ludocrown/v4/admin/config");
            this._subscribe("ludocrown/v4/admin/telemetry");
            this._subscribe("ludocrown/v4/match/live_state");
            this._subscribe("ludocrown/v3/leaderboard/live");
            this.publishMatchDirectorCmd("REQ_STATE", "NOW", "ALL");
            clearInterval(this.pingTimer);
            this.pingTimer = setInterval(() => {
              if (this.ws === ws && ws.readyState === 1) {
                ws.send(new Uint8Array([0xc0, 0x00]));
              }
            }, 25000);
          } else if (pktType === 3) {
            const parsed = this._parsePublishBody(pkt.headerByte, payload);
            if (!parsed) continue;
            const { message } = parsed;
            if (message.startsWith(this.clientId + "|")) continue;
            const idx1 = message.indexOf("|");
            const idx2 = message.indexOf("|", idx1 + 1);
            if (idx1 < 0 || idx2 < 0) continue;
            const cmd = message.slice(idx1 + 1, idx2);
            const data = message.slice(idx2 + 1);

            if (cmd === "ADMIN_CFG") {
              this.onConfigReceived?.(data);
            } else if (cmd === "MATCH_STATE") {
              try { this.onLiveMatchReceived?.(JSON.parse(data)); } catch {}
            } else if (cmd === "TELEMETRY") {
              const parts = data.split("|");
              if (parts.length >= 6) {
                this.onTelemetryReceived?.({
                  name: parts[0],
                  coins: Number(parts[1]) || 0,
                  diamonds: Number(parts[2]) || 0,
                  wins: Number(parts[3]) || 0,
                  level: Number(parts[4]) || 1,
                  version: parts[5],
                  seenAt: new Date().toLocaleTimeString()
                });
              }
            } else if (cmd === "LB") {
              const cols = data.split(",");
              if (cols.length >= 5) {
                this.onLeaderboardReceived?.({
                  name: cols[0],
                  country: cols[1],
                  avatar: cols[2],
                  wins: Number(cols[3]) || 0,
                  coins: Number(cols[4]) || 0
                });
              }
            }
          }
        }
      };

      ws.onclose = () => {
        if (this.ws !== ws || this.disposed) return;
        clearInterval(this.pingTimer);
        this.onStatus?.(false, "Disconnected — Reconnecting...");
        this.reconnectTimer = setTimeout(() => {
          if (!this.disposed) this.connect();
        }, 4000);
      };

      ws.onerror = () => {
        if (this.ws !== ws || this.disposed) return;
        this.onStatus?.(false, "Cloud Relay Offline");
      };
    } catch {
      this.onStatus?.(false, "WebSocket Error");
    }
  }

  reconnect() {
    this.connect();
  }

  publishConfig(configObj) {
    // SECURITY: NEVER publish plaintext adminPin onto public MQTT!
    const safeCfg = { ...(configObj || {}) };
    delete safeCfg.adminPin;
    this._publish("ludocrown/v4/admin/config", "ADMIN_CFG", JSON.stringify(safeCfg), true);
  }

  publishRemoteGrant(coins, diamonds, note, targetPlayerId = "ALL", grantId = "") {
    const cleanTarget = String(targetPlayerId || "ALL").replace(/\|/g, "");
    const cleanNote = String(note || "Admin Gift").replace(/\|/g, " ");
    const cleanId = String(grantId || "");
    this._publish("ludocrown/v4/admin/grant", "ADMIN_GRANT", `${cleanTarget}|${coins}|${diamonds}|${cleanNote}|${cleanId}`);
  }

  publishMatchDirectorCmd(cmd, args, roomCode = "", cmdId = "") {
    const safeRoom = String(roomCode || "ALL").replace(/\|/g, "");
    const safeId = String(cmdId || ("m_" + Date.now())).replace(/\|/g, "");
    // Room-scoped format with cmdId so unrelated active rooms ignore it & MongoDB poller never double-runs it!
    this._publish("ludocrown/v4/match/admin_cmd", "MATCH_CMD", `ROOM:${safeRoom}|${safeId}|${cmd}:${args}`);
  }

  publishCashWalletPush(playerId, message) {
    this._publish("ludocrown/v5/rmg/update", "CASH_SYNC", `${playerId}|${message}`);
  }

  disconnect() {
    this.disposed = true;
    clearInterval(this.pingTimer);
    clearTimeout(this.reconnectTimer);
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      old.onopen = null;
      old.onmessage = null;
      old.onclose = null;
      old.onerror = null;
      try { old.close(); } catch {}
    }
  }

  _subscribe(topic) {
    if (!this.ws || this.ws.readyState !== 1) return;
    const tBytes = new TextEncoder().encode(topic);
    const body = new Uint8Array(2 + 2 + tBytes.length + 1);
    const id = this.pid++;
    body[0] = (id >> 8) & 0xff;
    body[1] = id & 0xff;
    body[2] = (tBytes.length >> 8) & 0xff;
    body[3] = tBytes.length & 0xff;
    body.set(tBytes, 4);
    body[body.length - 1] = 0;
    this.ws.send(this._wrapPacket(0x82, body));
  }

  _publish(topic, cmd, data, retain = false) {
    if (!this.ws || this.ws.readyState !== 1) return false;
    const enc = new TextEncoder();
    const tBytes = enc.encode(topic);
    const mBytes = enc.encode(`${this.clientId}|${cmd}|${data}`);
    const body = new Uint8Array(2 + tBytes.length + mBytes.length);
    body[0] = (tBytes.length >> 8) & 0xff;
    body[1] = tBytes.length & 0xff;
    body.set(tBytes, 2);
    body.set(mBytes, 2 + tBytes.length);
    this.ws.send(this._wrapPacket(retain ? 0x31 : 0x30, body));
    return true;
  }

  _buildConnect(clientId) {
    const enc = new TextEncoder();
    const proto = enc.encode("MQTT");
    const cid = enc.encode(clientId);
    const body = new Uint8Array(2 + proto.length + 4 + 2 + cid.length);
    let o = 0;
    body[o++] = 0; body[o++] = proto.length;
    body.set(proto, o); o += proto.length;
    body[o++] = 4;
    body[o++] = 0x02;
    body[o++] = 0; body[o++] = 60;
    body[o++] = (cid.length >> 8) & 0xff;
    body[o++] = cid.length & 0xff;
    body.set(cid, o);
    return this._wrapPacket(0x10, body);
  }

  _wrapPacket(headerByte, body) {
    const varLen = [];
    let x = body.length;
    do {
      let d = x % 128;
      x = Math.floor(x / 128);
      if (x > 0) d |= 0x80;
      varLen.push(d);
    } while (x > 0);
    const out = new Uint8Array(1 + varLen.length + body.length);
    out[0] = headerByte;
    varLen.forEach((b, i) => { out[1 + i] = b; });
    out.set(body, 1 + varLen.length);
    return out;
  }

  _readNextPacket(arr, start) {
    if (start >= arr.length) return null;
    const headerByte = arr[start];
    const pktType = (headerByte & 0xf0) >> 4;
    let i = start + 1;
    let mult = 1;
    let rem = 0;
    let b;
    do {
      if (i >= arr.length) return null;
      b = arr[i++];
      rem += (b & 127) * mult;
      mult *= 128;
    } while ((b & 128) !== 0);
    const end = i + rem;
    if (end > arr.length) return null;
    return {
      headerByte,
      pktType,
      payload: arr.slice(i, end),
      nextOffset: end
    };
  }

  _parsePublishBody(headerByte, payload) {
    try {
      if (payload.length < 2) return null;
      const qos = (headerByte & 0x06) >> 1;
      const tLen = (payload[0] << 8) | payload[1];
      let i = 2;
      if (i + tLen > payload.length) return null;
      const dec = new TextDecoder();
      const topic = dec.decode(payload.slice(i, i + tLen));
      i += tLen;
      if (qos > 0) i += 2;
      if (i > payload.length) return null;
      const message = dec.decode(payload.slice(i));
      return { topic, message };
    } catch {
      return null;
    }
  }
}
