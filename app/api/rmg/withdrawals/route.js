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
    const withdrawals = await db
      .collection("withdraw_requests")
      .find(filter)
      .sort({ createdAt: -1 })
      .limit(100)
      .toArray();
    return jsonOk({ ok: true, withdrawals });
  } catch (err) {
    return jsonErr(err.message || "Failed to fetch withdrawals");
  }
}

export async function POST(req) {
  try {
    const body = await req.json();
    const playerId = (body.playerId || body.playerName || "Player 1").trim();
    const playerName = (body.playerName || playerId).trim();
    const amountInr = Math.round(Number(body.amountInr) || 0);
    const method = body.method === "BANK" ? "BANK" : "UPI";
    const upiId = (body.upiId || "").trim();
    const bankAccount = (body.bankAccount || "").trim();
    const bankIfsc = (body.bankIfsc || "").trim().toUpperCase();
    const accountHolder = (body.accountHolder || playerName).trim();

    const db = await getDb();
    const cfg = (await db.collection("admin_config").findOne({ _id: "global_live_config" })) || DEFAULT_ADMIN_CONFIG;
    if (!cfg.rmgEnabled) return jsonErr("Real Money Cash Mode is paused by Admin.", 403);

    const minW = Number(cfg.minWithdrawInr ?? 100);
    const maxW = Number(cfg.maxWithdrawInr ?? 25000);
    if (amountInr < minW || amountInr > maxW) {
      return jsonErr(`Withdrawal must be between ₹${minW} and ₹${maxW}`, 400);
    }
    if (method === "UPI" && !upiId.includes("@")) {
      return jsonErr("Enter a valid UPI ID (e.g. name@okaxis)", 400);
    }
    if (method === "BANK" && (bankAccount.length < 8 || bankIfsc.length < 8)) {
      return jsonErr("Enter valid Bank Account Number & IFSC Code", 400);
    }

    const player = await db.collection("players").findOne({ playerId });
    if (!player) return jsonErr("Player account not found", 404);
    if (cfg.kycRequiredForWithdraw && player.kycStatus !== "VERIFIED") {
      return jsonErr("KYC Verification is required before withdrawing! Submit KYC first.", 403);
    }
    const winnings = Number(player.cashWinnings || 0);
    if (winnings < amountInr) {
      return jsonErr(`Insufficient Withdrawable Winnings (Available: ₹${winnings})`, 400);
    }

    const now = new Date();
    const reqId = "WDR" + Date.now() + Math.floor(100 + Math.random() * 899);

    // Compliance: Auto-TDS Calculation (when enabled in Super Admin) + Risk Scoring!
    const tdsEnabled = Boolean(cfg.tdsEnabled);
    const tdsPct = Number(cfg.tdsPercent ?? 30);
    const tdsDeductedInr = tdsEnabled ? Math.round(((amountInr * tdsPct) / 100) * 100) / 100 : 0;
    const netPayableInr = Math.max(0, Math.round((amountInr - tdsDeductedInr) * 100) / 100);
    const tdsReceiptId = tdsEnabled ? "TDS" + Date.now().toString().slice(-7) : "";

    const acctAgeHrs = player.createdAt ? (Date.now() - new Date(player.createdAt).getTime()) / 3600000 : 999;
    let riskLevel = "LOW";
    let riskReason = "";
    if (acctAgeHrs < 24 && amountInr >= 500) {
      riskLevel = "HIGH";
      riskReason = `New account (${acctAgeHrs.toFixed(1)}h old) withdrawing ₹${amountInr}`;
    } else if (player.kycStatus !== "VERIFIED" && amountInr >= 1000) {
      riskLevel = "HIGH";
      riskReason = `Unverified KYC requesting ₹${amountInr}`;
    } else if (amountInr >= 2500) {
      riskLevel = "MEDIUM";
      riskReason = `High-roller payout ₹${amountInr}`;
    }

    if (riskLevel === "HIGH") {
      await db.collection("fraud_alerts").insertOne({
        type: "HIGH_RISK_WITHDRAWAL",
        severity: "HIGH",
        playerId,
        playerName,
        details: `${reqId}: ${riskReason}`,
        createdAt: now
      });
    }

    // Deduct immediately into Escrow
    const updatedPlayer = await db.collection("players").findOneAndUpdate(
      { playerId, cashWinnings: { $gte: amountInr } },
      { $inc: { cashWinnings: -amountInr }, $set: { updatedAt: now } },
      { returnDocument: "after" }
    );
    if (!updatedPlayer) return jsonErr("Insufficient Winnings Balance", 400);

    const doc = {
      reqId,
      playerId,
      playerName,
      amountInr,
      tdsDeductedInr,
      netPayableInr,
      tdsReceiptId,
      riskLevel,
      riskReason,
      method,
      upiId,
      bankAccount,
      bankIfsc,
      accountHolder,
      status: "PENDING",
      payoutUtr: "",
      adminNote: "",
      createdAt: now,
      processedAt: null
    };
    await db.collection("withdraw_requests").insertOne(doc);

    await db.collection("wallet_transactions").insertOne({
      txnId: "TXN" + Date.now(),
      playerId,
      playerName,
      type: "WITHDRAW",
      amountInr: -amountInr,
      bucket: "WINNINGS",
      rakeInr: 0,
      note: `Withdraw ₹${amountInr}${tdsDeductedInr > 0 ? ` (TDS ₹${tdsDeductedInr} • Net ₹${netPayableInr} • ${tdsReceiptId})` : ""} to ${method === "UPI" ? upiId : `Bank ${bankAccount.slice(-4)}`} (Pending)`,
      status: "PENDING",
      createdAt: now
    });

    return jsonOk({ ok: true, withdrawal: doc, player: updatedPlayer });
  } catch (err) {
    return jsonErr(err.message || "Failed to request withdrawal");
  }
}

