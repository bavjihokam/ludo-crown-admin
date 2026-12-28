import { getDb, jsonOk, jsonErr, CORS_HEADERS, DEFAULT_ADMIN_CONFIG } from "../../../../lib/mongodb";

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
    return jsonOk({ ok: true, config: doc });
  } catch (err) {
    return jsonErr(err.message || "Failed to load admin_config");
  }
}

export async function POST(req) {
  try {
    const body = await req.json();
    const { config, action = "UPDATE_CONFIG", details = "Saved to MongoDB", source = "WEB_ADMIN" } = body;
    if (!config || typeof config !== "object") {
      return jsonErr("Missing config payload", 400);
    }
    const db = await getDb();
    const existing = await db.collection("admin_config").findOne({ _id: "global_live_config" });
    const now = new Date();
    const nextRev = Math.max(Number(existing?.configRev || 0), Number(config.configRev || 0)) + 1;
    const clean = {
      ...DEFAULT_ADMIN_CONFIG,
      ...config,
      _id: "global_live_config",
      configRev: nextRev,
      updatedAt: now
    };
    await db.collection("admin_config").replaceOne({ _id: "global_live_config" }, clean, { upsert: true });
    await db.collection("audit_logs").insertOne({
      source,
      action,
      details,
      createdAt: now
    });
    return jsonOk({ ok: true, config: clean });
  } catch (err) {
    return jsonErr(err.message || "Failed to save admin_config");
  }
}
