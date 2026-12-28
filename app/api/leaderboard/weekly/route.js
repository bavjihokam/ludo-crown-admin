import { getDb, jsonOk, jsonErr, CORS_HEADERS } from "../../../../lib/mongodb";
import { computeVipTier } from "../../auth/route";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

const WEEKLY_PRIZES_INR = [500, 250, 100];
const WEEKLY_PRIZES_COINS = [10000, 5000, 2500];

export async function GET(req) {
  try {
    const { searchParams } = new URL(req.url);
    const playerId = (searchParams.get("playerId") || "").trim();
    const db = await getDb();

    const players = await db
      .collection("players")
      .find({})
      .sort({ weeklyWins: -1, gamesWon: -1, lifetimeWagerInr: -1, coins: -1 })
      .limit(30)
      .toArray();

    const board = players.map((p, idx) => {
      const vip = computeVipTier(p.lifetimeWagerInr || 0);
      return {
        rank: idx + 1,
        playerId: p.playerId,
        userCode: p.userCode || "",
        name: p.name || p.playerId,
        country: p.country || "India 🇮🇳",
        wins: Number(p.gamesWon || 0),
        weeklyWins: Number(p.weeklyWins || p.gamesWon || 0),
        coins: Number(p.coins || 0),
        vipTier: vip.tier,
        vipCashbackPct: vip.cashbackPct,
        prizeInr: WEEKLY_PRIZES_INR[idx] || 0,
        prizeCoins: WEEKLY_PRIZES_COINS[idx] || 0
      };
    });

    let myVip = computeVipTier(0);
    if (playerId) {
      const me = await db.collection("players").findOne({ playerId });
      myVip = {
        ...computeVipTier(me?.lifetimeWagerInr || 0),
        lifetimeWagerInr: Number(me?.lifetimeWagerInr || 0)
      };
    }

    return jsonOk({
      ok: true,
      weeklyPoolInr: 850,
      prizesInr: WEEKLY_PRIZES_INR,
      prizesCoins: WEEKLY_PRIZES_COINS,
      myVip,
      leaderboard: board
    });
  } catch (err) {
    return jsonErr(err.message || "Failed to load weekly leaderboard");
  }
}

export async function POST() {
  try {
    const db = await getDb();
    const now = new Date();
    const top3 = await db
      .collection("players")
      .find({})
      .sort({ weeklyWins: -1, gamesWon: -1, lifetimeWagerInr: -1 })
      .limit(3)
      .toArray();

    const payouts = [];
    for (let i = 0; i < top3.length; i++) {
      const p = top3[i];
      const inr = WEEKLY_PRIZES_INR[i] || 0;
      const coins = WEEKLY_PRIZES_COINS[i] || 0;
      const grantId = "WKLY" + Date.now() + "_" + i;
      await db.collection("players").updateOne(
        { playerId: p.playerId },
        {
          $inc: { cashWinnings: inr, coins },
          $set: { updatedAt: now },
          $push: {
            pendingGrants: {
              grantId,
              coinsDelta: coins,
              diamondsDelta: 0,
              note: `🏆 Weekly Leaderboard #${i + 1} Prize!`,
              createdAt: now.toISOString()
            }
          }
        }
      );
      await db.collection("wallet_transactions").insertOne({
        txnId: "WKP" + Date.now() + i,
        playerId: p.playerId,
        playerName: p.name || p.playerId,
        type: "LEADERBOARD_PRIZE",
        amountInr: inr,
        bucket: "WINNINGS",
        rakeInr: 0,
        note: `🏆 Weekly Leaderboard #${i + 1} Cash Prize (+₹${inr} + ${coins} Coins)`,
        status: "SUCCESS",
        createdAt: now
      });
      payouts.push({ rank: i + 1, playerId: p.playerId, name: p.name, inr, coins });
    }
    // Reset weeklyWins for next week
    await db.collection("players").updateMany({}, { $set: { weeklyWins: 0 } });
    await db.collection("audit_logs").insertOne({
      source: "WEB_ADMIN",
      action: "WEEKLY_PRIZE_PAYOUT",
      details: payouts.map((x) => `#${x.rank} ${x.name}: ₹${x.inr}`).join(" | "),
      createdAt: now
    });
    return jsonOk({ ok: true, payouts });
  } catch (err) {
    return jsonErr(err.message || "Weekly payout failed");
  }
}
