import {
  getDb,
  jsonOk,
  jsonErr,
  CORS_HEADERS,
  sanitizePlayer,
  asSafeString,
  asFiniteNumber
} from "../../../lib/mongodb";
import { requireAdmin, verifyPlayerAccess } from "../../../lib/auth-token";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

function hasFiniteNum(v) {
  if (v === undefined || v === null || v === "" || typeof v === "boolean") return false;
  return Number.isFinite(Number(v));
}

function roundInr(v) {
  return Math.max(0, Math.round(asFiniteNumber(v, 0) * 100) / 100);
}

export async function GET(req) {
  try {
    const db = await getDb();
    const { searchParams } = new URL(req.url);
    const playerId = asSafeString(searchParams.get("playerId"), 128);
    if (playerId) {
      const access = await verifyPlayerAccess(req, playerId, db);
      if (!access.ok) return access.response;
      const player = await db.collection("players").findOne({ playerId });
      return jsonOk({ ok: true, player: sanitizePlayer(player) });
    }
    const denied = await requireAdmin(req, db);
    if (denied) return denied;

    const players = await db
      .collection("players")
      .find({})
      .sort({ updatedAt: -1 })
      .limit(300)
      .toArray();
    return jsonOk({ ok: true, players: players.map(sanitizePlayer) });
  } catch (err) {
    return jsonErr(err.message || "Failed to list players");
  }
}

