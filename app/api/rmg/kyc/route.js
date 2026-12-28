import { getDb, jsonOk, jsonErr, CORS_HEADERS, sanitizePlayer, asSafeString } from "../../../../lib/mongodb";
import { requireAdmin, verifyPlayerAccess } from "../../../../lib/auth-token";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(req) {
  try {
    const db = await getDb();
    const { searchParams } = new URL(req.url);
    const playerId = asSafeString(searchParams.get("playerId"), 128);
    if (playerId) {
      const access = await verifyPlayerAccess(req, playerId, db);
      if (!access.ok) return access.response;
    } else {
      const denied = await requireAdmin(req, db);
      if (denied) return denied;
    }

    const filter = playerId ? { playerId } : {};
    const kycs = await db
      .collection("kyc_requests")
      .find(filter)
      .sort({ submittedAt: -1 })
      .limit(150)
      .toArray();
    return jsonOk({ ok: true, kycs });
  } catch (err) {
    return jsonErr(err.message || "Failed to load KYC list");
  }
}

export async function POST(req) {
  try {
    const body = await req.json();
    const playerId = asSafeString(body.playerId || body.playerName, 128);
    const playerName = asSafeString(body.playerName || playerId, 64);
    const fullName = asSafeString(body.fullName, 80);
    const panNumber = asSafeString(body.panNumber, 12).toUpperCase();
    const aadhaarLast4 = asSafeString(body.aadhaarLast4, 16).replace(/\D/g, "").slice(-4);
    const upiId = asSafeString(body.upiId, 80);
    const bankAccount = asSafeString(body.bankAccount, 24).replace(/\s+/g, "");
    const ifscCode = asSafeString(body.ifscCode, 16).toUpperCase();

    if (!playerId) return jsonErr("playerId required", 400);
    if (fullName.length < 3) return jsonErr("Enter your legal full name", 400);
    if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(panNumber)) {
      return jsonErr("Enter a valid 10-char PAN (e.g. ABCDE1234F)", 400);
    }
    if (aadhaarLast4.length !== 4) return jsonErr("Enter Aadhaar last 4 digits", 400);
    if (!upiId && !bankAccount) return jsonErr("Provide at least your UPI ID or Bank Account", 400);
    if (upiId && !/^[a-zA-Z0-9._-]{2,}@[a-zA-Z0-9]{2,}$/.test(upiId)) {
      return jsonErr("Enter a valid UPI ID (e.g. name@okaxis)", 400);
    }
    if (bankAccount && (!/^\d{9,18}$/.test(bankAccount) || !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifscCode))) {
      return jsonErr("Enter valid Bank Account Number (9-18 digits) and 11-char IFSC", 400);
    }

    const db = await getDb();
    const access = await verifyPlayerAccess(req, playerId, db);
    if (!access.ok) return access.response;

    const existingPlayer = await db.collection("players").findOne({ playerId });
    if (existingPlayer?.banned) return jsonErr("Account suspended by Super Admin", 403);
    if (existingPlayer?.kycStatus === "VERIFIED") {
      return jsonErr("Your KYC is already VERIFIED!", 409);
    }
    const existingKyc = await db.collection("kyc_requests").findOne({ playerId });
    if (existingKyc?.status === "VERIFIED" || existingKyc?.status === "PENDING") {
      return jsonErr(`KYC is already ${existingKyc.status}. Wait for Admin review.`, 409);
    }

    const now = new Date();
    const doc = {
      playerId,
      playerName,
      fullName,
      panNumber,
      aadhaarLast4,
      upiId,
      bankAccount,
      ifscCode,
      status: "PENDING",
      adminNote: "",
      submittedAt: now,
      reviewedAt: null
    };

    await db.collection("kyc_requests").replaceOne({ playerId }, doc, { upsert: true });
    await db.collection("players").updateOne(
      { playerId },
      {
        $set: {
          kycStatus: "PENDING",
          kycFullName: fullName,
          kycPan: panNumber,
          kycAadhaarLast4: aadhaarLast4,
          kycUpiId: upiId,
          updatedAt: now
        }
      },
      { upsert: true }
    );

    return jsonOk({ ok: true, kyc: doc });
  } catch (err) {
    return jsonErr(err.message || "Failed to submit KYC");
  }
}

export async function PATCH(req) {
  try {
    const db = await getDb();
    const denied = await requireAdmin(req, db);
    if (denied) return denied;

    const body = await req.json();
    const playerId = asSafeString(body.playerId, 128);
    const action = asSafeString(body.action, 20).toUpperCase();
    const adminNote = asSafeString(body.adminNote, 200);
    const source = asSafeString(body.source || "WEB_ADMIN", 32);

    if (!playerId || !["VERIFY", "REJECT"].includes(action)) {
      return jsonErr("playerId and action (VERIFY/REJECT) required", 400);
    }

    const now = new Date();
    const status = action === "VERIFY" ? "VERIFIED" : "REJECTED";

    await db.collection("kyc_requests").updateOne(
      { playerId },
      { $set: { status, adminNote, reviewedAt: now } }
    );
    const player = await db.collection("players").findOneAndUpdate(
      { playerId },
      { $set: { kycStatus: status, kycRejectReason: action === "REJECT" ? adminNote : "", updatedAt: now } },
      { returnDocument: "after" }
    );
    await db.collection("audit_logs").insertOne({
      source,
      action: `KYC_${status}`,
      details: `${playerId} • ${adminNote || "Reviewed"}`,
      createdAt: now
    });

    return jsonOk({ ok: true, status, player: sanitizePlayer(player) });
  } catch (err) {
    return jsonErr(err.message || "Failed to review KYC");
  }
}
