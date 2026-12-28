import crypto from "crypto";
import { DEFAULT_ADMIN_CONFIG, jsonErr } from "./mongodb";

function getSecret() {
  const raw =
    process.env.AUTH_SECRET ||
    `${process.env.VERCEL_PROJECT_ID || "ludo_crown_prod"}:${process.env.MONGODB_DB || "ludo_crown"}:lc_v73_hmac_signing_key`;
  return crypto.createHash("sha256").update(raw).digest("hex");
}

function b64urlEncode(str) {
  return Buffer.from(str, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function b64urlDecode(str) {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((str.length + 3) % 4);
  return Buffer.from(padded, "base64").toString("utf8");
}

export function safeEqualStr(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/**
 * Zero-dependency HMAC-SHA256 Signed Auth Session Token (30-day expiry).
 */
export function signAuthToken(payload, ttlSeconds = 30 * 24 * 60 * 60) {
  const body = {
    ...payload,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + ttlSeconds
  };
  const encoded = b64urlEncode(JSON.stringify(body));
  const sig = crypto
    .createHmac("sha256", getSecret())
    .update(encoded)
    .digest("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
  return `${encoded}.${sig}`;
}

export function verifyAuthToken(token) {
  try {
    if (!token || typeof token !== "string" || !token.includes(".")) return null;
    const [encoded, sig] = token.split(".");
    if (!encoded || !sig) return null;
    const expected = crypto
      .createHmac("sha256", getSecret())
      .update(encoded)
      .digest("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");
    if (!safeEqualStr(sig, expected)) return null;
    const parsed = JSON.parse(b64urlDecode(encoded));
    if (!parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function signAdminToken(ttlSeconds = 30 * 24 * 60 * 60) {
  return signAuthToken({ role: "SUPER_ADMIN", admin: true }, ttlSeconds);
}

export function verifyAdminToken(token) {
  const claims = verifyAuthToken(token);
  if (!claims || claims.role !== "SUPER_ADMIN" || claims.admin !== true) return null;
  return claims;
}

export function extractBearerToken(req) {
  const auth = req.headers.get("authorization") || req.headers.get("Authorization") || "";
  if (auth.toLowerCase().startsWith("bearer ")) {
    return auth.slice(7).trim();
  }
  return "";
}

export function extractAdminToken(req) {
  const direct = (req.headers.get("x-admin-token") || req.headers.get("X-Admin-Token") || "").trim();
  if (direct) return direct;
  const bearer = extractBearerToken(req);
  if (bearer && verifyAdminToken(bearer)) return bearer;
  return "";
}

export function extractAdminPin(req) {
  return (req.headers.get("x-admin-pin") || req.headers.get("X-Admin-Pin") || "").trim();
}

export async function isAdminAuthorized(req, db) {
  const token = extractAdminToken(req);
  if (token && verifyAdminToken(token)) return true;

  const pin = extractAdminPin(req);
  if (pin) {
    const cfg = await db.collection("admin_config").findOne({ _id: "global_live_config" });
    const livePin = String(cfg?.adminPin || DEFAULT_ADMIN_CONFIG.adminPin);
    if (safeEqualStr(pin, livePin)) return true;
  }
  return false;
}

export async function requireAdmin(req, db) {
  const ok = await isAdminAuthorized(req, db);
  if (!ok) {
    return jsonErr("Super Admin authentication required", 401);
  }
  return null;
}

/**
 * Verifies player ownership for sensitive operations:
 * - Always allows authorized Super Admin
 * - For password-registered accounts, requires a valid Bearer authToken matching targetPlayerId
 * - Guest accounts without passwordHash continue working seamlessly
 */
export async function verifyPlayerAccess(req, targetPlayerId, db) {
  if (await isAdminAuthorized(req, db)) return { ok: true, isAdmin: true };
  const pid = typeof targetPlayerId === "string" ? targetPlayerId.trim() : "";
  if (!pid) return { ok: false, response: jsonErr("playerId required", 400) };

  const player = await db.collection("players").findOne({ playerId: pid });
  if (player?.passwordHash) {
    const claims = verifyAuthToken(extractBearerToken(req));
    if (!claims || claims.playerId !== pid) {
      return { ok: false, response: jsonErr("Player session authentication required", 401) };
    }
  }
  return { ok: true, isAdmin: false, player };
}