export async function PATCH(req) {
  try {
    const db = await getDb();
    const denied = await requireAdmin(req, db);
    if (denied) return denied;

    const body = await req.json();
    const playerId = asSafeString(body.playerId, 128);
    if (!playerId) return jsonErr("playerId required", 400);

    const {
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

    const col = db.collection("players");
    const existing = await col.findOne({ playerId });
    if (!existing) return jsonErr("Player not found", 404);

    const now = new Date();
    const oldCoins = Math.max(0, Math.round(asFiniteNumber(existing.coins, 0)));
    const oldDiamonds = Math.max(0, Math.round(asFiniteNumber(existing.diamonds, 0)));
    const oldDep = roundInr(existing.cashDeposit);
    const oldWin = roundInr(existing.cashWinnings);
    const oldBon = roundInr(existing.cashBonus);

    const hasSetCoins = hasFiniteNum(setCoins);
    const hasSetDiamonds = hasFiniteNum(setDiamonds);
    const hasSetDep = hasFiniteNum(setCashDeposit);
    const hasSetWin = hasFiniteNum(setCashWinnings);
    const hasSetBon = hasFiniteNum(setCashBonus);
    const isSetMode =
      String(mode || "").toUpperCase() === "SET" ||
      hasSetCoins ||
      hasSetDiamonds ||
      hasSetDep ||
      hasSetWin ||
      hasSetBon;

    const cleanReason = asSafeString(reason, 200) || "Admin DB Update";
    const cleanSource = asSafeString(source, 32) || "WEB_ADMIN";

    const setFields = { updatedAt: now };
    if (typeof banned === "boolean") setFields.banned = banned;
    if (typeof muted === "boolean") setFields.muted = muted;
    if (typeof noAds === "boolean") setFields.noAds = noAds;
    if (typeof kingPassActive === "boolean") setFields.kingPassActive = kingPassActive;
    if (typeof kycStatus === "string" && kycStatus.trim()) {
      const k = kycStatus.trim().toUpperCase();
      if (["UNVERIFIED", "PENDING", "VERIFIED", "REJECTED"].includes(k)) {
        setFields.kycStatus = k;
      }
    }

    let grant = null;
    const updateDoc = { $set: setFields };
    let depDiff = 0;
    let winDiff = 0;
    let bonDiff = 0;

    if (isSetMode) {
      // Exact SET mode: ONLY overwrite fields explicitly passed in payload!
      const newCoins = hasSetCoins ? Math.max(0, Math.round(Number(setCoins))) : oldCoins;
      const newDiamonds = hasSetDiamonds ? Math.max(0, Math.round(Number(setDiamonds))) : oldDiamonds;
      const newDep = hasSetDep ? roundInr(setCashDeposit) : oldDep;
      const newWin = hasSetWin ? roundInr(setCashWinnings) : oldWin;
      const newBon = hasSetBon ? roundInr(setCashBonus) : oldBon;

      if (hasSetCoins) setFields.coins = newCoins;
      if (hasSetDiamonds) setFields.diamonds = newDiamonds;
      if (hasSetDep) {
        setFields.cashDeposit = newDep;
        depDiff = Math.round((newDep - oldDep) * 100) / 100;
      }
      if (hasSetWin) {
        setFields.cashWinnings = newWin;
        winDiff = Math.round((newWin - oldWin) * 100) / 100;
      }
      if (hasSetBon) {
        setFields.cashBonus = newBon;
        bonDiff = Math.round((newBon - oldBon) * 100) / 100;
      }

      if (hasSetCoins || hasSetDiamonds) {
        grant = {
          grantId: "GRT" + Date.now() + "_" + Math.floor(1000 + Math.random() * 9000),
          mode: "SET",
          setCoins: hasSetCoins ? newCoins : null,
          setDiamonds: hasSetDiamonds ? newDiamonds : null,
          coinsDelta: hasSetCoins ? newCoins - oldCoins : 0,
          diamondsDelta: hasSetDiamonds ? newDiamonds - oldDiamonds : 0,
          note: cleanReason,
          createdAt: now.toISOString()
        };
        updateDoc.$push = { pendingGrants: grant };
      }
    } else {
      // Atomic DELTA mode: use $inc so concurrent deposits/withdrawals/escrows are NEVER overwritten!
      const cDelta = Math.round(asFiniteNumber(coinsDelta, 0));
      const dDelta = Math.round(asFiniteNumber(diamondsDelta, 0));
      const depDeltaIn = Math.round(asFiniteNumber(cashDepositDelta, 0) * 100) / 100;
      const winDeltaIn = Math.round(asFiniteNumber(cashWinningsDelta, 0) * 100) / 100;
      const bonDeltaIn = Math.round(asFiniteNumber(cashBonusDelta, 0) * 100) / 100;

      // Clamp negative deltas so balances never go negative
      const effCoins = cDelta < 0 ? -Math.min(oldCoins, Math.abs(cDelta)) : cDelta;
      const effDiamonds = dDelta < 0 ? -Math.min(oldDiamonds, Math.abs(dDelta)) : dDelta;
      const effDep = depDeltaIn < 0 ? -Math.min(oldDep, Math.abs(depDeltaIn)) : depDeltaIn;
      const effWin = winDeltaIn < 0 ? -Math.min(oldWin, Math.abs(winDeltaIn)) : winDeltaIn;
      const effBon = bonDeltaIn < 0 ? -Math.min(oldBon, Math.abs(bonDeltaIn)) : bonDeltaIn;

      const incFields = {};
      if (effCoins !== 0) incFields.coins = effCoins;
      if (effDiamonds !== 0) incFields.diamonds = effDiamonds;
      if (effDep !== 0) {
        incFields.cashDeposit = effDep;
        depDiff = effDep;
      }
      if (effWin !== 0) {
        incFields.cashWinnings = effWin;
        winDiff = effWin;
      }
      if (effBon !== 0) {
        incFields.cashBonus = effBon;
        bonDiff = effBon;
      }
      if (Object.keys(incFields).length > 0) {
        updateDoc.$inc = incFields;
      }
      if (effCoins !== 0 || effDiamonds !== 0) {
        grant = {
          grantId: "GRT" + Date.now() + "_" + Math.floor(1000 + Math.random() * 9000),
          mode: "DELTA",
          setCoins: null,
          setDiamonds: null,
          coinsDelta: effCoins,
          diamondsDelta: effDiamonds,
          note: cleanReason,
          createdAt: now.toISOString()
        };
        updateDoc.$push = { pendingGrants: grant };
      }
    }

    await col.updateOne({ playerId }, updateDoc);
    let fresh = await col.findOne({ playerId });

    // Safety clamp if concurrent debit drove a field slightly negative
    if (
      fresh &&
      (fresh.coins < 0 || fresh.diamonds < 0 || fresh.cashDeposit < 0 || fresh.cashWinnings < 0 || fresh.cashBonus < 0)
    ) {
      await col.updateOne(
        { playerId },
        {
          $set: {
            coins: Math.max(0, Math.round(fresh.coins || 0)),
            diamonds: Math.max(0, Math.round(fresh.diamonds || 0)),
            cashDeposit: roundInr(fresh.cashDeposit),
            cashWinnings: roundInr(fresh.cashWinnings),
            cashBonus: roundInr(fresh.cashBonus)
          }
        }
      );
      fresh = await col.findOne({ playerId });
    }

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
        note: `${cleanReason} (Deposit ₹${oldDep} → ₹${roundInr(fresh?.cashDeposit)})`,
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
        note: `${cleanReason} (Real Cash ₹${oldWin} → ₹${roundInr(fresh?.cashWinnings)})`,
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
        note: `${cleanReason} (Bonus ₹${oldBon} → ₹${roundInr(fresh?.cashBonus)})`,
        status: "SUCCESS",
        createdAt: now
      });
    }
    if (txnDocs.length > 0) {
      await db.collection("wallet_transactions").insertMany(txnDocs);
    }

    await db.collection("audit_logs").insertOne({
      source: cleanSource,
      action: isSetMode ? "PLAYER_WALLET_EDIT" : "PLAYER_DB_UPDATE",
      details: `${playerId} (${existing.name || playerId}): 🪙${oldCoins}→${fresh?.coins}, 💎${oldDiamonds}→${fresh?.diamonds}, Dep ₹${oldDep}→₹${fresh?.cashDeposit}, Cash ₹${oldWin}→₹${fresh?.cashWinnings}, Bon ₹${oldBon}→₹${fresh?.cashBonus}${typeof banned === "boolean" ? `, banned=${banned}` : ""}${kycStatus ? `, kyc=${kycStatus}` : ""} • ${cleanReason}`,
      createdAt: now
    });

    return jsonOk({ ok: true, player: sanitizePlayer(fresh), grant });
  } catch (err) {
    return jsonErr(err.message || "Failed to update player");
  }
}
