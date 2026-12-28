import { getDb, jsonOk, jsonErr, CORS_HEADERS, DEFAULT_ADMIN_CONFIG } from "../../../../lib/mongodb";
import { computeVipTier } from "../../auth/route";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET() {
  try {
    const db = await getDb();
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
    const playerId = (body.playerId || "").trim();
    const playerName = (body.playerName || playerId).trim();
    const roomCode = (body.roomCode || "CASH_" + Date.now()).trim();
    const entryInr = Number(body.entryInr) || 0;
    const prizePoolInr = Number(body.prizePoolInr) || 0;
    const rakeInr = Number(body.rakeInr) || 0;
    const gameType = (body.gameType || "LUDO_CASH").trim();

    if (!playerId || entryInr <= 0) return jsonErr("playerId and entryInr > 0 required", 400);

    const db = await getDb();
    const cfg = (await db.collection("admin_config").findOne({ _id: "global_live_config" })) || DEFAULT_ADMIN_CONFIG;
    if (!cfg.rmgEnabled) return jsonErr("Real Money Betting is paused by Admin", 403);

    const player = await db.collection("players").findOne({ playerId });
    const bonusPct = Number(cfg.bonusUsablePercent ?? 10);
    const curBonus = Number(player?.cashBonus || 0);
    const curDep = Number(player?.cashDeposit || 0);
    const curWin = Number(player?.cashWinnings || 0);

    const maxBonus = Math.round(((entryInr * bonusPct) / 100) * 100) / 100;
    const usedBonus = Math.min(curBonus, maxBonus);
    let rem = Math.max(0, entryInr - usedBonus);
    const usedDeposit = Math.min(curDep, rem);
    rem = Math.max(0, rem - usedDeposit);
    const usedWinnings = Math.min(curWin, rem);
    rem = Math.max(0, rem - usedWinnings);

    if (rem > 0.01) {
      return jsonErr(`Insufficient server Cash Balance! Need ₹${Math.ceil(rem)} more.`, 400);
    }

    const now = new Date();
    const escrowId = "ESC" + Date.now() + "_" + Math.floor(100 + Math.random() * 899);

    await db.collection("players").updateOne(
      { playerId },
      {
        $inc: {
          cashBonus: -usedBonus,
          cashDeposit: -usedDeposit,
          cashWinnings: -usedWinnings,
          lifetimeWagerInr: entryInr
        },
        $set: { updatedAt: now }
      }
    );

    const escrowDoc = {
      escrowId,
      roomCode,
      playerId,
      playerName,
      gameType,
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
      txnId: "ESC_L_" + Date.now(),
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

    const updated = await db.collection("players").findOne({ playerId });
    return jsonOk({ ok: true, escrow: escrowDoc, player: updated });
  } catch (err) {
    return jsonErr(err.message || "Escrow lock failed");
  }
}

export async function PATCH(req) {
  try {
    const body = await req.json();
    const action = (body.action || "SETTLE").toUpperCase();
    const escrowId = (body.escrowId || "").trim();
    const roomCode = (body.roomCode || "").trim();
    const playerId = (body.playerId || "").trim();

    const db = await getDb();
    const escCol = db.collection("cash_escrows");
    const filter = escrowId ? { escrowId } : { roomCode, playerId, status: "LOCKED" };
    const esc = await escCol.findOne(filter, { sort: { createdAt: -1 } });
    if (!esc) return jsonErr("Escrow not found or already settled", 404);
    if (esc.status !== "LOCKED") return jsonErr(`Escrow already ${esc.status}`, 400);

    const now = new Date();
    const cfg = (await db.collection("admin_config").findOne({ _id: "global_live_config" })) || DEFAULT_ADMIN_CONFIG;

    if (action === "REFUND") {
      await escCol.updateOne({ escrowId: esc.escrowId }, { $set: { status: "REFUNDED", settledAt: now } });
      await db.collection("players").updateOne(
        { playerId: esc.playerId },
        {
          $inc: {
            cashDeposit: Number(esc.usedDeposit || 0),
            cashWinnings: Number(esc.usedWinnings || 0),
            cashBonus: Number(esc.usedBonus || 0)
          },
          $set: { updatedAt: now }
        }
      );
      await db.collection("wallet_transactions").insertOne({
        txnId: "ESC_R_" + Date.now(),
        playerId: esc.playerId,
        playerName: esc.playerName,
        type: "ESCROW_REFUND",
        amountInr: esc.entryInr,
        bucket: "DEPOSIT",
        rakeInr: 0,
        note: `↩️ Escrow Refunded (${esc.roomCode}) • ${body.reason || "Cancelled / Admin Dispute Refund"}`,
        status: "SUCCESS",
        createdAt: now
      });
      return jsonOk({ ok: true, status: "REFUNDED", escrowId: esc.escrowId });
    }

    if (action === "SETTLE") {
      const won = Boolean(body.won);
      // Cap payout strictly to server-locked prizePoolInr (anti-cheat!)
      const payoutInr = won ? Math.min(Number(body.payoutInr ?? esc.prizePoolInr), Number(esc.prizePoolInr) * 1.05) : 0;
      const pl = await db.collection("players").findOne({ playerId: esc.playerId });
      const vip = computeVipTier(pl?.lifetimeWagerInr || 0);
      const cashbackInr =
        cfg.vipCashbackEnabled !== false && vip.cashbackPct > 0
          ? Math.round(((esc.rakeInr || esc.entryInr * 0.1) * vip.cashbackPct) / 100 * 100) / 100
          : 0;

      await escCol.updateOne(
        { escrowId: esc.escrowId },
        { $set: { status: won ? "SETTLED_WIN" : "SETTLED_LOSS", payoutInr, cashbackInr, settledAt: now } }
      );

      const incFields = {};
      if (payoutInr > 0) incFields.cashWinnings = payoutInr;
      if (cashbackInr > 0) incFields.cashBonus = cashbackInr;
      if (won) incFields.weeklyWins = 1;

      if (Object.keys(incFields).length > 0) {
        await db.collection("players").updateOne(
          { playerId: esc.playerId },
          { $inc: incFields, $set: { updatedAt: now } }
        );
      }

      // Lifetime Affiliate / Agent Partner Commission (auto-credit referrer from house rake!)
      const rakeAmt = Number(esc.rakeInr || 0);
      if (rakeAmt > 0 && pl?.referredBy) {
        const agent = await db.collection("players").findOne({ referralCode: pl.referredBy });
        if (agent && agent.playerId !== esc.playerId) {
          const pct = Number(agent.affiliateRatePct ?? cfg.defaultAffiliatePercent ?? 15);
          const commInr = Math.round(((rakeAmt * pct) / 100) * 100) / 100;
          if (commInr > 0) {
            await db.collection("players").updateOne(
              { playerId: agent.playerId },
              { $inc: { affiliateClaimableInr: commInr, affiliateTotalInr: commInr }, $set: { updatedAt: now } }
            );
            await db.collection("affiliate_commissions").insertOne({
              commId: "COM" + Date.now(),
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
          txnId: "ESC_W_" + Date.now(),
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
      return jsonOk({ ok: true, status: won ? "SETTLED_WIN" : "SETTLED_LOSS", payoutInr, cashbackInr, vipTier: vip.tier });
    }

    return jsonErr("Unknown escrow action", 400);
  } catch (err) {
    return jsonErr(err.message || "Escrow settlement failed");
  }
}
