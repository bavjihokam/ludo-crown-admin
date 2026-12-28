import { getDb, jsonOk, jsonErr, CORS_HEADERS } from "../../../../lib/mongodb";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(req) {
  try {
    const { searchParams } = new URL(req.url);
    const playerId = (searchParams.get("playerId") || "").trim();
    const roomCode = (searchParams.get("roomCode") || "").trim();
    const db = await getDb();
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

    // Compute seat heartbeat ages for disconnect forfeit detection (30s grace window)
    const nowMs = Date.now();
    const heartbeats = doc.heartbeats || {};
    const disconnectedSeats = [];
    for (const [seatKey, ts] of Object.entries(heartbeats)) {
      if (nowMs - new Date(ts).getTime() > 30_000) {
        disconnectedSeats.push(Number(seatKey));
      }
    }

    return jsonOk({
      ok: true,
      recovery: {
        roomCode: doc.roomCode,
        launchConfigJson: doc.launchConfigJson,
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
    const roomCode = (body.roomCode || "").trim();
    const playerId = (body.playerId || "").trim();
    const seatIndex = Number(body.seatIndex ?? 0);
    const active = body.active !== false;
    if (!roomCode) return jsonErr("roomCode required", 400);

    const db = await getDb();
    const col = db.collection("match_recoveries");
    const now = new Date();

    if (!active) {
      await col.updateOne({ _id: roomCode }, { $set: { active: false, updatedAt: now } });
      return jsonOk({ ok: true, active: false });
    }

    const updateOps = {
      $set: {
        roomCode,
        active: true,
        [`heartbeats.${seatIndex}`]: now,
        updatedAt: now
      },
      $setOnInsert: { createdAt: now }
    };
    if (body.launchConfigJson) updateOps.$set.launchConfigJson = body.launchConfigJson;
    if (body.matchStateJson) updateOps.$set.matchStateJson = body.matchStateJson;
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
    const action = (body.action || "").toUpperCase();
    const roomCode = (body.roomCode || "").trim();
    if (!roomCode) return jsonErr("roomCode required", 400);

    const db = await getDb();
    const col = db.collection("match_recoveries");
    const now = new Date();

    if (action === "HEARTBEAT") {
      const seatIndex = Number(body.seatIndex ?? 0);
      await col.updateOne(
        { _id: roomCode },
        { $set: { [`heartbeats.${seatIndex}`]: now, updatedAt: now } }
      );
      return jsonOk({ ok: true });
    }

    if (action === "CLEAR" || action === "FORFEIT") {
      await col.updateOne(
        { _id: roomCode },
        { $set: { active: false, forfeitedSeat: body.forfeitedSeat ?? null, updatedAt: now } }
      );
      return jsonOk({ ok: true, active: false });
    }

    return jsonErr("Unknown action", 400);
  } catch (err) {
    return jsonErr(err.message || "Failed to update match recovery");
  }
}
