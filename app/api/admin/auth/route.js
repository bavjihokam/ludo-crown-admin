import { getDb, jsonOk, jsonErr, CORS_HEADERS, DEFAULT_ADMIN_CONFIG } from "../../../../lib/mongodb";
import { signAdminToken, safeEqualStr, isAdminAuthorized } from "../../../../lib/auth-token";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(req) {
  try {
    const db = await getDb();
    const ok = await isAdminAuthorized(req, db);
    if (!ok) return jsonErr("Invalid or expired admin session", 401);
    return jsonOk({ ok: true, authorized: true });
  } catch (err) {
    return jsonErr(err.message || "Admin auth check failed");
  }
}

export async function POST(req) {
  try {
    const body = await req.json();
    const pin = typeof body?.pin === "string" ? body.pin.trim() : "";
    if (!pin) return jsonErr("Admin PIN required", 400);

    const db = await getDb();
    let cfg = await db.collection("admin_config").findOne({ _id: "global_live_config" });
    if (!cfg) {
      cfg = { ...DEFAULT_ADMIN_CONFIG, updatedAt: new Date() };
      await db.collection("admin_config").insertOne(cfg);
    }
    const livePin = String(cfg.adminPin || DEFAULT_ADMIN_CONFIG.adminPin);
    if (!safeEqualStr(pin, livePin)) {
      return jsonErr("Incorrect Super Admin PIN!", 401);
    }
    const adminToken = signAdminToken();
    return jsonOk({ ok: true, adminToken });
  } catch (err) {
    return jsonErr(err.message || "Admin login failed");
  }
}
