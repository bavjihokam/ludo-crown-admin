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
    globalCache.promise = client.connect().then((c) => {
      globalCache.client = c;
      return c;
    });
  }
  const client = await globalCache.promise;
  const db = client.db(dbName);

  if (!globalCache.indexed) {
    globalCache.indexed = true;
    try {
      await db.collection("players").createIndex({ playerId: 1 }, { unique: true });
      await db.collection("promo_redemptions").createIndex({ playerId: 1, code: 1 }, { unique: true });
      await db.collection("matches").createIndex({ createdAt: -1 });
      await db.collection("audit_logs").createIndex({ createdAt: -1 });
      await db.collection("deposit_requests").createIndex({ createdAt: -1 });
      await db.collection("withdraw_requests").createIndex({ createdAt: -1 });
      await db.collection("wallet_transactions").createIndex({ createdAt: -1 });
      await db.collection("cash_bets").createIndex({ createdAt: -1 });
      await db.collection("kyc_requests").createIndex({ playerId: 1 }, { unique: true });
      await db.collection("active_rooms").createIndex({ roomCode: 1 }, { unique: true });
      await db.collection("active_rooms").createIndex({ updatedAt: -1 });
      await db.collection("players").createIndex({ userCode: 1 });
      await db.collection("players").createIndex({ authIdentifier: 1 });
      await db.collection("live_matches").createIndex({ updatedAt: -1 });
      await db.collection("match_recoveries").createIndex({ updatedAt: -1 });
      await db.collection("cash_escrows").createIndex({ createdAt: -1 });
      await db.collection("fraud_alerts").createIndex({ createdAt: -1 });
      await db.collection("friendships").createIndex({ pairKey: 1 }, { unique: true });
      await db.collection("chat_messages").createIndex({ pairKey: 1, createdAt: -1 });
      await db.collection("support_tickets").createIndex({ createdAt: -1 });
      await db.collection("scheduled_tournaments").createIndex({ startsAt: 1 });
      await db.collection("scratch_cards").createIndex({ playerId: 1, createdAt: -1 });
      await db.collection("lifafas").createIndex({ code: 1 }, { unique: true });
      await db.collection("clubs").createIndex({ warPoints: -1 });
      await db.collection("club_messages").createIndex({ clubId: 1, createdAt: -1 });
      await db.collection("affiliate_commissions").createIndex({ agentId: 1, createdAt: -1 });
    } catch {
      // Index may already exist
    }
  }
  return db;
}

export const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization"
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
  return new Response(JSON.stringify({ ok: false, error: message }), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS }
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
  // Real Money Gaming (RMG) v5.0 Controls
  rmgEnabled: true,
  rmgAllowTestTopup: true,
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
  // Real Multiplayer Strict Mode (DEFAULT: NO fake bots in Online / Cash / Friends!)
  allowOnlineBotFill: false,
  botFillWaitSeconds: 25,
  // v6.0 Pro Controls: Supreme Mode, Force App Update & VIP Cashback
  supremeMatchSeconds: 240,
  latestAppVersion: "6.0.0",
  forceUpdateEnabled: false,
  apkDownloadUrl: "https://github.com/bavjihokam/ludo-crown-android/releases/latest",
  updateReleaseNotes: "Ludo Crown v7.0 Enterprise: Turbo 24-Moves, 2X Rematch, Scratch Cards, Lucky Lifafa, Clubs & Clan Wars, Lifetime Affiliate, Real Replay & Deep-Links!",
  vipCashbackEnabled: true,
  // v7.0 Enterprise Controls: Compliance TDS, Affiliate Commission %, Turbo Moves
  tdsEnabled: false,
  tdsPercent: 30,
  defaultAffiliatePercent: 15,
  turboMovesPerPlayer: 24
};
