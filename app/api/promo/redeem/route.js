import { getDb, jsonOk, jsonErr, CORS_HEADERS, DEFAULT_ADMIN_CONFIG } from "../../../../lib/mongodb";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function POST(req) {
  try {
    const { playerId, code } = await req.json();
    if (!playerId || !code) return jsonErr("playerId and code required", 400);
    const cleanCode = String(code).trim().toUpperCase();

    const db = await getDb();
    const cfg = (await db.collection("admin_config").findOne({ _id: "global_live_config" })) || DEFAULT_ADMIN_CONFIG;
    const promo = (cfg.promoCodes || []).find((p) => p.code.toUpperCase() === cleanCode && p.active);
    if (!promo) return jsonErr("Invalid or disabled promo code", 404);

    try {
      await db.collection("promo_redemptions").insertOne({
        playerId,
        code: cleanCode,
        rewardCoins: promo.rewardCoins,
        rewardDiamonds: promo.rewardDiamonds,
        createdAt: new Date()
      });
    } catch {
      return jsonErr("Promo code already redeemed by this player", 409);
    }

    await db.collection("players").updateOne(
      { playerId },
      { $inc: { coins: promo.rewardCoins, diamonds: promo.rewardDiamonds }, $set: { updatedAt: new Date() } },
      { upsert: true }
    );
    return jsonOk({ ok: true, promo });
  } catch (err) {
    return jsonErr(err.message || "Promo redemption failed");
  }
}
