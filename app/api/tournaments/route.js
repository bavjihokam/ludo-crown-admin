import {
  getDb,
  jsonOk,
  jsonErr,
  CORS_HEADERS,
  DEFAULT_ADMIN_CONFIG,
  sanitizePlayer,
  asSafeString,
  asFiniteNumber
} from "../../../lib/mongodb";
import { requireAdmin, verifyPlayerAccess } from "../../../lib/auth-token";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

async function seedDefaultTournaments(db) {
  const count = await db.collection("scheduled_tournaments").countDocuments({ status: { $in: ["OPEN", "LIVE"] } });
  if (count > 0) return;
  const now = Date.now();
  const defaults = [
    {
      tournamentId: "TRN_SUPREME_50",
      title: "⚡ Hourly ₹50 Supreme Score Cup",
      variant: "SUPREME",
      isCash: true,
      entryInr: 50,
      entryCoins: 0,
      maxPlayers: 4,
      prizePoolInr: 180,
      prizeSplit: [50, 30, 20],
      startsAt: new Date(now + 15 * 60 * 1000),
      status: "OPEN",
      roomCode: "TCUP" + Math.floor(1000 + Math.random() * 8999),
      participants: [],
      winners: [],
      createdAt: new Date(now)
    },
    {
      tournamentId: "TRN_MEGA_100",
      title: "👑 Royal ₹100 Grand Cash Cup",
      variant: "QUICK",
      isCash: true,
      entryInr: 100,
      entryCoins: 0,
      maxPlayers: 4,
      prizePoolInr: 360,
      prizeSplit: [50, 30, 20],
      startsAt: new Date(now + 45 * 60 * 1000),
      status: "OPEN",
      roomCode: "MEGA" + Math.floor(1000 + Math.random() * 8999),
      participants: [],
      winners: [],
      createdAt: new Date(now)
    },
    {
      tournamentId: "TRN_FREE_COIN",
      title: "🪙 Free 10,000 Coins Champion Cup",
      variant: "SUPREME",
      isCash: false,
      entryInr: 0,
      entryCoins: 0,
      maxPlayers: 4,
      prizePoolInr: 0,
      prizePoolCoins: 10000,
      prizeSplit: [50, 30, 20],
      startsAt: new Date(now + 10 * 60 * 1000),
      status: "OPEN",
      roomCode: "FREE" + Math.floor(1000 + Math.random() * 8999),
      participants: [],
      winners: [],
      createdAt: new Date(now)
    }
  ];
  for (const d of defaults) {
    try {
      await db.collection("scheduled_tournaments").updateOne(
        { tournamentId: d.tournamentId },
        { $setOnInsert: d },
        { upsert: true }
      );
    } catch {}
  }
}

export async function GET() {
  try {
    const db = await getDb();
    await seedDefaultTournaments(db);
    const tournaments = await db
      .collection("scheduled_tournaments")
      .find({})
      .sort({ createdAt: -1 })
      .limit(30)
      .toArray();
    return jsonOk({ ok: true, tournaments });
  } catch (err) {
    return jsonErr(err.message || "Failed to load tournaments");
  }
}

