import crypto from "crypto";
import { getDb, jsonOk, jsonErr, CORS_HEADERS } from "../../../lib/mongodb";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

function hashPassword(password) {
  const salt = crypto.randomBytes(12).toString("hex");
  const hash = crypto.scryptSync(String(password), salt, 32).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  if (!stored || !stored.includes(":")) return false;
  const [salt, expected] = stored.split(":");
  const actual = crypto.scryptSync(String(password), salt, 32).toString("hex");
  try {
    return crypto.timingSafeEqual(Buffer.from(actual, "hex"), Buffer.from(expected, "hex"));
  } catch {
    return false;
  }
}

function makeUserCode(seed) {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 33 + seed.charCodeAt(i)) >>> 0;
  return "LC-" + String(10000 + (h % 90000));
}

function makeRefCode(seed) {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return "CROWN" + (1000 + (h % 9000));
}

export function computeVipTier(lifetimeWagerInr = 0) {
  const w = Number(lifetimeWagerInr) || 0;
  if (w >= 25000) return { tier: "DIAMOND", cashbackPct: 10, nextTargetInr: 25000 };
  if (w >= 5000) return { tier: "GOLD", cashbackPct: 5, nextTargetInr: 25000 };
  if (w >= 1000) return { tier: "SILVER", cashbackPct: 2, nextTargetInr: 5000 };
  return { tier: "BRONZE", cashbackPct: 0, nextTargetInr: 1000 };
}

function sanitizePlayer(doc) {
  if (!doc) return null;
  const { passwordHash, ...safe } = doc;
  const vip = computeVipTier(safe.lifetimeWagerInr || 0);
  return { ...safe, vipTier: vip.tier, vipCashbackPct: vip.cashbackPct };
}

export async function POST(req) {
  try {
    const body = await req.json();
    const action = (body.action || "LOGIN").toUpperCase();
    const rawId = (body.identifier || body.email || body.phone || "").trim().toLowerCase();
    const password = String(body.password || "").trim();
    const displayName = (body.name || "").trim();
    const deviceId = (body.deviceId || "").trim();
    const oldGuestId = (body.oldPlayerId || "").trim();

    if (!rawId || rawId.length < 4) {
      return jsonErr("Enter a valid Mobile Number or Email ID", 400);
    }
    if (password.length < 4) {
      return jsonErr("Password / PIN must be at least 4 characters", 400);
    }

    const db = await getDb();
    const col = db.collection("players");
    const now = new Date();

    if (action === "REGISTER" || action === "LINK_GUEST") {
      const exists = await col.findOne({
        $or: [{ authIdentifier: rawId }, { playerId: rawId }, { linkedEmail: rawId }]
      });
      if (exists && exists.passwordHash) {
        return jsonErr("Account already registered! Please switch to LOGIN.", 409);
      }

      // If upgrading an existing Guest account, preserve their coins, cash wallet, skins & stats!
      const guestDoc = oldGuestId ? await col.findOne({ playerId: oldGuestId }) : null;
      const newPlayerId = rawId;
      const userCode = guestDoc?.userCode || makeUserCode(newPlayerId + Date.now());
      const referralCode = guestDoc?.referralCode || makeRefCode(newPlayerId);
      const finalName = displayName || guestDoc?.name || rawId.split("@")[0].slice(0, 16) || "Royal Player";

      const doc = {
        playerId: newPlayerId,
        userCode,
        authIdentifier: rawId,
        passwordHash: hashPassword(password),
        name: finalName,
        linkedEmail: rawId,
        loginProvider: rawId.includes("@") ? "Email" : "Phone",
        deviceId: deviceId || guestDoc?.deviceId || "",
        level: Number(guestDoc?.level || body.level || 1),
        xp: Number(guestDoc?.xp || body.xp || 0),
        coins: Number(guestDoc?.coins ?? body.coins ?? 2850),
        diamonds: Number(guestDoc?.diamonds ?? body.diamonds ?? 150),
        gamesPlayed: Number(guestDoc?.gamesPlayed || body.gamesPlayed || 0),
        gamesWon: Number(guestDoc?.gamesWon || body.gamesWon || 0),
        captures: Number(guestDoc?.captures || body.captures || 0),
        country: guestDoc?.country || "India 🇮🇳",
        equippedAvatarId: guestDoc?.equippedAvatarId || "royal_king",
        ownedItems: Array.isArray(guestDoc?.ownedItems) ? guestDoc.ownedItems : [],
        noAds: Boolean(guestDoc?.noAds),
        kingPassActive: Boolean(guestDoc?.kingPassActive),
        banned: Boolean(guestDoc?.banned),
        muted: Boolean(guestDoc?.muted),
        cashDeposit: Number(guestDoc?.cashDeposit ?? 0),
        cashWinnings: Number(guestDoc?.cashWinnings ?? 0),
        cashBonus: Number(guestDoc?.cashBonus ?? 50),
        kycStatus: guestDoc?.kycStatus || "UNVERIFIED",
        referralCode,
        referredBy: guestDoc?.referredBy || "",
        referralCount: Number(guestDoc?.referralCount || 0),
        referralEarningsInr: Number(guestDoc?.referralEarningsInr || 0),
        lifetimeWagerInr: Number(guestDoc?.lifetimeWagerInr || 0),
        weeklyWins: Number(guestDoc?.weeklyWins || 0),
        updatedAt: now
      };

      await col.updateOne(
        { playerId: newPlayerId },
        { $set: doc, $setOnInsert: { createdAt: now } },
        { upsert: true }
      );
      if (guestDoc && oldGuestId !== newPlayerId) {
        await col.deleteOne({ playerId: oldGuestId });
      }
      const saved = await col.findOne({ playerId: newPlayerId });
      await db.collection("audit_logs").insertOne({
        source: "AUTH",
        action: "ACCOUNT_REGISTERED",
        details: `${finalName} (${userCode} / ${newPlayerId})`,
        createdAt: now
      });
      return jsonOk({ ok: true, message: `Account created! Your ID: ${userCode}`, player: sanitizePlayer(saved) });
    }

    if (action === "LOGIN") {
      const found = await col.findOne({
        $or: [{ authIdentifier: rawId }, { playerId: rawId }, { linkedEmail: rawId }]
      });
      if (!found) {
        return jsonErr("Account not found! Tap Register to create a new account.", 404);
      }
      if (!found.passwordHash) {
        // Legacy account without password yet — set password on first login to secure it!
        await col.updateOne(
          { playerId: found.playerId },
          {
            $set: {
              authIdentifier: rawId,
              passwordHash: hashPassword(password),
              userCode: found.userCode || makeUserCode(found.playerId),
              deviceId: deviceId || found.deviceId || "",
              updatedAt: now
            }
          }
        );
      } else if (!verifyPassword(password, found.passwordHash)) {
        return jsonErr("Incorrect password! Please try again.", 401);
      } else {
        await col.updateOne(
          { playerId: found.playerId },
          {
            $set: {
              deviceId: deviceId || found.deviceId || "",
              userCode: found.userCode || makeUserCode(found.playerId),
              updatedAt: now
            }
          }
        );
      }
      const fresh = await col.findOne({ playerId: found.playerId });
      if (fresh?.banned) {
        return jsonErr("This account has been suspended by Super Admin.", 403);
      }
      return jsonOk({ ok: true, message: `Welcome back, ${fresh.name}!`, player: sanitizePlayer(fresh) });
    }

    return jsonErr("Unknown auth action", 400);
  } catch (err) {
    return jsonErr(err.message || "Authentication failed");
  }
}
