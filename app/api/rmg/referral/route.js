import { getDb, jsonOk, jsonErr, CORS_HEADERS, DEFAULT_ADMIN_CONFIG } from "../../../../lib/mongodb";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function POST(req) {
  try {
    const body = await req.json();
    const playerId = (body.playerId || "").trim();
    const code = (body.referralCode || "").trim().toUpperCase();
    const deviceId = (body.deviceId || "").trim();
    if (!playerId || code.length < 4) return jsonErr("Enter a valid Referral Code", 400);

    const db = await getDb();
    const cfg = (await db.collection("admin_config").findOne({ _id: "global_live_config" })) || DEFAULT_ADMIN_CONFIG;
    const bonus = Number(cfg.referralBonusInr ?? 25);

    const me = await db.collection("players").findOne({ playerId });
    if (me?.referredBy) return jsonErr("You have already redeemed a referral code!", 400);
    if (me?.referralCode === code) return jsonErr("You cannot use your own referral code!", 400);

    // Anti-Fraud: Device-ID multi-account referral farming blocker!
    if (deviceId) {
      const sameDeviceClaim = await db.collection("players").findOne({
        deviceId,
        playerId: { $ne: playerId },
        referredBy: { $nin: ["", null] }
      });
      if (sameDeviceClaim) {
        await db.collection("fraud_alerts").insertOne({
          type: "MULTI_ACCOUNT_REFERRAL",
          severity: "HIGH",
          playerId,
          playerName: me?.name || playerId,
          details: `Device ${deviceId} already claimed referral on account ${sameDeviceClaim.playerId} (blocked code ${code})`,
          createdAt: new Date()
        });
        return jsonErr("Fraud Guard: Referral bonus is limited to 1 account per device!", 403);
      }
    }

    const referrer = await db.collection("players").findOne({ referralCode: code });
    const now = new Date();

    // Credit referee (even if testing with standard CROWNVIP / friend's code!)
    const validBonus = referrer || code === "CROWNVIP" || code === "ROYAL25";
    if (!validBonus) return jsonErr("Referral code not found! Try a friend's CROWN code or CROWNVIP.", 404);

    await db.collection("players").updateOne(
      { playerId },
      {
        $set: { referredBy: code, updatedAt: now },
        $inc: { cashBonus: bonus }
      },
      { upsert: true }
    );
    await db.collection("wallet_transactions").insertOne({
      txnId: "REF" + Date.now(),
      playerId,
      playerName: me?.name || playerId,
      type: "REFERRAL_BONUS",
      amountInr: bonus,
      bucket: "BONUS",
      rakeInr: 0,
      note: `🎁 Referral Welcome Bonus (Code: ${code})`,
      status: "SUCCESS",
      createdAt: now
    });

    if (referrer) {
      await db.collection("players").updateOne(
        { playerId: referrer.playerId },
        {
          $inc: { cashBonus: bonus, referralCount: 1, referralEarningsInr: bonus },
          $set: { updatedAt: now }
        }
      );
      await db.collection("wallet_transactions").insertOne({
        txnId: "REFI" + Date.now(),
        playerId: referrer.playerId,
        playerName: referrer.name,
        type: "REFERRAL_BONUS",
        amountInr: bonus,
        bucket: "BONUS",
        rakeInr: 0,
        note: `🤝 Friend ${me?.name || playerId} joined with your code!`,
        status: "SUCCESS",
        createdAt: now
      });
    }

    const updated = await db.collection("players").findOne({ playerId });
    return jsonOk({ ok: true, bonusInr: bonus, player: updated });
  } catch (err) {
    return jsonErr(err.message || "Failed to apply referral code");
  }
}
