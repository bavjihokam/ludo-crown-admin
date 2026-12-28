import { getDb, jsonOk, jsonErr, CORS_HEADERS, asSafeString } from "../../../../lib/mongodb";
import { requireAdmin } from "../../../../lib/auth-token";
import { computeVipTier } from "../../auth/route";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

const WEEKLY_PRIZES_INR = [500, 250, 100];
const WEEKLY_PRIZES_COINS = [10000, 5000, 2500];

export async function GET(req) {
  try {
    const { searchParams } = new URL(req.url);
    const playerId = asSafeString(searchParams.get("playerId"), 128);
    const db = await getDb();

    // Filter out banned players!
    const players = await db
      .collection("players")
      .find({ banned: { $ne: true } })
      .sort({ weeklyWins: -1, gamesWon: -1, lifetimeWagerInr: -1, coins: -1 })
      .limit(30)
      .toArray();

    const board = players.map((p, idx) => {
      const vip = computeVipTier(p.lifetimeWagerInr || 0);
      return {
        rank: idx + 1,
        userCode: p.userCode || "",
        name: p.name || "Player",
        country: p.country || "India 🇮🇳",
        wins: Number(p.gamesWon || 0),
        // Fix: report true weeklyWins (don't fake it with lifetime gamesWon when weeklyWins === 0!)
        weeklyWins: Number(p.weeklyWins ?? 0),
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

export async function POST(req) {
  try {
    const db = await getDb();
    const denied = await requireAdmin(req, db);
    if (denied) return denied;

    const now = new Date();
    // Only pay non-banned players who ACTUALLY have weeklyWins > 0 (blocks infinite 0-win repeat payouts!)
    const top3 = await db
      .collection("players")
      .find({ banned: { $ne: true }, weeklyWins: { $gt: 0 } })
      .sort({ weeklyWins: -1, gamesWon: -1, lifetimeWagerInr: -1 })
      .limit(3)
      .toArray();

    if (top3.length === 0) {
      return jsonErr("No eligible players with weeklyWins > 0 to pay out this week!", 400);
    }

    const payouts = [];
    for (let i = 0; i < top3.length; i++) {
      const p = top3[i];
      const inr = WEEKLY_PRIZES_INR[i] || 0;
      const coins = WEEKLY_PRIZES_COINS[i] || 0;
      const grantId = "WKLY" + Date.now() + "_" + i + "_" + Math.floor(10 + Math.random() * 89);
      await db.collection("players").updateOne(
        { playerId: p.playerId },
        {
          $inc: { cashWinnings: inr, coins },
          $set: { updatedAt: now },
          $push: {
            pendingGrants: {
              grantId,
              mode: "DELTA",
              coinsDelta: coins,
              diamondsDelta: 0,
              note: `🏆 Weekly Leaderboard #${i + 1} Prize!`,
              createdAt: now.toISOString()
            }
          }
        }
      );
      await db.collection("wallet_transactions").insertOne({
        txnId: "WKP" + Date.now() + "_" + i,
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
