import { getDb, jsonOk, jsonErr, CORS_HEADERS } from "../../../lib/mongodb";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

function sanitizePlayer(doc) {
  if (!doc) return null;
  const { passwordHash, securityAnswerHash, ...safe } = doc;
  return safe;
}

function hasNum(v) {
  return v !== undefined && v !== null && v !== "" && !Number.isNaN(Number(v));
}

function roundInr(v) {
  return Math.max(0, Math.round(Number(v) * 100) / 100);
}

export async function GET(req) {
  try {
    const db = await getDb();
    const { searchParams } = new URL(req.url);
    const playerId = searchParams.get("playerId");
    if (playerId) {
      const player = await db.collection("players").findOne({ playerId: playerId.trim() });
      return jsonOk({ ok: true, player: sanitizePlayer(player) });
    }
    const players = await db
      .collection("players")
      .find({})
      .sort({ updatedAt: -1 })
      .limit(150)
      .toArray();
    return jsonOk({ ok: true, players: players.map(sanitizePlayer) });
  } catch (err) {
    return jsonErr(err.message || "Failed to list players");
  }
}

export async function PATCH(req) {
  try {
    const body = await req.json();
    const {
      playerId,
      mode,
      coinsDelta = 0,
      diamondsDelta = 0,
      cashDepositDelta = 0,
      cashWinningsDelta = 0,
      cashBonusDelta = 0,
      setCoins,
      setDiamonds,
      setCashDeposit,
      setCashWinnings,
      setCashBonus,
      banned,
      muted,
      noAds,
      kingPassActive,
      kycStatus,
      reason = "Admin DB Update",
      source = "WEB_ADMIN"
    } = body;
    if (!playerId) return jsonErr("playerId required", 400);

    const db = await getDb();
    const col = db.collection("players");
    const existing = await col.findOne({ playerId });
    if (!existing) return jsonErr("Player not found", 404);

    const now = new Date();
    const oldCoins = Math.max(0, Math.round(Number(existing.coins || 0)));
    const oldDiamonds = Math.max(0, Math.round(Number(existing.diamonds || 0)));
    const oldDep = roundInr(existing.cashDeposit || 0);
    const oldWin = roundInr(existing.cashWinnings || 0);
    const oldBon = roundInr(existing.cashBonus || 0);

    const hasSetCoins = hasNum(setCoins);
    const hasSetDiamonds = hasNum(setDiamonds);
    const hasSetDep = hasNum(setCashDeposit);
    const hasSetWin = hasNum(setCashWinnings);
    const hasSetBon = hasNum(setCashBonus);
    const isSetMode = String(mode || "").toUpperCase() === "SET" ||
      hasSetCoins || hasSetDiamonds || hasSetDep || hasSetWin || hasSetBon;

    const cDelta = Math.round(Number(coinsDelta) || 0);
    const dDelta = Math.round(Number(diamondsDelta) || 0);
    const depDeltaIn = Number(cashDepositDelta) || 0;
    const winDeltaIn = Number(cashWinningsDelta) || 0;
    const bonDeltaIn = Number(cashBonusDelta) || 0;

    const newCoins = isSetMode
      ? (hasSetCoins ? Math.max(0, Math.round(Number(setCoins))) : oldCoins)
      : Math.max(0, oldCoins + cDelta);
    const newDiamonds = isSetMode
      ? (hasSetDiamonds ? Math.max(0, Math.round(Number(setDiamonds))) : oldDiamonds)
      : Math.max(0, oldDiamonds + dDelta);
    const newDep = isSetMode
      ? (hasSetDep ? roundInr(setCashDeposit) : oldDep)
      : roundInr(oldDep + depDeltaIn);
    const newWin = isSetMode
      ? (hasSetWin ? roundInr(setCashWinnings) : oldWin)
      : roundInr(oldWin + winDeltaIn);
    const newBon = isSetMode
      ? (hasSetBon ? roundInr(setCashBonus) : oldBon)
      : roundInr(oldBon + bonDeltaIn);

    const setFields = {
      coins: newCoins,
      diamonds: newDiamonds,
      cashDeposit: newDep,
      cashWinnings: newWin,
      cashBonus: newBon,
      updatedAt: now
    };
    if (typeof banned === "boolean") setFields.banned = banned;
    if (typeof muted === "boolean") setFields.muted = muted;
    if (typeof noAds === "boolean") setFields.noAds = noAds;
    if (typeof kingPassActive === "boolean") setFields.kingPassActive = kingPassActive;
    if (typeof kycStatus === "string" && kycStatus.trim()) setFields.kycStatus = kycStatus.trim().toUpperCase();

    // Durable grant queue so Android app ALWAYS applies admin Coins & Diamonds edits
    // (both Exact SET and +/- DELTA) on next sync/resume — ZERO stale-phone overwrite!
    let grant = null;
    const updateDoc = { $set: setFields };
    if (isSetMode && (hasSetCoins || hasSetDiamonds)) {
      grant = {
        grantId: "GRT" + Date.now() + "_" + Math.floor(1000 + Math.random() * 9000),
        mode: "SET",
        setCoins: hasSetCoins ? newCoins : null,
        setDiamonds: hasSetDiamonds ? newDiamonds : null,
        coinsDelta: newCoins - oldCoins,
        diamondsDelta: newDiamonds - oldDiamonds,
        note: reason || "Admin Wallet Edit",
        createdAt: now.toISOString()
      };
      updateDoc.$push = { pendingGrants: grant };
    } else if (!isSetMode && (cDelta !== 0 || dDelta !== 0)) {
      grant = {
        grantId: "GRT" + Date.now() + "_" + Math.floor(1000 + Math.random() * 9000),
        mode: "DELTA",
        setCoins: null,
        setDiamonds: null,
        coinsDelta: cDelta,
        diamondsDelta: dDelta,
        note: reason || "Admin Gift",
        createdAt: now.toISOString()
      };
      updateDoc.$push = { pendingGrants: grant };
    }

    await col.updateOne({ playerId }, updateDoc);

    // Log per-bucket INR passbook transactions for every Real Money / Real Cash / Bonus edit
    const depDiff = Math.round((newDep - oldDep) * 100) / 100;
    const winDiff = Math.round((newWin - oldWin) * 100) / 100;
    const bonDiff = Math.round((newBon - oldBon) * 100) / 100;
    const txnDocs = [];
    const baseTs = Date.now();
    if (depDiff !== 0) {
      txnDocs.push({
        txnId: `ADM_DEP_${baseTs}`,
        playerId,
        playerName: existing.name || playerId,
        type: isSetMode ? "ADMIN_WALLET_EDIT" : "ADMIN_ADJUST",
        amountInr: depDiff,
        bucket: "DEPOSIT",
        rakeInr: 0,
        note: `${reason} (Deposit ₹${oldDep} → ₹${newDep})`,
        status: "SUCCESS",
        createdAt: now
      });
    }
    if (winDiff !== 0) {
      txnDocs.push({
        txnId: `ADM_WIN_${baseTs + 1}`,
        playerId,
        playerName: existing.name || playerId,
        type: isSetMode ? "ADMIN_WALLET_EDIT" : "ADMIN_ADJUST",
        amountInr: winDiff,
        bucket: "WINNINGS",
        rakeInr: 0,
        note: `${reason} (Real Cash ₹${oldWin} → ₹${newWin})`,
        status: "SUCCESS",
        createdAt: now
      });
    }
    if (bonDiff !== 0) {
      txnDocs.push({
        txnId: `ADM_BON_${baseTs + 2}`,
        playerId,
        playerName: existing.name || playerId,
        type: isSetMode ? "ADMIN_WALLET_EDIT" : "ADMIN_ADJUST",
        amountInr: bonDiff,
        bucket: "BONUS",
        rakeInr: 0,
        note: `${reason} (Bonus ₹${oldBon} → ₹${newBon})`,
        status: "SUCCESS",
        createdAt: now
      });
    }
    if (txnDocs.length > 0) {
      await db.collection("wallet_transactions").insertMany(txnDocs);
    }

    await db.collection("audit_logs").insertOne({
      source,
      action: isSetMode ? "PLAYER_WALLET_EDIT" : "PLAYER_DB_UPDATE",
      details: `${playerId} (${existing.name || playerId}): 🪙${oldCoins}→${newCoins}, 💎${oldDiamonds}→${newDiamonds}, Dep ₹${oldDep}→₹${newDep}, Cash ₹${oldWin}→₹${newWin}, Bon ₹${oldBon}→₹${newBon}${typeof banned === "boolean" ? `, banned=${banned}` : ""}${kycStatus ? `, kyc=${kycStatus}` : ""} • ${reason}`,
      createdAt: now
    });

    const fresh = await col.findOne({ playerId });
    return jsonOk({ ok: true, player: sanitizePlayer(fresh), grant });
  } catch (err) {
    return jsonErr(err.message || "Failed to update player");
  }
}
