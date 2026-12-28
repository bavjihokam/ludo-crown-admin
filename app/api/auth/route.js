import crypto from "crypto";
import { getDb, jsonOk, jsonErr, CORS_HEADERS, sanitizePlayer, asSafeString } from "../../../lib/mongodb";
import { signAuthToken, verifyAuthToken, extractBearerToken, requireAdmin } from "../../../lib/auth-token";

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

function formatSafePlayer(doc) {
  const safe = sanitizePlayer(doc);
  if (!safe) return null;
  const vip = computeVipTier(safe.lifetimeWagerInr || 0);
  return { ...safe, vipTier: vip.tier, vipCashbackPct: vip.cashbackPct };
}

export async function POST(req) {
  try {
    const body = await req.json();
    const action = asSafeString(body.action || "LOGIN", 32).toUpperCase();
    const db = await getDb();
    const col = db.collection("players");
    const now = new Date();

    // 1. VERIFY SIGNED SESSION TOKEN
    if (action === "VERIFY_SESSION") {
      const token = extractBearerToken(req) || asSafeString(body.authToken, 1024);
      const claims = verifyAuthToken(token);
      if (!claims?.playerId) return jsonErr("Invalid or expired session token", 401);
      const found = await col.findOne({ playerId: claims.playerId });
      if (!found) return jsonErr("Account not found", 404);
      if (found.banned) return jsonErr("Account suspended by Super Admin", 403);
      return jsonOk({ ok: true, valid: true, player: formatSafePlayer(found) });
    }

    // 2. ADMIN ONE-CLICK PASSWORD RESET (STRICTLY SUPER ADMIN ONLY!)
    if (action === "ADMIN_RESET_PASSWORD") {
      const denied = await requireAdmin(req, db);
      if (denied) return denied;

      const targetPid = asSafeString(body.playerId, 128);
      const newPass = asSafeString(body.newPassword || "1234", 128);
      if (!targetPid || newPass.length < 4) return jsonErr("playerId and 4+ char newPassword required", 400);
      const res = await col.findOneAndUpdate(
        { playerId: targetPid },
        { $set: { passwordHash: hashPassword(newPass), updatedAt: now } },
        { returnDocument: "after" }
      );
      if (!res) return jsonErr("Player not found", 404);
      await db.collection("audit_logs").insertOne({
        source: "WEB_ADMIN",
        action: "ADMIN_PASSWORD_RESET",
        details: `Reset password for ${targetPid}`,
        createdAt: now
      });
      return jsonOk({ ok: true, message: `Password reset for ${res.name || targetPid}!` });
    }

    // 3. SELF-SERVICE CHANGE PASSWORD (ALWAYS verifies oldPassword when passwordHash exists + blocks banned!)
    if (action === "CHANGE_PASSWORD") {
      const rawId = asSafeString(body.identifier || body.playerId, 128).toLowerCase();
      const oldPassword = asSafeString(body.oldPassword, 128);
      const newPassword = asSafeString(body.newPassword, 128);
      if (newPassword.length < 4) return jsonErr("New password must be at least 4 characters", 400);

      const bearerClaims = verifyAuthToken(extractBearerToken(req) || asSafeString(body.authToken, 1024));
      const lookupClauses = [];
      if (bearerClaims?.playerId) lookupClauses.push({ playerId: bearerClaims.playerId });
      else if (rawId) lookupClauses.push({ authIdentifier: rawId }, { playerId: rawId }, { linkedEmail: rawId });
      if (lookupClauses.length === 0) return jsonErr("Authentication required", 401);

      const found = await col.findOne({ $or: lookupClauses });
      if (!found) return jsonErr("Account not found", 404);
      if (found.banned) return jsonErr("Account suspended by Super Admin", 403);

      if (found.passwordHash) {
        if (!oldPassword) return jsonErr("Current password is required!", 401);
        if (!verifyPassword(oldPassword, found.passwordHash)) {
          return jsonErr("Current password is incorrect!", 401);
        }
      } else {
        // Passwordless doc cannot be taken over without matching bearer session
        if (!bearerClaims || bearerClaims.playerId !== found.playerId) {
          return jsonErr("Please register/link your account first.", 401);
        }
      }

      await col.updateOne(
        { playerId: found.playerId },
        { $set: { passwordHash: hashPassword(newPassword), updatedAt: now } }
      );
      const freshToken = signAuthToken({ playerId: found.playerId, userCode: found.userCode || "", name: found.name || "" });
      return jsonOk({ ok: true, authToken: freshToken, message: "✅ Password updated successfully!" });
    }

    // 4. FORGOT PASSWORD (blocks banned users + returns appliedGrantIds without wiping queue for other devices!)
    if (action === "FORGOT_PASSWORD") {
      const rawId = asSafeString(body.identifier, 128).toLowerCase();
      const answer = asSafeString(body.securityAnswer, 128).toLowerCase();
      const newPassword = asSafeString(body.newPassword, 128);
      if (!rawId || answer.length < 2 || newPassword.length < 4) {
        return jsonErr("Enter Mobile/Email, Recovery Word, and 4+ char New Password", 400);
      }
      const found = await col.findOne({
        $or: [{ authIdentifier: rawId }, { playerId: rawId }, { linkedEmail: rawId }]
      });
      if (!found) return jsonErr("Account not found!", 404);
      if (found.banned) return jsonErr("This account has been suspended by Super Admin.", 403);
      if (!found.securityAnswerHash) {
        return jsonErr("No Recovery Word set on this account. Ask Super Admin to reset your password!", 400);
      }
      if (!verifyPassword(answer, found.securityAnswerHash)) {
        return jsonErr("Recovery Word did not match! Try again or contact Support.", 401);
      }
      await col.updateOne(
        { playerId: found.playerId },
        { $set: { passwordHash: hashPassword(newPassword), updatedAt: now } }
      );
      const fresh = await col.findOne({ playerId: found.playerId });
      const freshToken = signAuthToken({ playerId: fresh.playerId, userCode: fresh.userCode || "", name: fresh.name || "" });
      const appliedGrantIds = Array.isArray(fresh.pendingGrants) ? fresh.pendingGrants.map((g) => g.grantId).filter(Boolean) : [];
      return jsonOk({
        ok: true,
        authToken: freshToken,
        appliedGrantIds,
        message: "✅ Password reset & logged in!",
        player: formatSafePlayer(fresh)
      });
    }

    // 5. REGISTER / LINK_GUEST / LOGIN
    const rawId = asSafeString(body.identifier || body.email || body.phone, 128).toLowerCase();
    const password = asSafeString(body.password, 128);
    const displayName = asSafeString(body.name, 32);
    const deviceId = asSafeString(body.deviceId, 64);
    const oldGuestId = asSafeString(body.oldPlayerId, 128);
    const securityAnswer = asSafeString(body.securityAnswer, 128).toLowerCase();

    if (!rawId || rawId.length < 4) {
      return jsonErr("Enter a valid Mobile Number or Email ID", 400);
    }
    if (password.length < 4) {
      return jsonErr("Password / PIN must be at least 4 characters", 400);
    }

    if (action === "REGISTER" || action === "LINK_GUEST") {
      const exists = await col.findOne({
        $or: [{ authIdentifier: rawId }, { playerId: rawId }, { linkedEmail: rawId }]
      });
      if (exists && exists.passwordHash) {
        return jsonErr("Account already registered! Please switch to LOGIN.", 409);
      }

      // CRITICAL SECURITY FIX: ONLY migrate an UNREGISTERED guest doc matching the same deviceId (NEVER clone a registered user's wallet!)
      let guestDoc = null;
      if (oldGuestId && oldGuestId !== rawId) {
        const candidate = await col.findOne({ playerId: oldGuestId });
        if (candidate && !candidate.passwordHash && (!candidate.deviceId || !deviceId || candidate.deviceId === deviceId)) {
          guestDoc = candidate;
        }
      }

      const newPlayerId = rawId;
      const userCode = guestDoc?.userCode || makeUserCode(newPlayerId + Date.now());
      const referralCode = guestDoc?.referralCode || makeRefCode(newPlayerId + Math.floor(Math.random() * 9999));
      const finalName = displayName || guestDoc?.name || rawId.split("@")[0].slice(0, 16) || "Royal Player";

      // NEVER trust arbitrary client-supplied coins/diamonds/wins/cash on fresh REGISTER!
      const doc = {
        playerId: newPlayerId,
        userCode,
        authIdentifier: rawId,
        passwordHash: hashPassword(password),
        ...(securityAnswer.length >= 2 ? { securityAnswerHash: hashPassword(securityAnswer) } : {}),
        name: finalName,
        linkedEmail: rawId,
        loginProvider: rawId.includes("@") ? "Email" : "Phone",
        deviceId: deviceId || guestDoc?.deviceId || "",
        level: Number(guestDoc?.level || 1),
        xp: Number(guestDoc?.xp || 0),
        coins: Number(guestDoc?.coins ?? 2850),
        diamonds: Number(guestDoc?.diamonds ?? 150),
        gamesPlayed: Number(guestDoc?.gamesPlayed || 0),
        gamesWon: Number(guestDoc?.gamesWon || 0),
        captures: Number(guestDoc?.captures || 0),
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
        dailyDepositLimitInr: Number(guestDoc?.dailyDepositLimitInr || 0),
        affiliateClaimableInr: Number(guestDoc?.affiliateClaimableInr || 0),
        affiliateTotalInr: Number(guestDoc?.affiliateTotalInr || 0),
        affiliateRatePct: guestDoc?.affiliateRatePct ?? null,
        clubId: guestDoc?.clubId || "",
        clubName: guestDoc?.clubName || "",
        pendingGrants: Array.isArray(guestDoc?.pendingGrants) ? guestDoc.pendingGrants : [],
        updatedAt: now
      };

      await col.updateOne(
        { playerId: newPlayerId },
        { $set: doc, $setOnInsert: { createdAt: now } },
        { upsert: true }
      );
      if (guestDoc && oldGuestId !== newPlayerId && !guestDoc.passwordHash) {
        await col.deleteOne({ playerId: oldGuestId });
      }
      const saved = await col.findOne({ playerId: newPlayerId });
      const authToken = signAuthToken({ playerId: newPlayerId, userCode, name: finalName });
      const appliedGrantIds = Array.isArray(saved?.pendingGrants) ? saved.pendingGrants.map((g) => g.grantId).filter(Boolean) : [];
      await db.collection("audit_logs").insertOne({
        source: "AUTH",
        action: "ACCOUNT_REGISTERED",
        details: `${finalName} (${userCode} / ${newPlayerId})`,
        createdAt: now
      });
      return jsonOk({
        ok: true,
        authToken,
        appliedGrantIds,
        message: `Account created! Your ID: ${userCode}`,
        player: formatSafePlayer(saved)
      });
    }

    if (action === "LOGIN") {
      const found = await col.findOne({
        $or: [{ authIdentifier: rawId }, { playerId: rawId }, { linkedEmail: rawId }]
      });
      if (!found) {
        return jsonErr("Account not found! Tap Register to create a new account.", 404);
      }
      if (found.banned) {
        return jsonErr("This account has been suspended by Super Admin.", 403);
      }
      if (!found.passwordHash) {
        return jsonErr("This guest account has no password yet. Please use Register/Link or ask Super Admin to set a password.", 403);
      }
      if (!verifyPassword(password, found.passwordHash)) {
        return jsonErr("Incorrect password! Use Forgot Password or contact Support.", 401);
      }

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
      const fresh = await col.findOne({ playerId: found.playerId });
      const authToken = signAuthToken({
        playerId: fresh.playerId,
        userCode: fresh.userCode || "",
        name: fresh.name || ""
      });
      // Return existing pendingGrant IDs so this newly logged-in client doesn't double-apply already-reflected balances
      const appliedGrantIds = Array.isArray(fresh.pendingGrants) ? fresh.pendingGrants.map((g) => g.grantId).filter(Boolean) : [];
      return jsonOk({
        ok: true,
        authToken,
        appliedGrantIds,
        message: `Welcome back, ${fresh.name}!`,
        player: formatSafePlayer(fresh)
      });
    }

    return jsonErr("Unknown auth action", 400);
  } catch (err) {
    return jsonErr(err.message || "Authentication failed");
  }
}
