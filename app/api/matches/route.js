import crypto from "crypto";
import { getDb, jsonOk, jsonErr, CORS_HEADERS } from "../../../lib/mongodb";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(req) {
  try {
    const { searchParams } = new URL(req.url);
    const matchId = (searchParams.get("matchId") || "").trim();
    const playerId = (searchParams.get("playerId") || "").trim();
    const db = await getDb();

    if (matchId) {
      const match = await db.collection("matches").findOne({ matchId });
      return jsonOk({ ok: true, match: match || null });
    }

    const filter = playerId ? { playerId } : {};
    const matches = await db
      .collection("matches")
      .find(filter)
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
    const now = new Date();
    const matchId = (body.matchId || ("MCH" + Date.now() + Math.floor(10 + Math.random() * 89))).trim();
    const moveLog = Array.isArray(body.moveLog) ? body.moveLog.slice(0, 400) : [];
    const playersSummary = Array.isArray(body.playersSummary) ? body.playersSummary : [];
    const fairnessSeedHash =
      body.fairnessSeedHash ||
      crypto
        .createHash("sha256")
        .update(`${matchId}:${body.roomCode || ""}:${JSON.stringify(moveLog)}`)
        .digest("hex")
        .slice(0, 24);

    const record = {
      matchId,
      roomCode: body.roomCode || "",
      playerId: body.playerId || "guest",
      playerName: body.playerName || "Player 1",
      modeLabel: body.modeLabel || "CLASSIC",
      won: Boolean(body.won),
      rank: Number(body.rank) || 1,
      coinsDelta: Number(body.coinsDelta) || 0,
      captures: Number(body.captures) || 0,
      sixes: Number(body.sixes) || 0,
      opponentName: body.opponentName || "Computer",
      playersSummary,
      moveLog,
      fairnessSeedHash,
      createdAt: now
    };
    await db.collection("matches").insertOne(record);

    // Award Club War points automatically on victory!
    if (record.won && record.playerId) {
      await db.collection("clubs").updateOne(
        { "members.playerId": record.playerId },
        {
          $inc: { warPoints: 50, "members.$.contribution": 50 },
          $set: { updatedAt: now }
        }
      );
    }

    return jsonOk({ ok: true, record });
  } catch (err) {
    return jsonErr(err.message || "Failed to save match");
  }
}
