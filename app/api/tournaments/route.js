import { getDb, jsonOk, jsonErr, CORS_HEADERS, DEFAULT_ADMIN_CONFIG } from "../../../lib/mongodb";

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
      maxPlayers: 8,
      prizePoolInr: 360,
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
      maxPlayers: 8,
      prizePoolInr: 720,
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
      maxPlayers: 8,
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
  await db.collection("scheduled_tournaments").insertMany(defaults);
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
    const action = (body.action || "JOIN").toUpperCase();
    const db = await getDb();
    const col = db.collection("scheduled_tournaments");
    const now = new Date();

    if (action === "CREATE") {
      const cfg = (await db.collection("admin_config").findOne({ _id: "global_live_config" })) || DEFAULT_ADMIN_CONFIG;
      const entryInr = Number(body.entryInr) || 0;
      const maxPlayers = Math.max(2, Math.min(16, Number(body.maxPlayers) || 8));
      const isCash = Boolean(body.isCash && entryInr > 0);
      const rakePct = Number(cfg.platformRakePercent ?? 10);
      const gross = entryInr * maxPlayers;
      const prizePoolInr = isCash ? Math.round(gross * (1 - rakePct / 100)) : 0;

      const doc = {
        tournamentId: "TRN_" + Date.now(),
        title: (body.title || "🏆 Special Royal Cup").trim(),
        variant: (body.variant || "SUPREME").toUpperCase(),
        isCash,
        entryInr,
        entryCoins: Number(body.entryCoins) || 0,
        maxPlayers,
        prizePoolInr,
        prizePoolCoins: Number(body.prizePoolCoins) || 10000,
        prizeSplit: [50, 30, 20],
        startsAt: new Date(Date.now() + (Number(body.startsInMinutes) || 15) * 60 * 1000),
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
      const tournamentId = (body.tournamentId || "").trim();
      const playerId = (body.playerId || "").trim();
      const playerName = (body.playerName || playerId).trim();
      if (!tournamentId || !playerId) return jsonErr("tournamentId and playerId required", 400);

      const trn = await col.findOne({ tournamentId });
      if (!trn) return jsonErr("Tournament not found", 404);
      if (trn.status === "COMPLETED") return jsonErr("Tournament already completed", 400);

      const already = (trn.participants || []).find((p) => p.playerId === playerId);
      if (already) return jsonOk({ ok: true, tournament: trn, message: "Already registered!" });
      if ((trn.participants || []).length >= trn.maxPlayers) return jsonErr("Tournament is FULL!", 400);

      if (trn.isCash && trn.entryInr > 0) {
        const pl = await db.collection("players").findOne({ playerId });
        const total = Number(pl?.cashDeposit || 0) + Number(pl?.cashWinnings || 0) + Number(pl?.cashBonus || 0);
        if (total < trn.entryInr) return jsonErr(`Need ₹${trn.entryInr} Cash Balance to register!`, 400);
        const usedDep = Math.min(Number(pl?.cashDeposit || 0), trn.entryInr);
        let rem = trn.entryInr - usedDep;
        const usedWin = Math.min(Number(pl?.cashWinnings || 0), rem);
        rem -= usedWin;
        const usedBon = Math.min(Number(pl?.cashBonus || 0), rem);
        await db.collection("players").updateOne(
          { playerId },
          {
            $inc: {
              cashDeposit: -usedDep,
              cashWinnings: -usedWin,
              cashBonus: -usedBon,
              lifetimeWagerInr: trn.entryInr
            },
            $set: { updatedAt: now }
          }
        );
        await db.collection("wallet_transactions").insertOne({
          txnId: "TRNJ" + Date.now(),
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
      }

      const seatIdx = (trn.participants || []).length;
      const participant = { playerId, playerName, seatIndex: seatIdx, joinedAt: now.toISOString() };
      const newCount = seatIdx + 1;
      const nextStatus = newCount >= 2 && newCount >= trn.maxPlayers ? "LIVE" : trn.status;

      await col.updateOne(
        { tournamentId },
        {
          $push: { participants: participant },
          $set: { status: nextStatus, updatedAt: now }
        }
      );

      // Sync tournament's active room so human participants can enter the live table!
      const fresh = await col.findOne({ tournamentId });
      const colors = ["BLUE", "GREEN", "RED", "YELLOW"];
      const tablePlayers = (fresh.participants || []).slice(0, 4).map((p, idx) => ({
        seatIndex: idx,
        playerId: p.playerId,
        name: p.playerName,
        color: colors[idx % 4],
        isBot: false,
        teamId: -1
      }));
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
            status: tablePlayers.length >= 2 ? "PLAYING" : "WAITING",
            players: tablePlayers,
            updatedAt: now
          },
          $setOnInsert: { createdAt: now }
        },
        { upsert: true }
      );

      return jsonOk({ ok: true, tournament: fresh, message: `Registered for ${fresh.title}!` });
    }

    if (action === "START" || action === "COMPLETE") {
      const tournamentId = (body.tournamentId || "").trim();
      const trn = await col.findOne({ tournamentId });
      if (!trn) return jsonErr("Tournament not found", 404);
      if (action === "START") {
        await col.updateOne({ tournamentId }, { $set: { status: "LIVE", updatedAt: now } });
        return jsonOk({ ok: true, status: "LIVE" });
      }
      // COMPLETE & Distribute Top-3 Split (50% / 30% / 20%)
      const parts = trn.participants || [];
      const top3 = parts.slice(0, 3);
      const splits = [0.5, 0.3, 0.2];
      const winners = [];
      for (let i = 0; i < top3.length; i++) {
        const w = top3[i];
        const shareInr = trn.isCash ? Math.round(trn.prizePoolInr * splits[i]) : 0;
        const shareCoins = !trn.isCash ? Math.round((trn.prizePoolCoins || 10000) * splits[i]) : 0;
        winners.push({ rank: i + 1, playerId: w.playerId, playerName: w.playerName, shareInr, shareCoins });
        if (shareInr > 0) {
          await db.collection("players").updateOne({ playerId: w.playerId }, { $inc: { cashWinnings: shareInr }, $set: { updatedAt: now } });
          await db.collection("wallet_transactions").insertOne({
            txnId: "TRNW" + Date.now() + i,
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
      await col.updateOne({ tournamentId }, { $set: { status: "COMPLETED", winners, updatedAt: now } });
      return jsonOk({ ok: true, status: "COMPLETED", winners });
    }

    return jsonErr("Unknown tournament action", 400);
  } catch (err) {
    return jsonErr(err.message || "Tournament operation failed");
  }
}
