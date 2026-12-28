import { getDb } from "../../../lib/mongodb";

export const dynamic = "force-dynamic";

export default async function JoinRoomPage({ params }) {
  const { roomCode: rawCode } = await params;
  const roomCode = decodeURIComponent(rawCode || "").trim().toUpperCase();

  let room = null;
  let apkUrl = "https://github.com/bavjihokam/ludo-crown-android/releases/latest";
  try {
    const db = await getDb();
    room = await db.collection("active_rooms").findOne({ roomCode });
    const cfg = await db.collection("admin_config").findOne({ _id: "global_live_config" });
    if (cfg?.apkDownloadUrl) apkUrl = cfg.apkDownloadUrl;
  } catch {}

  const deepLink = `ludocrown://join/${roomCode}`;
  const androidIntent = `intent://join/${roomCode}#Intent;scheme=ludocrown;package=com.ludocrown.app;end`;

  return (
    <main className="min-h-screen flex items-center justify-center p-4 bg-[#06163B] text-white">
      <div className="w-full max-w-md rounded-3xl bg-[#0B1C45] border-2 border-[#F7C631] p-6 text-center shadow-2xl space-y-4">
        <div className="inline-block px-4 py-1.5 rounded-full bg-gradient-to-b from-red-600 to-red-900 border border-[#F7C631] text-[#F7C631] font-black text-xs">
          👑 LUDO CROWN — LIVE ROOM INVITE
        </div>
        <h1 className="text-2xl font-black text-[#F7C631] tracking-wider">
          ROOM CODE: {roomCode}
        </h1>
        {room ? (
          <div className="rounded-2xl bg-[#071333] border border-blue-800 p-4 space-y-1.5 text-sm">
            <p className="font-black text-emerald-400">
              {room.isCashMatch
                ? `💵 CASH TABLE • Entry ₹${room.cashEntryInr} → Win ₹${room.cashPrizePoolInr}`
                : `🎲 ${room.mode} • ${room.variant}`}
            </p>
            <p className="text-blue-200 text-xs font-bold">
              Players Joined: {(room.players || []).length} / {room.maxPlayers} • Status: {room.status}
            </p>
            <p className="text-xs text-white">
              {(room.players || []).map((p) => p.name).join(" vs ")}
            </p>
          </div>
        ) : (
          <p className="text-xs text-blue-200">
            Tap below to open Ludo Crown and join Room <span className="font-black text-[#F7C631]">{roomCode}</span> immediately!
          </p>
        )}

        <a
          href={deepLink}
          className="block w-full py-3.5 rounded-full bg-gradient-to-b from-green-500 to-green-700 border-2 border-green-200 font-black text-white text-base shadow-lg"
        >
          🚀 OPEN IN LUDO CROWN APP
        </a>

        <a
          href={androidIntent}
          className="block w-full py-2.5 rounded-full bg-blue-700 border border-[#F7C631] font-black text-white text-xs"
        >
          📱 Direct Android Deep-Link Launch
        </a>

        <div className="pt-2 border-t border-blue-900 space-y-1">
          <p className="text-[11px] text-blue-300">Don&apos;t have Ludo Crown installed yet?</p>
          <a href={apkUrl} className="inline-block text-xs font-black text-[#F7C631] underline">
            ⬇️ Download Latest Ludo Crown APK
          </a>
        </div>
      </div>
    </main>
  );
}
