import { getDb, jsonOk, jsonErr, CORS_HEADERS } from "../../../lib/mongodb";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(req) {
  try {
    const db = await getDb();
    const { searchParams } = new URL(req.url);
    const playerId = searchParams.get("playerId");
    if (playerId) {
      const player = await db.collection("players").findOne({ playerId: playerId.trim() });
      return jsonOk({ ok: true, player: player || null });
    }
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
      reason = "Admin DB Update",
      source = "WEB_ADMIN"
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

    const cDelta = Number(coinsDelta) || 0;
    const dDelta = Number(diamondsDelta) || 0;
    const incFields = {};
    if (cDelta) incFields.coins = cDelta;
    if (dDelta) incFields.diamonds = dDelta;
    if (Number(cashDepositDelta)) incFields.cashDeposit = Number(cashDepositDelta);
    if (Number(cashWinningsDelta)) incFields.cashWinnings = Number(cashWinningsDelta);
    if (Number(cashBonusDelta)) incFields.cashBonus = Number(cashBonusDelta);

    // Durable grant queue so Android app ALWAYS receives coins/diamonds on next sync/resume (zero overwrite, zero MQTT drop!)
    let grant = null;
    const updateDoc = { $set: setFields };
    if (Object.keys(incFields).length > 0) updateDoc.$inc = incFields;
    if (cDelta !== 0 || dDelta !== 0) {
      grant = {
        grantId: "GRT" + Date.now() + "_" + Math.floor(1000 + Math.random() * 9000),
        coinsDelta: cDelta,
        diamondsDelta: dDelta,
        note: reason || "Admin Gift",
        createdAt: now.toISOString()
      };
      updateDoc.$push = { pendingGrants: grant };
    }

    const res = await db.collection("players").findOneAndUpdate(
      { playerId },
      updateDoc,
      { returnDocument: "after" }
    );

    // Clamp negative balances to 0 if needed
    if (res && (res.coins < 0 || res.diamonds < 0 || res.cashDeposit < 0 || res.cashWinnings < 0 || res.cashBonus < 0)) {
      await db.collection("players").updateOne(
        { playerId },
        {
          $set: {
            coins: Math.max(0, Number(res.coins || 0)),
            diamonds: Math.max(0, Number(res.diamonds || 0)),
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
      source,
      action: "PLAYER_DB_UPDATE",
      details: `${playerId}: coins=${cDelta}, diamonds=${dDelta}, dep=₹${cashDepositDelta}, win=₹${cashWinningsDelta}, bon=₹${cashBonusDelta}, banned=${banned}, reason=${reason}`,
      createdAt: now
    });
    const fresh = await db.collection("players").findOne({ playerId });
    return jsonOk({ ok: true, player: fresh, grant });
  } catch (err) {
    return jsonErr(err.message || "Failed to update player");
  }
}
