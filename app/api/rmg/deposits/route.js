import {
  getDb,
  jsonOk,
  jsonErr,
  CORS_HEADERS,
  DEFAULT_ADMIN_CONFIG,
  sanitizePlayer,
  asSafeString,
  asFiniteNumber
} from "../../../../lib/mongodb";
import { requireAdmin, verifyPlayerAccess } from "../../../../lib/auth-token";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(req) {
  try {
    const db = await getDb();
    const { searchParams } = new URL(req.url);
    const playerId = asSafeString(searchParams.get("playerId"), 128);
    const status = asSafeString(searchParams.get("status"), 24).toUpperCase();

    if (playerId) {
      const access = await verifyPlayerAccess(req, playerId, db);
      if (!access.ok) return access.response;
    } else {
      const denied = await requireAdmin(req, db);
      if (denied) return denied;
    }

    const filter = {};
    if (playerId) filter.playerId = playerId;
    if (status) filter.status = status;
    const deposits = await db
      .collection("deposit_requests")
      .find(filter)
      .sort({ createdAt: -1 })
      .limit(150)
      .toArray();
    return jsonOk({ ok: true, deposits });
  } catch (err) {
    return jsonErr(err.message || "Failed to fetch deposits");
  }
}

export async function POST(req) {
  try {
    const body = await req.json();
    const playerId = asSafeString(body.playerId || body.playerName, 128);
    const playerName = asSafeString(body.playerName || playerId, 64);
    const amountInr = Math.round(asFiniteNumber(body.amountInr, 0));
    const rawUtr = asSafeString(body.utrNumber, 40);
    const upiApp = asSafeString(body.upiApp || "UPI", 32);

    if (!playerId) return jsonErr("playerId required", 400);
    // Test Top-Up permanently disabled per production security requirement
    if (Boolean(body.isTestTopup)) {
      return jsonErr("Instant Test Top-Up has been removed. Please submit a real UPI UTR.", 403);
    }

    const db = await getDb();
    const access = await verifyPlayerAccess(req, playerId, db);
    if (!access.ok) return access.response;

    const rawCfg = await db.collection("admin_config").findOne({ _id: "global_live_config" });
    const cfg = { ...DEFAULT_ADMIN_CONFIG, ...(rawCfg || {}) };
    if (cfg.rmgEnabled === false) return jsonErr("Real Money Cash Mode is currently paused by Admin.", 403);

    const minDep = Number(cfg.minDepositInr ?? 50);
    const maxDep = Number(cfg.maxDepositInr ?? 50000);
    if (amountInr < minDep || amountInr > maxDep) {
      return jsonErr(`Deposit must be between ₹${minDep} and ₹${maxDep}`, 400);
    }

    const plDoc = await db.collection("players").findOne({ playerId });
    if (plDoc?.banned) return jsonErr("Account suspended by Super Admin.", 403);

    // Responsible Gaming: Respect Player's Daily Self-Set Deposit Cap
    const dailyCap = Number(plDoc?.dailyDepositLimitInr || 0);
    if (dailyCap > 0) {
      const startOfDay = new Date();
      startOfDay.setHours(0, 0, 0, 0);
      const todayDeps = await db
        .collection("deposit_requests")
        .find({ playerId, status: { $in: ["PENDING", "APPROVED"] }, createdAt: { $gte: startOfDay } })
        .toArray();
      const spentToday = todayDeps.reduce((s, d) => s + Number(d.amountInr || 0), 0);
      if (spentToday + amountInr > dailyCap) {
        return jsonErr(`Responsible Gaming Limit: Daily cap ₹${dailyCap} reached (Today: ₹${spentToday})`, 403);
      }
    }

    // Strict UTR normalization (exact string match, ZERO $regex injection / whitespace bypass!)
    const normUtr = rawUtr.replace(/\s+/g, "").toUpperCase();
    if (!/^[A-Z0-9]{12,22}$/.test(normUtr)) {
      return jsonErr("Please enter a valid 12-digit UPI UTR / Reference number", 400);
    }

    const dup = await db.collection("deposit_requests").findOne({
      utrNumber: normUtr,
      status: { $in: ["PENDING", "APPROVED"] }
    });
    if (dup) {
      await db.collection("fraud_alerts").insertOne({
        type: "DUPLICATE_UTR",
        severity: "HIGH",
        playerId,
        playerName,
        details: `Attempted duplicate UTR "${normUtr}" (already used by ${dup.playerName} in ${dup.reqId})`,
        createdAt: new Date()
      });
      return jsonErr("Duplicate UTR detected! This UPI reference number was already submitted.", 409);
    }

    const now = new Date();
    const reqId = "DEP" + Date.now() + Math.floor(100 + Math.random() * 899);
    const doc = {
      reqId,
      playerId,
      playerName,
      amountInr,
      utrNumber: normUtr,
      upiApp,
      status: "PENDING",
      isTestTopup: false,
      adminNote: "",
      createdAt: now,
      processedAt: null
    };

    await db.collection("deposit_requests").insertOne(doc);
    await db.collection("wallet_transactions").insertOne({
      txnId: "TXN_" + reqId,
      reqId,
      playerId,
      playerName,
      type: "DEPOSIT",
      amountInr,
      bucket: "DEPOSIT",
      rakeInr: 0,
      note: `UPI Deposit UTR ${normUtr} (Pending Admin Approval)`,
      status: "PENDING",
      createdAt: now
    });

    return jsonOk({ ok: true, deposit: doc, player: null });
  } catch (err) {
    return jsonErr(err.message || "Failed to submit deposit");
  }
}

