import { getDb, jsonOk, jsonErr, CORS_HEADERS, asSafeString, asFiniteNumber } from "../../../lib/mongodb";
import { requireAdmin, verifyPlayerAccess } from "../../../lib/auth-token";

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
    const tickets = await db
      .collection("support_tickets")
      .find(filter)
      .sort({ updatedAt: -1 })
      .limit(80)
      .toArray();
    return jsonOk({ ok: true, tickets });
  } catch (err) {
    return jsonErr(err.message || "Failed to load tickets");
  }
}

export async function POST(req) {
  try {
    const body = await req.json();
    const playerId = asSafeString(body.playerId, 128);
    const playerName = asSafeString(body.playerName || playerId, 64);
    const category = asSafeString(body.category || "OTHER", 24).toUpperCase();
    const refCode = asSafeString(body.refCode, 64);
    const subject = asSafeString(body.subject || `${category} Help`, 100);
    const message = asSafeString(body.message, 500);

    if (!playerId || message.length < 3) return jsonErr("Enter your issue message", 400);

    const db = await getDb();
    const access = await verifyPlayerAccess(req, playerId, db);
    if (!access.ok) return access.response;

    const now = new Date();
    const ticketId = "TKT" + Date.now().toString().slice(-6) + Math.floor(10 + Math.random() * 89);

    const doc = {
      ticketId,
      playerId,
      playerName,
      category,
      refCode,
      subject,
      status: "OPEN",
      messages: [
        {
          sender: "PLAYER",
          senderName: playerName,
          text: message,
          createdAt: now.toISOString()
        }
      ],
      refundedInr: 0,
      createdAt: now,
      updatedAt: now
    };
    await db.collection("support_tickets").insertOne(doc);
    return jsonOk({ ok: true, ticket: doc });
  } catch (err) {
    return jsonErr(err.message || "Failed to create support ticket");
  }
}

export async function PATCH(req) {
  try {
    const body = await req.json();
    const ticketId = asSafeString(body.ticketId, 64);
    const action = asSafeString(body.action || "REPLY", 24).toUpperCase();
    const sender = asSafeString(body.sender || "ADMIN", 20).toUpperCase();
    const text = asSafeString(body.text, 500);

    if (!ticketId) return jsonErr("ticketId required", 400);
    const db = await getDb();
    const col = db.collection("support_tickets");
    const ticket = await col.findOne({ ticketId });
    if (!ticket) return jsonErr("Ticket not found", 404);

    const now = new Date();

    if (action === "REPLY") {
      if (!text) return jsonErr("Reply text required", 400);
      if (sender === "ADMIN") {
        const denied = await requireAdmin(req, db);
        if (denied) return denied;
      } else {
        const access = await verifyPlayerAccess(req, ticket.playerId, db);
        if (!access.ok) return access.response;
      }

      const msg = {
        sender,
        senderName: sender === "ADMIN" ? "🛡️ Super Admin Support" : ticket.playerName,
        text,
        createdAt: now.toISOString()
      };
      await col.updateOne(
        { ticketId },
        {
          $push: { messages: msg },
          $set: { status: sender === "ADMIN" ? "REPLIED" : "OPEN", updatedAt: now }
        }
      );
      const fresh = await col.findOne({ ticketId });
      return jsonOk({ ok: true, ticket: fresh });
    }

    if (action === "RESOLVE" || action === "CLOSE") {
      const denied = await requireAdmin(req, db);
      if (denied) return denied;
      const closeMsg = text
        ? { sender: "ADMIN", senderName: "🛡️ Super Admin Support", text, createdAt: now.toISOString() }
        : null;
      const ops = { $set: { status: "RESOLVED", updatedAt: now } };
      if (closeMsg) ops.$push = { messages: closeMsg };
      await col.updateOne({ ticketId }, ops);
      const fresh = await col.findOne({ ticketId });
      return jsonOk({ ok: true, ticket: fresh });
    }

    if (action === "ADMIN_REFUND") {
      const denied = await requireAdmin(req, db);
      if (denied) return denied;

      const refundInr = Math.max(0, Math.round(asFiniteNumber(body.refundInr, 0) * 100) / 100);
      const refundCoins = Math.max(0, Math.round(asFiniteNumber(body.refundCoins, 0)));
      if (refundInr <= 0 && refundCoins <= 0) return jsonErr("Specify valid refundInr or refundCoins", 400);

      // ATOMIC guard: prevent double-refunding an already RESOLVED ticket!
      const replyNote =
        text ||
        `✅ Refund processed: ${refundInr > 0 ? `₹${refundInr} Cash ` : ""}${refundCoins > 0 ? `+${refundCoins} Coins` : ""}`.trim();
      const lockedTicket = await col.findOneAndUpdate(
        { ticketId, status: { $ne: "RESOLVED" } },
        {
          $inc: { refundedInr: refundInr },
          $set: { status: "RESOLVED", updatedAt: now },
          $push: {
            messages: {
              sender: "ADMIN",
              senderName: "🛡️ Super Admin Support",
              text: replyNote,
              createdAt: now.toISOString()
            }
          }
        },
        { returnDocument: "after" }
      );
      if (!lockedTicket) return jsonErr("Ticket already resolved / refunded!", 409);

      let grant = null;
      const incFields = {};
      if (refundInr > 0) incFields.cashDeposit = refundInr;
      if (refundCoins > 0) incFields.coins = refundCoins;
      const playerUpdate = { $inc: incFields, $set: { updatedAt: now } };
      if (refundCoins > 0) {
        grant = {
          grantId: "SUP" + Date.now() + "_" + Math.floor(100 + Math.random() * 899),
          mode: "DELTA",
          coinsDelta: refundCoins,
          diamondsDelta: 0,
          note: `Support Ticket ${ticketId} Refund`,
          createdAt: now.toISOString()
        };
        playerUpdate.$push = { pendingGrants: grant };
      }
      await db.collection("players").updateOne({ playerId: ticket.playerId }, playerUpdate);

      if (refundInr > 0) {
        await db.collection("wallet_transactions").insertOne({
          txnId: "SUPR" + Date.now() + "_" + Math.floor(10 + Math.random() * 89),
          playerId: ticket.playerId,
          playerName: ticket.playerName,
          type: "SUPPORT_REFUND",
          amountInr: refundInr,
          bucket: "DEPOSIT",
          rakeInr: 0,
          note: `🎧 Support Refund (${ticketId})${text ? " • " + text : ""}`,
          status: "SUCCESS",
          createdAt: now
        });
      }

      await db.collection("audit_logs").insertOne({
        source: "WEB_ADMIN",
        action: "SUPPORT_REFUND",
        details: `${ticketId} (${ticket.playerName}): ₹${refundInr}, ${refundCoins} coins`,
        createdAt: now
      });
      return jsonOk({ ok: true, ticket: lockedTicket, grant });
    }

    return jsonErr("Unknown support action", 400);
  } catch (err) {
    return jsonErr(err.message || "Support ticket update failed");
  }
}
