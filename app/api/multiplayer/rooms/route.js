import { getDb, jsonOk, jsonErr, CORS_HEADERS } from "../../../../lib/mongodb";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

const COLORS_ORDER = ["BLUE", "RED", "GREEN", "YELLOW", "PURPLE", "ORANGE"];

function genRoomCode(prefix = "LC") {
  return prefix + Math.floor(100000 + Math.random() * 899999);
}

async function cleanupStaleRooms(db) {
  const cutoff = new Date(Date.now() - 15 * 60 * 1000); // 15 min stale timeout
  await db.collection("active_rooms").deleteMany({ updatedAt: { $lt: cutoff } });
}

export async function GET(req) {
  try {
    const { searchParams } = new URL(req.url);
    const roomCode = searchParams.get("roomCode");
    const mode = searchParams.get("mode");
    const status = searchParams.get("status");

    const db = await getDb();
    await cleanupStaleRooms(db);
    const col = db.collection("active_rooms");

    if (roomCode) {
      const room = await col.findOne({ roomCode: roomCode.trim().toUpperCase() });
      return jsonOk({ ok: true, room: room || null });
    }

    const filter = {};
    if (mode) filter.mode = mode;
    if (status) filter.status = status;

    const allRooms = await col.find({}).sort({ updatedAt: -1 }).limit(80).toArray();
    const filtered = allRooms.filter((r) => {
      if (mode && r.mode !== mode) return false;
      if (status && r.status !== status) return false;
      return true;
    });

    // Compute 100% REAL live player counts (ZERO fake numbers!)
    let onlineTotal = 0;
    let teamUpTotal = 0;
    let friendsTotal = 0;
    let cashTotal = 0;
    let livePlayingMatches = 0;

    for (const r of allRooms) {
      const cnt = Array.isArray(r.players) ? r.players.length : 0;
      if (r.status === "PLAYING") livePlayingMatches++;
      if (r.mode === "ONLINE") onlineTotal += cnt;
      else if (r.mode === "TEAM_UP") teamUpTotal += cnt;
      else if (r.mode === "FRIENDS") friendsTotal += cnt;
      else if (r.mode === "CASH" || r.mode === "PRIVATE_CASH") cashTotal += cnt;
    }

    return jsonOk({
      ok: true,
      rooms: filtered,
      liveCounts: {
        onlineTotal,
        teamUpTotal,
        friendsTotal,
        cashTotal,
        totalActivePlayers: onlineTotal + teamUpTotal + friendsTotal + cashTotal,
        livePlayingMatches
      }
    });
  } catch (err) {
    return jsonErr(err.message || "Failed to fetch active rooms");
  }
}

