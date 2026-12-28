import { getDb, jsonOk, jsonErr, CORS_HEADERS } from "../../../lib/mongodb";

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(req) {
  try {
    const { searchParams } = new URL(req.url);
    const playerId = (searchParams.get("playerId") || "").trim();
    const clubId = (searchParams.get("clubId") || "").trim();
    const db = await getDb();

    if (clubId) {
      const [club, messages] = await Promise.all([
        db.collection("clubs").findOne({ clubId }),
        db.collection("club_messages").find({ clubId }).sort({ createdAt: 1 }).limit(60).toArray()
      ]);
      return jsonOk({ ok: true, club, messages });
    }

    const clubs = await db
      .collection("clubs")
      .find({})
      .sort({ warPoints: -1, createdAt: -1 })
      .limit(30)
      .toArray();

    let myClub = null;
    let myClubMessages = [];
    if (playerId) {
      myClub = clubs.find((c) => (c.members || []).some((m) => m.playerId === playerId)) || null;
      if (myClub) {
        myClubMessages = await db
          .collection("club_messages")
          .find({ clubId: myClub.clubId })
          .sort({ createdAt: 1 })
          .limit(50)
          .toArray();
      }
    }

    return jsonOk({ ok: true, clubs, myClub, myClubMessages });
  } catch (err) {
    return jsonErr(err.message || "Failed to load clubs");
  }
}

export async function POST(req) {
  try {
    const body = await req.json();
    const action = (body.action || "").toUpperCase();
    const db = await getDb();
    const col = db.collection("clubs");
    const now = new Date();

    if (action === "CREATE") {
      const playerId = (body.playerId || "").trim();
      const playerName = (body.playerName || playerId).trim();
      const name = (body.name || "").trim();
      const tag = (body.tag || name.slice(0, 4)).trim().toUpperCase();
      const emblem = (body.emblem || "👑").trim();
      if (!playerId || name.length < 3) return jsonErr("Club name (3+ chars) required", 400);

      // Leave previous club if any
      await col.updateMany(
        { "members.playerId": playerId },
        { $pull: { members: { playerId } } }
      );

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
      const clubId = (body.clubId || "").trim();
      const playerId = (body.playerId || "").trim();
      const playerName = (body.playerName || playerId).trim();
      if (!clubId || !playerId) return jsonErr("clubId and playerId required", 400);

      const club = await col.findOne({ clubId });
      if (!club) return jsonErr("Club not found", 404);
      if ((club.members || []).some((m) => m.playerId === playerId)) return jsonOk({ ok: true, club, message: "Already a member!" });
      if ((club.members || []).length >= (club.maxMembers || 30)) return jsonErr("Club is full (30/30)!", 400);

      await col.updateMany({ "members.playerId": playerId }, { $pull: { members: { playerId } } });
      await col.updateOne(
        { clubId },
        {
          $push: { members: { playerId, playerName, role: "MEMBER", contribution: 0, joinedAt: now.toISOString() } },
          $set: { updatedAt: now }
        }
      );
      await db.collection("players").updateOne({ playerId }, { $set: { clubId: club.clubId, clubName: club.name } });
      const fresh = await col.findOne({ clubId });
      return jsonOk({ ok: true, club: fresh, message: `🤝 Joined ${club.name}!` });
    }

    if (action === "LEAVE") {
      const clubId = (body.clubId || "").trim();
      const playerId = (body.playerId || "").trim();
      await col.updateOne({ clubId }, { $pull: { members: { playerId } }, $set: { updatedAt: now } });
      await db.collection("players").updateOne({ playerId }, { $set: { clubId: "", clubName: "" } });
      return jsonOk({ ok: true, message: "Left club" });
    }

    if (action === "CHAT") {
      const clubId = (body.clubId || "").trim();
      const playerId = (body.playerId || "").trim();
      const playerName = (body.playerName || playerId).trim();
      const text = (body.text || "").trim();
      if (!clubId || !text) return jsonErr("clubId and text required", 400);

      const msg = {
        msgId: "CM" + Date.now(),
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
      const playerId = (body.playerId || "").trim();
      const pts = Math.max(10, Number(body.points) || 50);
      if (!playerId) return jsonErr("playerId required", 400);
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
      const top3 = await col.find({}).sort({ warPoints: -1 }).limit(3).toArray();
      const chests = [500, 250, 100];
      const summary = [];
      for (let i = 0; i < top3.length; i++) {
        const c = top3[i];
        const members = c.members || [];
        if (members.length === 0) continue;
        const perMember = Math.max(5, Math.floor(chests[i] / members.length));
        for (const m of members) {
          await db.collection("players").updateOne(
            { playerId: m.playerId },
            { $inc: { cashBonus: perMember, coins: 1000 }, $set: { updatedAt: now } }
          );
          await db.collection("wallet_transactions").insertOne({
            txnId: "CLW" + Date.now() + Math.floor(Math.random() * 99),
            playerId: m.playerId,
            playerName: m.playerName,
            type: "CLAN_WAR_CHEST",
            amountInr: perMember,
            bucket: "BONUS",
            rakeInr: 0,
            note: `🏟️ Clan War #${i + 1} (${c.name}) Chest Share (+₹${perMember})`,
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
