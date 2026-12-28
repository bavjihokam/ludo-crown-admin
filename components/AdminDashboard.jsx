"use client";

import { useEffect, useRef, useState } from "react";
import { WebAdminMqttBridge } from "../lib/mqtt-admin-client";
import { adminFetchJson, getAdminToken, setAdminToken, clearAdminToken } from "../lib/admin-fetch";
import LiveBoardDirector from "./LiveBoardDirector";
import RmgAdminPanel from "./RmgAdminPanel";
import ProOpsAdminPanel from "./ProOpsAdminPanel";
import AnalyticsEnterprisePanel from "./AnalyticsEnterprisePanel";
import UserWalletEditModal from "./UserWalletEditModal";

const DEFAULT_CONFIG = {
  configRev: 0,
  maintenanceMode: false,
  maintenanceMessage: "Scheduled Server Upgrade in progress. Back in 10 minutes!",
  globalAnnouncement: "",
  minRequiredVersion: "1.0.0",
  featureOnline: true,
  featureFriendsVoice: true,
  feature5p6pBoards: true,
  featureTournament: true,
  featureSnakesLadders: true,
  featureSevenUpDown: true,
  featureSpinWheel: true,
  featureAdda: true,
  winRewardMultiplier: 1.0,
  houseRakePercent: 5,
  globalStoreDiscountPercent: 0,
  flashSale50Active: true,
  starterPackInr: 25,
  crownPassInr: 199,
  noAdsInr: 99,
  bannerAdsEnabled: true,
  interstitialAdsEnabled: true,
  rewardedAdsEnabled: true,
  rewardedAdCoinPayout: 1000,
  interstitialEveryNMatches: 1,
  admobAppId: "ca-app-pub-3940256099942544~3347511713",
  admobBannerId: "ca-app-pub-3940256099942544/6300978111",
  admobRewardedId: "ca-app-pub-3940256099942544/5224354917",
  classicTurnSeconds: 15,
  rushTurnSeconds: 10,
  rushMatchSeconds: 180,
  aiDifficulty: "PRO",
  qaTestModeEnabled: false,
  qaForcedDice: 0,
  bannedUsernames: [],
  mutedUsernames: [],
  promoCodes: [
    { code: "KING5000", rewardCoins: 5000, rewardDiamonds: 25, active: true, redeemedByMe: false },
    { code: "ROYALVIP", rewardCoins: 2500, rewardDiamonds: 50, active: true, redeemedByMe: false },
    { code: "LUDO2026", rewardCoins: 10000, rewardDiamonds: 100, active: true, redeemedByMe: false }
  ],
  rmgEnabled: true,
  rmgAllowTestTopup: false,
  adminUpiId: "ludocrown@upi",
  adminUpiName: "Ludo Crown Official",
  minDepositInr: 50,
  maxDepositInr: 50000,
  minWithdrawInr: 100,
  maxWithdrawInr: 25000,
  platformRakePercent: 10,
  bonusUsablePercent: 10,
  referralBonusInr: 25,
  kycRequiredForWithdraw: false,
  cashHouseEdgePercent: 0,
  allowOnlineBotFill: false,
  botFillWaitSeconds: 25,
  supremeMatchSeconds: 240,
  latestAppVersion: "7.3.0",
  forceUpdateEnabled: false,
  apkDownloadUrl: "https://github.com/bavjihokam/ludo-crown-android/releases/latest",
  updateReleaseNotes: "Ludo Crown v7.3.0: Full Security, Financial Atomicity, Real UPI QR & Live Control!",
  vipCashbackEnabled: true,
  tdsEnabled: false,
  tdsPercent: 30,
  defaultAffiliatePercent: 15,
  turboMovesPerPlayer: 24
};

const TABS = [
  { id: "overview", icon: "📊", label: "Overview" },
  { id: "analytics", icon: "📈", label: "Analytics, Clubs & Drops" },
  { id: "rmg", icon: "💵", label: "Real Money (RMG)" },
  { id: "proops", icon: "🎧", label: "Support, Escrow & Cups" },
  { id: "livegame", icon: "🎮", label: "Live Game Control" },
  { id: "liveops", icon: "📢", label: "Live Ops & Flags" },
  { id: "economy", icon: "💰", label: "Economy & Grants" },
  { id: "store", icon: "🛒", label: "Store & Promos" },
  { id: "ads", icon: "🎬", label: "AdMob Control" },
  { id: "rules", icon: "🎲", label: "Rules & QA Dice" },
  { id: "users", icon: "👥", label: "Users & Bans" },
  { id: "audit", icon: "🔐", label: "Security & Audit" }
];

