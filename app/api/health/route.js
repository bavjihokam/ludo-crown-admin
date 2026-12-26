import { getDb, jsonOk, jsonErr, CORS_HEADERS } from "../../../lib/mongodb";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET() {
  try {
    const db = await getDb();
    await db.command({ ping: 1 });
    const [playersCount, matchesCount, ordersCount, auditCount] = await Promise.all([
      db.collection("players").countDocuments(),
      db.collection("matches").countDocuments(),
      db.collection("store_orders").countDocuments(),
      db.collection("audit_logs").countDocuments()
    ]);
    return jsonOk({
      ok: true,
      database: db.databaseName,
      connected: true,
      counts: { playersCount, matchesCount, ordersCount, auditCount },
      timestamp: new Date().toISOString()
    });
  } catch (err) {
    return jsonErr(err.message || "MongoDB connection failed", 500);
  }
}
