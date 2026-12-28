import {
  getDb,
  jsonOk,
  jsonErr,
  CORS_HEADERS,
  sanitizePlayer,
  asSafeString,
  asFiniteNumber
} from "../../../../lib/mongodb";
import { verifyPlayerAccess } from "../../../../lib/auth-token";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

function makeRefCode(playerId) {
  let h = 0;
  for (let i = 0; i < playerId.length; i++) h = (h * 31 + playerId.charCodeAt(i)) >>> 0;
  return "CROWN" + (h % 9000 + 1000);
}

function makeUserCode(playerId) {
  let h = 0;
  for (let i = 0; i < playerId.length; i++) h = (h * 33 + playerId.charCodeAt(i)) >>> 0;
  return "LC-" + (10000 + (h % 90000));
}

function getVipTier(wager = 0) {
  const w = Number(wager) || 0;
  if (w >= 25000) return { vipTier: "DIAMOND", vipCashbackPct: 10 };
  if (w >= 5000) return { vipTier: "GOLD", vipCashbackPct: 5 };
  if (w >= 1000) return { vipTier: "SILVER", vipCashbackPct: 2 };
  return { vipTier: "BRONZE", vipCashbackPct: 0 };
}

export async function POST(req) {
  try {
    const p = await req.json();
    const playerId = asSafeString(p.playerId || p.linkedEmail || p.name || "guest_player", 128);
    if (!playerId) return jsonErr("playerId required", 400);

    const db = await getDb();
    const access = await verifyPlayerAccess(req, playerId, db);
    if (!access.ok) return access.response;

    const col = db.collection("players");
    const existing = await col.findOne({ playerId });
    const now = new Date();

    // Durable ACK-Based Admin Wallet Edit / Grant Claiming
    const existingPending = Array.isArray(existing?.pendingGrants) ? existing.pendingGrants : [];
    const appliedSet = new Set(Array.isArray(p.alreadyAppliedGrantIds) ? p.alreadyAppliedGrantIds.map(String) : []);
    const claimedGrants = existingPending.filter((g) => g && g.grantId && !appliedSet.has(String(g.grantId)));
    const expireCutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const ackedIdsToClear = existingPending
      .filter((g) => {
        if (!g?.grantId) return false;
        if (appliedSet.has(String(g.grantId))) return true;
        const ts = g.createdAt ? new Date(g.createdAt).getTime() : 0;
        return ts > 0 && ts < expireCutoff;
      })
      .map((g) => g.grantId);

    // Fix: If client omitted coins/diamonds, use existing DB value WITHOUT re-adding grants already reflected in DB!
    const clientSentCoins = typeof p.coins === "number" && Number.isFinite(p.coins);
    const clientSentDiamonds = typeof p.diamonds === "number" && Number.isFinite(p.diamonds);

    let finalCoins = clientSentCoins ? Math.max(0, Math.round(p.coins)) : Math.max(0, Math.round(existing?.coins ?? 2850));
    let finalDiamonds = clientSentDiamonds ? Math.max(0, Math.round(p.diamonds)) : Math.max(0, Math.round(existing?.diamonds ?? 150));

    if (clientSentCoins || clientSentDiamonds) {
      for (const g of claimedGrants) {
        if (String(g.mode || "").toUpperCase() === "SET") {
          if (clientSentCoins && typeof g.setCoins === "number") finalCoins = Math.max(0, Math.round(g.setCoins));
          if (clientSentDiamonds && typeof g.setDiamonds === "number") finalDiamonds = Math.max(0, Math.round(g.setDiamonds));
        } else {
          if (clientSentCoins) finalCoins = Math.max(0, Math.round(finalCoins + (Number(g.coinsDelta) || 0)));
          if (clientSentDiamonds) finalDiamonds = Math.max(0, Math.round(finalDiamonds + (Number(g.diamondsDelta) || 0)));
        }
      }
    }

    const lifetimeWagerInr = Number(existing?.lifetimeWagerInr || 0);
    const vip = getVipTier(lifetimeWagerInr);
    const safeOwned = Array.isArray(p.ownedItems) ? p.ownedItems.filter((x) => typeof x === "string").slice(0, 200) : [];

    // CRITICAL FIX: NEVER $set cashDeposit / cashWinnings / cashBonus / kycStatus / noAds / kingPassActive on existing players!
    // Doing so caused TOCTOU lost-update overwrites of concurrent deposits, withdrawals, escrows & admin edits.
    // On first insert, ALWAYS use strict server defaults (₹0 Deposit, ₹0 Winnings, ₹50 Bonus, UNVERIFIED KYC).
    const setDoc = {
      playerId,
      userCode: existing?.userCode || makeUserCode(playerId),
      deviceId: asSafeString(p.deviceId, 64) || existing?.deviceId || "",
      name: asSafeString(p.name, 32) || existing?.name || "Player 1",
      linkedEmail: existing?.linkedEmail || asSafeString(p.linkedEmail, 128) || "",
      loginProvider: existing?.loginProvider || asSafeString(p.loginProvider, 32) || "Guest",
      level: Math.max(Math.min(999, Math.floor(asFiniteNumber(p.level, 1))), existing?.level || 1),
      xp: typeof p.xp === "number" && Number.isFinite(p.xp) ? Math.max(0, Math.round(p.xp)) : Number(existing?.xp || 0),
      coins: finalCoins,
      diamonds: finalDiamonds,
      gamesPlayed: Math.max(Math.floor(asFiniteNumber(p.gamesPlayed, 0)), existing?.gamesPlayed || 0),
      gamesWon: Math.max(Math.floor(asFiniteNumber(p.gamesWon, 0)), existing?.gamesWon || 0),
      captures: Math.max(Math.floor(asFiniteNumber(p.captures, 0)), existing?.captures || 0),
      country: asSafeString(p.country, 48) || existing?.country || "India 🇮🇳",
      equippedAvatarId: asSafeString(p.equippedAvatarId, 48) || existing?.equippedAvatarId || "royal_king",
      ownedItems: Array.from(new Set([...(Array.isArray(existing?.ownedItems) ? existing.ownedItems : []), ...safeOwned])),
      vipTier: vip.vipTier,
      vipCashbackPct: vip.vipCashbackPct,
      lastActiveAt: now,
      updatedAt: now
    };

    // Responsible Gaming cap: only update when explicitly requested via flag (prevents logout/relogin resetting cap to 0!)
    if (p.explicitDepositLimit === true && typeof p.dailyDepositLimitInr === "number" && Number.isFinite(p.dailyDepositLimitInr)) {
      setDoc.dailyDepositLimitInr = Math.max(0, Math.round(p.dailyDepositLimitInr));
    }

    const updateOps = {
      $set: setDoc,
      $setOnInsert: {
        createdAt: now,
        weeklyWins: 0,
        cashDeposit: 0,
        cashWinnings: 0,
        cashBonus: 50,
        kycStatus: "UNVERIFIED",
        noAds: false,
        kingPassActive: false,
        banned: false,
        muted: false,
        referralCode: makeRefCode(playerId + Math.floor(Math.random() * 999)),
        referredBy: "",
        referralCount: 0,
        referralEarningsInr: 0,
        lifetimeWagerInr: 0,
        dailyDepositLimitInr: 0
      }
    };
    if (ackedIdsToClear.length > 0) {
      updateOps.$pull = { pendingGrants: { grantId: { $in: ackedIdsToClear } } };
    }

    await col.updateOne({ playerId }, updateOps, { upsert: true });
    const saved = await col.findOne({ playerId });
    return jsonOk({ ok: true, player: sanitizePlayer(saved), claimedGrants });
  } catch (err) {
    return jsonErr(err.message || "Failed to sync player");
  }
}
