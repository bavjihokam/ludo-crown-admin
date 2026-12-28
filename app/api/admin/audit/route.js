import { getDb, jsonOk, jsonErr, CORS_HEADERS, asSafeString } from "../../../../lib/mongodb";
import { requireAdmin } from "../../../../lib/auth-token";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(req) {
  try {
    const db = await getDb();
    const denied = await requireAdmin(req, db);
    if (denied) return denied;

    const logs = await db
      .collection("audit_logs")
      .find({})
      .sort({ createdAt: -1 })
      .limit(80)
      .toArray();
    return jsonOk({ ok: true, logs });
  } catch (err) {
    return jsonErr(err.message || "Failed to fetch audit logs");
  }
}

export async function POST(req) {
  try {
    const db = await getDb();
    const denied = await requireAdmin(req, db);
    if (denied) return denied;

    const body = await req.json();
    const entry = {
      source: asSafeString(body.source, 32) || "WEB_ADMIN",
      action: asSafeString(body.action, 64) || "ADMIN_ACTION",
      details: asSafeString(body.details, 300),
      createdAt: new Date()
    };
    await db.collection("audit_logs").insertOne(entry);
    return jsonOk({ ok: true, entry });
  } catch (err) {
    return jsonErr(err.message || "Failed to write audit log");
  }
}