export async function PATCH(req) {
  try {
    const body = await req.json();
    const { reqId, action, payoutUtr = "", adminNote = "", source = "WEB_ADMIN" } = body;
    if (!reqId || !["APPROVE", "REJECT"].includes(action)) {
      return jsonErr("reqId and action (APPROVE/REJECT) required", 400);
    }

    const db = await getDb();
    const wdr = await db.collection("withdraw_requests").findOne({ reqId });
    if (!wdr) return jsonErr("Withdrawal request not found", 404);
    if (wdr.status !== "PENDING") return jsonErr(`Already processed (${wdr.status})`, 400);

    const now = new Date();
    const newStatus = action === "APPROVE" ? "APPROVED" : "REJECTED";
    await db.collection("withdraw_requests").updateOne(
      { reqId },
      { $set: { status: newStatus, payoutUtr, adminNote, processedAt: now } }
    );

    let player = null;
    if (action === "REJECT") {
      // Refund Winnings balance atomically!
      player = await db.collection("players").findOneAndUpdate(
        { playerId: wdr.playerId },
        { $inc: { cashWinnings: Number(wdr.amountInr) }, $set: { updatedAt: now } },
        { returnDocument: "after" }
      );
      await db.collection("wallet_transactions").insertOne({
        txnId: "TXN" + Date.now(),
        playerId: wdr.playerId,
        playerName: wdr.playerName,
        type: "WITHDRAW_REFUND",
        amountInr: Number(wdr.amountInr),
        bucket: "WINNINGS",
        rakeInr: 0,
        note: `↩️ Withdrawal Rejected & Refunded (${adminNote || "Verification failed"})`,
        status: "SUCCESS",
        createdAt: now
      });
    } else {
      await db.collection("wallet_transactions").insertOne({
        txnId: "TXN" + Date.now(),
        playerId: wdr.playerId,
        playerName: wdr.playerName,
        type: "WITHDRAW",
        amountInr: 0,
        bucket: "WINNINGS",
        rakeInr: 0,
        note: `✅ Paid ₹${wdr.amountInr} • Payout UTR: ${payoutUtr || "UPI_PAID"}`,
        status: "SUCCESS",
        createdAt: now
      });
      player = await db.collection("players").findOne({ playerId: wdr.playerId });
    }

    await db.collection("audit_logs").insertOne({
      source,
      action: `WITHDRAW_${newStatus}`,
      details: `${reqId} • ${wdr.playerName} • ₹${wdr.amountInr} • ${wdr.method} • UTR=${payoutUtr}`,
      createdAt: now
    });

    return jsonOk({ ok: true, status: newStatus, player });
  } catch (err) {
    return jsonErr(err.message || "Failed to process withdrawal");
  }
}
