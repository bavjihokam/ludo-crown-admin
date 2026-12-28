import {
  getDb,
  jsonOk,
  jsonErr,
  CORS_HEADERS,
  sanitizePlayer,
  asSafeString,
  asFiniteNumber
} from "../../../../lib/mongodb";
import { requireAdmin, verifyPlayerAccess } from "../../../../lib/auth-token";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(req) {
  try {
    const db = await getDb();
    const { searchParams } = new URL(req.url);
    const playerId = asSafeString(searchParams.get("playerId"), 128);

    if (playerId) {
      const access = await verifyPlayerAccess(req, playerId, db);
      if (!access.ok) return access.response;
    } else {
      const denied = await requireAdmin(req, db);
      if (denied) return denied;
    }

    const filter = playerId ? { playerId } : {};

    const [
      transactions,
      cashBets,
      depositsAgg,
      withdrawalsAgg,
      betRakeAgg,
      escrowRakeAgg,
      pendingDeposits,
      pendingWithdrawals,
      pendingKyc
    ] = await Promise.all([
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
      db.collection("cash_escrows").aggregate([
        { $match: { status: { $in: ["SETTLED_WIN", "SETTLED_LOSS"] } } },
        { $group: { _id: null, totalRake: { $sum: "$rakeInr" }, totalVolume: { $sum: "$entryInr" } } }
      ]).toArray(),
      db.collection("deposit_requests").countDocuments({ status: "PENDING" }),
      db.collection("withdraw_requests").countDocuments({ status: "PENDING" }),
      db.collection("kyc_requests").countDocuments({ status: "PENDING" })
    ]);

    let player = null;
    if (playerId) {
      player = await db.collection("players").findOne({ playerId });
    }

    const betRake = Number(betRakeAgg[0]?.totalRake || 0);
    const escRake = Number(escrowRakeAgg[0]?.totalRake || 0);
    const totalRake = Math.max(betRake, escRake);

    return jsonOk({
      ok: true,
      player: sanitizePlayer(player),
      kpis: {
        totalDepositsInr: Math.round(depositsAgg[0]?.total || 0),
        totalWithdrawalsInr: Math.round(withdrawalsAgg[0]?.total || 0),
        totalRakeInr: Math.round(totalRake * 100) / 100,
        totalBetVolumeInr: Math.round(Number(betRakeAgg[0]?.totalVolume || 0) + Number(escrowRakeAgg[0]?.totalVolume || 0)),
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
    const playerId = asSafeString(body.playerId || body.playerName, 128);
    const playerName = asSafeString(body.playerName || playerId, 64);
    const type = asSafeString(body.type || "MATCH_ENTRY", 32).toUpperCase();
    const amountInr = Math.round(asFiniteNumber(body.amountInr, 0) * 100) / 100;
    const depositDelta = Math.round(asFiniteNumber(body.depositDelta, 0) * 100) / 100;
    const winningsDelta = Math.round(asFiniteNumber(body.winningsDelta, 0) * 100) / 100;
    const bonusDelta = Math.round(asFiniteNumber(body.bonusDelta, 0) * 100) / 100;
    const rakeInr = Math.max(0, Math.round(asFiniteNumber(body.rakeInr, 0) * 100) / 100);
    const bucket = asSafeString(body.bucket || "MIXED", 20).toUpperCase();
    const note = asSafeString(body.note || type, 200);
    const gameType = asSafeString(body.gameType, 32);
    const stakeInr = Math.max(0, Math.round(asFiniteNumber(body.stakeInr, 0) * 100) / 100);
    const pickLabel = asSafeString(body.pickLabel, 64);
    const odds = Math.max(0, Math.min(10, asFiniteNumber(body.odds, 0)));
    const payoutInr = Math.max(0, Math.round(asFiniteNumber(body.payoutInr, 0) * 100) / 100);
    const won = Boolean(body.won);

    if (!playerId) return jsonErr("playerId required", 400);

    const db = await getDb();
    // ADMIN_ADJUST strictly requires Super Admin; all player ledger entries require verified player session!
    if (type === "ADMIN_ADJUST") {
      const denied = await requireAdmin(req, db);
      if (denied) return denied;
    } else {
      const access = await verifyPlayerAccess(req, playerId, db);
      if (!access.ok) return access.response;
      // Non-admin safety caps: prevent arbitrary positive deposit/bonus minting or impossible payouts!
      if (!access.isAdmin) {
        if (depositDelta > 0 || bonusDelta > 0) {
          return jsonErr("Direct deposit/bonus crediting requires Admin approval", 403);
        }
        if (winningsDelta > 0) {
          const maxAllowedWin = stakeInr > 0 ? Math.min(25000, stakeInr * 10) : 0;
          if (!won || winningsDelta > maxAllowedWin + 0.01) {
            return jsonErr("Invalid cash payout amount", 403);
          }
        }
      }
    }

    const existing = await db.collection("players").findOne({ playerId });
    if (existing?.banned && type !== "ADMIN_ADJUST") {
      return jsonErr("Account suspended by Super Admin", 403);
    }

    const now = new Date();

    // Atomic conditional balance guard when deducting so concurrent calls cannot drive wallet negative!
    const filter = { playerId };
    if (depositDelta < 0) filter.cashDeposit = { $gte: Math.abs(depositDelta) - 0.01 };
    if (winningsDelta < 0) filter.cashWinnings = { $gte: Math.abs(winningsDelta) - 0.01 };
    if (bonusDelta < 0) filter.cashBonus = { $gte: Math.abs(bonusDelta) - 0.01 };

    let freshPlayer;
    if (depositDelta < 0 || winningsDelta < 0 || bonusDelta < 0) {
      freshPlayer = await db.collection("players").findOneAndUpdate(
        filter,
        {
          $inc: {
            cashDeposit: depositDelta,
            cashWinnings: winningsDelta,
            cashBonus: bonusDelta
          },
          $set: { name: playerName, updatedAt: now }
        },
        { returnDocument: "after" }
      );
      if (!freshPlayer) {
        return jsonErr("Insufficient server cash balance for debit", 400);
      }
    } else {
      freshPlayer = await db.collection("players").findOneAndUpdate(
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
        { upsert: true, returnDocument: "after" }
      );
    }

    // Round floating drift cleanly
    if (freshPlayer) {
      const rDep = Math.max(0, Math.round(Number(freshPlayer.cashDeposit || 0) * 100) / 100);
      const rWin = Math.max(0, Math.round(Number(freshPlayer.cashWinnings || 0) * 100) / 100);
      const rBon = Math.max(0, Math.round(Number(freshPlayer.cashBonus || 0) * 100) / 100);
      if (rDep !== freshPlayer.cashDeposit || rWin !== freshPlayer.cashWinnings || rBon !== freshPlayer.cashBonus) {
        freshPlayer = await db.collection("players").findOneAndUpdate(
          { playerId },
          { $set: { cashDeposit: rDep, cashWinnings: rWin, cashBonus: rBon } },
          { returnDocument: "after" }
        );
      }
    }

    const txn = {
      txnId: "TXN" + Date.now() + "_" + Math.floor(10 + Math.random() * 89),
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
        betId: "BET" + Date.now() + "_" + Math.floor(10 + Math.random() * 89),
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

    return jsonOk({ ok: true, txn, player: sanitizePlayer(freshPlayer) });
  } catch (err) {
    return jsonErr(err.message || "Failed to log cash transaction");
  }
}
