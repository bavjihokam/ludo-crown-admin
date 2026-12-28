import {
  getDb,
  jsonOk,
  jsonErr,
  CORS_HEADERS,
  DEFAULT_ADMIN_CONFIG,
  asSafeString,
  asFiniteNumber
} from "../../../../lib/mongodb";
import { verifyPlayerAccess } from "../../../../lib/auth-token";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

const COLORS_ORDER = ["BLUE", "RED", "GREEN", "YELLOW", "PURPLE", "ORANGE"];

function genRoomCode(prefix = "LC") {
  return prefix + Math.floor(100000 + Math.random() * 899999);
}

async function cleanupStaleRooms(db) {
  const cutoff = new Date(Date.now() - 15 * 60 * 1000);
  await db.collection("active_rooms").deleteMany({ updatedAt: { $lt: cutoff } });
}

export async function GET(req) {
  try {
    const { searchParams } = new URL(req.url);
    const roomCode = asSafeString(searchParams.get("roomCode"), 32).toUpperCase();
    const mode = asSafeString(searchParams.get("mode"), 24).toUpperCase();
    const status = asSafeString(searchParams.get("status"), 24).toUpperCase();

    const db = await getDb();
    await cleanupStaleRooms(db);
    const col = db.collection("active_rooms");

    if (roomCode) {
      const room = await col.findOne({ roomCode });
      return jsonOk({ ok: true, room: room || null });
    }

    const filter = {};
    if (mode) filter.mode = mode;
    if (status) filter.status = status;

    const [filtered, allRooms] = await Promise.all([
      col.find(filter).sort({ updatedAt: -1 }).limit(80).toArray(),
      col.find({}).project({ mode: 1, status: 1, players: 1 }).limit(200).toArray()
    ]);

    let onlineTotal = 0;
    let teamUpTotal = 0;
    let friendsTotal = 0;
    let cashTotal = 0;
    let tournamentTotal = 0;
    let livePlayingMatches = 0;

    for (const r of allRooms) {
      const cnt = Array.isArray(r.players) ? r.players.length : 0;
      if (r.status === "PLAYING") livePlayingMatches++;
      if (r.mode === "ONLINE") onlineTotal += cnt;
      else if (r.mode === "TEAM_UP") teamUpTotal += cnt;
      else if (r.mode === "FRIENDS") friendsTotal += cnt;
      else if (r.mode === "CASH" || r.mode === "PRIVATE_CASH") cashTotal += cnt;
      else if (r.mode === "TOURNAMENT") tournamentTotal += cnt;
    }

    return jsonOk({
      ok: true,
      rooms: filtered,
      liveCounts: {
        onlineTotal,
        teamUpTotal,
        friendsTotal,
        cashTotal,
        tournamentTotal,
        totalActivePlayers: onlineTotal + teamUpTotal + friendsTotal + cashTotal + tournamentTotal,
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
    const action = asSafeString(body.action, 24).toUpperCase();
    const db = await getDb();
    await cleanupStaleRooms(db);
    const col = db.collection("active_rooms");
    const cfg = (await db.collection("admin_config").findOne({ _id: "global_live_config" })) || DEFAULT_ADMIN_CONFIG;
    const rakePct = Math.min(40, Math.max(0, asFiniteNumber(cfg.platformRakePercent, 10)));
    const now = new Date();

    if (action === "MATCHMAKE") {
      const mode = asSafeString(body.mode || "ONLINE", 24).toUpperCase();
      const variant = asSafeString(body.variant || "CLASSIC", 24).toUpperCase();
      const maxPlayers = Math.max(2, Math.min(6, Math.floor(asFiniteNumber(body.maxPlayers, 2))));
      const isCashMatch = Boolean(body.isCashMatch);
      const entryFee = Math.max(0, Math.round(asFiniteNumber(body.entryFee, 0)));
      const prizePool = Math.max(0, Math.round(entryFee * maxPlayers));
      // Derive cashPrizePoolInr & cashRakeInr on SERVER (never trust client-inflated cash prize pools!)
      const cashEntryInr = isCashMatch ? Math.max(1, Math.round(asFiniteNumber(body.cashEntryInr, 0))) : 0;
      const grossCash = cashEntryInr * maxPlayers;
      const cashRakeInr = isCashMatch ? Math.round(((grossCash * rakePct) / 100) * 100) / 100 : 0;
      const cashPrizePoolInr = isCashMatch ? Math.max(0, Math.round((grossCash - cashRakeInr) * 100) / 100) : 0;
      const twoWinnersSplit = Boolean(body.twoWinnersSplit);
      const isTeamUp = Boolean(body.isTeamUp);
      const boardShape =
        asSafeString(body.boardShape, 24) ||
        (maxPlayers === 5 ? "FIVE_PLAYER" : maxPlayers === 6 ? "SIX_PLAYER" : "FOUR_PLAYER");
      const playerId = asSafeString(body.playerId || body.playerName || "Player", 128);
      const playerName = asSafeString(body.playerName || playerId, 64);
      const preferredColor = COLORS_ORDER.includes(body.preferredColor) ? body.preferredColor : "BLUE";

      const access = await verifyPlayerAccess(req, playerId, db);
      if (!access.ok) return access.response;

      // 1. Check if already waiting in identical queue (including isTeamUp, boardShape, twoWinnersSplit!)
      const alreadyWaiting = await col.findOne({
        status: "WAITING",
        mode,
        variant,
        maxPlayers,
        isTeamUp,
        boardShape,
        isCashMatch,
        cashEntryInr,
        entryFee,
        twoWinnersSplit,
        "players.playerId": playerId
      });
      if (alreadyWaiting) {
        await col.updateOne({ roomCode: alreadyWaiting.roomCode }, { $set: { updatedAt: now } });
        const seatIndex = alreadyWaiting.players.findIndex((p) => p.playerId === playerId);
        return jsonOk({ ok: true, room: alreadyWaiting, mySeatIndex: seatIndex });
      }

      // 2. Try to atomically join an existing WAITING room (with retry loop against concurrent join race!)
      for (let attempt = 0; attempt < 3; attempt++) {
        const candidate = await col.findOne({
          status: "WAITING",
          mode,
          variant,
          maxPlayers,
          isTeamUp,
          boardShape,
          isCashMatch,
          cashEntryInr,
          entryFee,
          twoWinnersSplit,
          "players.playerId": { $ne: playerId },
          $expr: { $lt: [{ $size: "$players" }, "$maxPlayers"] }
        });
        if (!candidate) break;

        const expectedLen = candidate.players.length;
        const usedColors = new Set(candidate.players.map((p) => p.color));
        const assignedColor = !usedColors.has(preferredColor)
          ? preferredColor
          : COLORS_ORDER.find((c) => !usedColors.has(c)) || COLORS_ORDER[expectedLen % COLORS_ORDER.length];

        const newPlayer = {
          seatIndex: expectedLen,
          playerId,
          name: playerName,
          color: assignedColor,
          isBot: false,
          teamId: isTeamUp ? expectedLen % 2 : -1,
          joinedAt: now
        };
        const willBeFull = expectedLen + 1 >= candidate.maxPlayers;

        // ATOMIC filter on exact players size + playerId not already present!
        const updated = await col.findOneAndUpdate(
          {
            roomCode: candidate.roomCode,
            status: "WAITING",
            "players.playerId": { $ne: playerId },
            players: { $size: expectedLen }
          },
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
          return jsonOk({ ok: true, room: updated, mySeatIndex: expectedLen });
        }
      }

      // 3. Create new waiting room with unique roomCode collision retry
      const prefix = isCashMatch ? "CSH" : mode === "TEAM_UP" ? "TMU" : "ONL";
      for (let tries = 0; tries < 5; tries++) {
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
        try {
          await col.insertOne(doc);
          return jsonOk({ ok: true, room: doc, mySeatIndex: 0 });
        } catch {
          // Retry on duplicate roomCode
        }
      }
      return jsonErr("Could not allocate room code, please try again", 500);
    }

    if (action === "CREATE_PRIVATE") {
      const requestedCode = asSafeString(body.roomCode, 20).replace(/[^A-Za-z0-9_-]/g, "").toUpperCase();
      const playerId = asSafeString(body.playerId || body.playerName || "Host", 128);
      const playerName = asSafeString(body.playerName || playerId, 64);
      const maxPlayers = Math.max(2, Math.min(6, Math.floor(asFiniteNumber(body.maxPlayers, 4))));
      const isTeamUp = Boolean(body.isTeamUp);
      const isCashMatch = Boolean(body.isCashMatch);
      const entryFee = Math.max(0, Math.round(asFiniteNumber(body.entryFee, 0)));
      const prizePool = Math.max(0, Math.round(entryFee * maxPlayers));
      const cashEntryInr = isCashMatch ? Math.max(1, Math.round(asFiniteNumber(body.cashEntryInr, 0))) : 0;
      const grossCash = cashEntryInr * maxPlayers;
      const cashRakeInr = isCashMatch ? Math.round(((grossCash * rakePct) / 100) * 100) / 100 : 0;
      const cashPrizePoolInr = isCashMatch ? Math.max(0, Math.round((grossCash - cashRakeInr) * 100) / 100) : 0;
      const boardShape =
        asSafeString(body.boardShape, 24) ||
        (maxPlayers === 5 ? "FIVE_PLAYER" : maxPlayers === 6 ? "SIX_PLAYER" : "FOUR_PLAYER");

      const access = await verifyPlayerAccess(req, playerId, db);
      if (!access.ok) return access.response;

      const roomCode = requestedCode.length >= 4 ? requestedCode : genRoomCode(isCashMatch ? "PC" : "FR");
      // CRITICAL FIX: NEVER overwrite an active room owned by another host!
      const existing = await col.findOne({ roomCode });
      if (existing && existing.hostPlayerId !== playerId) {
        return jsonErr(`Room code "${roomCode}" is already active! Choose a different code.`, 409);
      }

      const doc = {
        roomCode,
        mode: isCashMatch ? "PRIVATE_CASH" : "FRIENDS",
        variant: asSafeString(body.variant || "CLASSIC", 24).toUpperCase(),
        boardShape,
        maxPlayers,
        isTeamUp,
        isCashMatch,
        entryFee,
        prizePool,
        cashEntryInr,
        cashPrizePoolInr,
        cashRakeInr,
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
      if (existing) {
        await col.replaceOne({ roomCode, hostPlayerId: playerId }, doc);
      } else {
        await col.insertOne(doc);
      }
      return jsonOk({ ok: true, room: doc, mySeatIndex: 0 });
    }

    if (action === "JOIN_PRIVATE") {
      const roomCode = asSafeString(body.roomCode, 32).toUpperCase();
      const playerId = asSafeString(body.playerId || body.playerName || "Player", 128);
      const playerName = asSafeString(body.playerName || playerId, 64);
      if (!roomCode) return jsonErr("Enter a valid Room Code", 400);

      const access = await verifyPlayerAccess(req, playerId, db);
      if (!access.ok) return access.response;

      for (let attempt = 0; attempt < 3; attempt++) {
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

        const expectedLen = room.players.length;
        const usedColors = new Set(room.players.map((p) => p.color));
        const color = COLORS_ORDER.find((c) => !usedColors.has(c)) || COLORS_ORDER[expectedLen % COLORS_ORDER.length];
        const newPlayer = {
          seatIndex: expectedLen,
          playerId,
          name: playerName,
          color,
          isBot: false,
          teamId: room.isTeamUp ? expectedLen % 2 : -1,
          joinedAt: now
        };
        const autoStart = room.mode !== "FRIENDS" && expectedLen + 1 >= room.maxPlayers;

        // ATOMIC conditional join!
        const updated = await col.findOneAndUpdate(
          {
            roomCode,
            status: "WAITING",
            "players.playerId": { $ne: playerId },
            players: { $size: expectedLen }
          },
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
        if (updated) {
          return jsonOk({ ok: true, room: updated, mySeatIndex: expectedLen });
        }
      }
      return jsonErr("Room filled up while joining — please try again", 409);
    }

    if (action === "START_ROOM") {
      const roomCode = asSafeString(body.roomCode, 32).toUpperCase();
      const playerId = asSafeString(body.playerId, 128);
      const room = await col.findOne({ roomCode });
      if (!room) return jsonErr("Room not found", 404);
      if (playerId && room.hostPlayerId && room.hostPlayerId !== playerId) {
        return jsonErr("Only the room host can start this match!", 403);
      }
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
      const roomCode = asSafeString(body.roomCode, 32).toUpperCase();
      const playerId = asSafeString(body.playerId, 128);
      if (!roomCode || !playerId) return jsonOk({ ok: true });
      const access = await verifyPlayerAccess(req, playerId, db);
      if (!access.ok) return access.response;

      const room = await col.findOne({ roomCode });
      if (!room) return jsonOk({ ok: true });
      const remaining = (room.players || []).filter((p) => p.playerId !== playerId);
      if (remaining.length === 0 || (room.hostPlayerId === playerId && room.status === "WAITING")) {
        await col.deleteOne({ roomCode });
      } else if (room.status === "WAITING") {
        // Only reindex seat indices BEFORE match starts (never corrupt mid-game seat indices!)
        const reindexed = remaining.map((p, i) => ({ ...p, seatIndex: i }));
        await col.updateOne({ roomCode }, { $set: { players: reindexed, updatedAt: now } });
      } else {
        await col.updateOne({ roomCode }, { $set: { updatedAt: now } });
      }
      return jsonOk({ ok: true });
    }

    if (action === "HEARTBEAT_STATE") {
      const roomCode = asSafeString(body.roomCode, 32).toUpperCase();
      const playerId = asSafeString(body.playerId, 128);
      const snapshot = body.snapshot || null;
      const finished = Boolean(body.finished);
      if (!roomCode) return jsonErr("roomCode required", 400);
      const room = await col.findOne({ roomCode });
      if (!room) return jsonOk({ ok: true });
      if (playerId && !room.players.some((p) => p.playerId === playerId)) {
        return jsonErr("Not a participant of this room", 403);
      }
      if (finished) {
        // Keep finished room snapshot for 20s before deletion or mark FINISHED so spectators can settle side-bets!
        await col.updateOne(
          { roomCode },
          {
            $set: {
              status: "FINISHED",
              ...(snapshot ? { liveSnapshot: snapshot } : {}),
              updatedAt: new Date(Date.now() - 14 * 60 * 1000) // Auto-cleaned in ~60s by stale sweep!
            }
          }
        );
        return jsonOk({ ok: true, finished: true });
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
