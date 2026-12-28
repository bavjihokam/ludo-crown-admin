import { MongoClient } from "mongodb";

const uri = process.env.MONGODB_URI;
const dbName = process.env.MONGODB_DB || "ludo_crown";

let globalCache = globalThis._ludoCrownMongo;
if (!globalCache) {
  globalCache = globalThis._ludoCrownMongo = { client: null, promise: null, indexed: false };
}

export async function getDb() {
  if (!uri) {
    throw new Error("MONGODB_URI is not configured in .env.local");
  }
  if (!globalCache.promise) {
    const client = new MongoClient(uri, {
      maxPoolSize: 10,
      serverSelectionTimeoutMS: 8000
    });
    globalCache.promise = client
      .connect()
      .then((c) => {
        globalCache.client = c;
        return c;
      })
      .catch((err) => {
        // Clear cached failed promise so transient outages recover automatically
        globalCache.promise = null;
        globalCache.client = null;
        throw err;
      });
  }
  const client = await globalCache.promise;
  const db = client.db(dbName);

  if (!globalCache.indexed) {
    const indexes = [
      ["players", { playerId: 1 }, { unique: true }],
      ["players", { userCode: 1 }, {}],
      ["players", { authIdentifier: 1 }, {}],
      ["promo_redemptions", { playerId: 1, code: 1 }, { unique: true }],
      ["matches", { createdAt: -1 }, {}],
      ["audit_logs", { createdAt: -1 }, {}],
      ["deposit_requests", { createdAt: -1 }, {}],
      ["deposit_requests", { utrNumber: 1 }, { sparse: true }],
      ["withdraw_requests", { createdAt: -1 }, {}],
      ["wallet_transactions", { createdAt: -1 }, {}],
      ["cash_bets", { createdAt: -1 }, {}],
      ["kyc_requests", { playerId: 1 }, { unique: true }],
      ["active_rooms", { roomCode: 1 }, { unique: true }],
      ["active_rooms", { updatedAt: -1 }, {}],
      ["live_matches", { updatedAt: -1 }, {}],
      ["match_recoveries", { updatedAt: -1 }, {}],
      ["cash_escrows", { createdAt: -1 }, {}],
      ["fraud_alerts", { createdAt: -1 }, {}],
      ["friendships", { pairKey: 1 }, { unique: true }],
      ["chat_messages", { pairKey: 1, createdAt: -1 }, {}],
      ["support_tickets", { createdAt: -1 }, {}],
      ["scheduled_tournaments", { tournamentId: 1 }, { unique: true }],
      ["scheduled_tournaments", { startsAt: 1 }, {}],
      ["scratch_cards", { playerId: 1, createdAt: -1 }, {}],
      ["lifafas", { code: 1 }, { unique: true }],
      ["clubs", { warPoints: -1 }, {}],
      ["club_messages", { clubId: 1, createdAt: -1 }, {}],
      ["affiliate_commissions", { agentId: 1, createdAt: -1 }, {}]
    ];
    for (const [colName, spec, opts] of indexes) {
      try {
        await db.collection(colName).createIndex(spec, opts);
      } catch {
        // Ignore already-existing / duplicate conflict on individual index without aborting the rest
      }
    }
    globalCache.indexed = true;
  }
  return db;
}

export function sanitizePlayer(doc) {
  if (!doc) return null;
  const { passwordHash, securityAnswerHash, ...safe } = doc;
  return safe;
}

export function sanitizeAdminConfig(doc, includePin = false) {
  if (!doc) return null;
  const clean = { ...DEFAULT_ADMIN_CONFIG, ...doc, rmgAllowTestTopup: false };
  if (!includePin) {
    delete clean.adminPin;
  }
  if (Array.isArray(clean.promoCodes)) {
    clean.promoCodes = clean.promoCodes.map((p) => ({ ...p, redeemedByMe: false }));
  }
  return clean;
}

export function asSafeString(v, maxLen = 256) {
  if (typeof v !== "string") return "";
  return v.trim().slice(0, maxLen);
}

export function asFiniteNumber(v, fallback = 0) {
  if (v === null || v === undefined || v === "" || typeof v === "boolean") return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Admin-Token, X-Admin-Pin"
};

export function jsonOk(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store, no-cache, must-revalidate",
      ...CORS_HEADERS
    }
  });
}

export function jsonErr(message, status = 500) {
  const safeMsg = typeof message === "string" ? message : "Request failed";
  return new Response(JSON.stringify({ ok: false, error: safeMsg }), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS_HEADERS }
  });
}

export const DEFAULT_ADMIN_CONFIG = {
  _id: "global_live_config",
  configRev: 1,
  adminPin: "2580",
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
  updateReleaseNotes: "Ludo Crown v7.3.0: Full Security, Financial Atomicity, Real UPI QR, Zero Deadlock Multiplayer & User-Wise Wallet Control!",
  vipCashbackEnabled: true,
  tdsEnabled: false,
  tdsPercent: 30,
  defaultAffiliatePercent: 15,
  turboMovesPerPlayer: 24
};
