import { getDb, jsonOk, jsonErr, CORS_HEADERS, asSafeString, asFiniteNumber } from "../../../lib/mongodb";
import { requireAdmin, verifyPlayerAccess } from "../../../lib/auth-token";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(req) {
  try {
    const { searchParams } = new URL(req.url);
    const playerId = asSafeString(searchParams.get("playerId"), 128);
    const clubId = asSafeString(searchParams.get("clubId"), 64);
    const db = await getDb();

    if (clubId) {
      const [club, latestMsgs] = await Promise.all([
        db.collection("clubs").findOne({ clubId }),
        // Fetch MOST RECENT 60 messages (sort -1 then reverse!) so chat never freezes past 60 msgs!
        db.collection("club_messages").find({ clubId }).sort({ createdAt: -1 }).limit(60).toArray()
      ]);
      return jsonOk({ ok: true, club, messages: latestMsgs.reverse() });
    }

    const [clubs, myClub] = await Promise.all([
      db.collection("clubs").find({}).sort({ warPoints: -1, createdAt: -1 }).limit(30).toArray(),
      // Direct lookup so myClub works even if ranked #31+!
      playerId ? db.collection("clubs").findOne({ "members.playerId": playerId }) : Promise.resolve(null)
    ]);

    let myClubMessages = [];
    if (myClub) {
      const latest = await db
        .collection("club_messages")
        .find({ clubId: myClub.clubId })
        .sort({ createdAt: -1 })
        .limit(50)
        .toArray();
      myClubMessages = latest.reverse();
    }

    return jsonOk({ ok: true, clubs, myClub, myClubMessages });
  } catch (err) {
    return jsonErr(err.message || "Failed to load clubs");
  }
}

async function cleanupEmptyOrTransferLeader(col, playerId, now, excludeClubId = "") {
  const query = excludeClubId
    ? { clubId: { $ne: excludeClubId }, "members.playerId": playerId }
    : { "members.playerId": playerId };
  const prevClubs = await col.find(query).toArray();
  for (const prev of prevClubs) {
    const remaining = (prev.members || []).filter((m) => m.playerId !== playerId);
    if (remaining.length === 0) {
      await col.deleteOne({ clubId: prev.clubId });
    } else if (prev.leaderId === playerId) {
      const nextLeader = remaining[0];
      const nextMembers = remaining.map((m, idx) => (idx === 0 ? { ...m, role: "LEADER" } : m));
      await col.updateOne(
        { clubId: prev.clubId },
        {
          $set: {
            leaderId: nextLeader.playerId,
            leaderName: nextLeader.playerName,
            members: nextMembers,
            updatedAt: now
          }
        }
      );
    } else {
      await col.updateOne(
        { clubId: prev.clubId },
        { $pull: { members: { playerId } }, $set: { updatedAt: now } }
      );
    }
  }
}

