import { getDb, jsonOk, jsonErr, CORS_HEADERS } from "../../../../lib/mongodb";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

function makeRefCode(playerId) {
  let h = 0;
  for (let i = 0; i < playerId.length; i++) h = (h * 31 + playerId.charCodeAt(i)) >>> 0;
  return "CROWN" + (h % 9000 + 1000);
}

export async function POST(req) {
  try {
    const p = await req.json();
    const playerId = (p.playerId || p.linkedEmail || p.name || "guest_player").trim();
    const db = await getDb();
    const col = db.collection("players");

    const existing = await col.findOne({ playerId });
    const now = new Date();
    const doc = {
      playerId,
      name: p.name || existing?.name || "Player 1",
      linkedEmail: p.linkedEmail || existing?.linkedEmail || "",
      loginProvider: p.loginProvider || existing?.loginProvider || "Guest",
      level: Math.max(Number(p.level) || 1, existing?.level || 1),
      xp: Number(p.xp) || 0,
      coins: typeof p.coins === "number" ? p.coins : (existing?.coins ?? 2850),
      diamonds: typeof p.diamonds === "number" ? p.diamonds : (existing?.diamonds ?? 150),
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
      updatedAt: now
    };

    await col.updateOne(
      { playerId },
      { $set: doc, $setOnInsert: { createdAt: now } },
      { upsert: true }
    );
    const saved = await col.findOne({ playerId });
    return jsonOk({ ok: true, player: saved });
  } catch (err) {
    return jsonErr(err.message || "Failed to sync player");
  }
}
