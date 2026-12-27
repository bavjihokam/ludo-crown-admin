import { getDb, jsonOk, jsonErr, CORS_HEADERS } from "../../../lib/mongodb";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET() {
  try {
    const db = await getDb();
    const players = await db
      .collection("players")
      .find({})
      .sort({ updatedAt: -1 })
      .limit(100)
      .toArray();
    return jsonOk({ ok: true, players });
  } catch (err) {
    return jsonErr(err.message || "Failed to list players");
  }
}

export async function PATCH(req) {
  try {
    const body = await req.json();
    const {
      playerId,
      coinsDelta = 0,
      diamondsDelta = 0,
      cashDepositDelta = 0,
      cashWinningsDelta = 0,
      cashBonusDelta = 0,
      banned,
      muted,
      noAds,
      kingPassActive,
      kycStatus,
      reason = "Admin DB Update"
    } = body;
    if (!playerId) return jsonErr("playerId required", 400);

    const db = await getDb();
    const now = new Date();
    const setFields = { updatedAt: now };
    if (typeof banned === "boolean") setFields.banned = banned;
    if (typeof muted === "boolean") setFields.muted = muted;
    if (typeof noAds === "boolean") setFields.noAds = noAds;
    if (typeof kingPassActive === "boolean") setFields.kingPassActive = kingPassActive;
    if (typeof kycStatus === "string") setFields.kycStatus = kycStatus;

    const incFields = {};
    if (Number(coinsDelta)) incFields.coins = Number(coinsDelta);
    if (Number(diamondsDelta)) incFields.diamonds = Number(diamondsDelta);
    if (Number(cashDepositDelta)) incFields.cashDeposit = Number(cashDepositDelta);
    if (Number(cashWinningsDelta)) incFields.cashWinnings = Number(cashWinningsDelta);
    if (Number(cashBonusDelta)) incFields.cashBonus = Number(cashBonusDelta);

    const updateDoc = { $set: setFields };
    if (Object.keys(incFields).length > 0) updateDoc.$inc = incFields;

    const res = await db.collection("players").findOneAndUpdate(
      { playerId },
      updateDoc,
      { returnDocument: "after" }
    );

    // Clamp negative balances to 0 if needed
    if (res && (res.cashDeposit < 0 || res.cashWinnings < 0 || res.cashBonus < 0)) {
      await db.collection("players").updateOne(
        { playerId },
        {
          $set: {
            cashDeposit: Math.max(0, Number(res.cashDeposit || 0)),
            cashWinnings: Math.max(0, Number(res.cashWinnings || 0)),
            cashBonus: Math.max(0, Number(res.cashBonus || 0))
          }
        }
      );
    }

    const totalCashDelta = Number(cashDepositDelta) + Number(cashWinningsDelta) + Number(cashBonusDelta);
    if (totalCashDelta !== 0) {
      const bucket = Number(cashWinningsDelta) !== 0 ? "WINNINGS" : Number(cashBonusDelta) !== 0 ? "BONUS" : "DEPOSIT";
      await db.collection("wallet_transactions").insertOne({
        txnId: "ADM" + Date.now(),
        playerId,
        playerName: res?.name || playerId,
        type: "ADMIN_ADJUST",
        amountInr: totalCashDelta,
        bucket,
        rakeInr: 0,
        note: reason,
        status: "SUCCESS",
        createdAt: now
      });
    }

    await db.collection("audit_logs").insertOne({
      source: "WEB_ADMIN",
      action: "PLAYER_DB_UPDATE",
      details: `${playerId}: coins=${coinsDelta}, dep=₹${cashDepositDelta}, win=₹${cashWinningsDelta}, bon=₹${cashBonusDelta}, banned=${banned}, reason=${reason}`,
      createdAt: now
    });
    const fresh = await db.collection("players").findOne({ playerId });
    return jsonOk({ ok: true, player: fresh });
  } catch (err) {
    return jsonErr(err.message || "Failed to update player");
  }
}
