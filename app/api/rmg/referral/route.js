import {
  getDb,
  jsonOk,
  jsonErr,
  CORS_HEADERS,
  DEFAULT_ADMIN_CONFIG,
  sanitizePlayer,
  asSafeString
} from "../../../../lib/mongodb";
import { verifyPlayerAccess } from "../../../../lib/auth-token";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function POST(req) {
  try {
    const body = await req.json();
    const playerId = asSafeString(body.playerId, 128);
    const code = asSafeString(body.referralCode, 32).toUpperCase();
    const deviceId = asSafeString(body.deviceId, 64);
    if (!playerId || code.length < 4) return jsonErr("Enter a valid Referral Code", 400);
    if (!deviceId || deviceId.length < 4) return jsonErr("Valid device ID required for referral verification", 400);

    const db = await getDb();
    const access = await verifyPlayerAccess(req, playerId, db);
    if (!access.ok) return access.response;

    const cfg = (await db.collection("admin_config").findOne({ _id: "global_live_config" })) || DEFAULT_ADMIN_CONFIG;
    const bonus = Math.max(0, Number(cfg.referralBonusInr ?? 25));

    // Require existing non-banned player (prevents ghost-account referral farming!)
    const me = await db.collection("players").findOne({ playerId });
    if (!me) return jsonErr("Sync your account before redeeming a referral code", 404);
    if (me.banned) return jsonErr("Account suspended by Super Admin", 403);
    if (me.referredBy) return jsonErr("You have already redeemed a referral code!", 400);
    if (me.referralCode === code) return jsonErr("You cannot use your own referral code!", 400);

    // Anti-Fraud: Device-ID multi-account referral farming blocker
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
        playerName: me.name || playerId,
        details: `Device ${deviceId} already claimed referral on account ${sameDeviceClaim.playerId} (blocked code ${code})`,
        createdAt: new Date()
      });
      return jsonErr("Fraud Guard: Referral bonus is limited to 1 account per device!", 403);
    }

    const referrer = await db.collection("players").findOne({ referralCode: code });
    const validBonus = referrer || code === "CROWNVIP" || code === "ROYAL25";
    if (!validBonus) return jsonErr("Referral code not found! Try a friend's CROWN code or CROWNVIP.", 404);
    if (referrer && referrer.playerId === playerId) {
      return jsonErr("You cannot use your own referral code!", 400);
    }

    const now = new Date();
    // ATOMIC one-time claim guard (eliminates concurrent double-claim race!)
    const updated = await db.collection("players").findOneAndUpdate(
      { playerId, referredBy: { $in: ["", null] } },
      {
        $set: { referredBy: code, deviceId, updatedAt: now },
        $inc: { cashBonus: bonus }
      },
      { returnDocument: "after" }
    );
    if (!updated) return jsonErr("You have already redeemed a referral code!", 409);

    if (bonus > 0) {
      await db.collection("wallet_transactions").insertOne({
        txnId: "REF" + Date.now() + "_" + Math.floor(10 + Math.random() * 89),
        playerId,
        playerName: me.name || playerId,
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
          txnId: "REFI" + Date.now() + "_" + Math.floor(10 + Math.random() * 89),
          playerId: referrer.playerId,
          playerName: referrer.name || referrer.playerId,
          type: "REFERRAL_BONUS",
          amountInr: bonus,
          bucket: "BONUS",
          rakeInr: 0,
          note: `🤝 Friend ${me.name || playerId} joined with your code!`,
          status: "SUCCESS",
          createdAt: now
        });
      }
    }

    return jsonOk({ ok: true, bonusInr: bonus, player: sanitizePlayer(updated) });
  } catch (err) {
    return jsonErr(err.message || "Failed to apply referral code");
  }
}
