import { getDb, jsonOk, jsonErr, CORS_HEADERS } from "../../../lib/mongodb";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET() {
  try {
    const db = await getDb();
    await db.command({ ping: 1 });
    const [
      playersCount,
      matchesCount,
      ordersCount,
      auditCount,
      pendingDeposits,
      pendingWithdrawals,
      pendingKyc,
      cashBetsCount
    ] = await Promise.all([
      db.collection("players").countDocuments(),
      db.collection("matches").countDocuments(),
      db.collection("store_orders").countDocuments(),
      db.collection("audit_logs").countDocuments(),
      db.collection("deposit_requests").countDocuments({ status: "PENDING" }),
      db.collection("withdraw_requests").countDocuments({ status: "PENDING" }),
      db.collection("kyc_requests").countDocuments({ status: "PENDING" }),
      db.collection("cash_bets").countDocuments()
    ]);
    return jsonOk({
      ok: true,
      database: db.databaseName,
      connected: true,
      counts: {
        playersCount,
        matchesCount,
        ordersCount,
        auditCount,
        pendingDeposits,
        pendingWithdrawals,
        pendingKyc,
        cashBetsCount
      },
      timestamp: new Date().toISOString()
    });
  } catch (err) {
    return jsonErr(err.message || "MongoDB connection failed", 500);
  }
}
