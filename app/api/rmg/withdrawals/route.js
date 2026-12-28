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
    const withdrawals = await db
      .collection("withdraw_requests")
      .find(filter)
      .sort({ createdAt: -1 })
      .limit(150)
      .toArray();
    return jsonOk({ ok: true, withdrawals });
  } catch (err) {
    return jsonErr(err.message || "Failed to fetch withdrawals");
  }
}

export async function POST(req) {
  try {
    const body = await req.json();
    const playerId = asSafeString(body.playerId || body.playerName, 128);
    const playerName = asSafeString(body.playerName || playerId, 64);
    const amountInr = Math.round(asFiniteNumber(body.amountInr, 0));
    const method = body.method === "BANK" ? "BANK" : "UPI";
    const upiId = asSafeString(body.upiId, 80);
    const bankAccount = asSafeString(body.bankAccount, 24).replace(/\s+/g, "");
    const bankIfsc = asSafeString(body.bankIfsc, 16).toUpperCase();
    const accountHolder = asSafeString(body.accountHolder, 64);

    if (!playerId) return jsonErr("playerId required", 400);

    const db = await getDb();
    const access = await verifyPlayerAccess(req, playerId, db);
    if (!access.ok) return access.response;

    const rawCfg = await db.collection("admin_config").findOne({ _id: "global_live_config" });
    const cfg = { ...DEFAULT_ADMIN_CONFIG, ...(rawCfg || {}) };
    if (cfg.rmgEnabled === false) return jsonErr("Real Money Cash Mode is paused by Admin.", 403);

    const minW = Number(cfg.minWithdrawInr ?? 100);
    const maxW = Number(cfg.maxWithdrawInr ?? 25000);
    if (amountInr < minW || amountInr > maxW) {
      return jsonErr(`Withdrawal must be between ₹${minW} and ₹${maxW}`, 400);
    }
    if (method === "UPI" && !/^[a-zA-Z0-9._-]{2,}@[a-zA-Z0-9]{2,}$/.test(upiId)) {
      return jsonErr("Enter a valid UPI ID (e.g. name@okaxis)", 400);
    }
    if (method === "BANK") {
      if (!/^\d{9,18}$/.test(bankAccount)) return jsonErr("Enter a valid 9-18 digit Bank Account Number", 400);
      if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(bankIfsc)) return jsonErr("Enter a valid 11-char IFSC Code (e.g. SBIN0001234)", 400);
      if (accountHolder.length < 2) return jsonErr("Enter Bank Account Holder Name", 400);
    }

    const player = await db.collection("players").findOne({ playerId });
    if (!player) return jsonErr("Player account not found", 404);
    if (player.banned) return jsonErr("Account suspended by Super Admin", 403);
    if (cfg.kycRequiredForWithdraw && player.kycStatus !== "VERIFIED") {
      return jsonErr("KYC Verification is required before withdrawing! Submit KYC first.", 403);
    }

    const now = new Date();
    const reqId = "WDR" + Date.now() + Math.floor(100 + Math.random() * 899);

    const tdsEnabled = Boolean(cfg.tdsEnabled);
    const tdsPct = Math.min(50, Math.max(0, asFiniteNumber(cfg.tdsPercent, 30)));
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

    // ATOMIC conditional balance deduction into Escrow
    const updatedPlayer = await db.collection("players").findOneAndUpdate(
      { playerId, banned: { $ne: true }, cashWinnings: { $gte: amountInr } },
      { $inc: { cashWinnings: -amountInr }, $set: { updatedAt: now } },
      { returnDocument: "after" }
    );
    if (!updatedPlayer) {
      return jsonErr(`Insufficient Withdrawable Winnings (Available: ₹${Number(player.cashWinnings || 0)})`, 400);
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
      accountHolder: accountHolder || playerName,
      status: "PENDING",
      payoutUtr: "",
      adminNote: "",
      createdAt: now,
      processedAt: null
    };
    await db.collection("withdraw_requests").insertOne(doc);

    await db.collection("wallet_transactions").insertOne({
      txnId: "TXN_" + reqId,
      reqId,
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

    return jsonOk({ ok: true, withdrawal: doc, player: sanitizePlayer(updatedPlayer) });
  } catch (err) {
    return jsonErr(err.message || "Failed to request withdrawal");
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
    const payoutUtr = asSafeString(body.payoutUtr, 64);
    const adminNote = asSafeString(body.adminNote, 200);
    const source = asSafeString(body.source || "WEB_ADMIN", 32);

    if (!reqId || !["APPROVE", "REJECT"].includes(action)) {
      return jsonErr("reqId and action (APPROVE/REJECT) required", 400);
    }

    const now = new Date();
    const newStatus = action === "APPROVE" ? "APPROVED" : "REJECTED";

    // ATOMIC PENDING -> APPROVED/REJECTED transition (ZERO double-refund race!)
    const wdr = await db.collection("withdraw_requests").findOneAndUpdate(
      { reqId, status: "PENDING" },
      { $set: { status: newStatus, payoutUtr, adminNote, processedAt: now } },
      { returnDocument: "before" }
    );
    if (!wdr) return jsonErr("Withdrawal request not found or already processed", 409);

    let player = null;
    if (action === "REJECT") {
      player = await db.collection("players").findOneAndUpdate(
        { playerId: wdr.playerId },
        { $inc: { cashWinnings: Number(wdr.amountInr) }, $set: { updatedAt: now } },
        { returnDocument: "after" }
      );
      await db.collection("wallet_transactions").updateOne(
        { reqId, status: "PENDING" },
        { $set: { status: "REJECTED", updatedAt: now } }
      );
      await db.collection("wallet_transactions").insertOne({
        txnId: "TXN_" + reqId + "_REF",
        reqId,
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
      const updRes = await db.collection("wallet_transactions").updateOne(
        { reqId, status: "PENDING" },
        {
          $set: {
            status: "SUCCESS",
            note: `✅ Paid ₹${wdr.amountInr} • Payout UTR: ${payoutUtr || "UPI_PAID"}`,
            updatedAt: now
          }
        }
      );
      if (!updRes.matchedCount) {
        await db.collection("wallet_transactions").insertOne({
          txnId: "TXN_" + reqId + "_OK",
          reqId,
          playerId: wdr.playerId,
          playerName: wdr.playerName,
          type: "WITHDRAW",
          amountInr: -Number(wdr.amountInr),
          bucket: "WINNINGS",
          rakeInr: 0,
          note: `✅ Paid ₹${wdr.amountInr} • Payout UTR: ${payoutUtr || "UPI_PAID"}`,
          status: "SUCCESS",
          createdAt: now
        });
      }
      player = await db.collection("players").findOne({ playerId: wdr.playerId });
    }

    await db.collection("audit_logs").insertOne({
      source,
      action: `WITHDRAW_${newStatus}`,
      details: `${reqId} • ${wdr.playerName} • ₹${wdr.amountInr} • ${wdr.method} • UTR=${payoutUtr}`,
      createdAt: now
    });

    return jsonOk({ ok: true, status: newStatus, player: sanitizePlayer(player) });
  } catch (err) {
    return jsonErr(err.message || "Failed to process withdrawal");
  }
}
