import { getDb, jsonOk, jsonErr, CORS_HEADERS } from "../../../../lib/mongodb";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET() {
  try {
    const db = await getDb();
    const doc = await db.collection("live_match_state").findOne({ _id: "latest_live_match" });
    if (!doc) {
      return jsonOk({ ok: true, liveMatch: null, adminDiceBySeat: {}, adminRepeatSeats: [], pendingCommands: [] });
    }
    const ageMs = Date.now() - new Date(doc.updatedAt || 0).getTime();
    const isFreshActive = Boolean(doc.active && doc.snapshot && ageMs <= 10 * 60 * 1000);
    const adminDiceBySeat = doc.adminDiceBySeat || {};
    const adminRepeatSeats = Array.isArray(doc.adminRepeatSeats) ? doc.adminRepeatSeats : [];
    const pendingCommands = Array.isArray(doc.pendingCommands) ? doc.pendingCommands : [];

    const mergedSnap = isFreshActive
      ? {
          ...doc.snapshot,
          queuedDiceBySeat: { ...(doc.snapshot.queuedDiceBySeat || {}), ...adminDiceBySeat },
          repeatLockSeats: Array.from(new Set([...(doc.snapshot.repeatLockSeats || []), ...adminRepeatSeats]))
        }
      : null;

    return jsonOk({
      ok: true,
      liveMatch: mergedSnap,
      adminDiceBySeat,
      adminRepeatSeats,
      pendingCommands,
      updatedAt: doc.updatedAt
    });
  } catch (err) {
    return jsonErr(err.message || "Failed to fetch live match");
  }
}

export async function POST(req) {
  try {
    const body = await req.json();
    const snapshot = body.snapshot || null;
    const active = Boolean(snapshot && snapshot.active);
    const db = await getDb();
    const col = db.collection("live_match_state");
    const now = new Date();

    if (!active) {
      await col.updateOne(
        { _id: "latest_live_match" },
        {
          $set: {
            active: false,
            snapshot: null,
            adminDiceBySeat: {},
            adminRepeatSeats: [],
            pendingCommands: [],
            updatedAt: now
          }
        },
        { upsert: true }
      );
      return jsonOk({ ok: true, active: false, adminDiceBySeat: {}, adminRepeatSeats: [], pendingCommands: [] });
    }

    // Preserve authoritative server-side Admin dice locks & pending commands while updating board snapshot!
    const existing = await col.findOne({ _id: "latest_live_match" });
    const prevRoom = existing?.snapshot?.roomCode;
    const isNewMatch = !existing?.active || (prevRoom && snapshot.roomCode && prevRoom !== snapshot.roomCode);

    const setFields = {
      active: true,
      snapshot,
      updatedAt: now
    };
    if (isNewMatch) {
      setFields.adminDiceBySeat = {};
      setFields.adminRepeatSeats = [];
      setFields.pendingCommands = [];
    }

    await col.updateOne(
      { _id: "latest_live_match" },
      {
        $set: setFields,
        $setOnInsert: { createdAt: now }
      },
      { upsert: true }
    );

    const fresh = await col.findOne({ _id: "latest_live_match" });
    return jsonOk({
      ok: true,
      active: true,
      adminDiceBySeat: fresh?.adminDiceBySeat || {},
      adminRepeatSeats: fresh?.adminRepeatSeats || [],
      pendingCommands: fresh?.pendingCommands || []
    });
  } catch (err) {
    return jsonErr(err.message || "Failed to save live match");
  }
}

export async function PATCH(req) {
  try {
    const body = await req.json();
    const action = (body.action || "").toUpperCase();
    const db = await getDb();
    const col = db.collection("live_match_state");
    const now = new Date();

    const doc = (await col.findOne({ _id: "latest_live_match" })) || {
      _id: "latest_live_match",
      active: true,
      adminDiceBySeat: {},
      adminRepeatSeats: [],
      pendingCommands: []
    };

    if (action === "SET_PLAYER_DICE") {
      const seat = Number(body.seatIndex ?? 0);
      const value = Number(body.value ?? 0);
      const repeatLock = Boolean(body.repeatLock);
      const diceMap = { ...(doc.adminDiceBySeat || {}) };
      let repeats = Array.isArray(doc.adminRepeatSeats) ? [...doc.adminRepeatSeats] : [];

      if (value >= 1 && value <= 6) {
        diceMap[String(seat)] = value;
        if (repeatLock) {
          if (!repeats.includes(seat)) repeats.push(seat);
        } else {
          repeats = repeats.filter((s) => s !== seat);
        }
      } else {
        delete diceMap[String(seat)];
        repeats = repeats.filter((s) => s !== seat);
      }

      await col.updateOne(
        { _id: "latest_live_match" },
        {
          $set: {
            adminDiceBySeat: diceMap,
            adminRepeatSeats: repeats,
            updatedAt: now
          }
        },
        { upsert: true }
      );
      return jsonOk({ ok: true, adminDiceBySeat: diceMap, adminRepeatSeats: repeats });
    }

    if (action === "CLEAR_ALL_DICE") {
      await col.updateOne(
        { _id: "latest_live_match" },
        { $set: { adminDiceBySeat: {}, adminRepeatSeats: [], updatedAt: now } },
        { upsert: true }
      );
      return jsonOk({ ok: true, adminDiceBySeat: {}, adminRepeatSeats: [] });
    }

    if (action === "CONSUME_DICE") {
      const seat = Number(body.seatIndex ?? 0);
      const repeats = Array.isArray(doc.adminRepeatSeats) ? doc.adminRepeatSeats : [];
      const diceMap = { ...(doc.adminDiceBySeat || {}) };
      if (!repeats.includes(seat)) {
        delete diceMap[String(seat)];
        await col.updateOne(
          { _id: "latest_live_match" },
          { $set: { adminDiceBySeat: diceMap, updatedAt: now } }
        );
      }
      return jsonOk({ ok: true, adminDiceBySeat: diceMap, adminRepeatSeats: repeats });
    }

    if (action === "QUEUE_CMD") {
      const cmd = String(body.cmd || "");
      const args = String(body.args || "");
      if (!cmd) return jsonErr("cmd required", 400);
      const item = {
        id: "cmd_" + Date.now() + "_" + Math.floor(100 + Math.random() * 899),
        cmd,
        args,
        createdAt: now.toISOString()
      };
      await col.updateOne(
        { _id: "latest_live_match" },
        {
          $push: { pendingCommands: { $each: [item], $slice: -20 } },
          $set: { updatedAt: now }
        },
        { upsert: true }
      );
      return jsonOk({ ok: true, queued: item });
    }

    if (action === "ACK_COMMANDS") {
      const ids = Array.isArray(body.ids) ? body.ids : [];
      if (ids.length > 0) {
        await col.updateOne(
          { _id: "latest_live_match" },
          { $pull: { pendingCommands: { id: { $in: ids } } } }
        );
      }
      return jsonOk({ ok: true });
    }

    return jsonErr("Unknown action", 400);
  } catch (err) {
    return jsonErr(err.message || "Failed to update live match control");
  }
}
