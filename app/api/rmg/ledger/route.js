import { getDb, jsonOk, jsonErr, CORS_HEADERS } from "../../../../lib/mongodb";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(req) {
  try {
    const { searchParams } = new URL(req.url);
    const playerId = searchParams.get("playerId");
    const db = await getDb();
    const filter = playerId ? { playerId } : {};

    const [transactions, cashBets, depositsAgg, withdrawalsAgg, rakeAgg, pendingDeposits, pendingWithdrawals, pendingKyc] = await Promise.all([
      db.collection("wallet_transactions").find(filter).sort({ createdAt: -1 }).limit(80).toArray(),
      db.collection("cash_bets").find(filter).sort({ createdAt: -1 }).limit(60).toArray(),
      db.collection("deposit_requests").aggregate([
        { $match: { status: "APPROVED" } },
        { $group: { _id: null, total: { $sum: "$amountInr" } } }
      ]).toArray(),
      db.collection("withdraw_requests").aggregate([
        { $match: { status: "APPROVED" } },
        { $group: { _id: null, total: { $sum: "$amountInr" } } }
      ]).toArray(),
      db.collection("cash_bets").aggregate([
        { $group: { _id: null, totalRake: { $sum: "$rakeInr" }, totalVolume: { $sum: "$stakeInr" } } }
      ]).toArray(),
      db.collection("deposit_requests").countDocuments({ status: "PENDING" }),
      db.collection("withdraw_requests").countDocuments({ status: "PENDING" }),
      db.collection("kyc_requests").countDocuments({ status: "PENDING" })
    ]);

    let player = null;
    if (playerId) {
      player = await db.collection("players").findOne({ playerId });
    }

    return jsonOk({
      ok: true,
      player,
      kpis: {
        totalDepositsInr: Math.round(depositsAgg[0]?.total || 0),
        totalWithdrawalsInr: Math.round(withdrawalsAgg[0]?.total || 0),
        totalRakeInr: Math.round((rakeAgg[0]?.totalRake || 0) * 100) / 100,
        totalBetVolumeInr: Math.round(rakeAgg[0]?.totalVolume || 0),
        pendingDeposits,
        pendingWithdrawals,
        pendingKyc
      },
      transactions,
      cashBets
    });
  } catch (err) {
    return jsonErr(err.message || "Failed to load RMG ledger");
  }
}

export async function POST(req) {
  try {
    const body = await req.json();
    const playerId = (body.playerId || body.playerName || "Player 1").trim();
    const playerName = (body.playerName || playerId).trim();
    const type = body.type || "MATCH_ENTRY";
    const amountInr = Number(body.amountInr) || 0;
    const depositDelta = Number(body.depositDelta) || 0;
    const winningsDelta = Number(body.winningsDelta) || 0;
    const bonusDelta = Number(body.bonusDelta) || 0;
    const rakeInr = Number(body.rakeInr) || 0;
    const bucket = body.bucket || "MIXED";
    const note = body.note || type;
    const gameType = body.gameType || "";
    const stakeInr = Number(body.stakeInr) || 0;
    const pickLabel = body.pickLabel || "";
    const odds = Number(body.odds) || 0;
    const payoutInr = Number(body.payoutInr) || 0;
    const won = Boolean(body.won);

    const db = await getDb();
    const now = new Date();

    // Update authoritative 3-bucket player balances in MongoDB
    await db.collection("players").updateOne(
      { playerId },
      {
        $inc: {
          cashDeposit: depositDelta,
          cashWinnings: winningsDelta,
          cashBonus: bonusDelta
        },
        $set: { name: playerName, updatedAt: now },
        $setOnInsert: { kycStatus: "UNVERIFIED", createdAt: now }
      },
      { upsert: true }
    );

    // Prevent negative drift
    const pl = await db.collection("players").findOne({ playerId });
    if (pl && (pl.cashDeposit < 0 || pl.cashWinnings < 0 || pl.cashBonus < 0)) {
      await db.collection("players").updateOne(
        { playerId },
        {
          $set: {
            cashDeposit: Math.max(0, Math.round(pl.cashDeposit * 100) / 100),
            cashWinnings: Math.max(0, Math.round(pl.cashWinnings * 100) / 100),
            cashBonus: Math.max(0, Math.round(pl.cashBonus * 100) / 100)
          }
        }
      );
    }

    const txn = {
      txnId: "TXN" + Date.now() + Math.floor(10 + Math.random() * 89),
      playerId,
      playerName,
      type,
      amountInr,
      bucket,
      rakeInr,
      note,
      status: "SUCCESS",
      createdAt: now
    };
    await db.collection("wallet_transactions").insertOne(txn);

    if (gameType) {
      await db.collection("cash_bets").insertOne({
        betId: "BET" + Date.now() + Math.floor(10 + Math.random() * 89),
        playerId,
        playerName,
        gameType,
        stakeInr,
        pickLabel,
        odds,
        payoutInr,
        rakeInr,
        won,
        createdAt: now
      });
    }

    const freshPlayer = await db.collection("players").findOne({ playerId });
    return jsonOk({ ok: true, txn, player: freshPlayer });
  } catch (err) {
    return jsonErr(err.message || "Failed to log cash transaction");
  }
}