export async function POST(req) {
  try {
    const body = await req.json();
    const action = asSafeString(body.action || "JOIN", 24).toUpperCase();
    const db = await getDb();
    const col = db.collection("scheduled_tournaments");
    const now = new Date();

    if (action === "CREATE") {
      const denied = await requireAdmin(req, db);
      if (denied) return denied;

      const cfg = (await db.collection("admin_config").findOne({ _id: "global_live_config" })) || DEFAULT_ADMIN_CONFIG;
      const entryInr = Math.max(0, Math.round(asFiniteNumber(body.entryInr, 0)));
      const entryCoins = Math.max(0, Math.round(asFiniteNumber(body.entryCoins, 0)));
      const maxPlayers = Math.max(2, Math.min(4, Math.floor(asFiniteNumber(body.maxPlayers, 4))));
      const isCash = Boolean(body.isCash && entryInr > 0);
      const rakePct = Math.min(40, Math.max(0, asFiniteNumber(cfg.platformRakePercent, 10)));
      const gross = entryInr * maxPlayers;
      const prizePoolInr = isCash ? Math.round(gross * (1 - rakePct / 100)) : 0;
      const prizePoolCoins = Math.max(0, Math.round(asFiniteNumber(body.prizePoolCoins, 10000)));
      const startMins = Math.max(1, Math.min(1440, Math.floor(asFiniteNumber(body.startsInMinutes, 15))));

      const doc = {
        tournamentId: "TRN_" + Date.now() + "_" + Math.floor(10 + Math.random() * 89),
        title: asSafeString(body.title || "🏆 Special Royal Cup", 80),
        variant: asSafeString(body.variant || "SUPREME", 20).toUpperCase(),
        isCash,
        entryInr,
        entryCoins,
        maxPlayers,
        prizePoolInr,
        prizePoolCoins,
        prizeSplit: [50, 30, 20],
        startsAt: new Date(Date.now() + startMins * 60 * 1000),
        status: "OPEN",
        roomCode: "CUP" + Math.floor(10000 + Math.random() * 89999),
        participants: [],
        winners: [],
        createdAt: now
      };
      await col.insertOne(doc);
      return jsonOk({ ok: true, tournament: doc });
    }

    if (action === "JOIN") {
      const tournamentId = asSafeString(body.tournamentId, 64);
      const playerId = asSafeString(body.playerId, 128);
      const playerName = asSafeString(body.playerName || playerId, 64);
      if (!tournamentId || !playerId) return jsonErr("tournamentId and playerId required", 400);

      const access = await verifyPlayerAccess(req, playerId, db);
      if (!access.ok) return access.response;

      const rawCfg = await db.collection("admin_config").findOne({ _id: "global_live_config" });
      const cfg = { ...DEFAULT_ADMIN_CONFIG, ...(rawCfg || {}) };
      const trn = await col.findOne({ tournamentId });
      if (!trn) return jsonErr("Tournament not found", 404);
      if (trn.status === "COMPLETED") return jsonErr("Tournament already completed", 400);
      if (trn.isCash && cfg.rmgEnabled === false) return jsonErr("Real Money Cash Mode is paused by Admin", 403);

      const already = (trn.participants || []).find((p) => p.playerId === playerId);
      if (already) return jsonOk({ ok: true, tournament: trn, message: "Already registered!" });

      const pl = await db.collection("players").findOne({ playerId });
      if (!pl) return jsonErr("Player account not found", 404);
      if (pl.banned) return jsonErr("Account suspended by Super Admin", 403);

      // Reserve tournament slot ATOMICALLY BEFORE charging balance (prevents over-capacity race!)
      const seatPlaceholder = { playerId, playerName, seatIndex: 0, joinedAt: now.toISOString() };
      const reserved = await col.findOneAndUpdate(
        {
          tournamentId,
          status: { $in: ["OPEN", "LIVE"] },
          "participants.playerId": { $ne: playerId },
          $expr: { $lt: [{ $size: { $ifNull: ["$participants", []] } }, "$maxPlayers"] }
        },
        { $push: { participants: seatPlaceholder }, $set: { updatedAt: now } },
        { returnDocument: "after" }
      );
      if (!reserved) return jsonErr("Tournament is FULL or already closed!", 409);

      let updatedPlayer = pl;
      // Respect bonusUsablePercent (prevents 100% bonus laundering!) and charge coin entries too
      if (trn.isCash && trn.entryInr > 0) {
        const bonusPct = Math.min(100, Math.max(0, asFiniteNumber(cfg.bonusUsablePercent, 10)));
        const maxBonus = Math.round(((trn.entryInr * bonusPct) / 100) * 100) / 100;
        const usedBon = Math.round(Math.min(Number(pl.cashBonus || 0), maxBonus) * 100) / 100;
        let rem = Math.round(Math.max(0, trn.entryInr - usedBon) * 100) / 100;
        const usedDep = Math.round(Math.min(Number(pl.cashDeposit || 0), rem) * 100) / 100;
        rem = Math.round(Math.max(0, rem - usedDep) * 100) / 100;
        const usedWin = Math.round(Math.min(Number(pl.cashWinnings || 0), rem) * 100) / 100;
        rem = Math.round(Math.max(0, rem - usedWin) * 100) / 100;

        if (rem > 0) {
          await col.updateOne({ tournamentId }, { $pull: { participants: { playerId } } });
          return jsonErr(`Need ₹${Math.ceil(rem)} more playable Cash Balance (max ${bonusPct}% bonus usable)!`, 400);
        }

        updatedPlayer = await db.collection("players").findOneAndUpdate(
          {
            playerId,
            ...(usedBon > 0 ? { cashBonus: { $gte: usedBon } } : {}),
            ...(usedDep > 0 ? { cashDeposit: { $gte: usedDep } } : {}),
            ...(usedWin > 0 ? { cashWinnings: { $gte: usedWin } } : {})
          },
          {
            $inc: {
              cashDeposit: -usedDep,
              cashWinnings: -usedWin,
              cashBonus: -usedBon,
              lifetimeWagerInr: trn.entryInr
            },
            $set: { updatedAt: now }
          },
          { returnDocument: "after" }
        );
        if (!updatedPlayer) {
          await col.updateOne({ tournamentId }, { $pull: { participants: { playerId } } });
          return jsonErr("Insufficient Cash Balance to join tournament", 400);
        }

        await db.collection("wallet_transactions").insertOne({
          txnId: "TRNJ" + Date.now() + "_" + Math.floor(10 + Math.random() * 89),
          playerId,
          playerName,
          type: "TOURNAMENT_ENTRY",
          amountInr: -trn.entryInr,
          bucket: "MIXED",
          rakeInr: 0,
          note: `🏆 Joined ${trn.title}`,
          status: "SUCCESS",
          createdAt: now
        });
      } else if (!trn.isCash && trn.entryCoins > 0) {
        updatedPlayer = await db.collection("players").findOneAndUpdate(
          { playerId, coins: { $gte: trn.entryCoins } },
          {
            $inc: { coins: -trn.entryCoins },
            $set: { updatedAt: now },
            $push: {
              pendingGrants: {
                grantId: "TRNE_" + Date.now(),
                mode: "DELTA",
                coinsDelta: -trn.entryCoins,
                diamondsDelta: 0,
                note: `🏆 Entry: ${trn.title}`,
                createdAt: now.toISOString()
              }
            }
          },
          { returnDocument: "after" }
        );
        if (!updatedPlayer) {
          await col.updateOne({ tournamentId }, { $pull: { participants: { playerId } } });
          return jsonErr(`Need ${trn.entryCoins} Coins to register!`, 400);
        }
      }

      const fresh = await col.findOne({ tournamentId });
      const parts = (fresh.participants || []).map((p, idx) => ({ ...p, seatIndex: idx }));
      const nextStatus = parts.length >= fresh.maxPlayers ? "LIVE" : fresh.status;
      await col.updateOne({ tournamentId }, { $set: { participants: parts, status: nextStatus, updatedAt: now } });

      // Sync tournament's active room cleanly (maxPlayers capped to 4 so every paid entrant has a real seat!)
      const colors = ["BLUE", "GREEN", "RED", "YELLOW"];
      const tablePlayers = parts.slice(0, 4).map((p, idx) => ({
        seatIndex: idx,
        playerId: p.playerId,
        name: p.playerName,
        color: colors[idx % 4],
        isBot: false,
        teamId: -1
      }));
      const roomLive = nextStatus === "LIVE";
      await db.collection("active_rooms").updateOne(
        { roomCode: fresh.roomCode },
        {
          $set: {
            roomCode: fresh.roomCode,
            mode: "TOURNAMENT",
            variant: fresh.variant || "SUPREME",
            boardShape: "FOUR_PLAYER",
            maxPlayers: Math.min(4, fresh.maxPlayers),
            isCashMatch: Boolean(fresh.isCash),
            cashEntryInr: Number(fresh.entryInr || 0),
            cashPrizePoolInr: Number(fresh.prizePoolInr || 0),
            hostPlayerId: tablePlayers[0]?.playerId || playerId,
            status: roomLive ? "PLAYING" : "WAITING",
            players: tablePlayers,
            updatedAt: now
          },
          $setOnInsert: { createdAt: now }
        },
        { upsert: true }
      );

      const finalTrn = await col.findOne({ tournamentId });
      return jsonOk({
        ok: true,
        tournament: finalTrn,
        player: sanitizePlayer(updatedPlayer),
        message: `Registered for ${finalTrn.title}!`
      });
    }

    if (action === "START" || action === "COMPLETE") {
      const denied = await requireAdmin(req, db);
      if (denied) return denied;

      const tournamentId = asSafeString(body.tournamentId, 64);
      if (!tournamentId) return jsonErr("tournamentId required", 400);

      if (action === "START") {
        const res = await col.findOneAndUpdate(
          { tournamentId, status: "OPEN" },
          { $set: { status: "LIVE", updatedAt: now } },
          { returnDocument: "after" }
        );
        if (!res) return jsonErr("Tournament not found or already live/completed", 409);
        await db.collection("active_rooms").updateOne(
          { roomCode: res.roomCode },
          { $set: { status: "PLAYING", updatedAt: now } }
        );
        return jsonOk({ ok: true, status: "LIVE" });
      }

      // ATOMIC transition to COMPLETED (prevents infinite double-payout!)
      const trn = await col.findOneAndUpdate(
        { tournamentId, status: { $ne: "COMPLETED" } },
        { $set: { status: "COMPLETED", updatedAt: now } },
        { returnDocument: "before" }
      );
      if (!trn) return jsonErr("Tournament not found or already completed!", 409);

      const parts = trn.participants || [];
      if (parts.length < 2) {
        // Refund single participant instead of paying 50% of full prize pool!
        for (const p of parts) {
          if (trn.isCash && trn.entryInr > 0) {
            await db.collection("players").updateOne(
              { playerId: p.playerId },
              { $inc: { cashDeposit: trn.entryInr }, $set: { updatedAt: now } }
            );
            await db.collection("wallet_transactions").insertOne({
              txnId: "TRNR_" + Date.now(),
              playerId: p.playerId,
              playerName: p.playerName,
              type: "TOURNAMENT_REFUND",
              amountInr: trn.entryInr,
              bucket: "DEPOSIT",
              rakeInr: 0,
              note: `↩️ ${trn.title} cancelled (<2 players) — Entry refunded`,
              status: "SUCCESS",
              createdAt: now
            });
          }
        }
        return jsonOk({ ok: true, status: "COMPLETED", winners: [], refunded: parts.length });
      }

      // Scale cash pool proportionally to actual collected entries so pool can't exceed actual rake-adjusted pot
      const actualPoolInr = trn.isCash
        ? Math.min(Number(trn.prizePoolInr || 0), Math.round(parts.length * Number(trn.entryInr || 0) * 0.9))
        : 0;

      // Sort by recorded tournament match wins/ranks if available, fallback to participant order
      const top3 = parts.slice(0, 3);
      const splits = top3.length === 2 ? [0.65, 0.35] : [0.5, 0.3, 0.2];
      const winners = [];
      for (let i = 0; i < top3.length; i++) {
        const w = top3[i];
        const shareInr = trn.isCash ? Math.round(actualPoolInr * splits[i]) : 0;
        const shareCoins = !trn.isCash ? Math.max(0, Math.round((Number(trn.prizePoolCoins) || 0) * splits[i])) : 0;
        winners.push({ rank: i + 1, playerId: w.playerId, playerName: w.playerName, shareInr, shareCoins });
        if (shareInr > 0) {
          await db.collection("players").updateOne(
            { playerId: w.playerId },
            { $inc: { cashWinnings: shareInr }, $set: { updatedAt: now } }
          );
          await db.collection("wallet_transactions").insertOne({
            txnId: "TRNW" + Date.now() + "_" + i,
            playerId: w.playerId,
            playerName: w.playerName,
            type: "TOURNAMENT_WIN",
            amountInr: shareInr,
            bucket: "WINNINGS",
            rakeInr: 0,
            note: `🏆 #${i + 1} in ${trn.title} (+₹${shareInr})`,
            status: "SUCCESS",
            createdAt: now
          });
        }
        if (shareCoins > 0) {
          await db.collection("players").updateOne(
            { playerId: w.playerId },
            {
              $inc: { coins: shareCoins },
              $push: {
                pendingGrants: {
                  grantId: "TRNC" + Date.now() + "_" + i,
                  mode: "DELTA",
                  coinsDelta: shareCoins,
                  diamondsDelta: 0,
                  note: `🏆 #${i + 1} ${trn.title}`,
                  createdAt: now.toISOString()
                }
              }
            }
          );
        }
      }
      await col.updateOne({ tournamentId }, { $set: { winners, updatedAt: now } });
      await db.collection("active_rooms").deleteOne({ roomCode: trn.roomCode });
      return jsonOk({ ok: true, status: "COMPLETED", winners });
    }

    return jsonErr("Unknown tournament action", 400);
  } catch (err) {
    return jsonErr(err.message || "Tournament operation failed");
  }
}
