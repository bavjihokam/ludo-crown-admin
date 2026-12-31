import { getDb } from "../../../lib/mongodb";

export const dynamic = "force-dynamic";

export default async function JoinRoomPage({ params }) {
  const { roomCode: rawCode } = await params;
  let decoded = "";
  try {
    decoded = decodeURIComponent(rawCode || "");
  } catch {
    decoded = String(rawCode || "");
  }
  const roomCode = decoded.replace(/[^A-Za-z0-9_-]/g, "").trim().toUpperCase().slice(0, 24);

  let room = null;
  let apkUrl = "https://github.com/bavjihokam/ludo-crown-android/releases/latest";
  try {
    const db = await getDb();
    const cutoff = new Date(Date.now() - 15 * 60 * 1000);
    if (roomCode) {
      room = await db.collection("active_rooms").findOne({
        roomCode,
        status: { $in: ["WAITING", "PLAYING"] },
        updatedAt: { $gte: cutoff }
      });
    }
    const cfg = await db.collection("admin_config").findOne({ _id: "global_live_config" });
    if (typeof cfg?.apkDownloadUrl === "string" && /^https:\/\//i.test(cfg.apkDownloadUrl.trim())) {
      apkUrl = cfg.apkDownloadUrl.trim();
    }
  } catch {}

  const encodedRoom = encodeURIComponent(roomCode);
  const deepLink = `ludocrown://join/${encodedRoom}`;
  const fallbackEncoded = encodeURIComponent(apkUrl);
  const androidIntent = `intent://join/${encodedRoom}#Intent;scheme=ludocrown;package=com.ludocrown.app;S.browser_fallback_url=${fallbackEncoded};end`;

  return (
    <main className="min-h-screen flex items-center justify-center p-4 bg-[#06163B] text-white">
      <div className="w-full max-w-md rounded-3xl bg-[#0B1C45] border-2 border-[#F7C631] p-6 text-center shadow-2xl space-y-4">
        <div className="inline-block px-4 py-1.5 rounded-full bg-gradient-to-b from-red-600 to-red-900 border border-[#F7C631] text-[#F7C631] font-black text-xs">
          👑 LUDO CROWN — LIVE ROOM INVITE
        </div>
        <h1 className="text-2xl font-black text-[#F7C631] tracking-wider">
          ROOM CODE: {roomCode || "INVALID"}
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
            {roomCode
              ? `Room ${roomCode} is either waiting to open or has already finished. Tap below to launch Ludo Crown!`
              : "Invalid room invite link."}
          </p>
        )}

        {roomCode && (
          <>
            <a
              href={androidIntent}
              className="block w-full py-3.5 rounded-full bg-gradient-to-b from-green-500 to-green-700 border-2 border-green-200 font-black text-white text-base shadow-lg"
            >
              🚀 OPEN IN LUDO CROWN APP
            </a>

            <a
              href={deepLink}
              className="block w-full py-2.5 rounded-full bg-blue-700 border border-[#F7C631] font-black text-white text-xs"
            >
              🔗 Direct App Scheme (ludocrown://join/{roomCode})
            </a>
          </>
        )}

        <div className="pt-2 border-t border-blue-900 space-y-1">
          <p className="text-[11px] text-blue-300">Don&apos;t have Ludo Crown installed yet?</p>
          <a href={apkUrl} rel="noopener noreferrer" className="inline-block text-xs font-black text-[#F7C631] underline">
            ⬇️ Download Latest Ludo Crown APK
          </a>
        </div>
      </div>
    </main>
  );
}
