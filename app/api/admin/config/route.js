import {
  getDb,
  jsonOk,
  jsonErr,
  CORS_HEADERS,
  DEFAULT_ADMIN_CONFIG,
  sanitizeAdminConfig,
  asFiniteNumber,
  asSafeString
} from "../../../../lib/mongodb";
import { requireAdmin } from "../../../../lib/auth-token";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET() {
  try {
    const db = await getDb();
    let doc = await db.collection("admin_config").findOne({ _id: "global_live_config" });
    if (!doc) {
      doc = { ...DEFAULT_ADMIN_CONFIG, updatedAt: new Date() };
      await db.collection("admin_config").insertOne(doc);
    }
    // NEVER leak plaintext adminPin to unauthenticated callers
    return jsonOk({ ok: true, config: sanitizeAdminConfig(doc, false) });
  } catch (err) {
    return jsonErr(err.message || "Failed to load admin_config");
  }
}

export async function POST(req) {
  try {
    const db = await getDb();
    const denied = await requireAdmin(req, db);
    if (denied) return denied;

    const body = await req.json();
    const { config, action = "UPDATE_CONFIG", details = "Saved to MongoDB", source = "WEB_ADMIN" } = body;
    if (!config || typeof config !== "object") {
      return jsonErr("Missing config payload", 400);
    }

    const existing = await db.collection("admin_config").findOne({ _id: "global_live_config" });
    const now = new Date();
    const curRev = Math.max(0, Math.floor(asFiniteNumber(existing?.configRev, 0)));
    const reqRev = Math.max(0, Math.floor(asFiniteNumber(config.configRev, 0)));
    const nextRev = Math.max(curRev, reqRev) + 1;

    // Preserve live adminPin unless explicitly changed to a valid 4-8 char string
    const incomingPin = typeof config.adminPin === "string" ? config.adminPin.trim() : "";
    const resolvedPin =
      incomingPin.length >= 4 && incomingPin.length <= 8
        ? incomingPin
        : String(existing?.adminPin || DEFAULT_ADMIN_CONFIG.adminPin);

    // Always strip per-device redeemedByMe flags from global promoCodes & disable Test Topup
    const cleanPromos = Array.isArray(config.promoCodes)
      ? config.promoCodes
          .filter((p) => p && typeof p.code === "string" && p.code.trim())
          .map((p) => ({
            code: p.code.trim().toUpperCase().slice(0, 20),
            rewardCoins: Math.max(0, Math.round(asFiniteNumber(p.rewardCoins, 0))),
            rewardDiamonds: Math.max(0, Math.round(asFiniteNumber(p.rewardDiamonds, 0))),
            active: Boolean(p.active),
            redeemedByMe: false
          }))
      : existing?.promoCodes || DEFAULT_ADMIN_CONFIG.promoCodes;

    // Validate apkDownloadUrl scheme (https only)
    const rawApkUrl = typeof config.apkDownloadUrl === "string" ? config.apkDownloadUrl.trim() : "";
    const safeApkUrl = /^https:\/\//i.test(rawApkUrl)
      ? rawApkUrl
      : existing?.apkDownloadUrl || DEFAULT_ADMIN_CONFIG.apkDownloadUrl;

    const clean = {
      ...DEFAULT_ADMIN_CONFIG,
      ...(existing || {}),
      ...config,
      _id: "global_live_config",
      adminPin: resolvedPin,
      rmgAllowTestTopup: false,
      promoCodes: cleanPromos,
      apkDownloadUrl: safeApkUrl,
      configRev: nextRev,
      updatedAt: now
    };
    await db.collection("admin_config").replaceOne({ _id: "global_live_config" }, clean, { upsert: true });
    await db.collection("audit_logs").insertOne({
      source: asSafeString(source, 32) || "WEB_ADMIN",
      action: asSafeString(action, 64) || "UPDATE_CONFIG",
      details: asSafeString(details, 300),
      createdAt: now
    });
    return jsonOk({ ok: true, config: sanitizeAdminConfig(clean, false) });
  } catch (err) {
    return jsonErr(err.message || "Failed to save admin_config");
  }
}
