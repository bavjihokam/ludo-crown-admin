import crypto from "crypto";
import { getDb, jsonOk, jsonErr, CORS_HEADERS, asSafeString, asFiniteNumber } from "../../../lib/mongodb";
import { verifyPlayerAccess } from "../../../lib/auth-token";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(req) {
  try {
    const { searchParams } = new URL(req.url);
    const matchId = asSafeString(searchParams.get("matchId"), 64);
    const playerId = asSafeString(searchParams.get("playerId"), 128);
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
    const playerId = asSafeString(body.playerId, 128);
    if (!playerId) return jsonErr("playerId required", 400);

    const db = await getDb();
    const access = await verifyPlayerAccess(req, playerId, db);
    if (!access.ok) return access.response;

    const now = new Date();
    const matchId =
      asSafeString(body.matchId, 64) ||
      "MCH" + Date.now() + "_" + Math.floor(100 + Math.random() * 899);
    const moveLog = Array.isArray(body.moveLog) ? body.moveLog.slice(0, 400) : [];
    const playersSummary = Array.isArray(body.playersSummary) ? body.playersSummary.slice(0, 6) : [];
    const fairnessSeedHash =
      asSafeString(body.fairnessSeedHash, 64) ||
      crypto
        .createHash("sha256")
        .update(`${matchId}:${asSafeString(body.roomCode, 64)}:${JSON.stringify(moveLog)}`)
        .digest("hex")
        .slice(0, 24);

    const record = {
      matchId,
      roomCode: asSafeString(body.roomCode, 64),
      playerId,
      playerName: asSafeString(body.playerName || "Player 1", 64),
      modeLabel: asSafeString(body.modeLabel || "CLASSIC", 64),
      won: Boolean(body.won),
      rank: Math.max(1, Math.min(6, Math.floor(asFiniteNumber(body.rank, 1)))),
      coinsDelta: Math.round(asFiniteNumber(body.coinsDelta, 0)),
      captures: Math.max(0, Math.floor(asFiniteNumber(body.captures, 0))),
      sixes: Math.max(0, Math.floor(asFiniteNumber(body.sixes, 0))),
      opponentName: asSafeString(body.opponentName || "Computer", 64),
      playersSummary,
      moveLog,
      fairnessSeedHash,
      createdAt: now
    };
    await db.collection("matches").insertOne(record);

    // Award Club War points automatically on verified match win (requires moveLog >= 3 steps to deter fake spam!)
    if (record.won && moveLog.length >= 3) {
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
