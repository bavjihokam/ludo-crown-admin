import { getDb, jsonOk, jsonErr, CORS_HEADERS } from "../../../lib/mongodb";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET() {
  try {
    const db = await getDb();
    const topPlayers = await db
      .collection("players")
      .find({ banned: { $ne: true } })
      .sort({ gamesWon: -1, coins: -1 })
      .limit(30)
      .project({
        playerId: 1,
        name: 1,
        country: 1,
        equippedAvatarId: 1,
        gamesWon: 1,
        gamesPlayed: 1,
        coins: 1,
        level: 1
      })
      .toArray();
    return jsonOk({ ok: true, leaderboard: topPlayers });
  } catch (err) {
    return jsonErr(err.message || "Failed to fetch leaderboard");
  }
}