export default function AdminDashboard() {
  const [unlocked, setUnlocked] = useState(false);
  const [pinInput, setPinInput] = useState("");
  const [pinErr, setPinErr] = useState("");
  const [unlocking, setUnlocking] = useState(false);
  const [activeTab, setActiveTab] = useState("overview");

  const [config, setConfig] = useState(DEFAULT_CONFIG);
  const [cloudOnline, setCloudOnline] = useState(false);
  const [cloudMsg, setCloudMsg] = useState("Connecting to Cloud...");
  const [dbHealth, setDbHealth] = useState({ connected: false, database: "ludo_crown", counts: {} });
  const [dbPlayers, setDbPlayers] = useState([]);
  const [dbMatches, setDbMatches] = useState([]);
  const [devices, setDevices] = useState([]);
  const [liveMatch, setLiveMatch] = useState(null);
  const [liveMatches, setLiveMatches] = useState([]);
  const [selectedRoomCode, setSelectedRoomCode] = useState("");
  const selectedRoomRef = useRef("");
  const liveFetchSeqRef = useRef(0);
  useEffect(() => {
    selectedRoomRef.current = selectedRoomCode;
  }, [selectedRoomCode]);
  const [auditLogs, setAuditLogs] = useState([
    { id: "init", time: new Date().toLocaleTimeString(), source: "WEB_ADMIN", action: "CONSOLE_BOOT", details: "Ludo Crown v7.3 Web Super Admin ready" }
  ]);
  const [toast, setToast] = useState("");
  const [busyKey, setBusyKey] = useState("");

  // Form states
  const [grantTarget, setGrantTarget] = useState("ALL");
  const [grantCoins, setGrantCoins] = useState("5000");
  const [grantDiamonds, setGrantDiamonds] = useState("50");
  const [grantNote, setGrantNote] = useState("Super Admin Gift 🎁");
  const [newPromo, setNewPromo] = useState({ code: "", coins: "5000", diamonds: "50" });
  const [banName, setBanName] = useState("");
  const [newPin, setNewPin] = useState("");
  const [userSearch, setUserSearch] = useState("");
  const [editingPlayer, setEditingPlayer] = useState(null);

  const bridgeRef = useRef(null);
  const configRef = useRef(DEFAULT_CONFIG);
  useEffect(() => {
    configRef.current = config;
  }, [config]);

  // Verify existing session token on mount (NEVER expose adminPin or private DB before server auth!)
  useEffect(() => {
    const existingTok = getAdminToken();
    if (!existingTok) return;
    adminFetchJson("/api/admin/auth").then((res) => {
      if (res?.ok && res.authorized) {
        setUnlocked(true);
      } else {
        clearAdminToken();
      }
    });
  }, []);

  async function handlePinUnlock() {
    if (unlocking) return;
    const cleanPin = pinInput.trim();
    if (cleanPin.length < 4) {
      setPinErr("Enter your Super Admin PIN.");
      return;
    }
    setUnlocking(true);
    setPinErr("");
    try {
      const res = await adminFetchJson("/api/admin/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin: cleanPin })
      });
      if (res?.ok && res.adminToken) {
        setAdminToken(res.adminToken);
        setUnlocked(true);
        setPinInput("");
      } else {
        setPinErr(res?.error || "Incorrect Super Admin PIN!");
      }
    } finally {
      setUnlocking(false);
    }
  }

  async function fetchLiveMatchFromMongo(explicitRoom) {
    const reqSeq = ++liveFetchSeqRef.current;
    try {
      const targetRoom = explicitRoom !== undefined ? explicitRoom : selectedRoomRef.current;
      const qs = targetRoom ? `?roomCode=${encodeURIComponent(targetRoom)}` : "";
      const res = await adminFetchJson(`/api/match/live${qs}`);
      if (reqSeq !== liveFetchSeqRef.current) return; // Drop stale in-flight poll!
      if (res?.ok) {
        const list = Array.isArray(res.liveMatches) ? res.liveMatches : [];
        setLiveMatches(list);
        if (res.liveMatch && res.liveMatch.active) {
          setLiveMatch(res.liveMatch);
          if (!selectedRoomRef.current && res.liveMatch.roomCode) {
            selectedRoomRef.current = res.liveMatch.roomCode;
            setSelectedRoomCode(res.liveMatch.roomCode);
          }
        } else if (list.length > 0 && targetRoom && !list.some((m) => m.roomCode === targetRoom)) {
          // Selected room ended — switch cleanly to another live match if any
          const nextRc = list[0].roomCode;
          selectedRoomRef.current = nextRc;
          setSelectedRoomCode(nextRc);
          fetchLiveMatchFromMongo(nextRc);
        } else {
          // Match ended — clear frozen board cleanly!
          setLiveMatch(null);
          if (!list.length) {
            selectedRoomRef.current = "";
            setSelectedRoomCode("");
          }
        }
      }
    } catch {}
  }

  async function refreshFromMongo() {
    try {
      const targetRoom = selectedRoomRef.current;
      const lmUrl = targetRoom ? `/api/match/live?roomCode=${encodeURIComponent(targetRoom)}` : "/api/match/live";
      const [hRes, cRes, pRes, mRes, aRes, lmRes] = await Promise.all([
        adminFetchJson("/api/health"),
        adminFetchJson("/api/admin/config"),
        adminFetchJson("/api/players"),
        adminFetchJson("/api/matches"),
        adminFetchJson("/api/admin/audit"),
        adminFetchJson(lmUrl)
      ]);
      if (hRes?.ok) setDbHealth(hRes);
      if (cRes?.ok && cRes.config) {
        const merged = { ...DEFAULT_CONFIG, ...cRes.config };
        delete merged.adminPin;
        configRef.current = merged;
        setConfig(merged);
      }
      if (pRes?.ok && Array.isArray(pRes.players)) setDbPlayers(pRes.players);
      if (mRes?.ok && Array.isArray(mRes.matches)) setDbMatches(mRes.matches);
      if (lmRes?.ok) {
        if (Array.isArray(lmRes.liveMatches)) setLiveMatches(lmRes.liveMatches);
        setLiveMatch(lmRes.liveMatch?.active ? lmRes.liveMatch : null);
      }
      if (aRes?.ok && Array.isArray(aRes.logs)) {
        setAuditLogs(
          aRes.logs.map((l, idx) => ({
            id: l._id || String(idx),
            time: l.createdAt ? new Date(l.createdAt).toLocaleTimeString() : "",
            source: l.source || "DB",
            action: l.action || "",
            details: l.details || ""
          }))
        );
      }
    } catch {}
  }

  // Only load MongoDB admin data & connect MQTT AFTER server-verified PIN unlock!
  useEffect(() => {
    if (!unlocked) return;
    refreshFromMongo();

    const bridge = new WebAdminMqttBridge({
      onStatus: (ok, msg) => {
        setCloudOnline(ok);
        setCloudMsg(msg);
      },
      onConfigReceived: (jsonStr) => {
        try {
          const parsed = JSON.parse(jsonStr);
          delete parsed.adminPin;
          const incomingRev = Number(parsed.configRev || 0);
          const currentRev = Number(configRef.current.configRev || 0);
          // Strict monotonic guard: reject older OR configRev:0 retained payloads!
          if (currentRev > 0 && incomingRev < currentRev) {
            return;
          }
          const merged = { ...configRef.current, ...parsed };
          configRef.current = merged;
          setConfig(merged);
          setAuditLogs((logs) => [
            { id: Date.now() + "", time: new Date().toLocaleTimeString(), source: "ANDROID_APP", action: "CONFIG_RECEIVED", details: "Synced live update from Android App" },
            ...logs
          ].slice(0, 60));
        } catch {}
      },
      onTelemetryReceived: (dev) => {
        setDevices((prev) => [dev, ...prev.filter((d) => d.name !== dev.name)].slice(0, 20));
      },
      onLiveMatchReceived: (snap) => {
        if (!snap?.roomCode) return;
        const sel = selectedRoomRef.current;
        if (!sel || snap.roomCode === sel) {
          if (snap.active) {
            setLiveMatch(snap);
            if (!sel) {
              selectedRoomRef.current = snap.roomCode;
              setSelectedRoomCode(snap.roomCode);
            }
          } else if (snap.roomCode === sel) {
            setLiveMatch(null);
          }
        }
      }
    });
    bridge.connect();
    bridgeRef.current = bridge;
    return () => bridge.disconnect();
  }, [unlocked]);

  useEffect(() => {
    if (!unlocked || activeTab !== "livegame") return;
    fetchLiveMatchFromMongo();
    bridgeRef.current?.publishMatchDirectorCmd("REQ_STATE", "NOW", "ALL");
    const poll = setInterval(() => {
      fetchLiveMatchFromMongo();
    }, 1500);
    return () => clearInterval(poll);
  }, [unlocked, activeTab]);

  function notify(msg) {
    setToast(msg);
    setTimeout(() => setToast(""), 3000);
  }

  async function pushUpdate(action, details, updater) {
    const prev = configRef.current;
    const rawNext = typeof updater === "function" ? updater(prev) : { ...prev, ...updater };
    const next = { ...rawNext, rmgAllowTestTopup: false, configRev: Number(prev.configRev || 0) + 1 };
    const uiCopy = { ...next };
    delete uiCopy.adminPin;
    configRef.current = uiCopy;
    setConfig(uiCopy);

    const res = await adminFetchJson("/api/admin/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config: next, action, details, source: "WEB_ADMIN" })
    });

    if (!res?.ok) {
      // Revert optimistic UI update on failure!
      configRef.current = prev;
      setConfig(prev);
      notify(`⚠️ Failed to save ${action}: ${res?.error || "Server error"}`);
      return;
    }

    const confirmed = { ...DEFAULT_CONFIG, ...(res.config || uiCopy) };
    delete confirmed.adminPin;
    if (Number(confirmed.configRev || 0) >= Number(configRef.current.configRev || 0)) {
      configRef.current = confirmed;
      setConfig(confirmed);
      bridgeRef.current?.publishConfig(confirmed);
    }
    setAuditLogs((logs) => [
      { id: Date.now() + "", time: new Date().toLocaleTimeString(), source: "WEB_ADMIN", action, details },
      ...logs
    ].slice(0, 60));
    notify(`💾 Saved to MongoDB & Pushed Live: ${action}`);
  }

  if (!unlocked) {
    return (
      <main className="min-h-screen flex items-center justify-center p-4">
        <div className="w-full max-w-md rounded-3xl royal-glass-card border-2 border-royal-gold/80 p-7 text-center relative overflow-hidden">
          <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-transparent via-yellow-300 to-transparent opacity-90" />
          <div className="w-16 h-16 mx-auto mb-4 rounded-2xl bg-gradient-to-b from-yellow-300 via-amber-400 to-amber-600 p-[2px] shadow-lg shadow-amber-500/30">
            <div className="w-full h-full rounded-[14px] bg-gradient-to-b from-royal-800 to-royal-950 flex items-center justify-center text-3xl">
              👑
            </div>
          </div>
          <div className="inline-block px-4 py-1 rounded-full bg-gradient-to-r from-red-700 via-red-600 to-red-700 border border-royal-gold/80 text-yellow-200 font-black text-xs tracking-wider mb-3 shadow">
            LUDO CROWN v7.4 • SUPER ADMIN VAULT
          </div>
          <p className="text-blue-200/90 text-xs font-medium mb-5">
            Server-Verified HMAC Authentication • MongoDB Atlas & Live MQTT
          </p>
          <input
            type="password"
            maxLength={8}
            value={pinInput}
            onChange={(e) => { setPinInput(e.target.value); setPinErr(""); }}
            onKeyDown={(e) => { if (e.key === "Enter") handlePinUnlock(); }}
            placeholder="••••"
            className="w-full text-center text-2xl tracking-[0.45em] font-black bg-royal-950/90 border-2 border-blue-500/50 focus:border-royal-gold rounded-2xl py-3.5 px-4 text-royal-gold outline-none transition mb-3 shadow-inner"
          />
          {pinErr && (
            <p className="text-red-300 bg-red-950/70 border border-red-500/40 rounded-xl py-2 px-3 text-xs font-bold mb-3">
              ⚠️ {pinErr}
            </p>
          )}
          <button
            disabled={unlocking}
            onClick={handlePinUnlock}
            className="w-full py-3.5 rounded-2xl bg-gradient-to-b from-emerald-400 via-emerald-500 to-emerald-700 border border-emerald-200/80 font-black text-white tracking-wide royal-btn-3d disabled:opacity-50"
          >
            {unlocking ? "⏳ VERIFYING PIN..." : "🔓 UNLOCK COMMAND CENTER"}
          </button>
        </div>
      </main>
    );
  }

  return (
    <div className="min-h-screen flex flex-col">
      <header className="sticky top-0 z-30 royal-header-glass border-b border-royal-gold/40 px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-yellow-300 via-amber-400 to-amber-600 p-[1.5px] shadow-md shadow-amber-500/20 shrink-0">
            <div className="w-full h-full rounded-[10px] bg-royal-900 flex items-center justify-center text-xl">👑</div>
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-base sm:text-lg font-black bg-gradient-to-r from-yellow-200 via-royal-gold to-amber-400 bg-clip-text text-transparent tracking-wide">
                LUDO CROWN v7.4
              </h1>
              <span className="hidden sm:inline-block px-2 py-0.5 rounded-md bg-blue-500/20 border border-blue-400/40 text-[10px] font-black text-blue-200">
                COMMAND CENTER
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold mt-0.5">
              <span className={`inline-flex items-center gap-1.5 ${dbHealth.connected ? "text-emerald-300" : "text-red-400"}`}>
                <span className={`w-2 h-2 rounded-full ${dbHealth.connected ? "bg-emerald-400 animate-pulse" : "bg-red-500"}`} />
                {dbHealth.connected ? `Atlas (${dbHealth.database})` : "Connecting Atlas..."}
              </span>
              <span className="text-blue-400/50">•</span>
              <span className={cloudOnline ? "text-emerald-300" : "text-amber-300"}>{cloudMsg}</span>
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className={`px-3 py-1.5 rounded-full text-xs font-black border ${config.maintenanceMode ? "bg-red-600/90 border-red-300/60 text-white" : "bg-emerald-600/25 border-emerald-400/50 text-emerald-200"}`}>
            {config.maintenanceMode ? "🚧 MAINTENANCE ON" : "● SYSTEM LIVE"}
          </span>
          {!cloudOnline && (
            <button
              onClick={() => bridgeRef.current?.reconnect()}
              className="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-xs font-black royal-btn-3d"
            >
              🔌 Reconnect
            </button>
          )}
          <button
            onClick={() => pushUpdate("FORCE_SYNC_ALL", "Manual full config push to Android devices", (c) => c)}
            className="px-3.5 py-1.5 rounded-xl bg-gradient-to-b from-blue-500 to-blue-700 border border-royal-gold/70 text-xs font-black royal-btn-3d"
          >
            📡 Sync Phones
          </button>
          <button
            onClick={() => { clearAdminToken(); setUnlocked(false); }}
            className="px-3.5 py-1.5 rounded-xl bg-gradient-to-b from-red-600 to-red-800 border border-red-400/50 text-xs font-black royal-btn-3d"
          >
            🔒 Lock
          </button>
        </div>
      </header>

      {toast && (
        <div className="fixed top-20 left-1/2 -translate-x-1/2 z-50 px-5 py-2.5 rounded-2xl royal-glass-card border-2 border-royal-gold text-yellow-200 font-black text-xs sm:text-sm shadow-2xl">
          {toast}
        </div>
      )}

      <nav className="flex gap-2 overflow-x-auto bg-royal-950/80 backdrop-blur-md px-4 sm:px-6 py-3 border-b border-blue-800/50">
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => setActiveTab(t.id)}
            className={`shrink-0 px-3.5 py-2 rounded-xl text-xs font-black border transition-all ${
              activeTab === t.id
                ? "bg-gradient-to-b from-yellow-300 via-royal-gold to-amber-500 text-slate-950 border-yellow-100 shadow-lg shadow-amber-500/25 scale-[1.02]"
                : "bg-royal-800/70 text-blue-100 border-blue-700/50 hover:border-royal-gold/70 hover:bg-royal-700/80"
            }`}
          >
            {t.icon} {t.label}
          </button>
        ))}
      </nav>

      <main className="flex-1 max-w-5xl w-full mx-auto p-4 space-y-4">
        {activeTab === "analytics" && (
          <AnalyticsEnterprisePanel
            config={config}
            dbPlayers={dbPlayers}
            onPushConfig={(action, details, updater) => pushUpdate(action, details, updater)}
            onNotify={notify}
            onPublishCashSync={(pid, msg) => bridgeRef.current?.publishCashWalletPush(pid, msg)}
            onRefreshParent={refreshFromMongo}
          />
        )}

        {activeTab === "rmg" && (
          <RmgAdminPanel
            config={config}
            dbPlayers={dbPlayers}
            onPushConfig={(action, details, updater) => pushUpdate(action, details, updater)}
            onNotify={notify}
            onPublishCashSync={(pid, msg) => bridgeRef.current?.publishCashWalletPush(pid, msg)}
            onPublishGrant={(c, d, note, pid, gid) => bridgeRef.current?.publishRemoteGrant(c, d, note, pid, gid)}
            onEditPlayerWallet={(pl) => setEditingPlayer(pl)}
            onRefreshParent={refreshFromMongo}
          />
        )}

        {activeTab === "proops" && (
          <ProOpsAdminPanel
            onNotify={notify}
            onPublishCashSync={(pid, msg) => bridgeRef.current?.publishCashWalletPush(pid, msg)}
            onPublishGrant={(c, d, note, pid, gid) => bridgeRef.current?.publishRemoteGrant(c, d, note, pid, gid)}
            onRefreshParent={refreshFromMongo}
          />
        )}

        {activeTab === "livegame" && (
          <LiveBoardDirector
            liveMatch={liveMatch}
            liveMatches={liveMatches}
            selectedRoomCode={selectedRoomCode}
            onSelectRoom={(rc) => {
              selectedRoomRef.current = rc;
              setSelectedRoomCode(rc);
              fetchLiveMatchFromMongo(rc);
            }}
            onRefreshLive={() => fetchLiveMatchFromMongo()}
            onSendCmd={async (cmd, args) => {
              const targetRoom = selectedRoomRef.current || liveMatch?.roomCode || "";
              const cmdId = "cmd_" + Date.now() + "_" + Math.floor(100 + Math.random() * 899);

              // 1) Room-scoped MQTT push with unique cmdId (ZERO cross-room bleed, ZERO double execution!)
              bridgeRef.current?.publishMatchDirectorCmd(cmd, args, targetRoom || "ALL", cmdId);

              // 2) Durable Room-Scoped MongoDB persistence
              let res = { ok: true };
              if (cmd === "SET_PLAYER_DICE") {
                const [sStr, vStr, rStr] = String(args).split(",");
                const seatIndex = Number(sStr) || 0;
                const value = Number(vStr) || 0;
                const repeatLock = rStr === "1";
                setLiveMatch((cur) => {
                  if (!cur) return cur;
                  const nextMap = { ...(cur.queuedDiceBySeat || {}) };
                  let nextRep = Array.isArray(cur.repeatLockSeats) ? [...cur.repeatLockSeats] : [];
                  if (value >= 1 && value <= 6) {
                    nextMap[String(seatIndex)] = value;
                    if (repeatLock && !nextRep.includes(seatIndex)) nextRep.push(seatIndex);
                    if (!repeatLock) nextRep = nextRep.filter((x) => x !== seatIndex);
                  } else {
                    delete nextMap[String(seatIndex)];
                    nextRep = nextRep.filter((x) => x !== seatIndex);
                  }
                  return { ...cur, queuedDiceBySeat: nextMap, repeatLockSeats: nextRep };
                });
                res = await adminFetchJson("/api/match/live", {
                  method: "PATCH",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ roomCode: targetRoom, action: "SET_PLAYER_DICE", seatIndex, value, repeatLock })
                });
              } else if (cmd === "CLEAR_ALL_DICE") {
                setLiveMatch((cur) => (cur ? { ...cur, queuedDiceBySeat: {}, repeatLockSeats: [] } : cur));
                res = await adminFetchJson("/api/match/live", {
                  method: "PATCH",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ roomCode: targetRoom, action: "CLEAR_ALL_DICE" })
                });
              } else if (cmd !== "REQ_STATE") {
                res = await adminFetchJson("/api/match/live", {
                  method: "PATCH",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ roomCode: targetRoom, action: "QUEUE_CMD", cmd, args, cmdId })
                });
              }

              if (cmd !== "REQ_STATE") {
                if (!res?.ok) {
                  notify(`⚠️ Live command failed: ${res?.error || "Error"}`);
                  return;
                }
                setAuditLogs((l) => [
                  { id: Date.now() + "", time: new Date().toLocaleTimeString(), source: "WEB_ADMIN", action: `LIVE_${cmd}`, details: `[${targetRoom || "LIVE"}] ${args}` },
                  ...l
                ].slice(0, 60));
                notify(`🎯 Saved to MongoDB (${targetRoom || "LIVE"}) & Pushed: ${cmd} (${args})`);
              }
            }}
          />
        )}

        {activeTab === "overview" && (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <KpiCard icon="🍃" label="MongoDB Players" value={dbHealth.counts?.playersCount ?? dbPlayers.length} />
              <KpiCard icon="🎲" label="Saved Matches" value={dbHealth.counts?.matchesCount ?? dbMatches.length} />
              <KpiCard icon="🛒" label="Store Orders" value={dbHealth.counts?.ordersCount ?? 0} />
              <KpiCard icon="📜" label="DB Audit Logs" value={dbHealth.counts?.auditCount ?? auditLogs.length} />
            </div>

            <SectionCard title="⚡ Emergency Quick Switches (Instant Push to All Phones)">
              <ToggleRow
                label="🚧 Emergency Maintenance Mode Lock"
                checked={config.maintenanceMode}
                onChange={(v) => pushUpdate("MAINTENANCE_MODE", `Set ${v}`, { maintenanceMode: v })}
              />
              <ToggleRow
                label="🎬 Global Banner & Interstitial Ads"
                checked={config.bannerAdsEnabled}
                onChange={(v) => pushUpdate("GLOBAL_ADS", `Set ${v}`, { bannerAdsEnabled: v, interstitialAdsEnabled: v })}
              />
              <ToggleRow
                label="🔥 50% OFF Store Flash Sale Banner"
                checked={config.flashSale50Active}
                onChange={(v) => pushUpdate("FLASH_SALE", `Set ${v}`, { flashSale50Active: v })}
              />
              <ToggleRow
                label="🤖 Allow Optional Bot Fill in Online/Cash (OFF = 100% Real Players Only!)"
                checked={Boolean(config.allowOnlineBotFill)}
                onChange={(v) => pushUpdate("ALLOW_BOT_FILL", `allowOnlineBotFill=${v}`, { allowOnlineBotFill: v })}
              />
            </SectionCard>

            <SectionCard title="📱 Connected Android Phones (Live Telemetry)">
              {devices.length === 0 ? (
                <p className="text-xs text-blue-300">Open Ludo Crown v7.3 on your phone to see live heartbeats appear here automatically!</p>
              ) : (
                <div className="space-y-2">
                  {devices.map((d) => (
                    <div key={d.name} className="flex items-center justify-between bg-royal-900 rounded-xl px-3 py-2 border border-blue-800">
                      <div>
                        <p className="font-black text-sm text-royal-gold">{d.name} <span className="text-xs text-green-400">v{d.version}</span></p>
                        <p className="text-xs text-blue-200">Lv.{d.level} • Wins: {d.wins} • Seen {d.seenAt}</p>
                      </div>
                      <p className="font-black text-xs text-white">🪙 {d.coins.toLocaleString()} • 💎 {d.diamonds}</p>
                    </div>
                  ))}
                </div>
              )}
            </SectionCard>
          </>
        )}

        {activeTab === "liveops" && (
          <>
            <SectionCard title="📢 Global Announcement Ticker & Maintenance Message">
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  value={config.globalAnnouncement ?? ""}
                  onChange={(e) => setConfig({ ...config, globalAnnouncement: e.target.value })}
                  placeholder="e.g. 🔥 Weekend 2X Coins Event Live Now!"
                  className="flex-1 bg-royal-900 border border-blue-700 rounded-xl px-3 py-2 text-sm text-white"
                />
                <button
                  onClick={() => pushUpdate("BROADCAST_TICKER", config.globalAnnouncement || "Cleared", (c) => c)}
                  className="px-4 py-2 rounded-xl bg-green-600 font-black text-xs"
                >
                  📡 PUSH LIVE
                </button>
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  value={config.maintenanceMessage ?? ""}
                  onChange={(e) => setConfig({ ...config, maintenanceMessage: e.target.value })}
                  placeholder="Maintenance Lock Message"
                  className="flex-1 bg-royal-900 border border-blue-700 rounded-xl px-3 py-2 text-sm text-white"
                />
                <button
                  onClick={() => pushUpdate("SAVE_MAINT_MSG", config.maintenanceMessage || "", (c) => c)}
                  className="px-4 py-2 rounded-xl bg-blue-600 font-black text-xs"
                >
                  💾 SAVE MSG
                </button>
              </div>
            </SectionCard>

            <SectionCard title="🚀 Force App Auto-Update & APK Download Manager">
              <ToggleRow
                label="🔒 Force Update Lock (Block versions below Min Required Version)"
                checked={Boolean(config.forceUpdateEnabled)}
                onChange={(v) => pushUpdate("FORCE_UPDATE", `forceUpdateEnabled=${v}`, { forceUpdateEnabled: v })}
              />
              <ToggleRow
                label="👑 VIP Rakeback / Cashback Tiers (Silver 2% / Gold 5% / Diamond 10%)"
                checked={config.vipCashbackEnabled !== false}
                onChange={(v) => pushUpdate("VIP_CASHBACK", `vipCashbackEnabled=${v}`, { vipCashbackEnabled: v })}
              />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  value={config.latestAppVersion ?? ""}
                  onChange={(e) => setConfig({ ...config, latestAppVersion: e.target.value })}
                  placeholder="Latest Version (e.g. 7.3.0)"
                  className="bg-royal-900 border border-blue-700 rounded-xl px-3 py-2 text-xs text-white"
                />
                <input
                  value={config.minRequiredVersion ?? ""}
                  onChange={(e) => setConfig({ ...config, minRequiredVersion: e.target.value })}
                  placeholder="Min Required Version (e.g. 7.0.0)"
                  className="bg-royal-900 border border-blue-700 rounded-xl px-3 py-2 text-xs text-white"
                />
              </div>
              <input
                value={config.apkDownloadUrl ?? ""}
                onChange={(e) => setConfig({ ...config, apkDownloadUrl: e.target.value })}
                placeholder="HTTPS APK Download URL (GitHub Release / Direct Link)"
                className="w-full bg-royal-900 border border-blue-700 rounded-xl px-3 py-2 text-xs text-white"
              />
              <input
                value={config.updateReleaseNotes ?? ""}
                onChange={(e) => setConfig({ ...config, updateReleaseNotes: e.target.value })}
                placeholder="Release Notes shown in Update Popup"
                className="w-full bg-royal-900 border border-blue-700 rounded-xl px-3 py-2 text-xs text-white"
              />
              <button
                onClick={() => pushUpdate("PUSH_APP_UPDATE", `v${config.latestAppVersion} (min ${config.minRequiredVersion})`, (c) => c)}
                className="px-4 py-2 rounded-xl bg-emerald-600 font-black text-xs"
              >
                🚀 SAVE & PUSH APP UPDATE CONFIG LIVE
              </button>
            </SectionCard>

            <SectionCard title="🎛️ Feature Flag Kill-Switches">
              {[
                ["featureOnline", "🌍 Online Multiplayer"],
                ["featureFriendsVoice", "🎙️ 4G/5G Voice Chat"],
                ["feature5p6pBoards", "⬠⬡ 5P & 6P Star-Arm Boards"],
                ["featureTournament", "🏆 Knockout Tournaments"],
                ["featureSnakesLadders", "🐍 Snakes & Ladders"],
                ["featureSevenUpDown", "7️⃣ 7 Up Down Mini-Game"],
                ["featureSpinWheel", "🎡 Daily Spin Wheel"],
                ["featureAdda", "🎙️ Adda Voice Lounge"]
              ].map(([k, label]) => (
                <ToggleRow
                  key={k}
                  label={label}
                  checked={!!config[k]}
                  onChange={(v) => pushUpdate(`FLAG_${k.toUpperCase()}`, `${v}`, { [k]: v })}
                />
              ))}
            </SectionCard>
          </>
        )}

        {activeTab === "economy" && (
          <>
            <SectionCard title="🎁 Remote Wallet Gift Push (Durable MongoDB Queue + Instant Live Delivery)">
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                <select
                  value={grantTarget}
                  onChange={(e) => setGrantTarget(e.target.value)}
                  className="bg-royal-900 border border-blue-700 rounded-xl px-3 py-2 text-sm text-white font-bold"
                >
                  <option value="ALL">🌐 ALL Registered Players ({dbPlayers.length})</option>
                  {dbPlayers.map((pl) => (
                    <option key={pl.playerId} value={pl.playerId}>
                      👤 {pl.name} ({pl.playerId})
                    </option>
                  ))}
                </select>
                <input value={grantCoins} onChange={(e) => setGrantCoins(e.target.value)} placeholder="Coins" className="bg-royal-900 border border-blue-700 rounded-xl px-3 py-2 text-sm" />
                <input value={grantDiamonds} onChange={(e) => setGrantDiamonds(e.target.value)} placeholder="Diamonds" className="bg-royal-900 border border-blue-700 rounded-xl px-3 py-2 text-sm" />
                <input value={grantNote} onChange={(e) => setGrantNote(e.target.value)} placeholder="Notification Note" className="bg-royal-900 border border-blue-700 rounded-xl px-3 py-2 text-sm" />
              </div>
              <button
                disabled={busyKey === "BULK_GRANT"}
                onClick={async () => {
                  const c = Math.max(0, Math.round(Number(grantCoins) || 0));
                  const d = Math.max(0, Math.round(Number(grantDiamonds) || 0));
                  if (!c && !d) return;
                  if (grantTarget === "ALL" && !window.confirm(`Send +${c} Coins & +${d} Diamonds to ALL ${dbPlayers.length} loaded players?`)) return;
                  setBusyKey("BULK_GRANT");
                  try {
                    const targets = grantTarget === "ALL" ? dbPlayers.map((p) => p.playerId) : [grantTarget];
                    let okCount = 0;
                    for (const pid of targets) {
                      const res = await adminFetchJson("/api/players", {
                        method: "PATCH",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ playerId: pid, coinsDelta: c, diamondsDelta: d, reason: grantNote || "Admin Gift" })
                      });
                      if (res?.ok) {
                        okCount++;
                        bridgeRef.current?.publishRemoteGrant(c, d, grantNote, pid, res?.grant?.grantId || "");
                      }
                    }
                    refreshFromMongo();
                    notify(okCount > 0 ? `🎁 Credited +${c} Coins & +${d} Diamonds to ${okCount} player(s)!` : "⚠️ Gift failed!");
                  } finally {
                    setBusyKey("");
                  }
                }}
                className="w-full py-2.5 rounded-xl bg-gradient-to-b from-green-500 to-green-700 font-black text-sm border border-green-200 disabled:opacity-50"
              >
                {busyKey === "BULK_GRANT" ? "⏳ SENDING..." : "🚀 SEND DURABLE WALLET GIFT NOW"}
              </button>
            </SectionCard>

            <SectionCard title="⚡ Win Reward Multiplier & House Rake">
              <div className="flex flex-wrap gap-2">
                {[1, 2, 3, 5].map((m) => (
                  <button
                    key={m}
                    onClick={() => pushUpdate("SET_MULTIPLIER", `${m}x`, { winRewardMultiplier: m })}
                    className={`px-4 py-2 rounded-xl font-black text-xs ${config.winRewardMultiplier === m ? "bg-royal-gold text-slate-950" : "bg-royal-700"}`}
                  >
                    {m}X REWARDS
                  </button>
                ))}
              </div>
              <p className="text-xs text-blue-200 mt-2">House Rake Commission: {config.houseRakePercent}%</p>
              <div className="flex flex-wrap gap-2">
                {[0, 5, 10, 15, 20].map((r) => (
                  <button
                    key={r}
                    onClick={() => pushUpdate("SET_RAKE", `${r}%`, { houseRakePercent: r })}
                    className={`px-4 py-2 rounded-xl font-black text-xs ${config.houseRakePercent === r ? "bg-green-600 text-white" : "bg-royal-700"}`}
                  >
                    {r}% Rake
                  </button>
                ))}
              </div>
            </SectionCard>
          </>
        )}

        {activeTab === "store" && (
          <SectionCard title="🎟️ Live Promo Code Generator (Redeemable Immediately in Android Store)">
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
              <input value={newPromo.code} onChange={(e) => setNewPromo({ ...newPromo, code: e.target.value.toUpperCase() })} placeholder="CODE (e.g. FEST5000)" className="bg-royal-900 border border-blue-700 rounded-xl px-3 py-2 text-sm" />
              <input value={newPromo.coins} onChange={(e) => setNewPromo({ ...newPromo, coins: e.target.value })} placeholder="Coins (0 allowed)" className="bg-royal-900 border border-blue-700 rounded-xl px-3 py-2 text-sm" />
              <input value={newPromo.diamonds} onChange={(e) => setNewPromo({ ...newPromo, diamonds: e.target.value })} placeholder="Diamonds (0 allowed)" className="bg-royal-900 border border-blue-700 rounded-xl px-3 py-2 text-sm" />
              <button
                onClick={() => {
                  if (!newPromo.code.trim()) return;
                  const cParsed = newPromo.coins.trim() === "" ? 0 : Math.max(0, Math.round(Number(newPromo.coins) || 0));
                  const dParsed = newPromo.diamonds.trim() === "" ? 0 : Math.max(0, Math.round(Number(newPromo.diamonds) || 0));
                  if (cParsed === 0 && dParsed === 0) {
                    notify("⚠️ Set at least Coins or Diamonds > 0");
                    return;
                  }
                  const item = { code: newPromo.code.trim(), rewardCoins: cParsed, rewardDiamonds: dParsed, active: true, redeemedByMe: false };
                  pushUpdate("CREATE_PROMO", item.code, (cur) => ({ ...cur, promoCodes: [item, ...cur.promoCodes.filter((p) => p.code !== item.code)] }));
                  setNewPromo({ code: "", coins: "5000", diamonds: "50" });
                }}
                className="rounded-xl bg-green-600 font-black text-xs py-2"
              >
                + ADD CODE
              </button>
            </div>
            <div className="space-y-2 mt-2">
              {config.promoCodes.map((p) => (
                <div key={p.code} className="flex items-center justify-between bg-royal-900 px-3 py-2 rounded-xl border border-blue-900">
                  <div>
                    <span className="font-black text-royal-gold text-sm">{p.code}</span>
                    <span className="text-xs text-blue-200 ml-3">+{p.rewardCoins} 🪙  +{p.rewardDiamonds} 💎</span>
                  </div>
                  <button
                    onClick={() => pushUpdate("TOGGLE_PROMO", p.code, (cur) => ({
                      ...cur,
                      promoCodes: cur.promoCodes.map((x) => x.code === p.code ? { ...x, active: !x.active } : x)
                    }))}
                    className={`px-3 py-1 rounded-lg text-xs font-black ${p.active ? "bg-green-700" : "bg-red-800"}`}
                  >
                    {p.active ? "ACTIVE" : "DISABLED"}
                  </button>
                </div>
              ))}
            </div>
          </SectionCard>
        )}

        {activeTab === "ads" && (
          <SectionCard title="🎬 AdMob Placement & Payout Controls">
            <ToggleRow label="Banner Ads (Setup & Board Top)" checked={config.bannerAdsEnabled} onChange={(v) => pushUpdate("AD_BANNER", `${v}`, { bannerAdsEnabled: v })} />
            <ToggleRow label="Interstitial Ads (Post-Match)" checked={config.interstitialAdsEnabled} onChange={(v) => pushUpdate("AD_INTERSTITIAL", `${v}`, { interstitialAdsEnabled: v })} />
            <ToggleRow label="Rewarded Video Ads" checked={config.rewardedAdsEnabled} onChange={(v) => pushUpdate("AD_REWARDED", `${v}`, { rewardedAdsEnabled: v })} />
            <div className="flex flex-wrap gap-2 items-center">
              <span className="text-xs font-bold text-royal-gold">Rewarded Ad Coins:</span>
              {[500, 1000, 2000, 5000].map((v) => (
                <button
                  key={v}
                  onClick={() => pushUpdate("AD_PAYOUT", `${v}`, { rewardedAdCoinPayout: v })}
                  className={`px-3 py-1.5 rounded-lg text-xs font-black ${config.rewardedAdCoinPayout === v ? "bg-green-600" : "bg-royal-700"}`}
                >
                  {v} 🪙
                </button>
              ))}
            </div>
            <input value={config.admobBannerId ?? ""} onChange={(e) => setConfig({ ...config, admobBannerId: e.target.value })} placeholder="AdMob Banner ID" className="w-full bg-royal-900 border border-blue-700 rounded-xl px-3 py-2 text-xs" />
            <input value={config.admobRewardedId ?? ""} onChange={(e) => setConfig({ ...config, admobRewardedId: e.target.value })} placeholder="AdMob Rewarded ID" className="w-full bg-royal-900 border border-blue-700 rounded-xl px-3 py-2 text-xs" />
            <button onClick={() => pushUpdate("SAVE_ADMOB_IDS", "Updated AdMob IDs", (c) => c)} className="px-4 py-2 rounded-xl bg-blue-600 font-black text-xs">💾 Push AdMob IDs Live</button>
          </SectionCard>
        )}

        {activeTab === "rules" && (
          <SectionCard title="🎲 Turn Timers, AI Level & Designated QA Test Dice">
            <div className="flex flex-wrap gap-2 items-center">
              <span className="text-xs font-bold">Classic Turn Timer:</span>
              {[10, 15, 20, 30].map((s) => (
                <button key={s} onClick={() => pushUpdate("SET_TIMER", `${s}s`, { classicTurnSeconds: s })} className={`px-3 py-1.5 rounded-lg text-xs font-black ${config.classicTurnSeconds === s ? "bg-royal-gold text-slate-950" : "bg-royal-700"}`}>{s}s</button>
              ))}
            </div>
            <div className="flex flex-wrap gap-2 items-center">
              <span className="text-xs font-bold">AI Difficulty:</span>
              {["EASY", "MEDIUM", "PRO", "RUTHLESS"].map((lvl) => (
                <button key={lvl} onClick={() => pushUpdate("SET_AI", lvl, { aiDifficulty: lvl })} className={`px-3 py-1.5 rounded-lg text-xs font-black ${config.aiDifficulty === lvl ? "bg-purple-600" : "bg-royal-700"}`}>{lvl}</button>
              ))}
            </div>
            <ToggleRow
              label="🧪 Enable QA Test Dice Mode (Shows visible [QA TEST MODE] banner on board)"
              checked={config.qaTestModeEnabled}
              onChange={(v) => pushUpdate("QA_TEST_MODE", `${v}`, { qaTestModeEnabled: v, qaForcedDice: v ? config.qaForcedDice : 0 })}
            />
            {config.qaTestModeEnabled && (
              <div className="flex flex-wrap gap-2">
                {[0, 1, 2, 3, 4, 5, 6].map((d) => (
                  <button
                    key={d}
                    onClick={() => pushUpdate("QA_FORCE_DICE", d === 0 ? "RNG" : `Force ${d}`, { qaForcedDice: d })}
                    className={`px-4 py-2 rounded-xl font-black text-xs ${config.qaForcedDice === d ? "bg-red-600 border border-white" : "bg-royal-700"}`}
                  >
                    {d === 0 ? "FAIR RNG" : `🎲 ${d}`}
                  </button>
                ))}
              </div>
            )}
          </SectionCard>
        )}

        {activeTab === "users" && (
          <>
            <SectionCard title={`🍃 MongoDB Atlas Registered Players (${dbPlayers.length}) — User-Wise Diamonds, Real Money & Cash Editor`}>
              <div className="flex flex-wrap gap-2">
                <input
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                  placeholder="🔍 Search player by Name, ID, Phone/Email, or LC-Code..."
                  className="flex-1 min-w-[200px] bg-royal-900 border border-blue-700 rounded-xl px-3 py-2 text-xs text-white"
                />
                <button
                  onClick={refreshFromMongo}
                  className="px-3 py-2 rounded-xl bg-blue-700 hover:bg-blue-600 border border-royal-gold text-xs font-black"
                >
                  🔄 Refresh Players
                </button>
              </div>
              {dbPlayers.length === 0 ? (
                <p className="text-xs text-blue-200">No players synced yet — launch Ludo Crown on your phone to sync automatically into MongoDB!</p>
              ) : (
                <div className="space-y-2">
                  {dbPlayers
                    .filter((pl) => {
                      const q = userSearch.trim().toLowerCase();
                      if (!q) return true;
                      return (
                        String(pl.name || "").toLowerCase().includes(q) ||
                        String(pl.playerId || "").toLowerCase().includes(q) ||
                        String(pl.userCode || "").toLowerCase().includes(q) ||
                        String(pl.linkedEmail || "").toLowerCase().includes(q) ||
                        String(pl.authIdentifier || "").toLowerCase().includes(q)
                      );
                    })
                    .map((pl) => (
                    <div key={pl.playerId} className="flex flex-wrap items-center justify-between gap-2 bg-royal-900 rounded-xl px-3 py-2.5 border border-blue-800">
                      <div>
                        <p className="font-black text-sm text-royal-gold">
                          {pl.name}{" "}
                          <span className="text-[10px] text-blue-300">
                            ({pl.playerId}{pl.userCode ? ` • ${pl.userCode}` : ""})
                          </span>
                          {pl.banned && <span className="ml-1.5 px-1.5 py-0.5 rounded bg-red-700 text-[10px] text-white">BANNED</span>}
                        </p>
                        <p className="text-xs text-blue-200 mt-0.5">
                          Lv.{pl.level} • W:{pl.gamesWon}/{pl.gamesPlayed} •{" "}
                          <span className="text-yellow-300 font-black">🪙 {Number(pl.coins || 0).toLocaleString()}</span> •{" "}
                          <span className="text-cyan-300 font-black">💎 {Number(pl.diamonds || 0).toLocaleString()}</span>
                          {" • "}
                          <span className="text-emerald-400 font-black">
                            💵 ₹{Math.round((Number(pl.cashDeposit || 0) + Number(pl.cashWinnings || 0) + Number(pl.cashBonus || 0)) * 100) / 100} (Dep ₹{pl.cashDeposit || 0} | Cash ₹{pl.cashWinnings || 0} | Bon ₹{pl.cashBonus || 0})
                          </span>
                          {" • KYC: "}{pl.kycStatus || "UNVERIFIED"}
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          onClick={() => setEditingPlayer(pl)}
                          className="px-3 py-1.5 rounded-lg bg-gradient-to-b from-royal-gold to-amber-500 text-slate-950 text-xs font-black shadow"
                        >✏️ Edit Wallet</button>
                        <button
                          disabled={busyKey === `5K_${pl.playerId}`}
                          onClick={async () => {
                            setBusyKey(`5K_${pl.playerId}`);
                            try {
                              const res = await adminFetchJson("/api/players", {
                                method: "PATCH",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({ playerId: pl.playerId, coinsDelta: 5000, reason: "Admin +5K Credit" })
                              });
                              if (!res?.ok) {
                                notify(`⚠️ ${res?.error || "Credit failed"}`);
                                return;
                              }
                              bridgeRef.current?.publishRemoteGrant(5000, 0, "Admin MongoDB Gift +5,000 Coins!", pl.playerId, res?.grant?.grantId || "");
                              refreshFromMongo();
                              notify(`🪙 Credited +5,000 Coins to ${pl.name}!`);
                            } finally {
                              setBusyKey("");
                            }
                          }}
                          className="px-2.5 py-1.5 rounded-lg bg-green-700 text-xs font-black disabled:opacity-50"
                        >+5K 🪙</button>
                        <button
                          disabled={busyKey === `PASS_${pl.playerId}`}
                          onClick={async () => {
                            const tempPass = window.prompt(`Enter new temporary password for ${pl.name} (4+ chars):`, "1234");
                            if (!tempPass || tempPass.trim().length < 4) return;
                            setBusyKey(`PASS_${pl.playerId}`);
                            try {
                              const res = await adminFetchJson("/api/auth", {
                                method: "POST",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({ action: "ADMIN_RESET_PASSWORD", playerId: pl.playerId, newPassword: tempPass.trim() })
                              });
                              if (res?.ok) notify(`🔑 Password reset for ${pl.name} → "${tempPass.trim()}"`);
                              else notify(`⚠️ ${res?.error || "Reset failed"}`);
                            } finally {
                              setBusyKey("");
                            }
                          }}
                          className="px-2.5 py-1.5 rounded-lg bg-amber-600 text-xs font-black disabled:opacity-50"
                        >🔑 Pass</button>
                        <button
                          disabled={busyKey === `BAN_${pl.playerId}`}
                          onClick={async () => {
                            setBusyKey(`BAN_${pl.playerId}`);
                            try {
                              const res = await adminFetchJson("/api/players", {
                                method: "PATCH",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({ playerId: pl.playerId, banned: !pl.banned })
                              });
                              if (!res?.ok) {
                                notify(`⚠️ ${res?.error || "Update failed"}`);
                                return;
                              }
                              refreshFromMongo();
                              notify(`${pl.banned ? "Unbanned" : "Banned"} ${pl.name} in MongoDB!`);
                            } finally {
                              setBusyKey("");
                            }
                          }}
                          className={`px-2.5 py-1.5 rounded-lg text-xs font-black disabled:opacity-50 ${pl.banned ? "bg-emerald-700" : "bg-red-700"}`}
                        >{pl.banned ? "UNBAN" : "BAN"}</button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </SectionCard>

            <SectionCard title="👥 Quick Username Ban / Unban List">
              <div className="flex gap-2">
                <input value={banName} onChange={(e) => setBanName(e.target.value)} placeholder="Username to Ban" className="flex-1 bg-royal-900 border border-blue-700 rounded-xl px-3 py-2 text-sm" />
                <button
                  onClick={() => {
                    if (!banName.trim()) return;
                    pushUpdate("BAN_USER", banName.trim(), (c) => ({ ...c, bannedUsernames: [...new Set([...c.bannedUsernames, banName.trim()])] }));
                    setBanName("");
                  }}
                  className="px-4 py-2 rounded-xl bg-red-600 font-black text-xs"
                >
                  🚫 BAN
                </button>
              </div>
              <div className="flex flex-wrap gap-2 mt-2">
                {(config.bannedUsernames || []).map((u) => (
                  <button
                    key={u}
                    onClick={() => pushUpdate("UNBAN_USER", u, (c) => ({ ...c, bannedUsernames: c.bannedUsernames.filter((x) => x !== u) }))}
                    className="px-3 py-1 rounded-lg bg-red-900/80 border border-red-400 text-xs font-bold"
                  >
                    🚫 {u} (Tap to Unban)
                  </button>
                ))}
              </div>
            </SectionCard>
          </>
        )}

        {activeTab === "audit" && (
          <>
            <SectionCard title="🔐 Update Super Admin PIN (4-8 Digits — Stored Securely on Server)">
              <div className="flex gap-2">
                <input
                  value={newPin}
                  maxLength={8}
                  onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ""))}
                  placeholder="New 4-8 Digit PIN"
                  className="flex-1 bg-royal-900 border border-blue-700 rounded-xl px-3 py-2 text-sm"
                />
                <button
                  onClick={() => {
                    if (newPin.length >= 4 && newPin.length <= 8) {
                      pushUpdate("CHANGE_PIN", "Updated Admin PIN", { adminPin: newPin });
                      setNewPin("");
                    } else {
                      notify("⚠️ PIN must be 4 to 8 digits");
                    }
                  }}
                  className="px-4 py-2 rounded-xl bg-green-600 font-black text-xs"
                >
                  UPDATE PIN
                </button>
              </div>
            </SectionCard>

            <SectionCard title={`📜 Immutable Admin Audit Log (${auditLogs.length})`}>
              <div className="space-y-2 max-h-80 overflow-y-auto">
                {auditLogs.map((l) => (
                  <div key={l.id} className="flex items-center justify-between bg-royal-900 px-3 py-2 rounded-xl text-xs">
                    <div>
                      <span className="font-black text-royal-gold">[{l.source}] {l.action}</span>
                      <p className="text-blue-200">{l.details}</p>
                    </div>
                    <span className="text-slate-400">{l.time}</span>
                  </div>
                ))}
              </div>
            </SectionCard>
          </>
        )}
      </main>

      <UserWalletEditModal
        player={editingPlayer}
        onClose={() => setEditingPlayer(null)}
        onSaved={() => refreshFromMongo()}
        onNotify={notify}
        onPublishCashSync={(pid, msg) => bridgeRef.current?.publishCashWalletPush(pid, msg)}
        onPublishGrant={(c, d, note, pid, gid) => bridgeRef.current?.publishRemoteGrant(c, d, note, pid, gid)}
      />
    </div>
  );
}

