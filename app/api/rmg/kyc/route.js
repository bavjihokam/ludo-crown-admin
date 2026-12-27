import { getDb, jsonOk, jsonErr, CORS_HEADERS } from "../../../../lib/mongodb";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(req) {
  try {
    const { searchParams } = new URL(req.url);
    const playerId = searchParams.get("playerId");
    const db = await getDb();
    const filter = playerId ? { playerId } : {};
    const kycs = await db
      .collection("kyc_requests")
      .find(filter)
      .sort({ submittedAt: -1 })
      .limit(100)
      .toArray();
    return jsonOk({ ok: true, kycs });
  } catch (err) {
    return jsonErr(err.message || "Failed to load KYC list");
  }
}

export async function POST(req) {
  try {
    const body = await req.json();
    const playerId = (body.playerId || body.playerName || "Player 1").trim();
    const playerName = (body.playerName || playerId).trim();
    const fullName = (body.fullName || "").trim();
    const panNumber = (body.panNumber || "").trim().toUpperCase();
    const aadhaarLast4 = (body.aadhaarLast4 || "").replace(/\D/g, "").slice(-4);
    const upiId = (body.upiId || "").trim();
    const bankAccount = (body.bankAccount || "").trim();
    const ifscCode = (body.ifscCode || "").trim().toUpperCase();

    if (fullName.length < 3) return jsonErr("Enter your legal full name", 400);
    if (panNumber.length !== 10) return jsonErr("PAN must be 10 characters (e.g. ABCDE1234F)", 400);
    if (aadhaarLast4.length !== 4) return jsonErr("Enter Aadhaar last 4 digits", 400);

    const db = await getDb();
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
    const body = await req.json();
    const { playerId, action, adminNote = "", source = "WEB_ADMIN" } = body;
    if (!playerId || !["VERIFY", "REJECT"].includes(action)) {
      return jsonErr("playerId and action (VERIFY/REJECT) required", 400);
    }

    const db = await getDb();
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

    return jsonOk({ ok: true, status, player });
  } catch (err) {
    return jsonErr(err.message || "Failed to review KYC");
  }
}
