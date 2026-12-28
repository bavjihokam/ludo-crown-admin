import { getDb, jsonOk, jsonErr, CORS_HEADERS } from "../../../../lib/mongodb";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

function toCsv(rows, columns) {
  const esc = (v) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = columns.join(",");
  const lines = rows.map((r) => columns.map((c) => esc(r[c])).join(","));
  return [header, ...lines].join("\n");
}

export async function GET(req) {
  try {
    const { searchParams } = new URL(req.url);
    const exp = (searchParams.get("export") || "").toLowerCase();
    const db = await getDb();

    // 1-Click CSV Export for Business Accounting / Tax / Audits!
    if (exp) {
      let csv = "";
      let filename = `ludocrown_${exp}_${Date.now()}.csv`;
      if (exp === "deposits") {
        const docs = await db.collection("deposit_requests").find({}).sort({ createdAt: -1 }).limit(500).toArray();
        csv = toCsv(docs, ["reqId", "playerId", "playerName", "amountInr", "utrNumber", "upiApp", "status", "createdAt"]);
      } else if (exp === "withdrawals") {
        const docs = await db.collection("withdraw_requests").find({}).sort({ createdAt: -1 }).limit(500).toArray();
        csv = toCsv(docs, ["reqId", "playerId", "playerName", "amountInr", "tdsDeductedInr", "netPayableInr", "method", "upiId", "riskLevel", "status", "payoutUtr", "createdAt"]);
      } else if (exp === "players") {
        const docs = await db.collection("players").find({}).sort({ updatedAt: -1 }).limit(500).toArray();
        csv = toCsv(docs, ["playerId", "userCode", "name", "coins", "diamonds", "cashDeposit", "cashWinnings", "cashBonus", "vipTier", "kycStatus", "gamesPlayed", "gamesWon", "banned"]);
      } else if (exp === "kyc") {
        const docs = await db.collection("kyc_requests").find({}).sort({ updatedAt: -1 }).limit(500).toArray();
        csv = toCsv(docs, ["playerId", "playerName", "fullName", "panNumber", "aadhaarLast4", "upiId", "status", "updatedAt"]);
      } else {
        const docs = await db.collection("wallet_transactions").find({}).sort({ createdAt: -1 }).limit(500).toArray();
        csv = toCsv(docs, ["txnId", "playerId", "playerName", "type", "amountInr", "bucket", "rakeInr", "note", "status", "createdAt"]);
      }
      return new Response(csv, {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="${filename}"`,
          "Cache-Control": "no-store",
          ...CORS_HEADERS
        }
      });
    }

    // 7-Day Financial P&L Aggregation + Enterprise KPIs
    const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const [deposits, withdrawals, txns, players, clubsCount, lifafasCount, fraudCount] = await Promise.all([
      db.collection("deposit_requests").find({ status: "APPROVED", createdAt: { $gte: since } }).toArray(),
      db.collection("withdraw_requests").find({ status: "APPROVED", createdAt: { $gte: since } }).toArray(),
      db.collection("wallet_transactions").find({ createdAt: { $gte: since } }).toArray(),
      db.collection("players").find({}).sort({ lifetimeWagerInr: -1, cashDeposit: -1 }).limit(10).toArray(),
      db.collection("clubs").countDocuments(),
      db.collection("lifafas").countDocuments({ active: true }),
      db.collection("fraud_alerts").countDocuments()
    ]);

    const dayBuckets = {};
    for (let i = 6; i >= 0; i--) {
      const d = new Date(Date.now() - i * 86400000);
      const key = d.toISOString().slice(0, 10);
      dayBuckets[key] = { date: key.slice(5), deposits: 0, withdrawals: 0, rake: 0, netFlow: 0 };
    }

    for (const d of deposits) {
      const k = new Date(d.createdAt).toISOString().slice(0, 10);
      if (dayBuckets[k]) dayBuckets[k].deposits += Number(d.amountInr || 0);
    }
    for (const w of withdrawals) {
      const k = new Date(w.createdAt).toISOString().slice(0, 10);
      if (dayBuckets[k]) dayBuckets[k].withdrawals += Number(w.amountInr || 0);
    }
    for (const t of txns) {
      const k = new Date(t.createdAt).toISOString().slice(0, 10);
      if (dayBuckets[k] && Number(t.rakeInr || 0) > 0) dayBuckets[k].rake += Number(t.rakeInr || 0);
    }

    const series = Object.values(dayBuckets).map((b) => ({
      ...b,
      netFlow: Math.round((b.deposits - b.withdrawals) * 100) / 100
    }));

    const totals = series.reduce(
      (acc, cur) => ({
        deposits7d: acc.deposits7d + cur.deposits,
        withdrawals7d: acc.withdrawals7d + cur.withdrawals,
        rake7d: Math.round((acc.rake7d + cur.rake) * 100) / 100
      }),
      { deposits7d: 0, withdrawals7d: 0, rake7d: 0 }
    );

    return jsonOk({
      ok: true,
      totals: {
        ...totals,
        netFlow7d: totals.deposits7d - totals.withdrawals7d,
        clubsCount,
        activeLifafas: lifafasCount,
        fraudAlertsCount: fraudCount
      },
      series,
      topSpenders: players.map((p) => ({
        playerId: p.playerId,
        name: p.name || p.playerId,
        vipTier: p.vipTier || "BRONZE",
        lifetimeWagerInr: Number(p.lifetimeWagerInr || 0),
        totalCashInr: Math.round((Number(p.cashDeposit || 0) + Number(p.cashWinnings || 0) + Number(p.cashBonus || 0)))
      }))
    });
  } catch (err) {
    return jsonErr(err.message || "Analytics aggregation failed");
  }
}