function KpiCard({ icon, label, value }) {
  return (
    <div className="rounded-2xl royal-glass-card border border-royal-gold/45 hover:border-royal-gold/90 transition p-4 text-center relative overflow-hidden">
      <div className="absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-transparent via-royal-gold/70 to-transparent" />
      <div className="text-2xl">{icon}</div>
      <div className="text-xl font-black bg-gradient-to-b from-yellow-200 to-amber-400 bg-clip-text text-transparent mt-1">
        {value}
      </div>
      <div className="text-[11px] text-blue-200/90 font-bold tracking-wide uppercase mt-0.5">{label}</div>
    </div>
  );
}

function SectionCard({ title, children }) {
  return (
    <section className="rounded-2xl royal-glass-card border border-royal-gold/45 p-4 sm:p-5 space-y-3 relative overflow-hidden">
      <div className="flex items-center gap-2 pb-2 border-b border-blue-700/40">
        <span className="w-1.5 h-4 rounded-full bg-gradient-to-b from-yellow-300 to-amber-500" />
        <h2 className="text-sm font-black text-yellow-200 tracking-wide">{title}</h2>
      </div>
      {children}
    </section>
  );
}

function ToggleRow({ label, checked, onChange }) {
  return (
    <button
      type="button"
      onClick={() => onChange(!checked)}
      className="w-full flex items-center justify-between gap-3 bg-royal-950/60 hover:bg-royal-900/80 border border-blue-800/50 rounded-xl px-3.5 py-2.5 text-left transition"
    >
      <span className="text-xs sm:text-sm font-bold text-slate-100">{label}</span>
      <span
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors ${
          checked
            ? "bg-gradient-to-r from-emerald-500 to-green-400 border-emerald-200"
            : "bg-slate-700/80 border-slate-500/60"
        }`}
      >
        <span
          className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-md transition-transform ${
            checked ? "translate-x-5" : "translate-x-1"
          }`}
        />
      </span>
    </button>
  );
}
