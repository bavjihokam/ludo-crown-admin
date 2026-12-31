import { getDb, jsonOk, jsonErr, CORS_HEADERS, DEFAULT_ADMIN_CONFIG, asSafeString } from "../../../../lib/mongodb";
import { verifyPlayerAccess } from "../../../../lib/auth-token";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function POST(req) {
  try {
    const body = await req.json();
    const playerId = asSafeString(body.playerId, 128);
    const cleanCode = asSafeString(body.code, 32).toUpperCase();
    if (!playerId || !cleanCode) return jsonErr("playerId and code required", 400);

    const db = await getDb();
    const access = await verifyPlayerAccess(req, playerId, db);
    if (!access.ok) return access.response;

    const pl = await db.collection("players").findOne({ playerId });
    if (pl?.banned) return jsonErr("Account suspended by Super Admin", 403);

    const cfg = (await db.collection("admin_config").findOne({ _id: "global_live_config" })) || DEFAULT_ADMIN_CONFIG;
    const promo = (cfg.promoCodes || []).find((p) => String(p.code || "").toUpperCase() === cleanCode && p.active);
    if (!promo) return jsonErr("Invalid or disabled promo code", 404);

    const now = new Date();
    try {
      await db.collection("promo_redemptions").insertOne({
        playerId,
        code: cleanCode,
        rewardCoins: Number(promo.rewardCoins || 0),
        rewardDiamonds: Number(promo.rewardDiamonds || 0),
        createdAt: now
      });
    } catch (dupErr) {
      if (dupErr?.code === 11000) {
        return jsonErr("Promo code already redeemed by this player", 409);
      }
      throw dupErr;
    }

    const rCoins = Math.max(0, Math.round(Number(promo.rewardCoins || 0)));
    const rDias = Math.max(0, Math.round(Number(promo.rewardDiamonds || 0)));
    const grantId = "PRM_" + Date.now() + "_" + Math.floor(100 + Math.random() * 899);

    // Push durable grant so next sync NEVER overwrites the promo reward!
    await db.collection("players").updateOne(
      { playerId },
      {
        $inc: { coins: rCoins, diamonds: rDias },
        $set: { updatedAt: now },
        $push: {
          pendingGrants: {
            grantId,
            mode: "DELTA",
            coinsDelta: rCoins,
            diamondsDelta: rDias,
            note: `🎟️ Promo ${cleanCode}`,
            createdAt: now.toISOString()
          }
        }
      },
      { upsert: true }
    );
    return jsonOk({ ok: true, promo, coins: rCoins, diamonds: rDias, grantId });
  } catch (err) {
    return jsonErr(err.message || "Promo redemption failed");
  }
}
