import { getDb, jsonOk, jsonErr, CORS_HEADERS } from "../../../lib/mongodb";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

function makePairKey(a, b) {
  return [String(a).trim(), String(b).trim()].sort().join("::");
}

export async function GET(req) {
  try {
    const { searchParams } = new URL(req.url);
    const playerId = (searchParams.get("playerId") || "").trim();
    const peerId = (searchParams.get("peerId") || "").trim();
    const search = (searchParams.get("search") || "").trim();

    if (!playerId) return jsonErr("playerId required", 400);
    const db = await getDb();
    const nowMs = Date.now();

    // Update caller's online heartbeat
    await db.collection("players").updateOne({ playerId }, { $set: { lastActiveAt: new Date() } });

    // If fetching chat thread with a specific friend
    if (peerId) {
      const pairKey = makePairKey(playerId, peerId);
      const messages = await db
        .collection("chat_messages")
        .find({ pairKey })
        .sort({ createdAt: 1 })
        .limit(80)
        .toArray();
      return jsonOk({ ok: true, pairKey, messages });
    }

    // Load friendships involving caller
    const links = await db
      .collection("friendships")
      .find({ $or: [{ fromId: playerId }, { toId: playerId }] })
      .sort({ updatedAt: -1 })
      .limit(100)
      .toArray();

    const peerIds = Array.from(
      new Set(links.map((l) => (l.fromId === playerId ? l.toId : l.fromId)))
    );
    const peerDocs = peerIds.length
      ? await db.collection("players").find({ playerId: { $in: peerIds } }).toArray()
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

    // Real MongoDB Player Search (by User ID `LC-XXXXX`, Name, or playerId)
    let searchResults = [];
    if (search.length >= 2) {
      const rx = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      const found = await db
        .collection("players")
        .find({
          playerId: { $ne: playerId },
          $or: [{ name: rx }, { userCode: rx }, { playerId: rx }]
        })
        .limit(15)
        .toArray();
      searchResults = found.map((p) => ({
        playerId: p.playerId,
        userCode: p.userCode || "",
        name: p.name || p.playerId,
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
    const action = (body.action || "").toUpperCase();
    const db = await getDb();
    const now = new Date();

    if (action === "SEND_REQUEST") {
      const fromId = (body.fromId || "").trim();
      const targetQuery = (body.target || body.toId || "").trim();
      if (!fromId || !targetQuery) return jsonErr("fromId and target required", 400);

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
      const fromId = (body.fromId || "").trim();
      const fromName = (body.fromName || fromId).trim();
      const toId = (body.toId || "").trim();
      const text = (body.text || "").trim();
      const inviteRoomCode = (body.inviteRoomCode || "").trim().toUpperCase();
      const inviteModeLabel = (body.inviteModeLabel || "").trim();

      if (!fromId || !toId || (!text && !inviteRoomCode)) {
        return jsonErr("fromId, toId, and text/invite required", 400);
      }
      const pairKey = makePairKey(fromId, toId);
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
    const action = (body.action || "").toUpperCase();
    const playerId = (body.playerId || "").trim();
    const peerId = (body.peerId || "").trim();
    if (!playerId || !peerId) return jsonErr("playerId and peerId required", 400);

    const db = await getDb();
    const pairKey = makePairKey(playerId, peerId);
    const now = new Date();

    if (action === "ACCEPT_REQUEST") {
      await db.collection("friendships").updateOne(
        { pairKey },
        { $set: { status: "ACCEPTED", lastMessage: "You are now friends! Tap to chat or invite 🎲", updatedAt: now } }
      );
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
