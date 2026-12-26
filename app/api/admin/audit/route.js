import { getDb, jsonOk, jsonErr, CORS_HEADERS } from "../../../../lib/mongodb";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET() {
  try {
    const db = await getDb();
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
    const body = await req.json();
    const db = await getDb();
    const entry = {
      source: body.source || "WEB_ADMIN",
      action: body.action || "ADMIN_ACTION",
      details: body.details || "",
      createdAt: new Date()
    };
    await db.collection("audit_logs").insertOne(entry);
    return jsonOk({ ok: true, entry });
  } catch (err) {
    return jsonErr(err.message || "Failed to write audit log");
  }
}
