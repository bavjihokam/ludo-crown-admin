import { getDb, jsonOk, jsonErr, CORS_HEADERS } from "../../../lib/mongodb";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(req) {
  try {
    const { searchParams } = new URL(req.url);
    const playerId = (searchParams.get("playerId") || "").trim();
    const db = await getDb();

    const [cards, lifafas] = await Promise.all([
      playerId
        ? db.collection("scratch_cards").find({ playerId }).sort({ createdAt: -1 }).limit(30).toArray()
        : db.collection("scratch_cards").find({}).sort({ createdAt: -1 }).limit(40).toArray(),
      db.collection("lifafas").find({ active: true }).sort({ createdAt: -1 }).limit(20).toArray()
    ]);

    const mappedLifafas = lifafas.map((lf) => ({
      ...lf,
      claimedCount: (lf.claimedBy || []).length,
      claimedByMe: playerId ? (lf.claimedBy || []).includes(playerId) : false,
      remainingClaims: Math.max(0, Number(lf.maxClaims || 1) - (lf.claimedBy || []).length)
    }));

    return jsonOk({ ok: true, scratchCards: cards, lifafas: mappedLifafas });
  } catch (err) {
    return jsonErr(err.message || "Failed to load rewards");
  }
}

export async function POST(req) {
  try {
    const body = await req.json();
    const action = (body.action || "").toUpperCase();
    const db = await getDb();
    const now = new Date();

    if (action === "ISSUE_SCRATCH") {
      const playerId = (body.playerId || "").trim();
      const playerName = (body.playerName || playerId).trim();
      const reason = (body.reason || "Victory Reward Scratch Card").trim();
      if (!playerId) return jsonErr("playerId required", 400);

      // Server-authoritative prize roll (weighted fair bonus rewards!)
      const roll = Math.random();
      let rewardType = "CASH_BONUS";
      let amount = 10;
      if (body.rewardType && Number(body.amount) > 0) {
        rewardType = String(body.rewardType).toUpperCase();
        amount = Number(body.amount);
      } else if (roll < 0.15) {
        rewardType = "CASH_BONUS";
        amount = [25, 50, 100][Math.floor(Math.random() * 3)];
      } else if (roll < 0.55) {
        rewardType = "CASH_BONUS";
        amount = [5, 10, 15, 20][Math.floor(Math.random() * 4)];
      } else if (roll < 0.85) {
        rewardType = "COINS";
        amount = [500, 1000, 2000, 3000][Math.floor(Math.random() * 4)];
      } else {
        rewardType = "DIAMONDS";
        amount = [15, 25, 50][Math.floor(Math.random() * 3)];
      }

      const card = {
        cardId: "SCR" + Date.now() + "_" + Math.floor(100 + Math.random() * 899),
        playerId,
        playerName,
        reason,
        rewardType, // CASH_BONUS | COINS | DIAMONDS
        amount,
        scratched: false,
        createdAt: now,
        scratchedAt: null
      };
      await db.collection("scratch_cards").insertOne(card);
      return jsonOk({ ok: true, card });
    }

    if (action === "CLAIM_SCRATCH") {
      const cardId = (body.cardId || "").trim();
      const playerId = (body.playerId || "").trim();
      if (!cardId || !playerId) return jsonErr("cardId and playerId required", 400);

      const card = await db.collection("scratch_cards").findOneAndUpdate(
        { cardId, playerId, scratched: false },
        { $set: { scratched: true, scratchedAt: now } },
        { returnDocument: "after" }
      );
      if (!card) return jsonErr("Scratch card already claimed or not found", 404);

      if (card.rewardType === "CASH_BONUS") {
        await db.collection("players").updateOne(
          { playerId },
          { $inc: { cashBonus: card.amount }, $set: { updatedAt: now } },
          { upsert: true }
        );
        await db.collection("wallet_transactions").insertOne({
          txnId: "SCRT" + Date.now(),
          playerId,
          playerName: card.playerName,
          type: "SCRATCH_REWARD",
          amountInr: card.amount,
          bucket: "BONUS",
          rakeInr: 0,
          note: `🎟️ Scratch Card Reward (+₹${card.amount} Bonus)`,
          status: "SUCCESS",
          createdAt: now
        });
      } else {
        const coinsD = card.rewardType === "COINS" ? card.amount : 0;
        const diaD = card.rewardType === "DIAMONDS" ? card.amount : 0;
        await db.collection("players").updateOne(
          { playerId },
          {
            $inc: { coins: coinsD, diamonds: diaD },
            $set: { updatedAt: now },
            $push: {
              pendingGrants: {
                grantId: "SCRG" + Date.now(),
                coinsDelta: coinsD,
                diamondsDelta: diaD,
                note: `🎟️ Scratch Card Prize!`,
                createdAt: now.toISOString()
              }
            }
          },
          { upsert: true }
        );
      }
      return jsonOk({ ok: true, card });
    }

    if (action === "CREATE_LIFAFA") {
      const creatorId = (body.creatorId || "ADMIN").trim();
      const creatorName = (body.creatorName || "👑 Super Admin").trim();
      const rewardType = (body.rewardType || "CASH_BONUS").toUpperCase(); // CASH_BONUS | COINS
      const totalAmount = Math.max(10, Number(body.totalAmount) || 100);
      const maxClaims = Math.max(1, Math.min(100, Number(body.maxClaims) || 5));
      const note = (body.note || "🧧 Royal Lucky Lifafa Drop!").trim();
      const code = (body.code || "LIF" + Math.floor(10000 + Math.random() * 89999)).trim().toUpperCase();

      // If created by a normal player (not ADMIN), deduct from their Deposit/Coins first!
      if (creatorId !== "ADMIN") {
        const pl = await db.collection("players").findOne({ playerId: creatorId });
        if (rewardType === "CASH_BONUS") {
          if (Number(pl?.cashDeposit || 0) < totalAmount) {
            return jsonErr(`Need ₹${totalAmount} Deposit balance to drop this Cash Lifafa!`, 400);
          }
          await db.collection("players").updateOne({ playerId: creatorId }, { $inc: { cashDeposit: -totalAmount }, $set: { updatedAt: now } });
        } else {
          if (Number(pl?.coins || 0) < totalAmount) {
            return jsonErr(`Need ${totalAmount} Coins to drop this Coin Lifafa!`, 400);
          }
          await db.collection("players").updateOne({ playerId: creatorId }, { $inc: { coins: -totalAmount }, $set: { updatedAt: now } });
        }
      }

      const perClaim = Math.max(1, Math.floor(totalAmount / maxClaims));
      const lifafa = {
        code,
        creatorId,
        creatorName,
        rewardType,
        totalAmount,
        perClaim,
        maxClaims,
        note,
        claimedBy: [],
        active: true,
        createdAt: now
      };
      await db.collection("lifafas").insertOne(lifafa);
      return jsonOk({ ok: true, lifafa });
    }

    if (action === "CLAIM_LIFAFA") {
      const code = (body.code || "").trim().toUpperCase();
      const playerId = (body.playerId || "").trim();
      const playerName = (body.playerName || playerId).trim();
      if (!code || !playerId) return jsonErr("Lifafa code and playerId required", 400);

      const lf = await db.collection("lifafas").findOne({ code, active: true });
      if (!lf) return jsonErr("Lifafa not found or expired!", 404);
      if ((lf.claimedBy || []).includes(playerId)) return jsonErr("You already claimed this Lucky Lifafa!", 400);
      if ((lf.claimedBy || []).length >= lf.maxClaims) {
        await db.collection("lifafas").updateOne({ code }, { $set: { active: false } });
        return jsonErr("All claims for this Lifafa have been taken!", 400);
      }

      const newCount = (lf.claimedBy || []).length + 1;
      await db.collection("lifafas").updateOne(
        { code },
        {
          $addToSet: { claimedBy: playerId },
          $set: { active: newCount < lf.maxClaims, updatedAt: now }
        }
      );

      if (lf.rewardType === "CASH_BONUS") {
        await db.collection("players").updateOne(
          { playerId },
          { $inc: { cashBonus: lf.perClaim }, $set: { updatedAt: now } },
          { upsert: true }
        );
        await db.collection("wallet_transactions").insertOne({
          txnId: "LFC" + Date.now(),
          playerId,
          playerName,
          type: "LIFAFA_CLAIM",
          amountInr: lf.perClaim,
          bucket: "BONUS",
          rakeInr: 0,
          note: `🧧 Claimed Lifafa ${code} from ${lf.creatorName} (+₹${lf.perClaim})`,
          status: "SUCCESS",
          createdAt: now
        });
      } else {
        await db.collection("players").updateOne(
          { playerId },
          {
            $inc: { coins: lf.perClaim },
            $set: { updatedAt: now },
            $push: {
              pendingGrants: {
                grantId: "LFG" + Date.now(),
                coinsDelta: lf.perClaim,
                diamondsDelta: 0,
                note: `🧧 Lifafa ${code} (+${lf.perClaim} Coins)`,
                createdAt: now.toISOString()
              }
            }
          },
          { upsert: true }
        );
      }
      return jsonOk({
        ok: true,
        rewardType: lf.rewardType,
        amount: lf.perClaim,
        message: `🧧 Claimed ${lf.rewardType === "CASH_BONUS" ? `₹${lf.perClaim} Bonus Cash` : `${lf.perClaim} Coins`} from ${lf.creatorName}!`
      });
    }

    return jsonErr("Unknown rewards action", 400);
  } catch (err) {
    return jsonErr(err.message || "Rewards operation failed");
  }
}