export async function POST(req) {
  try {
    const body = await req.json();
    const action = asSafeString(body.action, 32).toUpperCase();
    const db = await getDb();
    const col = db.collection("clubs");
    const now = new Date();

    if (action === "CREATE") {
      const playerId = asSafeString(body.playerId, 128);
      const playerName = asSafeString(body.playerName || playerId, 64);
      const name = asSafeString(body.name, 48);
      const tag = asSafeString(body.tag || name.slice(0, 4), 8).toUpperCase();
      const emblem = asSafeString(body.emblem || "👑", 8);
      if (!playerId || name.length < 3) return jsonErr("Club name (3+ chars) required", 400);

      const access = await verifyPlayerAccess(req, playerId, db);
      if (!access.ok) return access.response;

      await cleanupEmptyOrTransferLeader(col, playerId, now);

      const club = {
        clubId: "CLB" + Date.now().toString().slice(-6) + Math.floor(10 + Math.random() * 89),
        name,
        tag,
        emblem,
        leaderId: playerId,
        leaderName: playerName,
        maxMembers: 30,
        warPoints: 100,
        weeklyChestInr: 250,
        members: [{ playerId, playerName, role: "LEADER", contribution: 100, joinedAt: now.toISOString() }],
        createdAt: now,
        updatedAt: now
      };
      await col.insertOne(club);
      await db.collection("players").updateOne({ playerId }, { $set: { clubId: club.clubId, clubName: club.name } });
      return jsonOk({ ok: true, club, message: `🏟️ Club "${name}" created!` });
    }

    if (action === "JOIN") {
      const clubId = asSafeString(body.clubId, 64);
      const playerId = asSafeString(body.playerId, 128);
      const playerName = asSafeString(body.playerName || playerId, 64);
      if (!clubId || !playerId) return jsonErr("clubId and playerId required", 400);

      const access = await verifyPlayerAccess(req, playerId, db);
      if (!access.ok) return access.response;

      const existingClub = await col.findOne({ clubId });
      if (!existingClub) return jsonErr("Club not found", 404);
      if ((existingClub.members || []).some((m) => m.playerId === playerId)) {
        return jsonOk({ ok: true, club: existingClub, message: "Already a member!" });
      }

      // ATOMIC join with capacity & duplicate-member guard!
      const joined = await col.findOneAndUpdate(
        {
          clubId,
          "members.playerId": { $ne: playerId },
          $expr: { $lt: [{ $size: { $ifNull: ["$members", []] } }, { $ifNull: ["$maxMembers", 30] }] }
        },
        {
          $push: { members: { playerId, playerName, role: "MEMBER", contribution: 0, joinedAt: now.toISOString() } },
          $set: { updatedAt: now }
        },
        { returnDocument: "after" }
      );
      if (!joined) return jsonErr("Club is full (30/30)!", 409);

      // Remove from any OTHER previous clubs cleanly (excluding newly joined clubId!)
      await cleanupEmptyOrTransferLeader(col, playerId, now, clubId);
      // Re-ensure membership in target club (cleanup only touched others, or if we scoped by ne)
      await db.collection("players").updateOne({ playerId }, { $set: { clubId: joined.clubId, clubName: joined.name } });
      const fresh = await col.findOne({ clubId });
      return jsonOk({ ok: true, club: fresh || joined, message: `🤝 Joined ${existingClub.name}!` });
    }

    if (action === "LEAVE") {
      const playerId = asSafeString(body.playerId, 128);
      if (!playerId) return jsonErr("playerId required", 400);
      const access = await verifyPlayerAccess(req, playerId, db);
      if (!access.ok) return access.response;

      await cleanupEmptyOrTransferLeader(col, playerId, now);
      await db.collection("players").updateOne({ playerId }, { $set: { clubId: "", clubName: "" } });
      return jsonOk({ ok: true, message: "Left club" });
    }

    if (action === "CHAT") {
      const clubId = asSafeString(body.clubId, 64);
      const playerId = asSafeString(body.playerId, 128);
      const playerName = asSafeString(body.playerName || playerId, 64);
      const text = asSafeString(body.text, 300);
      if (!clubId || !playerId || !text) return jsonErr("clubId, playerId and text required", 400);

      const access = await verifyPlayerAccess(req, playerId, db);
      if (!access.ok) return access.response;
      const pl = await db.collection("players").findOne({ playerId });
      if (pl?.muted || pl?.banned) return jsonErr("Chat disabled for your account", 403);

      const msg = {
        msgId: "CM" + Date.now() + "_" + Math.floor(10 + Math.random() * 89),
        clubId,
        playerId,
        playerName,
        text,
        createdAt: now
      };
      await db.collection("club_messages").insertOne(msg);
      return jsonOk({ ok: true, message: msg });
    }

    if (action === "ADD_WAR_POINTS") {
      const playerId = asSafeString(body.playerId, 128);
      if (!playerId) return jsonErr("playerId required", 400);
      const access = await verifyPlayerAccess(req, playerId, db);
      if (!access.ok) return access.response;
      // Bounded war points per win (max 50 unless Admin)
      const pts = access.isAdmin
        ? Math.max(10, Math.min(5000, Math.round(asFiniteNumber(body.points, 50))))
        : 50;
      await col.updateOne(
        { "members.playerId": playerId },
        {
          $inc: { warPoints: pts, "members.$.contribution": pts },
          $set: { updatedAt: now }
        }
      );
      return jsonOk({ ok: true, added: pts });
    }

    if (action === "PAYOUT_CLAN_WAR") {
      const denied = await requireAdmin(req, db);
      if (denied) return denied;

      // Require warPoints > 0 so repeated payout clicks cannot mint free cash on 0-point clubs!
      const top3 = await col.find({ warPoints: { $gt: 0 } }).sort({ warPoints: -1 }).limit(3).toArray();
      if (top3.length === 0) {
        return jsonErr("No clubs have active Clan War points (> 0) to pay out!", 400);
      }
      const chests = [500, 250, 100];
      const summary = [];
      for (let i = 0; i < top3.length; i++) {
        const c = top3[i];
        const members = c.members || [];
        if (members.length === 0) continue;
        const perMember = Math.max(5, Math.floor(chests[i] / members.length));
        for (const m of members) {
          const gid = "CLWG_" + Date.now() + "_" + i + "_" + Math.floor(10 + Math.random() * 89);
          await db.collection("players").updateOne(
            { playerId: m.playerId },
            {
              $inc: { cashBonus: perMember, coins: 1000 },
              $set: { updatedAt: now },
              $push: {
                pendingGrants: {
                  grantId: gid,
                  mode: "DELTA",
                  coinsDelta: 1000,
                  diamondsDelta: 0,
                  note: `🏟️ Clan War #${i + 1} (${c.name}) +1,000 Coins`,
                  createdAt: now.toISOString()
                }
              }
            }
          );
          await db.collection("wallet_transactions").insertOne({
            txnId: "CLW" + Date.now() + "_" + Math.floor(100 + Math.random() * 899),
            playerId: m.playerId,
            playerName: m.playerName,
            type: "CLAN_WAR_CHEST",
            amountInr: perMember,
            bucket: "BONUS",
            rakeInr: 0,
            note: `🏟️ Clan War #${i + 1} (${c.name}) Chest Share (+₹${perMember} + 1,000 Coins)`,
            status: "SUCCESS",
            createdAt: now
          });
        }
        summary.push({ rank: i + 1, club: c.name, members: members.length, perMember });
      }
      await col.updateMany({}, { $set: { warPoints: 0, updatedAt: now } });
      await db.collection("audit_logs").insertOne({
        source: "WEB_ADMIN",
        action: "CLAN_WAR_PAYOUT",
        details: summary.map((s) => `#${s.rank} ${s.club}: ₹${s.perMember}/member`).join(" | "),
        createdAt: now
      });
      return jsonOk({ ok: true, summary });
    }

    return jsonErr("Unknown clubs action", 400);
  } catch (err) {
    return jsonErr(err.message || "Club operation failed");
  }
}
