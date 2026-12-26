import { getDb, jsonOk, jsonErr, CORS_HEADERS } from "../../../lib/mongodb";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET() {
  try {
    const db = await getDb();
    const matches = await db
      .collection("matches")
      .find({})
      .sort({ createdAt: -1 })
      .limit(50)
      .toArray();
    return jsonOk({ ok: true, matches });
  } catch (err) {
    return jsonErr(err.message || "Failed to fetch matches");
  }
}

export async function POST(req) {
  try {
    const body = await req.json();
    const db = await getDb();
    const record = {
      playerId: body.playerId || "guest",
      playerName: body.playerName || "Player 1",
      modeLabel: body.modeLabel || "CLASSIC",
      won: Boolean(body.won),
      rank: Number(body.rank) || 1,
      coinsDelta: Number(body.coinsDelta) || 0,
      captures: Number(body.captures) || 0,
      sixes: Number(body.sixes) || 0,
      opponentName: body.opponentName || "Computer",
      createdAt: new Date()
    };
    await db.collection("matches").insertOne(record);
    return jsonOk({ ok: true, record });
  } catch (err) {
    return jsonErr(err.message || "Failed to save match");
  }
}
