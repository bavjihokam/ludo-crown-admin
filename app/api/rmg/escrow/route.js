import {
  getDb,
  jsonOk,
  jsonErr,
  CORS_HEADERS,
  DEFAULT_ADMIN_CONFIG,
  sanitizePlayer,
  asSafeString,
  asFiniteNumber
} from "../../../../lib/mongodb";
import { requireAdmin, verifyPlayerAccess } from "../../../../lib/auth-token";
import { computeVipTier } from "../../auth/route";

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
      const escrows = await db.collection("cash_escrows").find({ playerId }).sort({ createdAt: -1 }).limit(50).toArray();
      return jsonOk({ ok: true, escrows, fraudAlerts: [] });
    }
    const denied = await requireAdmin(req, db);
    if (denied) return denied;

    const [escrows, fraudAlerts] = await Promise.all([
      db.collection("cash_escrows").find({}).sort({ createdAt: -1 }).limit(80).toArray(),
      db.collection("fraud_alerts").find({}).sort({ createdAt: -1 }).limit(60).toArray()
    ]);
    return jsonOk({ ok: true, escrows, fraudAlerts });
  } catch (err) {
    return jsonErr(err.message || "Failed to fetch escrows & fraud alerts");
  }
}

export async function POST(req) {
  try {
    const body = await req.json();
    const playerId = asSafeString(body.playerId, 128);
    const playerName = asSafeString(body.playerName || playerId, 64);
    const roomCode = asSafeString(body.roomCode || "CASH_" + Date.now(), 64);
    const entryInr = Math.round(asFiniteNumber(body.entryInr, 0) * 100) / 100;
    const maxPlayers = Math.min(6, Math.max(2, Math.floor(asFiniteNumber(body.maxPlayers, 2))));
    const gameType = asSafeString(body.gameType || "LUDO_CASH", 32);

    if (!playerId || entryInr < 1 || entryInr > 100000) {
      return jsonErr("playerId and valid entryInr (>= ₹1) required", 400);
    }

    const db = await getDb();
    const access = await verifyPlayerAccess(req, playerId, db);
    if (!access.ok) return access.response;

    const rawCfg = await db.collection("admin_config").findOne({ _id: "global_live_config" });
    const cfg = { ...DEFAULT_ADMIN_CONFIG, ...(rawCfg || {}) };
    if (cfg.rmgEnabled === false) return jsonErr("Real Money Betting is paused by Admin", 403);

    const player = await db.collection("players").findOne({ playerId });
    if (!player) return jsonErr("Player account not found", 404);
    if (player.banned) return jsonErr("Account suspended by Super Admin", 403);

    // Derive authoritative prizePoolInr & rakeInr STRICTLY ON SERVER (ignore untrusted client values!)
    const rakePct = Math.min(40, Math.max(0, asFiniteNumber(cfg.platformRakePercent, 10)));
    const grossPool = Math.round(entryInr * maxPlayers * 100) / 100;
    const rakeInr = Math.round(((grossPool * rakePct) / 100) * 100) / 100;
    const prizePoolInr = Math.max(0, Math.round((grossPool - rakeInr) * 100) / 100);

    const bonusPct = Math.min(100, Math.max(0, asFiniteNumber(cfg.bonusUsablePercent, 10)));
    const curBonus = Math.max(0, asFiniteNumber(player.cashBonus, 0));
    const curDep = Math.max(0, asFiniteNumber(player.cashDeposit, 0));
    const curWin = Math.max(0, asFiniteNumber(player.cashWinnings, 0));

    const maxBonus = Math.round(((entryInr * bonusPct) / 100) * 100) / 100;
    const usedBonus = Math.round(Math.min(curBonus, maxBonus) * 100) / 100;
    let rem = Math.round(Math.max(0, entryInr - usedBonus) * 100) / 100;
    const usedDeposit = Math.round(Math.min(curDep, rem) * 100) / 100;
    rem = Math.round(Math.max(0, rem - usedDeposit) * 100) / 100;
    const usedWinnings = Math.round(Math.min(curWin, rem) * 100) / 100;
    rem = Math.round(Math.max(0, rem - usedWinnings) * 100) / 100;

    if (rem > 0) {
      return jsonErr(`Insufficient server Cash Balance! Need ₹${Math.ceil(rem)} more.`, 400);
    }

    const now = new Date();
    const escrowId = "ESC" + Date.now() + "_" + Math.floor(100 + Math.random() * 899);

    // ATOMIC conditional balance deduction (prevents concurrent double-spend & negative drift!)
    const updated = await db.collection("players").findOneAndUpdate(
      {
        playerId,
        banned: { $ne: true },
        ...(usedBonus > 0 ? { cashBonus: { $gte: usedBonus } } : {}),
        ...(usedDeposit > 0 ? { cashDeposit: { $gte: usedDeposit } } : {}),
        ...(usedWinnings > 0 ? { cashWinnings: { $gte: usedWinnings } } : {})
      },
      {
        $inc: {
          cashBonus: -usedBonus,
          cashDeposit: -usedDeposit,
          cashWinnings: -usedWinnings,
          lifetimeWagerInr: entryInr
        },
        $set: { updatedAt: now }
      },
      { returnDocument: "after" }
    );
    if (!updated) {
      return jsonErr("Insufficient Cash Balance (concurrent transaction detected)", 409);
    }

    const escrowDoc = {
      escrowId,
      roomCode,
      playerId,
      playerName,
      gameType,
      maxPlayers,
      entryInr,
      usedBonus,
      usedDeposit,
      usedWinnings,
      prizePoolInr,
      rakeInr,
      status: "LOCKED",
      payoutInr: 0,
      cashbackInr: 0,
      createdAt: now,
      settledAt: null
    };
    await db.collection("cash_escrows").insertOne(escrowDoc);
    await db.collection("wallet_transactions").insertOne({
      txnId: "ESC_L_" + Date.now() + "_" + Math.floor(10 + Math.random() * 89),
      playerId,
      playerName,
      type: "ESCROW_LOCK",
      amountInr: -entryInr,
      bucket: "MIXED",
      rakeInr: 0,
      note: `🔒 Server Escrow Locked (${gameType} • ${roomCode})`,
      status: "SUCCESS",
      createdAt: now
    });

    return jsonOk({ ok: true, escrow: escrowDoc, player: sanitizePlayer(updated) });
  } catch (err) {
    return jsonErr(err.message || "Escrow lock failed");
  }
}

