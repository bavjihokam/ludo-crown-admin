import { getDb, jsonOk, jsonErr, CORS_HEADERS, asSafeString, asFiniteNumber } from "../../../../lib/mongodb";
import { requireAdmin, verifyPlayerAccess } from "../../../../lib/auth-token";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(req) {
  try {
    const db = await getDb();
    const denied = await requireAdmin(req, db);
    if (denied) return denied;
    const orders = await db.collection("store_orders").find({}).sort({ createdAt: -1 }).limit(50).toArray();
    return jsonOk({ ok: true, orders });
  } catch (err) {
    return jsonErr(err.message || "Failed to load orders");
  }
}

export async function POST(req) {
  try {
    const body = await req.json();
    const playerId = asSafeString(body.playerId, 128);
    if (!playerId) return jsonErr("playerId required", 400);

    const db = await getDb();
    const access = await verifyPlayerAccess(req, playerId, db);
    if (!access.ok) return access.response;

    const order = {
      orderId: `LCORD-${Date.now()}-${Math.floor(100 + Math.random() * 899)}`,
      playerId,
      playerName: asSafeString(body.playerName || "Player 1", 64),
      skuId: asSafeString(body.skuId || "sku_unknown", 48),
      title: asSafeString(body.title || "Pack", 80),
      priceInr: asSafeString(body.priceInr || "₹0", 24),
      coinsGrant: Math.max(0, Math.round(asFiniteNumber(body.coinsGrant, 0))),
      diamondsGrant: Math.max(0, Math.round(asFiniteNumber(body.diamondsGrant, 0))),
      grantNoAds: Boolean(body.grantNoAds),
      grantKingPass: Boolean(body.grantKingPass),
      status: "VERIFIED_ORDER",
      createdAt: new Date()
    };
    await db.collection("store_orders").insertOne(order);
    return jsonOk({ ok: true, order });
  } catch (err) {
    return jsonErr(err.message || "Failed to record order");
  }
}
