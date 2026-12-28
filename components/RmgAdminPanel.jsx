"use client";

import { useEffect, useState } from "react";
import { adminFetchJson } from "../lib/admin-fetch";

export default function RmgAdminPanel({
  config,
  dbPlayers,
  onPushConfig,
  onNotify,
  onPublishCashSync,
  onPublishGrant,
  onEditPlayerWallet,
  onRefreshParent
}) {
  const [subTab, setSubTab] = useState("deposits");
  const [deposits, setDeposits] = useState([]);
  const [withdrawals, setWithdrawals] = useState([]);
  const [kycs, setKycs] = useState([]);
  const [ledger, setLedger] = useState({ kpis: {}, transactions: [], cashBets: [] });
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState("");

  const [upiId, setUpiId] = useState(config.adminUpiId || "ludocrown@upi");
  const [upiName, setUpiName] = useState(config.adminUpiName || "Ludo Crown Official");
  const [minDep, setMinDep] = useState(String(config.minDepositInr ?? 50));
  const [maxDep, setMaxDep] = useState(String(config.maxDepositInr ?? 50000));
  const [minWdr, setMinWdr] = useState(String(config.minWithdrawInr ?? 100));
  const [maxWdr, setMaxWdr] = useState(String(config.maxWithdrawInr ?? 25000));
  const [refBonus, setRefBonus] = useState(String(config.referralBonusInr ?? 25));

  const [adjPlayerId, setAdjPlayerId] = useState("");
  const [adjAmount, setAdjAmount] = useState("500");
  const [adjBucket, setAdjBucket] = useState("DEPOSIT");
  const [adjReason, setAdjReason] = useState("Super Admin Manual Credit");
  const [payoutUtrMap, setPayoutUtrMap] = useState({});

  useEffect(() => {
    setUpiId(config.adminUpiId || "ludocrown@upi");
    setUpiName(config.adminUpiName || "Ludo Crown Official");
    setMinDep(String(config.minDepositInr ?? 50));
    setMaxDep(String(config.maxDepositInr ?? 50000));
    setMinWdr(String(config.minWithdrawInr ?? 100));
    setMaxWdr(String(config.maxWithdrawInr ?? 25000));
    setRefBonus(String(config.referralBonusInr ?? 25));
  }, [
    config.adminUpiId,
    config.adminUpiName,
    config.minDepositInr,
    config.maxDepositInr,
    config.minWithdrawInr,
    config.maxWithdrawInr,
    config.referralBonusInr
  ]);

  async function refreshAll() {
    setLoading(true);
    try {
      const [dRes, wRes, kRes, lRes] = await Promise.all([
        adminFetchJson("/api/rmg/deposits"),
        adminFetchJson("/api/rmg/withdrawals"),
        adminFetchJson("/api/rmg/kyc"),
        adminFetchJson("/api/rmg/ledger")
      ]);
      if (dRes?.ok) setDeposits(dRes.deposits || []);
      if (wRes?.ok) setWithdrawals(wRes.withdrawals || []);
      if (kRes?.ok) setKycs(kRes.kycs || []);
      if (lRes?.ok) setLedger({ kpis: lRes.kpis || {}, transactions: lRes.transactions || [], cashBets: lRes.cashBets || [] });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refreshAll();
    const timer = setInterval(refreshAll, 12000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!adjPlayerId && dbPlayers.length > 0) {
      setAdjPlayerId(dbPlayers[0].playerId);
    }
  }, [dbPlayers, adjPlayerId]);

  async function handleDepositAction(dep, action) {
    const key = `DEP_${dep.reqId}`;
    if (busyKey === key) return;
    setBusyKey(key);
    try {
      const res = await adminFetchJson("/api/rmg/deposits", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reqId: dep.reqId,
          action,
          adminNote: action === "APPROVE" ? "Verified by Super Admin" : "UTR not matched",
          source: "WEB_ADMIN"
        })
      });
      if (res.ok) {
        onPublishCashSync?.(
          dep.playerId,
          action === "APPROVE"
            ? `✅ Deposit ₹${dep.amountInr} Approved & Credited!`
            : `❌ Deposit ₹${dep.amountInr} Rejected`
        );
        onNotify?.(`${action === "APPROVE" ? "✅ Approved" : "❌ Rejected"} Deposit ₹${dep.amountInr} for ${dep.playerName}`);
        refreshAll();
        onRefreshParent?.();
      } else {
        onNotify?.(`⚠️ ${res.error || "Failed"}`);
      }
    } finally {
      setBusyKey("");
    }
  }

  async function handleWithdrawAction(wdr, action) {
    const key = `WDR_${wdr.reqId}`;
    if (busyKey === key) return;
    setBusyKey(key);
    try {
      const utr = payoutUtrMap[wdr.reqId] || ("UPI" + Date.now().toString().slice(-8));
      const res = await adminFetchJson("/api/rmg/withdrawals", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reqId: wdr.reqId,
          action,
          payoutUtr: action === "APPROVE" ? utr : "",
          adminNote: action === "APPROVE" ? "Paid to player account" : "Rejected & refunded to Winnings",
          source: "WEB_ADMIN"
        })
      });
      if (res.ok) {
        onPublishCashSync?.(
          wdr.playerId,
          action === "APPROVE"
            ? `💸 Withdrawal ₹${wdr.amountInr} Paid! UTR: ${utr}`
            : `↩️ Withdrawal ₹${wdr.amountInr} Rejected & Refunded to Winnings`
        );
        onNotify?.(`${action === "APPROVE" ? "💸 Paid" : "↩️ Refunded"} Withdrawal ₹${wdr.amountInr}`);
        refreshAll();
        onRefreshParent?.();
      } else {
        onNotify?.(`⚠️ ${res.error || "Failed"}`);
      }
    } finally {
      setBusyKey("");
    }
  }

  async function handleKycAction(kyc, action) {
    const key = `KYC_${kyc.playerId}`;
    if (busyKey === key) return;
    setBusyKey(key);
    try {
      const res = await adminFetchJson("/api/rmg/kyc", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          playerId: kyc.playerId,
          action,
          adminNote: action === "VERIFY" ? "Documents verified" : "Invalid PAN/Details",
          source: "WEB_ADMIN"
        })
      });
      if (res.ok) {
        onPublishCashSync?.(
          kyc.playerId,
          action === "VERIFY" ? "🪪 KYC Verified! Withdrawals Unlocked!" : "❌ KYC Rejected — Please re-submit"
        );
        onNotify?.(`🪪 KYC ${action === "VERIFY" ? "VERIFIED" : "REJECTED"} for ${kyc.playerName}`);
        refreshAll();
        onRefreshParent?.();
      } else {
        onNotify?.(`⚠️ ${res.error || "KYC update failed"}`);
      }
    } finally {
      setBusyKey("");
    }
  }

  async function handleManualCashAdjust(actionType) {
    if (!adjPlayerId || busyKey === "MANUAL_ADJ") return;
    const rawStr = String(adjAmount ?? "").trim();
    if (rawStr === "") {
      onNotify?.("⚠️ Enter a valid amount (use 0 explicitly if setting to zero)");
      return;
    }
    const rawAmt = Number(rawStr);
    if (!Number.isFinite(rawAmt) || rawAmt < 0 || (actionType !== "SET" && rawAmt === 0)) {
      onNotify?.("⚠️ Enter a valid positive number");
      return;
    }
    const absAmt = Math.abs(rawAmt);
    const signedAmt = actionType === "DEBIT" ? -absAmt : absAmt;

    const payload = {
      playerId: adjPlayerId,
      mode: actionType === "SET" ? "SET" : "DELTA",
      reason: adjReason.trim() || "Admin User-Wise Wallet Update",
      source: "WEB_ADMIN"
    };

    if (actionType === "SET") {
      if (adjBucket === "DEPOSIT") payload.setCashDeposit = absAmt;
      else if (adjBucket === "WINNINGS") payload.setCashWinnings = absAmt;
      else if (adjBucket === "BONUS") payload.setCashBonus = absAmt;
      else if (adjBucket === "DIAMONDS") payload.setDiamonds = Math.round(absAmt);
      else if (adjBucket === "COINS") payload.setCoins = Math.round(absAmt);
    } else {
      if (adjBucket === "DEPOSIT") payload.cashDepositDelta = signedAmt;
      else if (adjBucket === "WINNINGS") payload.cashWinningsDelta = signedAmt;
      else if (adjBucket === "BONUS") payload.cashBonusDelta = signedAmt;
      else if (adjBucket === "DIAMONDS") payload.diamondsDelta = Math.round(signedAmt);
      else if (adjBucket === "COINS") payload.coinsDelta = Math.round(signedAmt);
    }

    setBusyKey("MANUAL_ADJ");
    try {
      const res = await adminFetchJson("/api/players", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      if (res.ok) {
        const unit = adjBucket === "DIAMONDS" ? "💎" : adjBucket === "COINS" ? "🪙" : "₹";
        const label = actionType === "SET" ? `Set = ${unit}${absAmt}` : `${signedAmt > 0 ? "+" : "-"}${unit}${absAmt}`;
        onPublishCashSync?.(adjPlayerId, `💼 Admin Updated ${adjBucket}: ${label}`);
        if (res.grant && actionType !== "SET") {
          onPublishGrant?.(res.grant.coinsDelta || 0, res.grant.diamondsDelta || 0, payload.reason, adjPlayerId, res.grant.grantId || "");
        }
        onNotify?.(`✅ Updated ${adjPlayerId}: ${adjBucket} ${label}`);
        refreshAll();
        onRefreshParent?.();
      } else {
        onNotify?.(`⚠️ ${res.error || "Update failed"}`);
      }
    } finally {
      setBusyKey("");
    }
  }

  const k = ledger.kpis || {};
  const pendingDepsCount = k.pendingDeposits ?? deposits.filter((d) => d.status === "PENDING").length;
  const pendingWdrsCount = k.pendingWithdrawals ?? withdrawals.filter((w) => w.status === "PENDING").length;
  const pendingKycsCount = k.pendingKyc ?? kycs.filter((x) => x.status === "PENDING").length;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
        <MiniKpi icon="📥" label="Total Deposits" value={`₹${(k.totalDepositsInr || 0).toLocaleString()}`} tone="text-emerald-400" />
        <MiniKpi icon="📤" label="Total Paid Out" value={`₹${(k.totalWithdrawalsInr || 0).toLocaleString()}`} tone="text-amber-300" />
        <MiniKpi icon="🏦" label="Net House Rake" value={`₹${(k.totalRakeInr || 0).toLocaleString()}`} tone="text-royal-gold" />
        <MiniKpi icon="⏳" label="Pending Deposits" value={pendingDepsCount} tone={pendingDepsCount ? "text-red-400" : "text-green-400"} />
        <MiniKpi icon="💸" label="Pending Withdraws" value={pendingWdrsCount} tone={pendingWdrsCount ? "text-red-400" : "text-green-400"} />
        <MiniKpi icon="🪪" label="Pending KYC" value={pendingKycsCount} tone={pendingKycsCount ? "text-amber-400" : "text-green-400"} />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-2">
          {[
            ["deposits", `📥 Deposits (${pendingDepsCount})`],
            ["withdrawals", `💸 Withdrawals (${pendingWdrsCount})`],
            ["kyc", `🪪 KYC Queue (${pendingKycsCount})`],
            ["settings", "⚙️ UPI, Rake & House Control"],
            ["ledger", `📒 Bets & Passbook (${ledger.cashBets.length})`]
          ].map(([id, lbl]) => (
            <button
              key={id}
              onClick={() => setSubTab(id)}
              className={`px-3 py-1.5 rounded-xl text-xs font-black border ${
                subTab === id ? "bg-emerald-500 text-slate-950 border-white" : "bg-royal-800 text-white border-blue-800"
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>
        <button
          onClick={refreshAll}
          className="px-3 py-1.5 rounded-xl bg-blue-700 hover:bg-blue-600 text-xs font-black border border-royal-gold"
        >
          {loading ? "Syncing..." : "🔄 Refresh MongoDB"}
        </button>
      </div>

      {subTab === "deposits" && (
        <div className="rounded-2xl bg-royal-800/90 border border-royal-gold/60 p-4 space-y-3">
          <h3 className="text-sm font-black text-royal-gold">📥 Manual UPI Deposit Requests (Approve to Credit Player Deposit ₹)</h3>
          {deposits.length === 0 ? (
            <p className="text-xs text-blue-200">No deposit requests yet. Submit one in the Android Cash Wallet screen!</p>
          ) : (
            <div className="space-y-2 max-h-[420px] overflow-y-auto">
              {deposits.map((d) => (
                <div key={d.reqId} className="flex flex-wrap items-center justify-between gap-2 bg-royal-900 rounded-xl p-3 border border-blue-800">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-black text-emerald-400 text-base">₹{Number(d.amountInr).toLocaleString()}</span>
                      <span className="font-black text-sm text-white">{d.playerName}</span>
                      <StatusBadge status={d.status} />
                    </div>
                    <p className="text-xs text-blue-200 mt-0.5">
                      UTR: <span className="text-royal-gold font-mono font-bold">{d.utrNumber}</span> • App: {d.upiApp} • {d.reqId}
                    </p>
                  </div>
                  {d.status === "PENDING" && (
                    <div className="flex gap-2">
                      <button
                        disabled={busyKey === `DEP_${d.reqId}`}
                        onClick={() => handleDepositAction(d, "APPROVE")}
                        className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-black text-white disabled:opacity-50"
                      >
                        ✅ APPROVE & CREDIT ₹
                      </button>
                      <button
                        disabled={busyKey === `DEP_${d.reqId}`}
                        onClick={() => handleDepositAction(d, "REJECT")}
                        className="px-3 py-1.5 rounded-lg bg-red-700 hover:bg-red-600 text-xs font-black text-white disabled:opacity-50"
                      >
                        ❌ REJECT
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === "withdrawals" && (
        <div className="rounded-2xl bg-royal-800/90 border border-royal-gold/60 p-4 space-y-3">
          <h3 className="text-sm font-black text-royal-gold">💸 UPI & Bank Withdrawal Requests (Reject Automatically Refunds Winnings ₹)</h3>
          {withdrawals.length === 0 ? (
            <p className="text-xs text-blue-200">No withdrawal requests yet.</p>
          ) : (
            <div className="space-y-2 max-h-[420px] overflow-y-auto">
              {withdrawals.map((w) => (
                <div key={w.reqId} className="bg-royal-900 rounded-xl p-3 border border-blue-800 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-black text-amber-400 text-base">₹{Number(w.amountInr).toLocaleString()}</span>
                        <span className="font-black text-sm text-white">{w.playerName}</span>
                        <StatusBadge status={w.status} />
                        {w.riskLevel && w.riskLevel !== "LOW" && (
                          <span className={`px-2 py-0.5 rounded text-[10px] font-black ${w.riskLevel === "HIGH" ? "bg-red-700 text-white" : "bg-amber-700 text-white"}`}>
                            🚨 {w.riskLevel} RISK
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-blue-200 mt-0.5">
                        {w.method === "UPI"
                          ? `UPI ID: ${w.upiId}`
                          : `Bank A/C: ${w.bankAccount} • IFSC: ${w.bankIfsc} • Holder: ${w.accountHolder}`}
                        {w.tdsDeductedInr > 0 ? ` • TDS ₹${w.tdsDeductedInr} → Net Pay ₹${w.netPayableInr} (${w.tdsReceiptId})` : ""}
                        {w.payoutUtr ? ` • Payout UTR: ${w.payoutUtr}` : ""}
                      </p>
                      {w.riskReason && <p className="text-[11px] text-red-300 font-bold">⚠️ {w.riskReason}</p>}
                    </div>
                    {w.status === "PENDING" && (
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          value={payoutUtrMap[w.reqId] || ""}
                          onChange={(e) => setPayoutUtrMap((prev) => ({ ...prev, [w.reqId]: e.target.value }))}
                          placeholder="Enter Payout UTR"
                          className="bg-royal-800 border border-blue-700 rounded-lg px-2.5 py-1 text-xs text-white w-36"
                        />
                        <button
                          disabled={busyKey === `WDR_${w.reqId}`}
                          onClick={() => handleWithdrawAction(w, "APPROVE")}
                          className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-black text-white disabled:opacity-50"
                        >
                          ✅ MARK PAID
                        </button>
                        <button
                          disabled={busyKey === `WDR_${w.reqId}`}
                          onClick={() => handleWithdrawAction(w, "REJECT")}
                          className="px-3 py-1.5 rounded-lg bg-red-700 hover:bg-red-600 text-xs font-black text-white disabled:opacity-50"
                        >
                          ↩️ REJECT & REFUND
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === "kyc" && (
        <div className="rounded-2xl bg-royal-800/90 border border-royal-gold/60 p-4 space-y-3">
          <h3 className="text-sm font-black text-royal-gold">🪪 Player KYC Verification Submissions (PAN / Aadhaar / UPI / Bank)</h3>
          {kycs.length === 0 ? (
            <p className="text-xs text-blue-200">No KYC submissions yet.</p>
          ) : (
            <div className="space-y-2">
              {kycs.map((item) => (
                <div key={item.playerId} className="flex flex-wrap items-center justify-between gap-2 bg-royal-900 rounded-xl p-3 border border-blue-800">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-black text-white text-sm">{item.fullName}</span>
                      <span className="text-xs text-blue-300">({item.playerName})</span>
                      <StatusBadge status={item.status} />
                    </div>
                    <p className="text-xs text-blue-200 mt-0.5">
                      PAN: <span className="text-royal-gold font-mono font-bold">{item.panNumber}</span> • Aadhaar: XXXX-XXXX-{item.aadhaarLast4} • UPI: {item.upiId || "—"}
                    </p>
                    {item.bankAccount && (
                      <p className="text-xs text-blue-300">Bank: {item.bankAccount} • IFSC: {item.ifscCode}</p>
                    )}
                  </div>
                  <div className="flex gap-2">
                    <button
                      disabled={busyKey === `KYC_${item.playerId}`}
                      onClick={() => handleKycAction(item, "VERIFY")}
                      className="px-3 py-1.5 rounded-lg bg-emerald-600 text-xs font-black disabled:opacity-50"
                    >
                      ✅ VERIFY KYC
                    </button>
                    <button
                      disabled={busyKey === `KYC_${item.playerId}`}
                      onClick={() => handleKycAction(item, "REJECT")}
                      className="px-3 py-1.5 rounded-lg bg-red-700 text-xs font-black disabled:opacity-50"
                    >
                      ❌ REJECT
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === "settings" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="rounded-2xl bg-royal-800/90 border border-royal-gold/60 p-4 space-y-3">
            <h3 className="text-sm font-black text-royal-gold">🎛️ RMG Switches, Merchant UPI & Limits</h3>
            <label className="flex items-center justify-between bg-royal-900 px-3 py-2 rounded-xl cursor-pointer">
              <span className="text-xs font-bold">💵 Real Money Cash Betting Mode (Global ON/OFF)</span>
              <input
                type="checkbox"
                checked={config.rmgEnabled !== false}
                onChange={(e) => onPushConfig("RMG_MASTER_TOGGLE", `rmgEnabled=${e.target.checked}`, { rmgEnabled: e.target.checked })}
                className="w-5 h-5 accent-emerald-400"
              />
            </label>
            <label className="flex items-center justify-between bg-royal-900 px-3 py-2 rounded-xl cursor-pointer">
              <span className="text-xs font-bold">🪪 Require Verified KYC Before Withdrawal</span>
              <input
                type="checkbox"
                checked={Boolean(config.kycRequiredForWithdraw)}
                onChange={(e) => onPushConfig("RMG_KYC_REQ", `kycRequired=${e.target.checked}`, { kycRequiredForWithdraw: e.target.checked })}
                className="w-5 h-5 accent-yellow-400"
              />
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
              <div>
                <label className="text-[11px] text-blue-200 font-bold">Merchant UPI ID (Shown in QR)</label>
                <input value={upiId} onChange={(e) => setUpiId(e.target.value)} className="w-full bg-royal-900 border border-blue-700 rounded-xl px-3 py-2 text-xs text-white" />
              </div>
              <div>
                <label className="text-[11px] text-blue-200 font-bold">Merchant Display Name</label>
                <input value={upiName} onChange={(e) => setUpiName(e.target.value)} className="w-full bg-royal-900 border border-blue-700 rounded-xl px-3 py-2 text-xs text-white" />
              </div>
              <div>
                <label className="text-[11px] text-blue-200 font-bold">Min / Max Deposit (₹)</label>
                <div className="flex gap-1.5">
                  <input value={minDep} onChange={(e) => setMinDep(e.target.value)} className="w-1/2 bg-royal-900 border border-blue-700 rounded-xl px-2 py-2 text-xs" />
                  <input value={maxDep} onChange={(e) => setMaxDep(e.target.value)} className="w-1/2 bg-royal-900 border border-blue-700 rounded-xl px-2 py-2 text-xs" />
                </div>
              </div>
              <div>
                <label className="text-[11px] text-blue-200 font-bold">Min / Max Withdraw (₹)</label>
                <div className="flex gap-1.5">
                  <input value={minWdr} onChange={(e) => setMinWdr(e.target.value)} className="w-1/2 bg-royal-900 border border-blue-700 rounded-xl px-2 py-2 text-xs" />
                  <input value={maxWdr} onChange={(e) => setMaxWdr(e.target.value)} className="w-1/2 bg-royal-900 border border-blue-700 rounded-xl px-2 py-2 text-xs" />
                </div>
              </div>
              <div>
                <label className="text-[11px] text-blue-200 font-bold">Referral Bonus (₹ Bonus Cash — 0 allowed)</label>
                <input value={refBonus} onChange={(e) => setRefBonus(e.target.value)} className="w-full bg-royal-900 border border-blue-700 rounded-xl px-3 py-2 text-xs" />
              </div>
            </div>
            <button
              onClick={() => {
                const minD = Math.max(1, Number(minDep) || 50);
                const maxD = Math.max(minD, Number(maxDep) || 50000);
                const minW = Math.max(1, Number(minWdr) || 100);
                const maxW = Math.max(minW, Number(maxWdr) || 25000);
                const rb = refBonus.trim() === "" ? 0 : Math.max(0, Number(refBonus) || 0);
                onPushConfig("SAVE_RMG_SETTINGS", `UPI=${upiId}, MinDep=${minD}, MinWdr=${minW}`, {
                  adminUpiId: upiId.trim() || "ludocrown@upi",
                  adminUpiName: upiName.trim() || "Ludo Crown Official",
                  minDepositInr: minD,
                  maxDepositInr: maxD,
                  minWithdrawInr: minW,
                  maxWithdrawInr: maxW,
                  referralBonusInr: rb
                });
              }}
              className="w-full py-2.5 rounded-xl bg-gradient-to-b from-emerald-500 to-emerald-700 font-black text-xs text-white border border-emerald-200"
            >
              💾 SAVE & PUSH UPI + RMG LIMITS TO ALL PHONES
            </button>
          </div>

          <div className="space-y-4">
            <div className="rounded-2xl bg-royal-800/90 border border-royal-gold/60 p-4 space-y-3">
              <h3 className="text-sm font-black text-royal-gold">🏦 Platform Rake %, Bonus Usable % & House Control</h3>
              <div>
                <p className="text-xs text-blue-200 mb-1.5">Platform Commission / Rake: <span className="text-royal-gold font-black">{config.platformRakePercent ?? 10}%</span></p>
                <div className="flex flex-wrap gap-1.5">
                  {[0, 5, 10, 12, 15, 20, 25].map((r) => (
                    <button
                      key={r}
                      onClick={() => onPushConfig("SET_PLATFORM_RAKE", `${r}%`, { platformRakePercent: r })}
                      className={`px-3 py-1.5 rounded-lg text-xs font-black ${(config.platformRakePercent ?? 10) === r ? "bg-emerald-500 text-slate-950" : "bg-royal-700"}`}
                    >
                      {r}%
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <p className="text-xs text-blue-200 mb-1.5">Max Bonus Cash Usable per Entry: <span className="text-royal-gold font-black">{config.bonusUsablePercent ?? 10}%</span></p>
                <div className="flex flex-wrap gap-1.5">
                  {[0, 5, 10, 20, 30, 50].map((b) => (
                    <button
                      key={b}
                      onClick={() => onPushConfig("SET_BONUS_PCT", `${b}%`, { bonusUsablePercent: b })}
                      className={`px-3 py-1.5 rounded-lg text-xs font-black ${(config.bonusUsablePercent ?? 10) === b ? "bg-royal-gold text-slate-950" : "bg-royal-700"}`}
                    >
                      {b}%
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <p className="text-xs text-blue-200 mb-1.5">House Edge / Bot AI Advantage on Cash Tables: <span className="text-red-400 font-black">{config.cashHouseEdgePercent ?? 0}%</span></p>
                <div className="flex flex-wrap gap-1.5">
                  {[0, 5, 10, 15, 25].map((h) => (
                    <button
                      key={h}
                      onClick={() => onPushConfig("SET_HOUSE_EDGE", `${h}%`, { cashHouseEdgePercent: h })}
                      className={`px-3 py-1.5 rounded-lg text-xs font-black ${(config.cashHouseEdgePercent ?? 0) === h ? "bg-red-600 text-white" : "bg-royal-700"}`}
                    >
                      {h === 0 ? "0% Fair" : `+${h}% House`}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="rounded-2xl bg-royal-800/90 border border-royal-gold/60 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-black text-royal-gold">💼 User-Wise Diamonds, Real Money & Cash Update</h3>
                {adjPlayerId && onEditPlayerWallet && (
                  <button
                    onClick={() => {
                      const pl = dbPlayers.find((x) => x.playerId === adjPlayerId);
                      if (pl) onEditPlayerWallet(pl);
                    }}
                    className="px-2.5 py-1 rounded-lg bg-royal-gold text-slate-950 text-[11px] font-black"
                  >
                    ✏️ Edit All 5 Buckets
                  </button>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <select
                  value={adjPlayerId}
                  onChange={(e) => setAdjPlayerId(e.target.value)}
                  className="bg-royal-900 border border-blue-700 rounded-xl px-2.5 py-2 text-xs text-white"
                >
                  {dbPlayers.map((p) => (
                    <option key={p.playerId} value={p.playerId}>
                      {p.name} (💎{p.diamonds || 0} | Dep ₹{p.cashDeposit || 0} | Cash ₹{p.cashWinnings || 0})
                    </option>
                  ))}
                </select>
                <select
                  value={adjBucket}
                  onChange={(e) => setAdjBucket(e.target.value)}
                  className="bg-royal-900 border border-blue-700 rounded-xl px-2.5 py-2 text-xs text-white"
                >
                  <option value="DEPOSIT">💵 Real Money (Deposit ₹)</option>
                  <option value="WINNINGS">🏆 Real Cash (Winnings ₹ Withdrawable)</option>
                  <option value="BONUS">🎁 Bonus Cash ₹</option>
                  <option value="DIAMONDS">💎 Diamonds</option>
                  <option value="COINS">🪙 Coins</option>
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input value={adjAmount} onChange={(e) => setAdjAmount(e.target.value)} placeholder="Amount / Exact Value" className="bg-royal-900 border border-blue-700 rounded-xl px-3 py-2 text-xs" />
                <input value={adjReason} onChange={(e) => setAdjReason(e.target.value)} placeholder="Reason / Note" className="bg-royal-900 border border-blue-700 rounded-xl px-3 py-2 text-xs" />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <button disabled={busyKey === "MANUAL_ADJ"} onClick={() => handleManualCashAdjust("CREDIT")} className="py-2 rounded-xl bg-emerald-600 font-black text-xs disabled:opacity-50">+ CREDIT</button>
                <button disabled={busyKey === "MANUAL_ADJ"} onClick={() => handleManualCashAdjust("DEBIT")} className="py-2 rounded-xl bg-red-700 font-black text-xs disabled:opacity-50">- DEDUCT</button>
                <button disabled={busyKey === "MANUAL_ADJ"} onClick={() => handleManualCashAdjust("SET")} className="py-2 rounded-xl bg-royal-gold text-slate-950 font-black text-xs disabled:opacity-50">= SET EXACT</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {subTab === "ledger" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="rounded-2xl bg-royal-800/90 border border-royal-gold/60 p-4 space-y-2">
            <h3 className="text-sm font-black text-royal-gold">🎲 Recent Real-Money Cash Bets ({ledger.cashBets.length})</h3>
            <div className="space-y-2 max-h-80 overflow-y-auto">
              {ledger.cashBets.length === 0 ? (
                <p className="text-xs text-blue-200">No cash bets recorded yet.</p>
              ) : (
                ledger.cashBets.map((b) => (
                  <div key={b.betId || b._id} className="flex items-center justify-between bg-royal-900 rounded-xl px-3 py-2 text-xs border border-blue-900">
                    <div>
                      <p className="font-black text-white">{b.playerName} • <span className="text-royal-gold">{b.gameType}</span></p>
                      <p className="text-blue-200">Pick: {b.pickLabel || "Match"} • Stake: ₹{b.stakeInr} • Rake: ₹{b.rakeInr || 0}</p>
                    </div>
                    <span className={`font-black ${b.won ? "text-emerald-400" : "text-red-400"}`}>
                      {b.won ? `+₹${b.payoutInr}` : `-₹${b.stakeInr}`}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="rounded-2xl bg-royal-800/90 border border-royal-gold/60 p-4 space-y-2">
            <h3 className="text-sm font-black text-royal-gold">📒 INR Wallet Passbook Ledger ({ledger.transactions.length})</h3>
            <div className="space-y-2 max-h-80 overflow-y-auto">
              {ledger.transactions.length === 0 ? (
                <p className="text-xs text-blue-200">No INR transactions yet.</p>
              ) : (
                ledger.transactions.map((t) => (
                  <div key={t.txnId || t._id} className="flex items-center justify-between bg-royal-900 rounded-xl px-3 py-2 text-xs border border-blue-900">
                    <div>
                      <p className="font-black text-royal-gold">{t.type} • {t.playerName} <span className="text-blue-300">[{t.bucket}]</span></p>
                      <p className="text-blue-200">{t.note}</p>
                    </div>
                    <span className={`font-black ${Number(t.amountInr) >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                      {Number(t.amountInr) >= 0 ? `+₹${t.amountInr}` : `-₹${Math.abs(t.amountInr)}`}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function MiniKpi({ icon, label, value, tone = "text-royal-gold" }) {
  return (
    <div className="rounded-xl bg-royal-800 border border-royal-gold/60 p-3 text-center">
      <div className="text-xl">{icon}</div>
      <div className={`text-sm font-black mt-0.5 ${tone}`}>{value}</div>
      <div className="text-[10px] text-blue-200 font-semibold">{label}</div>
    </div>
  );
}

function StatusBadge({ status }) {
  const cls =
    status === "APPROVED" || status === "VERIFIED"
      ? "bg-emerald-700 text-white"
      : status === "REJECTED"
      ? "bg-red-700 text-white"
      : "bg-amber-500 text-slate-950";
  return <span className={`px-2 py-0.5 rounded-md text-[10px] font-black ${cls}`}>{status}</span>;
}
