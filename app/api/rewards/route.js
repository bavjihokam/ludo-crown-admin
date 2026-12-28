import {
  getDb,
  jsonOk,
  jsonErr,
  CORS_HEADERS,
  asSafeString,
  asFiniteNumber
} from "../../../lib/mongodb";
import { isAdminAuthorized, requireAdmin, verifyPlayerAccess } from "../../../lib/auth-token";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(req) {
  try {
    const db = await getDb();
    const { searchParams } = new URL(req.url);
    const playerId = asSafeString(searchParams.get("playerId"), 128);

    if (playerId) {
      const access = await verifyPlayerAccess(req, playerId, db);
      if (!access.ok) return access.response;
    } else {
      const denied = await requireAdmin(req, db);
      if (denied) return denied;
    }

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
    const action = asSafeString(body.action, 32).toUpperCase();
    const db = await getDb();
    const now = new Date();
    const isAdmin = await isAdminAuthorized(req, db);

    if (action === "ISSUE_SCRATCH") {
      const playerId = asSafeString(body.playerId, 128);
      const playerName = asSafeString(body.playerName || playerId, 64);
      const reason = asSafeString(body.reason || "Victory Reward Scratch Card", 140);
      if (!playerId) return jsonErr("playerId required", 400);

      if (!isAdmin) {
        const access = await verifyPlayerAccess(req, playerId, db);
        if (!access.ok) return access.response;
        const pl = await db.collection("players").findOne({ playerId });
        if (pl?.banned) return jsonErr("Account suspended by Super Admin", 403);
        // Prevent welcome-card spam: max 1 welcome scratch card per player!
        if (reason.toLowerCase().includes("welcome")) {
          const alreadyWelcome = await db.collection("scratch_cards").findOne({
            playerId,
            reason: /welcome/i
          });
          if (alreadyWelcome) {
            return jsonOk({ ok: true, card: alreadyWelcome, alreadyIssued: true });
          }
        }
      }

      // Server-authoritative prize roll (ONLY Super Admin can specify custom rewardType/amount!)
      const roll = Math.random();
      let rewardType = "CASH_BONUS";
      let amount = 10;
      const customAmt = asFiniteNumber(body.amount, 0);
      if (isAdmin && body.rewardType && customAmt > 0) {
        const rt = asSafeString(body.rewardType, 20).toUpperCase();
        rewardType = ["CASH_BONUS", "COINS", "DIAMONDS"].includes(rt) ? rt : "CASH_BONUS";
        amount = Math.min(100000, Math.round(customAmt));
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
        rewardType,
        amount,
        scratched: false,
        createdAt: now,
        scratchedAt: null
      };
      await db.collection("scratch_cards").insertOne(card);
      return jsonOk({ ok: true, card });
    }

    if (action === "CLAIM_SCRATCH") {
      const cardId = asSafeString(body.cardId, 64);
      const playerId = asSafeString(body.playerId, 128);
      if (!cardId || !playerId) return jsonErr("cardId and playerId required", 400);

      const access = await verifyPlayerAccess(req, playerId, db);
      if (!access.ok) return access.response;
      const pl = await db.collection("players").findOne({ playerId });
      if (pl?.banned) return jsonErr("Account suspended by Super Admin", 403);

      const card = await db.collection("scratch_cards").findOneAndUpdate(
        { cardId, playerId, scratched: false },
        { $set: { scratched: true, scratchedAt: now } },
        { returnDocument: "after" }
      );
      if (!card) return jsonErr("Scratch card already claimed or not found", 404);

      let grantId = "";
      if (card.rewardType === "CASH_BONUS") {
        await db.collection("players").updateOne(
          { playerId },
          { $inc: { cashBonus: card.amount }, $set: { updatedAt: now } }
        );
        await db.collection("wallet_transactions").insertOne({
          txnId: "SCRT" + Date.now() + "_" + Math.floor(10 + Math.random() * 89),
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
        grantId = "SCRG" + Date.now() + "_" + Math.floor(100 + Math.random() * 899);
        await db.collection("players").updateOne(
          { playerId },
          {
            $inc: { coins: coinsD, diamonds: diaD },
            $set: { updatedAt: now },
            $push: {
              pendingGrants: {
                grantId,
                mode: "DELTA",
                coinsDelta: coinsD,
                diamondsDelta: diaD,
                note: `🎟️ Scratch Card Prize!`,
                createdAt: now.toISOString()
              }
            }
          }
        );
      }
      return jsonOk({ ok: true, card, grantId });
    }

    if (action === "CREATE_LIFAFA") {
      const creatorId = asSafeString(body.creatorId || "ADMIN", 128);
      const creatorName = asSafeString(body.creatorName || "👑 Super Admin", 64);
      const rt = asSafeString(body.rewardType || "CASH_BONUS", 20).toUpperCase();
      const rewardType = rt === "COINS" ? "COINS" : "CASH_BONUS";
      const maxClaims = Math.max(1, Math.min(100, Math.floor(asFiniteNumber(body.maxClaims, 5))));
      const totalAmount = Math.max(10, Math.min(1000000, Math.floor(asFiniteNumber(body.totalAmount, 100))));
      const note = asSafeString(body.note || "🧧 Royal Lucky Lifafa Drop!", 140);
      const code = asSafeString(body.code || "LIF" + Math.floor(10000 + Math.random() * 89999), 24)
        .replace(/[^A-Za-z0-9_-]/g, "")
        .toUpperCase();

      if (code.length < 3) return jsonErr("Lifafa code must be at least 3 characters", 400);
      // Prevent 10x money multiplier: totalAmount MUST cover at least 1 unit per claim!
      if (totalAmount < maxClaims) {
        return jsonErr(`Total amount (${totalAmount}) must be at least equal to maxClaims (${maxClaims})!`, 400);
      }
      const perClaim = Math.floor(totalAmount / maxClaims);

      if (creatorId === "ADMIN") {
        const denied = await requireAdmin(req, db);
        if (denied) return denied;
      } else {
        const access = await verifyPlayerAccess(req, creatorId, db);
        if (!access.ok) return access.response;
        // ATOMIC deduction for player-created Lifafas
        const field = rewardType === "CASH_BONUS" ? "cashDeposit" : "coins";
        const deducted = await db.collection("players").findOneAndUpdate(
          { playerId: creatorId, banned: { $ne: true }, [field]: { $gte: totalAmount } },
          { $inc: { [field]: -totalAmount }, $set: { updatedAt: now } },
          { returnDocument: "after" }
        );
        if (!deducted) {
          return jsonErr(
            rewardType === "CASH_BONUS"
              ? `Need ₹${totalAmount} Deposit balance to drop this Cash Lifafa!`
              : `Need ${totalAmount} Coins to drop this Coin Lifafa!`,
            400
          );
        }
      }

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
      try {
        await db.collection("lifafas").insertOne(lifafa);
      } catch (insertErr) {
        // Refund creator atomically if Lifafa code already existed!
        if (creatorId !== "ADMIN") {
          const field = rewardType === "CASH_BONUS" ? "cashDeposit" : "coins";
          await db.collection("players").updateOne(
            { playerId: creatorId },
            { $inc: { [field]: totalAmount }, $set: { updatedAt: new Date() } }
          );
        }
        return jsonErr(`Lifafa code "${code}" already exists. Choose another code.`, 409);
      }
      return jsonOk({ ok: true, lifafa });
    }

    if (action === "CLAIM_LIFAFA") {
      const code = asSafeString(body.code, 24).toUpperCase();
      const playerId = asSafeString(body.playerId, 128);
      const playerName = asSafeString(body.playerName || playerId, 64);
      if (!code || !playerId) return jsonErr("Lifafa code and playerId required", 400);

      const access = await verifyPlayerAccess(req, playerId, db);
      if (!access.ok) return access.response;
      const pl = await db.collection("players").findOne({ playerId });
      if (pl?.banned) return jsonErr("Account suspended by Super Admin", 403);

      // ATOMIC single-claim & capacity guard (ZERO double-claim or over-claim!)
      const lf = await db.collection("lifafas").findOneAndUpdate(
        {
          code,
          active: true,
          claimedBy: { $ne: playerId },
          $expr: { $lt: [{ $size: { $ifNull: ["$claimedBy", []] } }, "$maxClaims"] }
        },
        {
          $push: { claimedBy: playerId },
          $set: { updatedAt: now }
        },
        { returnDocument: "after" }
      );
      if (!lf) {
        const existing = await db.collection("lifafas").findOne({ code });
        if (!existing) return jsonErr("Lifafa not found or expired!", 404);
        if ((existing.claimedBy || []).includes(playerId)) return jsonErr("You already claimed this Lucky Lifafa!", 400);
        return jsonErr("All claims for this Lifafa have been taken!", 400);
      }
      if ((lf.claimedBy || []).length >= lf.maxClaims) {
        await db.collection("lifafas").updateOne({ code }, { $set: { active: false } });
      }

      let grantId = "";
      if (lf.rewardType === "CASH_BONUS") {
        await db.collection("players").updateOne(
          { playerId },
          { $inc: { cashBonus: lf.perClaim }, $set: { updatedAt: now } }
        );
        await db.collection("wallet_transactions").insertOne({
          txnId: "LFC" + Date.now() + "_" + Math.floor(10 + Math.random() * 89),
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
        grantId = "LFG" + Date.now() + "_" + Math.floor(100 + Math.random() * 899);
        await db.collection("players").updateOne(
          { playerId },
          {
            $inc: { coins: lf.perClaim },
            $set: { updatedAt: now },
            $push: {
              pendingGrants: {
                grantId,
                mode: "DELTA",
                coinsDelta: lf.perClaim,
                diamondsDelta: 0,
                note: `🧧 Lifafa ${code} (+${lf.perClaim} Coins)`,
                createdAt: now.toISOString()
              }
            }
          }
        );
      }
      return jsonOk({
        ok: true,
        rewardType: lf.rewardType,
        amount: lf.perClaim,
        grantId,
        message: `🧧 Claimed ${lf.rewardType === "CASH_BONUS" ? `₹${lf.perClaim} Bonus Cash` : `${lf.perClaim} Coins`} from ${lf.creatorName}!`
      });
    }

    return jsonErr("Unknown rewards action", 400);
  } catch (err) {
    return jsonErr(err.message || "Rewards operation failed");
  }
}
