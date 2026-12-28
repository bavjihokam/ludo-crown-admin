import { getDb, jsonOk, jsonErr, CORS_HEADERS, DEFAULT_ADMIN_CONFIG } from "../../../../lib/mongodb";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(req) {
  try {
    const { searchParams } = new URL(req.url);
    const playerId = searchParams.get("playerId");
    const status = searchParams.get("status");
    const db = await getDb();
    const filter = {};
    if (playerId) filter.playerId = playerId;
    if (status) filter.status = status;
    const deposits = await db
      .collection("deposit_requests")
      .find(filter)
      .sort({ createdAt: -1 })
      .limit(100)
      .toArray();
    return jsonOk({ ok: true, deposits });
  } catch (err) {
    return jsonErr(err.message || "Failed to fetch deposits");
  }
}

export async function POST(req) {
  try {
    const body = await req.json();
    const playerId = (body.playerId || body.playerName || "Player 1").trim();
    const playerName = (body.playerName || playerId).trim();
    const amountInr = Math.round(Number(body.amountInr) || 0);
    const utrNumber = (body.utrNumber || "").trim();
    const upiApp = (body.upiApp || "UPI").trim();
    const isTestTopup = Boolean(body.isTestTopup);

    const db = await getDb();
    const cfg = (await db.collection("admin_config").findOne({ _id: "global_live_config" })) || DEFAULT_ADMIN_CONFIG;

    if (!cfg.rmgEnabled) return jsonErr("Real Money Cash Mode is currently paused by Admin.", 403);
    const minDep = Number(cfg.minDepositInr ?? 50);
    const maxDep = Number(cfg.maxDepositInr ?? 50000);
    if (amountInr < minDep || amountInr > maxDep) {
      return jsonErr(`Deposit must be between ₹${minDep} and ₹${maxDep}`, 400);
    }
    // Responsible Gaming: Respect Player's Daily Self-Set Deposit Cap!
    const plDoc = await db.collection("players").findOne({ playerId });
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
    if (isTestTopup && !cfg.rmgAllowTestTopup) {
      return jsonErr("Instant Test Top-Up is disabled by Admin. Please use Manual UPI UTR.", 403);
    }
    if (!isTestTopup && utrNumber.length < 6) {
      return jsonErr("Please enter a valid 12-digit UPI UTR / Reference number", 400);
    }

    // Anti-Fraud: Duplicate UTR Blocker!
    if (!isTestTopup) {
      const normUtr = utrNumber.replace(/\s+/g, "").toUpperCase();
      const dup = await db.collection("deposit_requests").findOne({
        utrNumber: { $regex: `^${normUtr}$`, $options: "i" },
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
    }

    const now = new Date();
    const reqId = "DEP" + Date.now() + Math.floor(100 + Math.random() * 899);
    const status = isTestTopup ? "APPROVED" : "PENDING";

    const doc = {
      reqId,
      playerId,
      playerName,
      amountInr,
      utrNumber: isTestTopup ? "TEST_INSTANT_" + Date.now().toString().slice(-6) : utrNumber,
      upiApp: isTestTopup ? "TEST_MODE" : upiApp,
      status,
      isTestTopup,
      adminNote: isTestTopup ? "Auto-approved (Admin Test Mode ON)" : "",
      createdAt: now,
      processedAt: isTestTopup ? now : null
    };

    await db.collection("deposit_requests").insertOne(doc);

    let updatedPlayer = null;
    if (isTestTopup) {
      await db.collection("players").updateOne(
        { playerId },
        {
          $inc: { cashDeposit: amountInr },
          $set: { name: playerName, updatedAt: now },
          $setOnInsert: { cashWinnings: 0, cashBonus: 50, kycStatus: "UNVERIFIED", createdAt: now }
        },
        { upsert: true }
      );
      await db.collection("wallet_transactions").insertOne({
        txnId: "TXN" + Date.now(),
        playerId,
        playerName,
        type: "DEPOSIT",
        amountInr,
        bucket: "DEPOSIT",
        rakeInr: 0,
        note: `⚡ Instant Test Deposit (${doc.utrNumber})`,
        status: "SUCCESS",
        createdAt: now
      });
      updatedPlayer = await db.collection("players").findOne({ playerId });
    } else {
      await db.collection("wallet_transactions").insertOne({
        txnId: "TXN" + Date.now(),
        playerId,
        playerName,
        type: "DEPOSIT",
        amountInr,
        bucket: "DEPOSIT",
        rakeInr: 0,
        note: `UPI Deposit UTR ${utrNumber} (Pending Admin Approval)`,
        status: "PENDING",
        createdAt: now
      });
    }

    return jsonOk({ ok: true, deposit: doc, player: updatedPlayer });
  } catch (err) {
    return jsonErr(err.message || "Failed to submit deposit");
  }
}

export async function PATCH(req) {
  try {
    const body = await req.json();
    const { reqId, action, adminNote = "", source = "WEB_ADMIN" } = body;
    if (!reqId || !["APPROVE", "REJECT"].includes(action)) {
      return jsonErr("reqId and action (APPROVE/REJECT) required", 400);
    }

    const db = await getDb();
    const dep = await db.collection("deposit_requests").findOne({ reqId });
    if (!dep) return jsonErr("Deposit request not found", 404);
    if (dep.status !== "PENDING") return jsonErr(`Already processed (${dep.status})`, 400);

    const now = new Date();
    const newStatus = action === "APPROVE" ? "APPROVED" : "REJECTED";
    await db.collection("deposit_requests").updateOne(
      { reqId },
      { $set: { status: newStatus, adminNote, processedAt: now } }
    );

    let player = null;
    if (action === "APPROVE") {
      await db.collection("players").updateOne(
        { playerId: dep.playerId },
        {
          $inc: { cashDeposit: Number(dep.amountInr) },
          $set: { updatedAt: now },
          $setOnInsert: { name: dep.playerName, cashWinnings: 0, cashBonus: 50, createdAt: now }
        },
        { upsert: true }
      );
      await db.collection("wallet_transactions").insertOne({
        txnId: "TXN" + Date.now(),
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
      player = await db.collection("players").findOne({ playerId: dep.playerId });
    } else {
      await db.collection("wallet_transactions").insertOne({
        txnId: "TXN" + Date.now(),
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

    await db.collection("audit_logs").insertOne({
      source,
      action: `DEPOSIT_${newStatus}`,
      details: `${reqId} • ${dep.playerName} • ₹${dep.amountInr} • UTR ${dep.utrNumber}`,
      createdAt: now
    });

    return jsonOk({ ok: true, status: newStatus, player });
  } catch (err) {
    return jsonErr(err.message || "Failed to process deposit");
  }
}
