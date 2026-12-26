import { getDb, jsonOk, jsonErr, CORS_HEADERS } from "../../../../lib/mongodb";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET() {
  try {
    const db = await getDb();
    const orders = await db.collection("store_orders").find({}).sort({ createdAt: -1 }).limit(50).toArray();
    return jsonOk({ ok: true, orders });
  } catch (err) {
    return jsonErr(err.message || "Failed to load orders");
  }
}

export async function POST(req) {
  try {
    const body = await req.json();
    const db = await getDb();
    const order = {
      orderId: `LCORD-${Date.now()}`,
      playerId: body.playerId || "guest",
      playerName: body.playerName || "Player 1",
      skuId: body.skuId || "sku_unknown",
      title: body.title || "Pack",
      priceInr: body.priceInr || "₹0",
      coinsGrant: Number(body.coinsGrant) || 0,
      diamondsGrant: Number(body.diamondsGrant) || 0,
      grantNoAds: Boolean(body.grantNoAds),
      grantKingPass: Boolean(body.grantKingPass),
      status: "COMPLETED_SANDBOX",
      createdAt: new Date()
    };
    await db.collection("store_orders").insertOne(order);
    return jsonOk({ ok: true, order });
  } catch (err) {
    return jsonErr(err.message || "Failed to record order");
  }
}
