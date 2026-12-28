import { getDb, jsonOk, jsonErr, CORS_HEADERS } from "../../../../lib/mongodb";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

function mergeMatchDoc(doc) {
  if (!doc) return null;
  const ageMs = Date.now() - new Date(doc.updatedAt || 0).getTime();
  const isFreshActive = Boolean(doc.active && doc.snapshot && ageMs <= 10 * 60 * 1000);
  if (!isFreshActive) return null;
  const adminDiceBySeat = doc.adminDiceBySeat || {};
  const adminRepeatSeats = Array.isArray(doc.adminRepeatSeats) ? doc.adminRepeatSeats : [];
  return {
    ...doc.snapshot,
    roomCode: doc.roomCode || doc.snapshot.roomCode || String(doc._id),
    updatedAt: doc.updatedAt,
    queuedDiceBySeat: { ...(doc.snapshot.queuedDiceBySeat || {}), ...adminDiceBySeat },
    repeatLockSeats: Array.from(new Set([...(doc.snapshot.repeatLockSeats || []), ...adminRepeatSeats]))
  };
}

export async function GET(req) {
  try {
    const db = await getDb();
    const { searchParams } = new URL(req.url);
    const requestedRoom = (searchParams.get("roomCode") || "").trim();
    const col = db.collection("live_matches");
    const cutoff = new Date(Date.now() - 10 * 60 * 1000);

    // Fetch ALL simultaneous live matches (Multi-Match Switcher!)
    const activeDocs = await col
      .find({ active: true, updatedAt: { $gte: cutoff } })
      .sort({ updatedAt: -1 })
      .limit(20)
      .toArray();

    let targetDoc = null;
    if (requestedRoom) {
      targetDoc = activeDocs.find((d) => d._id === requestedRoom || d.roomCode === requestedRoom)
        || await col.findOne({ _id: requestedRoom });
    } else if (activeDocs.length > 0) {
      targetDoc = activeDocs[0];
    } else {
      // Backward compatibility fallback to legacy single-doc collection
      targetDoc = await db.collection("live_match_state").findOne({ _id: "latest_live_match" });
    }

    const liveMatches = activeDocs
      .map((d) => {
        const merged = mergeMatchDoc(d);
        if (!merged) return null;
        return {
          roomCode: merged.roomCode,
          matchType: merged.matchType,
          variant: merged.variant,
          isCashMatch: Boolean(merged.isCashMatch),
          cashEntryInr: Number(merged.cashEntryInr || 0),
          cashPrizePoolInr: Number(merged.cashPrizePoolInr || 0),
          currentTurnSeat: merged.currentTurnSeat,
          playersCount: (merged.players || []).length,
          playerNames: (merged.players || []).map((p) => p.name),
          updatedAt: merged.updatedAt
        };
      })
      .filter(Boolean);

    const mergedSnap = mergeMatchDoc(targetDoc);
    const adminDiceBySeat = targetDoc?.adminDiceBySeat || {};
    const adminRepeatSeats = Array.isArray(targetDoc?.adminRepeatSeats) ? targetDoc.adminRepeatSeats : [];
    const pendingCommands = Array.isArray(targetDoc?.pendingCommands) ? targetDoc.pendingCommands : [];

    return jsonOk({
      ok: true,
      liveMatches,
      liveMatch: mergedSnap,
      adminDiceBySeat,
      adminRepeatSeats,
      pendingCommands,
      updatedAt: targetDoc?.updatedAt || null
    });
  } catch (err) {
    return jsonErr(err.message || "Failed to fetch live matches");
  }
}

