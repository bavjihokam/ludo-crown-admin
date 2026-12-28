import {
  getDb,
  jsonOk,
  jsonErr,
  CORS_HEADERS,
  DEFAULT_ADMIN_CONFIG,
  asSafeString,
  asFiniteNumber
} from "../../../lib/mongodb";
import { requireAdmin, verifyPlayerAccess } from "../../../lib/auth-token";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(req) {
  try {
    const db = await getDb();
    const { searchParams } = new URL(req.url);
    const playerId = asSafeString(searchParams.get("playerId"), 128);
    const cfg = (await db.collection("admin_config").findOne({ _id: "global_live_config" })) || DEFAULT_ADMIN_CONFIG;
    const defaultPct = Number(cfg.defaultAffiliatePercent ?? 15);

    if (playerId) {
      const access = await verifyPlayerAccess(req, playerId, db);
      if (!access.ok) return access.response;

      const me = await db.collection("players").findOne({ playerId });
      const refCode = me?.referralCode || "";
      const referredPlayers = refCode
        ? await db
            .collection("players")
            .find({ referredBy: refCode })
            .project({ userCode: 1, name: 1, level: 1, lifetimeWagerInr: 1, gamesPlayed: 1 })
            .limit(50)
            .toArray()
        : [];
      const commissions = await db
        .collection("affiliate_commissions")
        .find({ agentId: playerId })
        .sort({ createdAt: -1 })
        .limit(40)
        .toArray();
      const myRate =
        me?.affiliateRatePct !== undefined && me?.affiliateRatePct !== null
          ? Number(me.affiliateRatePct)
          : defaultPct;
      return jsonOk({
        ok: true,
        agent: {
          playerId,
          referralCode: refCode,
          commissionRatePct: myRate,
          totalEarnedInr: Number(me?.affiliateTotalInr || 0),
          claimableInr: Number(me?.affiliateClaimableInr || 0),
          referredCount: referredPlayers.length,
          referredPlayers,
          commissions
        }
      });
    }

    const denied = await requireAdmin(req, db);
    if (denied) return denied;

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
        commissionRatePct:
          a.affiliateRatePct !== undefined && a.affiliateRatePct !== null
            ? Number(a.affiliateRatePct)
            : defaultPct,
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
    const action = asSafeString(body.action, 32).toUpperCase();
    const db = await getDb();
    const now = new Date();

    if (action === "CLAIM_TO_WINNINGS") {
      const playerId = asSafeString(body.playerId, 128);
      if (!playerId) return jsonErr("playerId required", 400);

      const access = await verifyPlayerAccess(req, playerId, db);
      if (!access.ok) return access.response;

      const pl = await db.collection("players").findOne({ playerId });
      if (!pl) return jsonErr("Account not found", 404);
      if (pl.banned) return jsonErr("Account suspended by Super Admin", 403);

      const claimable = Math.round(Number(pl.affiliateClaimableInr || 0) * 100) / 100;
      if (claimable < 10) return jsonErr("Minimum ₹10 Affiliate Commission required to claim!", 400);

      // ATOMIC conditional claim guard (ZERO concurrent double-claim minting!)
      const claimed = await db.collection("players").findOneAndUpdate(
        { playerId, affiliateClaimableInr: { $gte: claimable } },
        {
          $inc: { cashWinnings: claimable, affiliateClaimableInr: -claimable },
          $set: { updatedAt: now }
        },
        { returnDocument: "after" }
      );
      if (!claimed) return jsonErr("Commission already claimed (concurrent request blocked)", 409);

      await db.collection("wallet_transactions").insertOne({
        txnId: "AFFC" + Date.now() + "_" + Math.floor(10 + Math.random() * 89),
        playerId,
        playerName: pl.name || playerId,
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
      const denied = await requireAdmin(req, db);
      if (denied) return denied;

      const playerId = asSafeString(body.playerId, 128);
      if (!playerId) return jsonErr("playerId required", 400);
      // Fix: allow setting 0% rate cleanly (no `|| 15` falsy coercion!)
      const rawRate = asFiniteNumber(body.commissionRatePct, 15);
      const rate = Math.max(0, Math.min(35, Math.round(rawRate)));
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
