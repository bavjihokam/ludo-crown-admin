import { getDb, jsonOk, jsonErr, CORS_HEADERS, DEFAULT_ADMIN_CONFIG } from "../../../lib/mongodb";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(req) {
  try {
    const { searchParams } = new URL(req.url);
    const playerId = (searchParams.get("playerId") || "").trim();
    const db = await getDb();
    const cfg = (await db.collection("admin_config").findOne({ _id: "global_live_config" })) || DEFAULT_ADMIN_CONFIG;
    const defaultPct = Number(cfg.defaultAffiliatePercent ?? 15);

    if (playerId) {
      const me = await db.collection("players").findOne({ playerId });
      const refCode = me?.referralCode || "";
      const referredPlayers = refCode
        ? await db
            .collection("players")
            .find({ referredBy: refCode })
            .project({ playerId: 1, name: 1, level: 1, lifetimeWagerInr: 1, gamesPlayed: 1 })
            .limit(50)
            .toArray()
        : [];
      const commissions = await db
        .collection("affiliate_commissions")
        .find({ agentId: playerId })
        .sort({ createdAt: -1 })
        .limit(40)
        .toArray();
      return jsonOk({
        ok: true,
        agent: {
          playerId,
          referralCode: refCode,
          commissionRatePct: Number(me?.affiliateRatePct ?? defaultPct),
          totalEarnedInr: Number(me?.affiliateTotalInr || 0),
          claimableInr: Number(me?.affiliateClaimableInr || 0),
          referredCount: referredPlayers.length,
          referredPlayers,
          commissions
        }
      });
    }

    // Admin view: top affiliate partners
    const agents = await db
      .collection("players")
      .find({})
      .sort({ affiliateTotalInr: -1, referralCount: -1 })
      .limit(50)
      .toArray();
    return jsonOk({
      ok: true,
      defaultAffiliatePercent: defaultPct,
      agents: agents.map((a) => ({
        playerId: a.playerId,
        name: a.name || a.playerId,
        referralCode: a.referralCode || "",
        referralCount: Number(a.referralCount || 0),
        commissionRatePct: Number(a.affiliateRatePct ?? defaultPct),
        totalEarnedInr: Number(a.affiliateTotalInr || 0),
        claimableInr: Number(a.affiliateClaimableInr || 0)
      }))
    });
  } catch (err) {
    return jsonErr(err.message || "Failed to load affiliate stats");
  }
}

export async function POST(req) {
  try {
    const body = await req.json();
    const action = (body.action || "").toUpperCase();
    const db = await getDb();
    const now = new Date();

    if (action === "CLAIM_TO_WINNINGS") {
      const playerId = (body.playerId || "").trim();
      if (!playerId) return jsonErr("playerId required", 400);
      const pl = await db.collection("players").findOne({ playerId });
      const claimable = Math.round(Number(pl?.affiliateClaimableInr || 0) * 100) / 100;
      if (claimable < 10) return jsonErr("Minimum ₹10 Affiliate Commission required to claim!", 400);

      await db.collection("players").updateOne(
        { playerId },
        {
          $inc: { cashWinnings: claimable, affiliateClaimableInr: -claimable },
          $set: { updatedAt: now }
        }
      );
      await db.collection("wallet_transactions").insertOne({
        txnId: "AFFC" + Date.now(),
        playerId,
        playerName: pl?.name || playerId,
        type: "AFFILIATE_CLAIM",
        amountInr: claimable,
        bucket: "WINNINGS",
        rakeInr: 0,
        note: `🤝 Claimed Lifetime Affiliate Commission (+₹${claimable} to Withdrawable Winnings)`,
        status: "SUCCESS",
        createdAt: now
      });
      return jsonOk({ ok: true, claimedInr: claimable, message: `💸 ₹${claimable} moved to Withdrawable Winnings!` });
    }

    if (action === "ADMIN_SET_RATE") {
      const playerId = (body.playerId || "").trim();
      const rate = Math.max(0, Math.min(35, Number(body.commissionRatePct) || 15));
      if (!playerId) return jsonErr("playerId required", 400);
      await db.collection("players").updateOne(
        { playerId },
        { $set: { affiliateRatePct: rate, updatedAt: now } }
      );
      await db.collection("audit_logs").insertOne({
        source: "WEB_ADMIN",
        action: "AFFILIATE_RATE_UPDATE",
        details: `${playerId} commission set to ${rate}%`,
        createdAt: now
      });
      return jsonOk({ ok: true, playerId, commissionRatePct: rate });
    }

    return jsonErr("Unknown affiliate action", 400);
  } catch (err) {
    return jsonErr(err.message || "Affiliate operation failed");
  }
}
