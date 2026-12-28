import { getDb, jsonOk, jsonErr, CORS_HEADERS } from "../../../lib/mongodb";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(req) {
  try {
    const { searchParams } = new URL(req.url);
    const playerId = (searchParams.get("playerId") || "").trim();
    const db = await getDb();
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
    const playerId = (body.playerId || "").trim();
    const playerName = (body.playerName || playerId).trim();
    const category = (body.category || "OTHER").toUpperCase();
    const refCode = (body.refCode || "").trim();
    const subject = (body.subject || `${category} Help`).trim();
    const message = (body.message || "").trim();

    if (!playerId || message.length < 3) return jsonErr("Enter your issue message", 400);

    const db = await getDb();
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
    const ticketId = (body.ticketId || "").trim();
    const action = (body.action || "REPLY").toUpperCase();
    const sender = (body.sender || "ADMIN").toUpperCase();
    const text = (body.text || "").trim();

    if (!ticketId) return jsonErr("ticketId required", 400);
    const db = await getDb();
    const col = db.collection("support_tickets");
    const ticket = await col.findOne({ ticketId });
    if (!ticket) return jsonErr("Ticket not found", 404);

    const now = new Date();

    if (action === "REPLY") {
      if (!text) return jsonErr("Reply text required", 400);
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
      const refundInr = Math.max(0, Number(body.refundInr) || 0);
      const refundCoins = Math.max(0, Number(body.refundCoins) || 0);
      if (refundInr <= 0 && refundCoins <= 0) return jsonErr("Specify refundInr or refundCoins", 400);

      let grant = null;
      const incFields = {};
      if (refundInr > 0) incFields.cashDeposit = refundInr;
      if (refundCoins > 0) incFields.coins = refundCoins;
      const playerUpdate = { $inc: incFields, $set: { updatedAt: now } };
      if (refundCoins > 0) {
        grant = {
          grantId: "SUP" + Date.now() + "_" + Math.floor(100 + Math.random() * 899),
          coinsDelta: refundCoins,
          diamondsDelta: 0,
          note: `Support Ticket ${ticketId} Refund`,
          createdAt: now.toISOString()
        };
        playerUpdate.$push = { pendingGrants: grant };
      }
      await db.collection("players").updateOne({ playerId: ticket.playerId }, playerUpdate, { upsert: true });

      if (refundInr > 0) {
        await db.collection("wallet_transactions").insertOne({
          txnId: "SUPR" + Date.now(),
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

      const replyNote =
        text ||
        `✅ Refund processed: ${refundInr > 0 ? `₹${refundInr} Cash ` : ""}${refundCoins > 0 ? `+${refundCoins} Coins` : ""}`.trim();
      await col.updateOne(
        { ticketId },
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
        }
      );
      await db.collection("audit_logs").insertOne({
        source: "WEB_ADMIN",
        action: "SUPPORT_REFUND",
        details: `${ticketId} (${ticket.playerName}): ₹${refundInr}, ${refundCoins} coins`,
        createdAt: now
      });
      const fresh = await col.findOne({ ticketId });
      return jsonOk({ ok: true, ticket: fresh, grant });
    }

    return jsonErr("Unknown support action", 400);
  } catch (err) {
    return jsonErr(err.message || "Support ticket update failed");
  }
}