export async function POST(req) {
  try {
    const body = await req.json();
    const snapshot = body.snapshot || null;
    const active = Boolean(snapshot && snapshot.active);
    const roomCode = (body.roomCode || snapshot?.roomCode || "LOCAL_DEFAULT").trim();
    const db = await getDb();
    const col = db.collection("live_matches");
    const legacyCol = db.collection("live_match_state");
    const now = new Date();

    if (!active) {
      await col.updateOne(
        { _id: roomCode },
        {
          $set: {
            roomCode,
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
      await legacyCol.updateOne(
        { _id: "latest_live_match" },
        { $set: { active: false, snapshot: null, updatedAt: now } },
        { upsert: true }
      );
      return jsonOk({ ok: true, active: false, roomCode, adminDiceBySeat: {}, adminRepeatSeats: [], pendingCommands: [] });
    }

    // Preserve authoritative server-side Admin dice locks & pending commands per room!
    const existing = await col.findOne({ _id: roomCode });
    const isNewMatch = !existing?.active;

    const setFields = {
      roomCode,
      active: true,
      snapshot: { ...snapshot, roomCode },
      updatedAt: now
    };
    if (isNewMatch) {
      setFields.adminDiceBySeat = {};
      setFields.adminRepeatSeats = [];
      setFields.pendingCommands = [];
    }

    await col.updateOne(
      { _id: roomCode },
      { $set: setFields, $setOnInsert: { createdAt: now } },
      { upsert: true }
    );
    // Keep legacy doc updated for backward compatibility with older APKs
    await legacyCol.updateOne(
      { _id: "latest_live_match" },
      { $set: { active: true, roomCode, snapshot: { ...snapshot, roomCode }, updatedAt: now } },
      { upsert: true }
    );

    const fresh = await col.findOne({ _id: roomCode });
    return jsonOk({
      ok: true,
      active: true,
      roomCode,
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
    const col = db.collection("live_matches");
    const now = new Date();

    let roomCode = (body.roomCode || "").trim();
    if (!roomCode) {
      const latest = await col.findOne({ active: true }, { sort: { updatedAt: -1 } });
      roomCode = latest?._id || "LOCAL_DEFAULT";
    }

    const doc = (await col.findOne({ _id: roomCode })) || {
      _id: roomCode,
      roomCode,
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
        { _id: roomCode },
        { $set: { roomCode, adminDiceBySeat: diceMap, adminRepeatSeats: repeats, updatedAt: now } },
        { upsert: true }
      );
      return jsonOk({ ok: true, roomCode, adminDiceBySeat: diceMap, adminRepeatSeats: repeats });
    }

    if (action === "CLEAR_ALL_DICE") {
      await col.updateOne(
        { _id: roomCode },
        { $set: { roomCode, adminDiceBySeat: {}, adminRepeatSeats: [], updatedAt: now } },
        { upsert: true }
      );
      return jsonOk({ ok: true, roomCode, adminDiceBySeat: {}, adminRepeatSeats: [] });
    }

    if (action === "CONSUME_DICE") {
      const seat = Number(body.seatIndex ?? 0);
      const repeats = Array.isArray(doc.adminRepeatSeats) ? doc.adminRepeatSeats : [];
      const diceMap = { ...(doc.adminDiceBySeat || {}) };
      if (!repeats.includes(seat)) {
        delete diceMap[String(seat)];
        await col.updateOne(
          { _id: roomCode },
          { $set: { adminDiceBySeat: diceMap, updatedAt: now } }
        );
      }
      return jsonOk({ ok: true, roomCode, adminDiceBySeat: diceMap, adminRepeatSeats: repeats });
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
        { _id: roomCode },
        {
          $push: { pendingCommands: { $each: [item], $slice: -20 } },
          $set: { roomCode, updatedAt: now }
        },
        { upsert: true }
      );
      return jsonOk({ ok: true, roomCode, queued: item });
    }

    if (action === "ACK_COMMANDS") {
      const ids = Array.isArray(body.ids) ? body.ids : [];
      if (ids.length > 0) {
        await col.updateOne(
          { _id: roomCode },
          { $pull: { pendingCommands: { id: { $in: ids } } } }
        );
      }
      return jsonOk({ ok: true, roomCode });
    }

    return jsonErr("Unknown action", 400);
  } catch (err) {
    return jsonErr(err.message || "Failed to update live match control");
  }
}
