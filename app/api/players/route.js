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
    const { playerId, coinsDelta = 0, diamondsDelta = 0, banned, muted, noAds, kingPassActive, reason = "Admin DB Update" } = body;
    if (!playerId) return jsonErr("playerId required", 400);

    const db = await getDb();
    const setFields = { updatedAt: new Date() };
    if (typeof banned === "boolean") setFields.banned = banned;
    if (typeof muted === "boolean") setFields.muted = muted;
    if (typeof noAds === "boolean") setFields.noAds = noAds;
    if (typeof kingPassActive === "boolean") setFields.kingPassActive = kingPassActive;

    const updateDoc = { $set: setFields };
    if (coinsDelta !== 0 || diamondsDelta !== 0) {
      updateDoc.$inc = {
        coins: Number(coinsDelta) || 0,
        diamonds: Number(diamondsDelta) || 0
      };
    }

    const res = await db.collection("players").findOneAndUpdate(
      { playerId },
      updateDoc,
      { returnDocument: "after" }
    );
    await db.collection("audit_logs").insertOne({
      source: "WEB_ADMIN",
      action: "PLAYER_DB_UPDATE",
      details: `${playerId}: coinsDelta=${coinsDelta}, diamondsDelta=${diamondsDelta}, banned=${banned}, reason=${reason}`,
      createdAt: new Date()
    });
    return jsonOk({ ok: true, player: res });
  } catch (err) {
    return jsonErr(err.message || "Failed to update player");
  }
}