export async function PATCH(req) {
  try {
    const db = await getDb();
    const denied = await requireAdmin(req, db);
    if (denied) return denied;

    const body = await req.json();
    const reqId = asSafeString(body.reqId, 64);
    const action = asSafeString(body.action, 20).toUpperCase();
    const adminNote = asSafeString(body.adminNote, 200);
    const source = asSafeString(body.source || "WEB_ADMIN", 32);

    if (!reqId || !["APPROVE", "REJECT"].includes(action)) {
      return jsonErr("reqId and action (APPROVE/REJECT) required", 400);
    }

    const now = new Date();
    const newStatus = action === "APPROVE" ? "APPROVED" : "REJECTED";

    // ATOMIC PENDING -> APPROVED/REJECTED transition (ZERO double-credit race!)
    const dep = await db.collection("deposit_requests").findOneAndUpdate(
      { reqId, status: "PENDING" },
      { $set: { status: newStatus, adminNote, processedAt: now } },
      { returnDocument: "before" }
    );
    if (!dep) return jsonErr("Deposit request not found or already processed", 409);

    let player = null;
    if (action === "APPROVE") {
      player = await db.collection("players").findOneAndUpdate(
        { playerId: dep.playerId },
        {
          $inc: { cashDeposit: Number(dep.amountInr) },
          $set: { updatedAt: now },
          $setOnInsert: { name: dep.playerName, cashWinnings: 0, cashBonus: 50, kycStatus: "UNVERIFIED", createdAt: now }
        },
        { upsert: true, returnDocument: "after" }
      );
      const updRes = await db.collection("wallet_transactions").updateOne(
        { reqId, status: "PENDING" },
        {
          $set: {
            status: "SUCCESS",
            note: `✅ Approved UPI Deposit UTR ${dep.utrNumber}${adminNote ? " • " + adminNote : ""}`,
            updatedAt: now
          }
        }
      );
      if (!updRes.matchedCount) {
        await db.collection("wallet_transactions").insertOne({
          txnId: "TXN_" + reqId + "_OK",
          reqId,
          playerId: dep.playerId,
          playerName: dep.playerName,
          type: "DEPOSIT",
          amountInr: Number(dep.amountInr),
          bucket: "DEPOSIT",
          rakeInr: 0,
          note: `✅ Approved UPI Deposit UTR ${dep.utrNumber}${adminNote ? " • " + adminNote : ""}`,
          status: "SUCCESS",
          createdAt: now
        });
      }
    } else {
      const updRes = await db.collection("wallet_transactions").updateOne(
        { reqId, status: "PENDING" },
        {
          $set: {
            status: "REJECTED",
            amountInr: 0,
            note: `❌ Rejected Deposit ₹${dep.amountInr} (${adminNote || "UTR verification failed"})`,
            updatedAt: now
          }
        }
      );
      if (!updRes.matchedCount) {
        await db.collection("wallet_transactions").insertOne({
          txnId: "TXN_" + reqId + "_REJ",
          reqId,
          playerId: dep.playerId,
          playerName: dep.playerName,
          type: "DEPOSIT",
          amountInr: 0,
          bucket: "DEPOSIT",
          rakeInr: 0,
          note: `❌ Rejected Deposit ₹${dep.amountInr} (${adminNote || "UTR verification failed"})`,
          status: "REJECTED",
          createdAt: now
        });
      }
    }

    await db.collection("audit_logs").insertOne({
      source,
      action: `DEPOSIT_${newStatus}`,
      details: `${reqId} • ${dep.playerName} • ₹${dep.amountInr} • UTR ${dep.utrNumber}`,
      createdAt: now
    });

    return jsonOk({ ok: true, status: newStatus, player: sanitizePlayer(player) });
  } catch (err) {
    return jsonErr(err.message || "Failed to process deposit");
  }
}
