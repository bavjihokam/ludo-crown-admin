import { getDb, jsonOk, jsonErr, CORS_HEADERS, asSafeString, asFiniteNumber } from "../../../../lib/mongodb";
import { verifyPlayerAccess } from "../../../../lib/auth-token";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(req) {
  try {
    const { searchParams } = new URL(req.url);
    const playerId = asSafeString(searchParams.get("playerId"), 128);
    const roomCode = asSafeString(searchParams.get("roomCode"), 64);
    const db = await getDb();

    if (playerId) {
      const access = await verifyPlayerAccess(req, playerId, db);
      if (!access.ok) return access.response;
    }

    const col = db.collection("match_recoveries");
    const cutoff = new Date(Date.now() - 10 * 60 * 1000);

    let doc = null;
    if (roomCode) {
      doc = await col.findOne({ _id: roomCode, active: true, updatedAt: { $gte: cutoff } });
    } else if (playerId) {
      doc = await col.findOne(
        { playerIds: playerId, active: true, updatedAt: { $gte: cutoff } },
        { sort: { updatedAt: -1 } }
      );
    }

    if (!doc) return jsonOk({ ok: true, recovery: null });

    const nowMs = Date.now();
    const heartbeats = doc.heartbeats || {};
    const disconnectedSeats = [];
    for (const [seatKey, ts] of Object.entries(heartbeats)) {
      const seatNum = Number(seatKey);
      if (Number.isInteger(seatNum) && seatNum >= 0 && nowMs - new Date(ts).getTime() > 30_000) {
        disconnectedSeats.push(seatNum);
      }
    }

    // Return caller-specific launchConfigJson if stored per playerId (prevents Seat Ownership Corruption!)
    const perPlayerConfigs = doc.launchConfigsByPlayer || {};
    const resolvedLaunchConfig = (playerId && perPlayerConfigs[playerId]) || doc.launchConfigJson || "";

    return jsonOk({
      ok: true,
      recovery: {
        roomCode: doc.roomCode,
        launchConfigJson: resolvedLaunchConfig,
        matchStateJson: doc.matchStateJson,
        disconnectedSeats,
        updatedAt: doc.updatedAt
      }
    });
  } catch (err) {
    return jsonErr(err.message || "Failed to check match recovery");
  }
}

export async function POST(req) {
  try {
    const body = await req.json();
    const roomCode = asSafeString(body.roomCode, 64);
    const playerId = asSafeString(body.playerId, 128);
    const seatIndex = Math.max(0, Math.min(5, Math.floor(asFiniteNumber(body.seatIndex, 0))));
    const active = body.active !== false;
    if (!roomCode) return jsonErr("roomCode required", 400);

    const db = await getDb();
    if (playerId) {
      const access = await verifyPlayerAccess(req, playerId, db);
      if (!access.ok) return access.response;
    }

    const col = db.collection("match_recoveries");
    const now = new Date();

    if (!active) {
      // Clear stale heartbeats/playerIds on deactivate so reused roomCodes never trigger false forfeits!
      await col.updateOne(
        { _id: roomCode },
        {
          $set: {
            active: false,
            heartbeats: {},
            playerIds: [],
            launchConfigsByPlayer: {},
            updatedAt: now
          }
        }
      );
      return jsonOk({ ok: true, active: false });
    }

    const setFields = {
      roomCode,
      active: true,
      [`heartbeats.${seatIndex}`]: now,
      updatedAt: now
    };
    if (typeof body.launchConfigJson === "string" && body.launchConfigJson.length > 0) {
      setFields.launchConfigJson = body.launchConfigJson;
      if (playerId) {
        // Store per-player launch config using safe encoded key (dots/dollars escaped)
        setFields[`launchConfigsByPlayer.${playerId.replace(/[.$]/g, "_")}`] = body.launchConfigJson;
      }
    }
    if (typeof body.matchStateJson === "string" && body.matchStateJson.length > 0) {
      setFields.matchStateJson = body.matchStateJson;
    }

    const updateOps = {
      $set: setFields,
      $setOnInsert: { createdAt: now }
    };
    if (playerId) updateOps.$addToSet = { playerIds: playerId };

    await col.updateOne({ _id: roomCode }, updateOps, { upsert: true });
    return jsonOk({ ok: true, roomCode, savedAt: now.toISOString() });
  } catch (err) {
    return jsonErr(err.message || "Failed to save recovery snapshot");
  }
}

export async function PATCH(req) {
  try {
    const body = await req.json();
    const action = asSafeString(body.action, 24).toUpperCase();
    const roomCode = asSafeString(body.roomCode, 64);
    const playerId = asSafeString(body.playerId, 128);
    if (!roomCode) return jsonErr("roomCode required", 400);

    const db = await getDb();
    if (playerId) {
      const access = await verifyPlayerAccess(req, playerId, db);
      if (!access.ok) return access.response;
    }

    const col = db.collection("match_recoveries");
    const now = new Date();

    if (action === "HEARTBEAT") {
      const seatIndex = Math.max(0, Math.min(5, Math.floor(asFiniteNumber(body.seatIndex, 0))));
      await col.updateOne(
        { _id: roomCode, active: true },
        { $set: { [`heartbeats.${seatIndex}`]: now, updatedAt: now } }
      );
      return jsonOk({ ok: true });
    }

    if (action === "CLEAR" || action === "FORFEIT") {
      const forfeitedSeat = body.forfeitedSeat !== undefined && body.forfeitedSeat !== null
        ? Math.floor(asFiniteNumber(body.forfeitedSeat, -1))
        : null;
      await col.updateOne(
        { _id: roomCode },
        {
          $set: {
            active: false,
            forfeitedSeat,
            heartbeats: {},
            playerIds: [],
            updatedAt: now
          }
        }
      );
      return jsonOk({ ok: true, active: false });
    }

    return jsonErr("Unknown action", 400);
  } catch (err) {
    return jsonErr(err.message || "Failed to update match recovery");
  }
}
