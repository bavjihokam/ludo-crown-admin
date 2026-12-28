import { getDb, jsonOk, jsonErr, CORS_HEADERS, asSafeString, asFiniteNumber } from "../../../../lib/mongodb";
import { requireAdmin } from "../../../../lib/auth-token";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

function mergeMatchDoc(doc) {
  if (!doc) return null;
  const ageMs = Date.now() - new Date(doc.updatedAt || 0).getTime();
  const isFreshActive = Boolean(doc.active && doc.snapshot && ageMs <= 10 * 60 * 1000);
  if (!isFreshActive) return null;
  // Server adminDiceBySeat / adminRepeatSeats are AUTHORITATIVE — NEVER union back stale snapshot locks (fixes cleared-dice resurrection!)
  const adminDiceBySeat = doc.adminDiceBySeat || {};
  const adminRepeatSeats = Array.isArray(doc.adminRepeatSeats) ? doc.adminRepeatSeats : [];
  return {
    ...doc.snapshot,
    roomCode: doc.roomCode || doc.snapshot.roomCode || String(doc._id),
    updatedAt: doc.updatedAt,
    queuedDiceBySeat: adminDiceBySeat,
    repeatLockSeats: adminRepeatSeats
  };
}

export async function GET(req) {
  try {
    const db = await getDb();
    const { searchParams } = new URL(req.url);
    const requestedRoom = asSafeString(searchParams.get("roomCode"), 64);

    // Listing ALL simultaneous live matches requires Super Admin; single-room polling allowed for active game client
    if (!requestedRoom) {
      const denied = await requireAdmin(req, db);
      if (denied) return denied;
    }

    const col = db.collection("live_matches");
    const cutoff = new Date(Date.now() - 10 * 60 * 1000);

    let activeDocs = [];
    let targetDoc = null;

    if (requestedRoom) {
      targetDoc = await col.findOne({ _id: requestedRoom });
      // Also return activeDocs list if caller is admin (for Multi-Match switcher)
      if (!targetDoc) {
        targetDoc = await col.findOne({ roomCode: requestedRoom });
      }
      activeDocs = await col
        .find({ active: true, updatedAt: { $gte: cutoff } })
        .sort({ updatedAt: -1 })
        .limit(20)
        .toArray();
    } else {
      activeDocs = await col
        .find({ active: true, updatedAt: { $gte: cutoff } })
        .sort({ updatedAt: -1 })
        .limit(20)
        .toArray();
      if (activeDocs.length > 0) {
        targetDoc = activeDocs[0];
      }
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
    const roomCode = asSafeString(body.roomCode || snapshot?.roomCode || "LOCAL_DEFAULT", 64);
    const db = await getDb();
    const col = db.collection("live_matches");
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
      return jsonOk({ ok: true, active: false, roomCode, adminDiceBySeat: {}, adminRepeatSeats: [], pendingCommands: [] });
    }

    // Preserve pre-queued adminDiceBySeat / adminRepeatSeats / pendingCommands cleanly (never wipe them!)
    await col.updateOne(
      { _id: roomCode },
      {
        $set: {
          roomCode,
          active: true,
          snapshot: { ...snapshot, roomCode },
          updatedAt: now
        },
        $setOnInsert: {
          adminDiceBySeat: {},
          adminRepeatSeats: [],
          pendingCommands: [],
          createdAt: now
        }
      },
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
    const action = asSafeString(body.action, 32).toUpperCase();
    const db = await getDb();
    const col = db.collection("live_matches");
    const now = new Date();

    // Admin-only director controls strictly require Super Admin authentication!
    if (["SET_PLAYER_DICE", "CLEAR_ALL_DICE", "QUEUE_CMD"].includes(action)) {
      const denied = await requireAdmin(req, db);
      if (denied) return denied;
    }

    let roomCode = asSafeString(body.roomCode, 64);
    if (!roomCode) {
      const latest = await col.findOne({ active: true }, { sort: { updatedAt: -1 } });
      roomCode = latest?._id || "LOCAL_DEFAULT";
    }

    if (action === "SET_PLAYER_DICE") {
      const seat = Math.floor(asFiniteNumber(body.seatIndex, -1));
      if (seat < 0 || seat > 5) return jsonErr("Valid seatIndex (0-5) required", 400);
      const value = Math.floor(asFiniteNumber(body.value, 0));
      const repeatLock = Boolean(body.repeatLock);

      // Atomic dot-notation update (eliminates concurrent read-modify-write lost updates!)
      if (value >= 1 && value <= 6) {
        const ops = {
          $set: { roomCode, [`adminDiceBySeat.${seat}`]: value, updatedAt: now },
          $setOnInsert: { active: true, pendingCommands: [], createdAt: now }
        };
        if (repeatLock) ops.$addToSet = { adminRepeatSeats: seat };
        else ops.$pull = { adminRepeatSeats: seat };
        await col.updateOne({ _id: roomCode }, ops, { upsert: true });
      } else {
        await col.updateOne(
          { _id: roomCode },
          {
            $unset: { [`adminDiceBySeat.${seat}`]: "" },
            $pull: { adminRepeatSeats: seat },
            $set: { roomCode, updatedAt: now }
          },
          { upsert: true }
        );
      }
      const fresh = await col.findOne({ _id: roomCode });
      return jsonOk({
        ok: true,
        roomCode,
        adminDiceBySeat: fresh?.adminDiceBySeat || {},
        adminRepeatSeats: fresh?.adminRepeatSeats || []
      });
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
      const seat = Math.floor(asFiniteNumber(body.seatIndex, -1));
      if (seat < 0 || seat > 5) return jsonErr("Valid seatIndex (0-5) required", 400);
      // Only unset if NOT repeat-locked (atomic filter guard!)
      await col.updateOne(
        { _id: roomCode, adminRepeatSeats: { $ne: seat } },
        { $unset: { [`adminDiceBySeat.${seat}`]: "" }, $set: { updatedAt: now } }
      );
      const fresh = await col.findOne({ _id: roomCode });
      return jsonOk({
        ok: true,
        roomCode,
        adminDiceBySeat: fresh?.adminDiceBySeat || {},
        adminRepeatSeats: fresh?.adminRepeatSeats || []
      });
    }

    if (action === "QUEUE_CMD") {
      const cmd = asSafeString(body.cmd, 32);
      const args = asSafeString(body.args, 128);
      if (!cmd) return jsonErr("cmd required", 400);
      const item = {
        id: asSafeString(body.cmdId, 64) || "cmd_" + Date.now() + "_" + Math.floor(100 + Math.random() * 899),
        cmd,
        args,
        createdAt: now.toISOString()
      };
      await col.updateOne(
        { _id: roomCode },
        {
          $push: { pendingCommands: { $each: [item], $slice: -20 } },
          $set: { roomCode, updatedAt: now },
          $setOnInsert: { active: true, adminDiceBySeat: {}, adminRepeatSeats: [], createdAt: now }
        },
        { upsert: true }
      );
      return jsonOk({ ok: true, roomCode, queued: item });
    }

    if (action === "ACK_COMMANDS") {
      const ids = Array.isArray(body.ids) ? body.ids.filter((x) => typeof x === "string") : [];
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