export async function POST(req) {
  try {
    const body = await req.json();
    const action = (body.action || "").toUpperCase();
    const db = await getDb();
    await cleanupStaleRooms(db);
    const col = db.collection("active_rooms");
    const now = new Date();

    if (action === "MATCHMAKE") {
      const mode = body.mode || "ONLINE"; // ONLINE | TEAM_UP | CASH
      const variant = body.variant || "CLASSIC";
      const maxPlayers = Math.max(2, Math.min(6, Number(body.maxPlayers) || 2));
      const entryFee = Number(body.entryFee) || 0;
      const prizePool = Number(body.prizePool) || 0;
      const isCashMatch = Boolean(body.isCashMatch);
      const cashEntryInr = Number(body.cashEntryInr) || 0;
      const cashPrizePoolInr = Number(body.cashPrizePoolInr) || 0;
      const cashRakeInr = Number(body.cashRakeInr) || 0;
      const twoWinnersSplit = Boolean(body.twoWinnersSplit);
      const isTeamUp = Boolean(body.isTeamUp);
      const boardShape = body.boardShape || (maxPlayers === 5 ? "FIVE_PLAYER" : maxPlayers === 6 ? "SIX_PLAYER" : "FOUR_PLAYER");
      const playerId = (body.playerId || body.playerName || "Player").trim();
      const playerName = (body.playerName || playerId).trim();
      const preferredColor = body.preferredColor || "BLUE";

      // 1. Check if this player already has an open WAITING room for the exact same queue
      const alreadyWaiting = await col.findOne({
        status: "WAITING",
        mode,
        variant,
        maxPlayers,
        isCashMatch,
        cashEntryInr,
        entryFee,
        "players.playerId": playerId
      });
      if (alreadyWaiting) {
        await col.updateOne({ roomCode: alreadyWaiting.roomCode }, { $set: { updatedAt: now } });
        const seatIndex = alreadyWaiting.players.findIndex((p) => p.playerId === playerId);
        return jsonOk({ ok: true, room: alreadyWaiting, mySeatIndex: seatIndex });
      }

      // 2. Try to join an existing WAITING room created by another real human!
      const candidate = await col.findOne({
        status: "WAITING",
        mode,
        variant,
        maxPlayers,
        isCashMatch,
        cashEntryInr,
        entryFee,
        twoWinnersSplit,
        "players.playerId": { $ne: playerId },
        $expr: { $lt: [{ $size: "$players" }, "$maxPlayers"] }
      });

      if (candidate) {
        const seatIndex = candidate.players.length;
        const usedColors = new Set(candidate.players.map((p) => p.color));
        const assignedColor = !usedColors.has(preferredColor)
          ? preferredColor
          : COLORS_ORDER.find((c) => !usedColors.has(c)) || COLORS_ORDER[seatIndex % COLORS_ORDER.length];

        const newPlayer = {
          seatIndex,
          playerId,
          name: playerName,
          color: assignedColor,
          isBot: false,
          teamId: isTeamUp ? seatIndex % 2 : -1,
          joinedAt: now
        };
        const willBeFull = seatIndex + 1 >= candidate.maxPlayers;
        const updated = await col.findOneAndUpdate(
          { roomCode: candidate.roomCode, status: "WAITING" },
          {
            $push: { players: newPlayer },
            $set: {
              status: willBeFull ? "PLAYING" : "WAITING",
              startedAt: willBeFull ? now : null,
              updatedAt: now
            }
          },
          { returnDocument: "after" }
        );
        if (updated) {
          return jsonOk({ ok: true, room: updated, mySeatIndex: seatIndex });
        }
      }

      // 3. No waiting human yet -> create a REAL waiting room and wait cleanly!
      const prefix = isCashMatch ? "CSH" : mode === "TEAM_UP" ? "TMU" : "ONL";
      const roomCode = genRoomCode(prefix);
      const doc = {
        roomCode,
        mode,
        variant,
        boardShape,
        maxPlayers,
        isTeamUp,
        isCashMatch,
        entryFee,
        prizePool,
        cashEntryInr,
        cashPrizePoolInr,
        cashRakeInr,
        twoWinnersSplit,
        voiceChatEnabled: false,
        hostPlayerId: playerId,
        status: "WAITING",
        players: [
          {
            seatIndex: 0,
            playerId,
            name: playerName,
            color: preferredColor,
            isBot: false,
            teamId: isTeamUp ? 0 : -1,
            joinedAt: now
          }
        ],
        liveSnapshot: null,
        createdAt: now,
        updatedAt: now
      };
      await col.insertOne(doc);
      return jsonOk({ ok: true, room: doc, mySeatIndex: 0 });
    }

    if (action === "CREATE_PRIVATE") {
      const requestedCode = (body.roomCode || "").trim().toUpperCase();
      const roomCode = requestedCode.length >= 4 ? requestedCode : genRoomCode(body.isCashMatch ? "PC" : "FR");
      const playerId = (body.playerId || body.playerName || "Host").trim();
      const playerName = (body.playerName || playerId).trim();
      const maxPlayers = Math.max(2, Math.min(6, Number(body.maxPlayers) || 4));
      const isTeamUp = Boolean(body.isTeamUp);
      const boardShape = body.boardShape || (maxPlayers === 5 ? "FIVE_PLAYER" : maxPlayers === 6 ? "SIX_PLAYER" : "FOUR_PLAYER");

      const doc = {
        roomCode,
        mode: body.isCashMatch ? "PRIVATE_CASH" : "FRIENDS",
        variant: body.variant || "CLASSIC",
        boardShape,
        maxPlayers,
        isTeamUp,
        isCashMatch: Boolean(body.isCashMatch),
        entryFee: Number(body.entryFee) || 0,
        prizePool: Number(body.prizePool) || 0,
        cashEntryInr: Number(body.cashEntryInr) || 0,
        cashPrizePoolInr: Number(body.cashPrizePoolInr) || 0,
        cashRakeInr: Number(body.cashRakeInr) || 0,
        twoWinnersSplit: Boolean(body.twoWinnersSplit),
        voiceChatEnabled: Boolean(body.voiceChatEnabled),
        hostPlayerId: playerId,
        status: "WAITING",
        players: [
          {
            seatIndex: 0,
            playerId,
            name: playerName,
            color: "BLUE",
            isBot: false,
            teamId: isTeamUp ? 0 : -1,
            joinedAt: now
          }
        ],
        liveSnapshot: null,
        createdAt: now,
        updatedAt: now
      };
      await col.replaceOne({ roomCode }, doc, { upsert: true });
      return jsonOk({ ok: true, room: doc, mySeatIndex: 0 });
    }

    if (action === "JOIN_PRIVATE") {
      const roomCode = (body.roomCode || "").trim().toUpperCase();
      const playerId = (body.playerId || body.playerName || "Player").trim();
      const playerName = (body.playerName || playerId).trim();
      if (!roomCode) return jsonErr("Enter a valid Room Code", 400);

      const room = await col.findOne({ roomCode });
      if (!room) return jsonErr(`Room ${roomCode} not found! Ask host to create it first.`, 404);

      const existingIdx = room.players.findIndex((p) => p.playerId === playerId);
      if (existingIdx >= 0) {
        return jsonOk({ ok: true, room, mySeatIndex: existingIdx });
      }
      if (room.status !== "WAITING") {
        return jsonErr("Match already started in this room!", 400);
      }
      if (room.players.length >= room.maxPlayers) {
        return jsonErr("Room is already full!", 400);
      }

      const seatIndex = room.players.length;
      const usedColors = new Set(room.players.map((p) => p.color));
      const color = COLORS_ORDER.find((c) => !usedColors.has(c)) || COLORS_ORDER[seatIndex % COLORS_ORDER.length];
      const newPlayer = {
        seatIndex,
        playerId,
        name: playerName,
        color,
        isBot: false,
        teamId: room.isTeamUp ? seatIndex % 2 : -1,
        joinedAt: now
      };
      const autoStart = room.mode !== "FRIENDS" && seatIndex + 1 >= room.maxPlayers;
      const updated = await col.findOneAndUpdate(
        { roomCode },
        {
          $push: { players: newPlayer },
          $set: {
            status: autoStart ? "PLAYING" : "WAITING",
            startedAt: autoStart ? now : null,
            updatedAt: now
          }
        },
        { returnDocument: "after" }
      );
      return jsonOk({ ok: true, room: updated, mySeatIndex: seatIndex });
    }

    if (action === "START_ROOM") {
      const roomCode = (body.roomCode || "").trim().toUpperCase();
      const room = await col.findOne({ roomCode });
      if (!room) return jsonErr("Room not found", 404);
      if (room.players.length < 2) {
        return jsonErr("At least 2 real players must join before starting!", 400);
      }
      const updated = await col.findOneAndUpdate(
        { roomCode },
        { $set: { status: "PLAYING", startedAt: now, updatedAt: now } },
        { returnDocument: "after" }
      );
      return jsonOk({ ok: true, room: updated });
    }

    if (action === "LEAVE_ROOM") {
      const roomCode = (body.roomCode || "").trim().toUpperCase();
      const playerId = (body.playerId || "").trim();
      const room = await col.findOne({ roomCode });
      if (!room) return jsonOk({ ok: true });
      const remaining = (room.players || []).filter((p) => p.playerId !== playerId);
      if (remaining.length === 0 || room.hostPlayerId === playerId && room.status === "WAITING") {
        await col.deleteOne({ roomCode });
      } else {
        const reindexed = remaining.map((p, i) => ({ ...p, seatIndex: i }));
        await col.updateOne({ roomCode }, { $set: { players: reindexed, updatedAt: now } });
      }
      return jsonOk({ ok: true });
    }

    if (action === "HEARTBEAT_STATE") {
      const roomCode = (body.roomCode || "").trim().toUpperCase();
      const snapshot = body.snapshot || null;
      const finished = Boolean(body.finished);
      if (!roomCode) return jsonErr("roomCode required", 400);
      if (finished) {
        await col.deleteOne({ roomCode });
        return jsonOk({ ok: true, removed: true });
      }
      await col.updateOne(
        { roomCode },
        {
          $set: {
            status: "PLAYING",
            liveSnapshot: snapshot,
            updatedAt: now
          }
        }
      );
      return jsonOk({ ok: true });
    }

    return jsonErr("Unknown action", 400);
  } catch (err) {
    return jsonErr(err.message || "Multiplayer room operation failed");
  }
}
