import { getDb, jsonOk, jsonErr, CORS_HEADERS, asSafeString } from "../../../lib/mongodb";
import { verifyPlayerAccess } from "../../../lib/auth-token";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

function makePairKey(a, b) {
  return [String(a).trim(), String(b).trim()].sort().join("::");
}

export async function GET(req) {
  try {
    const { searchParams } = new URL(req.url);
    const playerId = asSafeString(searchParams.get("playerId"), 128);
    const peerId = asSafeString(searchParams.get("peerId"), 128);
    const search = asSafeString(searchParams.get("search"), 64);

    if (!playerId) return jsonErr("playerId required", 400);
    const db = await getDb();
    const access = await verifyPlayerAccess(req, playerId, db);
    if (!access.ok) return access.response;

    const nowMs = Date.now();
    await db.collection("players").updateOne({ playerId }, { $set: { lastActiveAt: new Date() } });

    // Fetch MOST RECENT 80 DM messages (sort -1 then reverse!) so chat NEVER freezes past 80 msgs!
    if (peerId) {
      const pairKey = makePairKey(playerId, peerId);
      const latest = await db
        .collection("chat_messages")
        .find({ pairKey })
        .sort({ createdAt: -1 })
        .limit(80)
        .toArray();
      return jsonOk({ ok: true, pairKey, messages: latest.reverse() });
    }

    const links = await db
      .collection("friendships")
      .find({ $or: [{ fromId: playerId }, { toId: playerId }] })
      .sort({ updatedAt: -1 })
      .limit(100)
      .toArray();

    const peerIds = Array.from(new Set(links.map((l) => (l.fromId === playerId ? l.toId : l.fromId))));
    const peerDocs = peerIds.length
      ? await db
          .collection("players")
          .find({ playerId: { $in: peerIds } })
          .project({ playerId: 1, userCode: 1, name: 1, equippedAvatarId: 1, level: 1, lastActiveAt: 1, updatedAt: 1 })
          .toArray()
      : [];
    const peerMap = new Map(peerDocs.map((p) => [p.playerId, p]));

    const friends = [];
    const incomingRequests = [];
    const outgoingRequests = [];

    for (const l of links) {
      const otherId = l.fromId === playerId ? l.toId : l.fromId;
      const p = peerMap.get(otherId);
      const lastSeen = p?.lastActiveAt || p?.updatedAt || 0;
      const isOnline = nowMs - new Date(lastSeen).getTime() <= 120_000;
      const item = {
        id: otherId,
        playerId: otherId,
        userCode: p?.userCode || "",
        name: p?.name || otherId,
        avatarEmoji: p?.equippedAvatarId === "queen_crown" ? "👸" : p?.equippedAvatarId === "tiger" ? "🐯" : "🤴",
        level: Number(p?.level || 1),
        online: isOnline,
        lastMessage: l.lastMessage || "Say hi or invite to a Ludo match! 🎲",
        status: l.status
      };
      if (l.status === "ACCEPTED") friends.push(item);
      else if (l.status === "PENDING" && l.toId === playerId) incomingRequests.push(item);
      else if (l.status === "PENDING" && l.fromId === playerId) outgoingRequests.push(item);
    }

    // Real MongoDB Player Search (by Name or LC-XXXXX User Code — never exposes banned players)
    let searchResults = [];
    if (search.length >= 2) {
      const rx = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      const found = await db
        .collection("players")
        .find({
          playerId: { $ne: playerId },
          banned: { $ne: true },
          $or: [{ name: rx }, { userCode: rx }]
        })
        .project({ playerId: 1, userCode: 1, name: 1, level: 1, gamesWon: 1, lastActiveAt: 1, updatedAt: 1 })
        .limit(15)
        .toArray();
      searchResults = found.map((p) => ({
        playerId: p.playerId,
        userCode: p.userCode || "",
        name: p.name || "Player",
        level: Number(p.level || 1),
        gamesWon: Number(p.gamesWon || 0),
        online: nowMs - new Date(p.lastActiveAt || p.updatedAt || 0).getTime() <= 120_000
      }));
    }

    return jsonOk({ ok: true, friends, incomingRequests, outgoingRequests, searchResults });
  } catch (err) {
    return jsonErr(err.message || "Failed to load social data");
  }
}