export async function PATCH(req) {
  try {
    const body = await req.json();
    const action = asSafeString(body.action || "SETTLE", 24).toUpperCase();
    const escrowId = asSafeString(body.escrowId, 64);
    const roomCode = asSafeString(body.roomCode, 64);
    const playerId = asSafeString(body.playerId, 128);

    const db = await getDb();
    const escCol = db.collection("cash_escrows");
    const now = new Date();
    const rawCfg2 = await db.collection("admin_config").findOne({ _id: "global_live_config" });
    const cfg = { ...DEFAULT_ADMIN_CONFIG, ...(rawCfg2 || {}) };

    if (action === "REFUND") {
      // STRICTLY Super Admin only + ATOMIC LOCKED -> REFUNDED transition (zero double-refund!)
      const denied = await requireAdmin(req, db);
      if (denied) return denied;
      const filter = escrowId ? { escrowId, status: "LOCKED" } : { roomCode, playerId, status: "LOCKED" };
      const esc = await escCol.findOneAndUpdate(
        filter,
        { $set: { status: "REFUNDED", settledAt: now } },
        { sort: { createdAt: -1 }, returnDocument: "before" }
      );
      if (!esc) return jsonErr("Escrow not found or already settled/refunded", 409);

      await db.collection("players").updateOne(
        { playerId: esc.playerId },
        {
          $inc: {
            cashDeposit: Number(esc.usedDeposit || 0),
            cashWinnings: Number(esc.usedWinnings || 0),
            cashBonus: Number(esc.usedBonus || 0),
            lifetimeWagerInr: -Math.min(Number(esc.entryInr || 0), Number(esc.entryInr || 0))
          },
          $set: { updatedAt: now }
        }
      );
      await db.collection("players").updateOne(
        { playerId: esc.playerId, lifetimeWagerInr: { $lt: 0 } },
        { $set: { lifetimeWagerInr: 0 } }
      );
      await db.collection("wallet_transactions").insertOne({
        txnId: "ESC_R_" + Date.now() + "_" + Math.floor(10 + Math.random() * 89),
        playerId: esc.playerId,
        playerName: esc.playerName,
        type: "ESCROW_REFUND",
        amountInr: esc.entryInr,
        bucket: "DEPOSIT",
        rakeInr: 0,
        note: `↩️ Escrow Refunded (${esc.roomCode}) • ${asSafeString(body.reason, 120) || "Cancelled / Admin Dispute Refund"}`,
        status: "SUCCESS",
        createdAt: now
      });
      return jsonOk({ ok: true, status: "REFUNDED", escrowId: esc.escrowId });
    }

    if (action === "SETTLE") {
      const lookupFilter = escrowId ? { escrowId } : { roomCode, playerId, status: "LOCKED" };
      const peek = await escCol.findOne(lookupFilter, { sort: { createdAt: -1 } });
      if (!peek) return jsonErr("Escrow not found or already settled", 404);

      const access = await verifyPlayerAccess(req, peek.playerId, db);
      if (!access.ok) return access.response;

      const won = Boolean(body.won);
      const reqPayout = asFiniteNumber(body.payoutInr, Number(peek.prizePoolInr || 0));
      // Strict server cap: NEVER exceed server-derived prizePoolInr, and NEVER negative/NaN!
      const payoutInr = won
        ? Math.max(0, Math.min(Math.round(reqPayout * 100) / 100, Number(peek.prizePoolInr || 0)))
        : 0;

      const pl = await db.collection("players").findOne({ playerId: peek.playerId });
      const vip = computeVipTier(pl?.lifetimeWagerInr || 0);
      const cashbackInr =
        cfg.vipCashbackEnabled !== false && vip.cashbackPct > 0
          ? Math.round(((Number(peek.rakeInr || 0) * vip.cashbackPct) / 100) * 100) / 100
          : 0;

      // ATOMIC LOCKED -> SETTLED transition (eliminates concurrent double-payout!)
      const esc = await escCol.findOneAndUpdate(
        { escrowId: peek.escrowId, status: "LOCKED" },
        { $set: { status: won ? "SETTLED_WIN" : "SETTLED_LOSS", payoutInr, cashbackInr, settledAt: now } },
        { returnDocument: "before" }
      );
      if (!esc) return jsonErr("Escrow already settled", 409);

      const incFields = {};
      if (payoutInr > 0) incFields.cashWinnings = payoutInr;
      if (cashbackInr > 0) incFields.cashBonus = cashbackInr;
      if (won) incFields.weeklyWins = 1;

      let updatedPlayer = pl;
      if (Object.keys(incFields).length > 0) {
        updatedPlayer = await db.collection("players").findOneAndUpdate(
          { playerId: esc.playerId },
          { $inc: incFields, $set: { updatedAt: now } },
          { returnDocument: "after" }
        );
      }

      // Lifetime Affiliate / Agent Partner Commission from server-derived rake!
      const rakeAmt = Number(esc.rakeInr || 0);
      if (rakeAmt > 0 && pl?.referredBy) {
        const agent = await db.collection("players").findOne({ referralCode: pl.referredBy });
        if (agent && agent.playerId !== esc.playerId) {
          const pct = agent.affiliateRatePct !== undefined && agent.affiliateRatePct !== null
            ? Number(agent.affiliateRatePct)
            : Number(cfg.defaultAffiliatePercent ?? 15);
          const commInr = Math.round(((rakeAmt * Math.max(0, pct)) / 100) * 100) / 100;
          if (commInr > 0) {
            await db.collection("players").updateOne(
              { playerId: agent.playerId },
              { $inc: { affiliateClaimableInr: commInr, affiliateTotalInr: commInr }, $set: { updatedAt: now } }
            );
            await db.collection("affiliate_commissions").insertOne({
              commId: "COM" + Date.now() + "_" + Math.floor(10 + Math.random() * 89),
              agentId: agent.playerId,
              agentName: agent.name || agent.playerId,
              fromPlayerId: esc.playerId,
              fromPlayerName: esc.playerName,
              roomCode: esc.roomCode,
              rakeInr: rakeAmt,
              ratePct: pct,
              commissionInr: commInr,
              createdAt: now
            });
          }
        }
      }

      if (payoutInr > 0) {
        await db.collection("wallet_transactions").insertOne({
          txnId: "ESC_W_" + Date.now() + "_" + Math.floor(10 + Math.random() * 89),
          playerId: esc.playerId,
          playerName: esc.playerName,
          type: "MATCH_WIN",
          amountInr: payoutInr,
          bucket: "WINNINGS",
          rakeInr: esc.rakeInr || 0,
          note: `🏆 Verified Escrow Win (${esc.roomCode})${cashbackInr > 0 ? ` + ₹${cashbackInr} ${vip.tier} Cashback` : ""}`,
          status: "SUCCESS",
          createdAt: now
        });
      }
      await db.collection("cash_bets").insertOne({
        betId: "BET" + Date.now() + "_" + Math.floor(10 + Math.random() * 89),
        playerId: esc.playerId,
        playerName: esc.playerName,
        gameType: esc.gameType || "LUDO_CASH",
        stakeInr: esc.entryInr,
        pickLabel: `${esc.maxPlayers || 2}P Escrow (${esc.roomCode})`,
        odds: esc.entryInr > 0 ? Math.round((payoutInr / esc.entryInr) * 100) / 100 : 0,
        payoutInr,
        rakeInr: won ? esc.rakeInr || 0 : 0,
        won,
        createdAt: now
      });

      return jsonOk({
        ok: true,
        status: won ? "SETTLED_WIN" : "SETTLED_LOSS",
        payoutInr,
        cashbackInr,
        vipTier: vip.tier,
        player: sanitizePlayer(updatedPlayer)
      });
    }

    return jsonErr("Unknown escrow action", 400);
  } catch (err) {
    return jsonErr(err.message || "Escrow settlement failed");
  }
}
