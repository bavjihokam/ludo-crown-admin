import { getDb, jsonOk, jsonErr, CORS_HEADERS } from "../../../../lib/mongodb";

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
    const playerId = (p.playerId || p.linkedEmail || p.name || "guest_player").trim();
    const db = await getDb();
    const col = db.collection("players");

    const existing = await col.findOne({ playerId });
    const now = new Date();

    // Durable Admin Coin/Diamond Grant Claiming (NEVER overwritten by stale device coins & NEVER double-credited!)
    const existingPending = Array.isArray(existing?.pendingGrants) ? existing.pendingGrants : [];
    const appliedSet = new Set(Array.isArray(p.alreadyAppliedGrantIds) ? p.alreadyAppliedGrantIds.map(String) : []);
    const claimedGrants = existingPending.filter((g) => g && g.grantId && !appliedSet.has(String(g.grantId)));
    const grantIdsToClear = existingPending.map((g) => g?.grantId).filter(Boolean);

    const claimCoins = claimedGrants.reduce((sum, g) => sum + (Number(g.coinsDelta) || 0), 0);
    const claimDiamonds = claimedGrants.reduce((sum, g) => sum + (Number(g.diamondsDelta) || 0), 0);

    const baseCoins = typeof p.coins === "number" ? p.coins : (existing?.coins ?? 2850);
    const baseDiamonds = typeof p.diamonds === "number" ? p.diamonds : (existing?.diamonds ?? 150);
    const lifetimeWagerInr = Number(existing?.lifetimeWagerInr || 0);
    const vip = getVipTier(lifetimeWagerInr);

    const doc = {
      playerId,
      userCode: existing?.userCode || p.userCode || makeUserCode(playerId),
      deviceId: p.deviceId || existing?.deviceId || "",
      name: p.name || existing?.name || "Player 1",
      linkedEmail: p.linkedEmail || existing?.linkedEmail || "",
      loginProvider: p.loginProvider || existing?.loginProvider || "Guest",
      level: Math.max(Number(p.level) || 1, existing?.level || 1),
      xp: Number(p.xp) || 0,
      coins: Math.max(0, baseCoins + claimCoins),
      diamonds: Math.max(0, baseDiamonds + claimDiamonds),
      gamesPlayed: Math.max(Number(p.gamesPlayed) || 0, existing?.gamesPlayed || 0),
      gamesWon: Math.max(Number(p.gamesWon) || 0, existing?.gamesWon || 0),
      captures: Math.max(Number(p.captures) || 0, existing?.captures || 0),
      country: p.country || existing?.country || "India 🇮🇳",
      equippedAvatarId: p.equippedAvatarId || existing?.equippedAvatarId || "royal_king",
      ownedItems: Array.from(new Set([...(existing?.ownedItems || []), ...(p.ownedItems || [])])),
      noAds: Boolean(p.noAds || existing?.noAds),
      kingPassActive: Boolean(p.kingPassActive || existing?.kingPassActive),
      banned: Boolean(existing?.banned),
      muted: Boolean(existing?.muted),
      // Authoritative Server INR 3-Bucket Wallet (Server is source of truth once created!)
      cashDeposit: existing ? Number(existing.cashDeposit ?? 0) : Number(p.cashDeposit ?? 0),
      cashWinnings: existing ? Number(existing.cashWinnings ?? 0) : Number(p.cashWinnings ?? 0),
      cashBonus: existing ? Number(existing.cashBonus ?? 50) : Number(p.cashBonus ?? 50),
      kycStatus: existing?.kycStatus || p.kycStatus || "UNVERIFIED",
      referralCode: existing?.referralCode || p.referralCode || makeRefCode(playerId),
      referredBy: existing?.referredBy || "",
      referralCount: Number(existing?.referralCount || 0),
      referralEarningsInr: Number(existing?.referralEarningsInr || 0),
      lifetimeWagerInr,
      vipTier: vip.vipTier,
      vipCashbackPct: vip.vipCashbackPct,
      dailyDepositLimitInr: typeof p.dailyDepositLimitInr === "number" ? Math.max(0, p.dailyDepositLimitInr) : Number(existing?.dailyDepositLimitInr || 0),
      lastActiveAt: now,
      updatedAt: now
    };

    const updateOps = {
      $set: doc,
      $setOnInsert: { createdAt: now, weeklyWins: 0 }
    };
    if (grantIdsToClear.length > 0) {
      updateOps.$pull = { pendingGrants: { grantId: { $in: grantIdsToClear } } };
    }

    await col.updateOne({ playerId }, updateOps, { upsert: true });
    const saved = await col.findOne({ playerId });
    if (saved) delete saved.passwordHash;
    return jsonOk({ ok: true, player: saved, claimedGrants });
  } catch (err) {
    return jsonErr(err.message || "Failed to sync player");
  }
}
