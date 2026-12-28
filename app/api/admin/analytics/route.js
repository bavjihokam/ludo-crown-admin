import { getDb, jsonOk, jsonErr, CORS_HEADERS } from "../../../../lib/mongodb";
import { requireAdmin } from "../../../../lib/auth-token";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

function toCsv(rows, columns) {
  const esc = (v) => {
    let s = v === null || v === undefined ? "" : v instanceof Date ? v.toISOString() : String(v);
    // Neutralize CSV formula injection (Excel/Sheets)
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = columns.join(",");
  const lines = rows.map((r) => columns.map((c) => esc(r[c])).join(","));
  return [header, ...lines].join("\n");
}

const ALLOWED_EXPORTS = new Set(["deposits", "withdrawals", "players", "kyc", "ledger"]);

export async function GET(req) {
  try {
    const db = await getDb();
    const denied = await requireAdmin(req, db);
    if (denied) return denied;

    const { searchParams } = new URL(req.url);
    const rawExp = (searchParams.get("export") || "").toLowerCase().trim();

    if (rawExp) {
      const exp = ALLOWED_EXPORTS.has(rawExp) ? rawExp : "ledger";
      let csv = "";
      const filename = `ludocrown_${exp}_${Date.now()}.csv`;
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
        const docs = await db.collection("kyc_requests").find({}).sort({ submittedAt: -1 }).limit(500).toArray();
        csv = toCsv(docs, ["playerId", "playerName", "fullName", "panNumber", "aadhaarLast4", "upiId", "status", "submittedAt", "reviewedAt"]);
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

    // 7-Day Financial P&L Aggregation + Enterprise KPIs (including both wallet_transactions & settled escrows rake)
    const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const [deposits, withdrawals, txns, escrows, players, clubsCount, lifafasCount, fraudCount] = await Promise.all([
      db.collection("deposit_requests").find({ status: "APPROVED", createdAt: { $gte: since } }).toArray(),
      db.collection("withdraw_requests").find({ status: "APPROVED", createdAt: { $gte: since } }).toArray(),
      db.collection("wallet_transactions").find({ createdAt: { $gte: since } }).toArray(),
      db.collection("cash_escrows").find({ status: "SETTLED", settledAt: { $gte: since } }).toArray(),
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
    for (const e of escrows) {
      const k = new Date(e.settledAt || e.createdAt).toISOString().slice(0, 10);
      if (dayBuckets[k] && !e.won && Number(e.rakeInr || 0) > 0) dayBuckets[k].rake += Number(e.rakeInr || 0);
    }

    const series = Object.values(dayBuckets).map((b) => ({
      ...b,
      rake: Math.round(b.rake * 100) / 100,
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
        netFlow7d: Math.round((totals.deposits7d - totals.withdrawals7d) * 100) / 100,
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
        totalCashInr: Math.round(Number(p.cashDeposit || 0) + Number(p.cashWinnings || 0) + Number(p.cashBonus || 0))
      }))
    });
  } catch (err) {
    return jsonErr(err.message || "Analytics aggregation failed");
  }
}