export async function POST(req) {
  try {
    const body = await req.json();
    const action = asSafeString(body.action, 24).toUpperCase();
    const db = await getDb();
    const now = new Date();

    if (action === "SEND_REQUEST") {
      const fromId = asSafeString(body.fromId, 128);
      const targetQuery = asSafeString(body.target || body.toId, 128);
      if (!fromId || !targetQuery) return jsonErr("fromId and target required", 400);

      const access = await verifyPlayerAccess(req, fromId, db);
      if (!access.ok) return access.response;

      const target = await db.collection("players").findOne({
        $or: [
          { playerId: targetQuery },
          { userCode: targetQuery.toUpperCase() },
          { name: new RegExp(`^${targetQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") }
        ]
      });
      if (!target) return jsonErr(`Player "${targetQuery}" not found! Search by exact Name or LC-ID.`, 404);
      if (target.playerId === fromId) return jsonErr("You cannot add yourself!", 400);

      const pairKey = makePairKey(fromId, target.playerId);
      const existing = await db.collection("friendships").findOne({ pairKey });
      if (existing?.status === "ACCEPTED") return jsonOk({ ok: true, message: `Already friends with ${target.name}!` });

      // Fix: if target ALREADY sent a pending request to caller, auto-accept it!
      if (existing?.status === "PENDING" && existing.fromId === target.playerId && existing.toId === fromId) {
        await db.collection("friendships").updateOne(
          { pairKey },
          { $set: { status: "ACCEPTED", lastMessage: "You are now friends! Tap to chat or invite 🎲", updatedAt: now } }
        );
        return jsonOk({ ok: true, status: "ACCEPTED", message: `You and ${target.name} are now friends!` });
      }

      await db.collection("friendships").updateOne(
        { pairKey },
        {
          $set: {
            pairKey,
            fromId,
            toId: target.playerId,
            status: "PENDING",
            lastMessage: "Friend request sent 🤝",
            updatedAt: now
          },
          $setOnInsert: { createdAt: now }
        },
        { upsert: true }
      );
      return jsonOk({ ok: true, message: `Friend request sent to ${target.name}!` });
    }

    if (action === "SEND_MESSAGE") {
      const fromId = asSafeString(body.fromId, 128);
      const fromName = asSafeString(body.fromName || fromId, 64);
      const toId = asSafeString(body.toId, 128);
      const text = asSafeString(body.text, 400);
      const inviteRoomCode = asSafeString(body.inviteRoomCode, 32).toUpperCase();
      const inviteModeLabel = asSafeString(body.inviteModeLabel, 48);

      if (!fromId || !toId || (!text && !inviteRoomCode)) {
        return jsonErr("fromId, toId, and text/invite required", 400);
      }
      const access = await verifyPlayerAccess(req, fromId, db);
      if (!access.ok) return access.response;

      const senderDoc = await db.collection("players").findOne({ playerId: fromId });
      if (senderDoc?.muted || senderDoc?.banned) return jsonErr("Messaging is disabled for your account", 403);

      const pairKey = makePairKey(fromId, toId);
      const link = await db.collection("friendships").findOne({ pairKey, status: "ACCEPTED" });
      if (!link) return jsonErr("You can only message accepted friends", 403);

      const msgDoc = {
        msgId: "MSG" + Date.now() + "_" + Math.floor(100 + Math.random() * 899),
        pairKey,
        fromId,
        fromName,
        toId,
        text: text || `🎲 Join my ${inviteModeLabel || "Ludo"} Room: ${inviteRoomCode}`,
        inviteRoomCode,
        inviteModeLabel,
        createdAt: now
      };
      await db.collection("chat_messages").insertOne(msgDoc);
      await db.collection("friendships").updateOne(
        { pairKey },
        { $set: { lastMessage: msgDoc.text.slice(0, 60), updatedAt: now } }
      );
      return jsonOk({ ok: true, message: msgDoc });
    }

    return jsonErr("Unknown social action", 400);
  } catch (err) {
    return jsonErr(err.message || "Social action failed");
  }
}

export async function PATCH(req) {
  try {
    const body = await req.json();
    const action = asSafeString(body.action, 24).toUpperCase();
    const playerId = asSafeString(body.playerId, 128);
    const peerId = asSafeString(body.peerId, 128);
    if (!playerId || !peerId) return jsonErr("playerId and peerId required", 400);

    const db = await getDb();
    const access = await verifyPlayerAccess(req, playerId, db);
    if (!access.ok) return access.response;

    const pairKey = makePairKey(playerId, peerId);
    const now = new Date();

    if (action === "ACCEPT_REQUEST") {
      // ONLY the recipient (toId === playerId) of a PENDING request can accept it!
      const updated = await db.collection("friendships").findOneAndUpdate(
        { pairKey, toId: playerId, status: "PENDING" },
        { $set: { status: "ACCEPTED", lastMessage: "You are now friends! Tap to chat or invite 🎲", updatedAt: now } },
        { returnDocument: "after" }
      );
      if (!updated) return jsonErr("No pending incoming friend request found to accept", 404);
      return jsonOk({ ok: true, status: "ACCEPTED" });
    }
    if (action === "REJECT_REQUEST" || action === "REMOVE_FRIEND") {
      await db.collection("friendships").deleteOne({ pairKey });
      return jsonOk({ ok: true, status: "REMOVED" });
    }
    return jsonErr("Unknown action", 400);
  } catch (err) {
    return jsonErr(err.message || "Failed to update friendship");
  }
}
