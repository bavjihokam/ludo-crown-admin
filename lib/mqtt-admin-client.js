"use client";

/**
 * Zero-Dependency Browser MQTT 3.1.1 Client over TLS WebSocket (`wss://broker.emqx.io:8084/mqtt`).
 * Connects directly to the EXACT same topics as Ludo Crown Android (`CloudMultiplayerManager.kt`):
 * - `ludocrown/v4/admin/config`    (bi-directional full AdminLiveConfig JSON sync)
 * - `ludocrown/v4/admin/grant`     (push remote +Coins/+Diamonds gifts straight to phones!)
 * - `ludocrown/v4/admin/telemetry` (receive live heartbeats from active Android devices)
 * - `ludocrown/v3/leaderboard/live` (live global player scores)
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
  }

  connect() {
    if (typeof window === "undefined") return;
    try {
      this.ws = new WebSocket("wss://broker.emqx.io:8084/mqtt", "mqtt");
      this.ws.binaryType = "arraybuffer";

      this.ws.onopen = () => {
        this.ws.send(this._buildConnect(this.clientId));
      };

      this.ws.onmessage = (ev) => {
        const arr = new Uint8Array(ev.data);
        if (!arr.length) return;
        const pktType = (arr[0] & 0xf0) >> 4;
        if (pktType === 2) {
          this.onStatus?.(true, "🌐 Connected Live to Android Cloud");
          this._subscribe("ludocrown/v4/admin/config");
          this._subscribe("ludocrown/v4/admin/telemetry");
          this._subscribe("ludocrown/v4/match/live_state");
          this._subscribe("ludocrown/v3/leaderboard/live");
          // Immediately request current board snapshot from any active Android match!
          this.publishMatchDirectorCmd("REQ_STATE", "NOW");
          this.pingTimer = setInterval(() => {
            if (this.ws && this.ws.readyState === 1) {
              this.ws.send(new Uint8Array([0xc0, 0x00]));
            }
          }, 25000);
        } else if (pktType === 3) {
          const parsed = this._parsePublish(arr);
          if (!parsed) return;
          const { topic, message } = parsed;
          if (message.startsWith(this.clientId + "|")) return;
          const idx1 = message.indexOf("|");
          const idx2 = message.indexOf("|", idx1 + 1);
          if (idx1 < 0 || idx2 < 0) return;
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
      };

      this.ws.onclose = () => {
        clearInterval(this.pingTimer);
        this.onStatus?.(false, "Disconnected — Click Reconnect");
      };

      this.ws.onerror = () => {
        this.onStatus?.(false, "Cloud Relay Offline");
      };
    } catch {
      this.onStatus?.(false, "WebSocket Error");
    }
  }

  publishConfig(configObj) {
    // RETAIN = true so connecting Android phones receive latest maintenanceMode / flags immediately!
    this._publish("ludocrown/v4/admin/config", "ADMIN_CFG", JSON.stringify(configObj), true);
  }

  publishRemoteGrant(coins, diamonds, note, targetPlayerId = "ALL", grantId = "") {
    const cleanTarget = String(targetPlayerId || "ALL").replace(/\|/g, "");
    const cleanNote = String(note || "Admin Gift").replace(/\|/g, " ");
    const cleanId = String(grantId || "");
    this._publish("ludocrown/v4/admin/grant", "ADMIN_GRANT", `${cleanTarget}|${coins}|${diamonds}|${cleanNote}|${cleanId}`);
  }

  publishMatchDirectorCmd(cmd, args) {
    this._publish("ludocrown/v4/match/admin_cmd", "MATCH_CMD", `${cmd}:${args}`);
  }

  publishCashWalletPush(playerId, message) {
    this._publish("ludocrown/v5/rmg/update", "CASH_SYNC", `${playerId}|${message}`);
  }

  disconnect() {
    clearInterval(this.pingTimer);
    try { this.ws?.close(); } catch {}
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
    body[o++] = 4;    // MQTT 3.1.1
    body[o++] = 0x02; // Clean session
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

  _parsePublish(arr) {
    try {
      let i = 1;
      let mult = 1;
      let rem = 0;
      let b;
      do {
        if (i >= arr.length) return null;
        b = arr[i++];
        rem += (b & 127) * mult;
        mult *= 128;
      } while ((b & 128) !== 0);
      const qos = (arr[0] & 0x06) >> 1;
      const tLen = (arr[i] << 8) | arr[i + 1];
      i += 2;
      const dec = new TextDecoder();
      const topic = dec.decode(arr.slice(i, i + tLen));
      i += tLen;
      if (qos > 0) i += 2;
      const message = dec.decode(arr.slice(i));
      return { topic, message };
    } catch {
      return null;
    }
  }
}
