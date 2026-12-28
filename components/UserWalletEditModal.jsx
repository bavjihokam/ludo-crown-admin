"use client";

import { useEffect, useState } from "react";
import { adminFetchJson } from "../lib/admin-fetch";

export default function UserWalletEditModal({
  player,
  onClose,
  onSaved,
  onNotify,
  onPublishCashSync,
  onPublishGrant
}) {
  const [editMode, setEditMode] = useState("SET"); // "SET" | "DELTA"
  const [coinsInput, setCoinsInput] = useState("0");
  const [diamondsInput, setDiamondsInput] = useState("0");
  const [depositInput, setDepositInput] = useState("0");
  const [winningsInput, setWinningsInput] = useState("0");
  const [bonusInput, setBonusInput] = useState("0");
  const [kycStatus, setKycStatus] = useState("UNVERIFIED");
  const [noAds, setNoAds] = useState(false);
  const [kingPassActive, setKingPassActive] = useState(false);
  const [reason, setReason] = useState("Admin User-Wise Wallet Update");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!player) return;
    setEditMode("SET");
    setCoinsInput(String(Math.round(Number(player.coins || 0))));
    setDiamondsInput(String(Math.round(Number(player.diamonds || 0))));
    setDepositInput(String(Number(player.cashDeposit || 0)));
    setWinningsInput(String(Number(player.cashWinnings || 0)));
    setBonusInput(String(Number(player.cashBonus || 0)));
    setKycStatus(player.kycStatus || "UNVERIFIED");
    setNoAds(Boolean(player.noAds));
    setKingPassActive(Boolean(player.kingPassActive));
    setReason("Admin User-Wise Wallet Update");
  }, [player]);

  if (!player) return null;

  const curCoins = Math.round(Number(player.coins || 0));
  const curDiamonds = Math.round(Number(player.diamonds || 0));
  const curDep = Number(player.cashDeposit || 0);
  const curWin = Number(player.cashWinnings || 0);
  const curBon = Number(player.cashBonus || 0);
  const curTotalCash = Math.round((curDep + curWin + curBon) * 100) / 100;

  function switchMode(nextMode) {
    setEditMode(nextMode);
    if (nextMode === "SET") {
      setCoinsInput(String(curCoins));
      setDiamondsInput(String(curDiamonds));
      setDepositInput(String(curDep));
      setWinningsInput(String(curWin));
      setBonusInput(String(curBon));
    } else {
      setCoinsInput("0");
      setDiamondsInput("0");
      setDepositInput("0");
      setWinningsInput("0");
      setBonusInput("0");
    }
  }

  function applyQuickPreset(field, amount) {
    const nextVal = (curStr) => String(Math.max(0, (Number(curStr) || 0) + amount));
    if (field === "coins") setCoinsInput(nextVal(coinsInput));
    if (field === "diamonds") setDiamondsInput(nextVal(diamondsInput));
    if (field === "deposit") setDepositInput(nextVal(depositInput));
    if (field === "winnings") setWinningsInput(nextVal(winningsInput));
    if (field === "bonus") setBonusInput(nextVal(bonusInput));
  }

  function parseNonNeg(raw, label) {
    const s = String(raw ?? "").trim();
    if (s === "") {
      onNotify?.(`⚠️ ${label} cannot be blank (enter 0 explicitly to reset to zero)`);
      return null;
    }
    const n = Number(s);
    if (!Number.isFinite(n) || n < 0) {
      onNotify?.(`⚠️ Enter a valid non-negative number for ${label}`);
      return null;
    }
    return n;
  }

  async function submitWalletUpdate(sign = 1) {
    if (saving) return;

    const payload = {
      playerId: player.playerId,
      mode: editMode,
      reason: reason.trim() || "Admin User-Wise Wallet Update",
      source: "WEB_ADMIN"
    };

    if (kycStatus !== (player.kycStatus || "UNVERIFIED")) payload.kycStatus = kycStatus;
    if (noAds !== Boolean(player.noAds)) payload.noAds = noAds;
    if (kingPassActive !== Boolean(player.kingPassActive)) payload.kingPassActive = kingPassActive;

    if (editMode === "SET") {
      const cVal = parseNonNeg(coinsInput, "Coins");
      const dVal = parseNonNeg(diamondsInput, "Diamonds");
      const depVal = parseNonNeg(depositInput, "Deposit ₹");
      const winVal = parseNonNeg(winningsInput, "Real Cash ₹");
      const bonVal = parseNonNeg(bonusInput, "Bonus Cash ₹");
      if (cVal === null || dVal === null || depVal === null || winVal === null || bonVal === null) return;

      // ONLY include fields that actually changed so toggling KYC/VIP never rolls back live balances!
      if (Math.round(cVal) !== curCoins) payload.setCoins = Math.round(cVal);
      if (Math.round(dVal) !== curDiamonds) payload.setDiamonds = Math.round(dVal);
      if (Math.round(depVal * 100) / 100 !== Math.round(curDep * 100) / 100) payload.setCashDeposit = depVal;
      if (Math.round(winVal * 100) / 100 !== Math.round(curWin * 100) / 100) payload.setCashWinnings = winVal;
      if (Math.round(bonVal * 100) / 100 !== Math.round(curBon * 100) / 100) payload.setCashBonus = bonVal;

      const hasChange =
        payload.setCoins !== undefined ||
        payload.setDiamonds !== undefined ||
        payload.setCashDeposit !== undefined ||
        payload.setCashWinnings !== undefined ||
        payload.setCashBonus !== undefined ||
        payload.kycStatus !== undefined ||
        payload.noAds !== undefined ||
        payload.kingPassActive !== undefined;
      if (!hasChange) {
        onNotify?.("ℹ️ No changes detected.");
        return;
      }
    } else {
      // Always take Math.abs() so typing "-500" + clicking Deduct NEVER double-negates into +500!
      const cAmt = Math.abs(Math.round(Number(coinsInput) || 0));
      const dAmt = Math.abs(Math.round(Number(diamondsInput) || 0));
      const depAmt = Math.abs(Number(depositInput) || 0);
      const winAmt = Math.abs(Number(winningsInput) || 0);
      const bonAmt = Math.abs(Number(bonusInput) || 0);
      if (!cAmt && !dAmt && !depAmt && !winAmt && !bonAmt && payload.kycStatus === undefined && payload.noAds === undefined && payload.kingPassActive === undefined) {
        onNotify?.("⚠️ Enter an amount > 0 to credit or deduct.");
        return;
      }
      payload.coinsDelta = cAmt * sign;
      payload.diamondsDelta = dAmt * sign;
      payload.cashDepositDelta = depAmt * sign;
      payload.cashWinningsDelta = winAmt * sign;
      payload.cashBonusDelta = bonAmt * sign;
    }

    setSaving(true);
    try {
      const res = await adminFetchJson("/api/players", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });

      if (!res?.ok) {
        onNotify?.(`⚠️ ${res?.error || "Failed to update user wallet"}`);
        return;
      }

      const updated = res.player || player;
      const summary = `🪙${updated.coins} • 💎${updated.diamonds} • Dep ₹${updated.cashDeposit} • Cash ₹${updated.cashWinnings} • Bon ₹${updated.cashBonus}`;
      onPublishCashSync?.(player.playerId, `💼 Admin Updated Wallet: ${summary}`);
      if (res.grant && editMode === "DELTA") {
        onPublishGrant?.(
          res.grant.coinsDelta || 0,
          res.grant.diamondsDelta || 0,
          payload.reason,
          player.playerId,
          res.grant.grantId || ""
        );
      }
      onNotify?.(`✅ Updated ${player.name}: ${summary}`);
      onSaved?.(updated);
      onClose?.();
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-md p-3">
      <div className="w-full max-w-2xl max-h-[92vh] overflow-y-auto rounded-3xl royal-glass-card border-2 border-royal-gold/80 shadow-2xl p-4 sm:p-6 space-y-4">
        <div className="flex items-start justify-between gap-2 border-b border-blue-700/50 pb-3">
          <div>
            <h3 className="text-base font-black bg-gradient-to-r from-yellow-200 to-amber-400 bg-clip-text text-transparent">
              💼 EDIT USER WALLET — {player.name}
            </h3>
            <p className="text-xs text-blue-200 mt-0.5">
              ID: <span className="font-mono text-white font-bold">{player.playerId}</span>
              {player.userCode ? ` • ${player.userCode}` : ""} • Total Real Money:{" "}
              <span className="text-emerald-300 font-black">₹{curTotalCash.toLocaleString()}</span>
            </p>
          </div>
          <button
            onClick={onClose}
            className="px-3 py-1.5 rounded-xl bg-gradient-to-b from-red-600 to-red-800 border border-red-400/50 text-xs font-black text-white royal-btn-3d"
          >
            ✕ CLOSE
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          <StatPill label="Coins" value={`🪙 ${curCoins.toLocaleString()}`} color="text-yellow-300" />
          <StatPill label="Diamonds" value={`💎 ${curDiamonds.toLocaleString()}`} color="text-cyan-300" />
          <StatPill label="Real Money (Dep)" value={`💵 ₹${curDep}`} color="text-emerald-300" />
          <StatPill label="Real Cash (Win)" value={`🏆 ₹${curWin}`} color="text-green-400" />
          <StatPill label="Bonus Cash" value={`🎁 ₹${curBon}`} color="text-amber-300" />
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            onClick={() => switchMode("SET")}
            className={`py-2.5 rounded-xl text-xs font-black border transition ${
              editMode === "SET"
                ? "bg-royal-gold text-slate-950 border-white"
                : "bg-royal-900 text-blue-200 border-blue-700"
            }`}
          >
            ✏️ SET EXACT BALANCE (Direct Edit)
          </button>
          <button
            onClick={() => switchMode("DELTA")}
            className={`py-2.5 rounded-xl text-xs font-black border transition ${
              editMode === "DELTA"
                ? "bg-emerald-500 text-slate-950 border-white"
                : "bg-royal-900 text-blue-200 border-blue-700"
            }`}
          >
            ➕ / ➖ ADD OR DEDUCT AMOUNT
          </button>
        </div>

        <div className="flex flex-wrap gap-1.5 items-center">
          <span className="text-[11px] font-bold text-blue-300 mr-1">Quick Add:</span>
          {[
            ["+100 💎", "diamonds", 100],
            ["+500 💎", "diamonds", 500],
            ["+₹100 Dep", "deposit", 100],
            ["+₹500 Dep", "deposit", 500],
            ["+₹500 Cash", "winnings", 500],
            ["+₹1000 Cash", "winnings", 1000],
            ["+₹100 Bon", "bonus", 100],
            ["+5K 🪙", "coins", 5000]
          ].map(([label, field, amt]) => (
            <button
              key={label}
              type="button"
              onClick={() => applyQuickPreset(field, amt)}
              className="px-2.5 py-1 rounded-lg bg-royal-900 hover:bg-blue-800 border border-blue-700 text-[11px] font-black text-royal-gold"
            >
              {label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <FieldBox
            label={editMode === "SET" ? "💎 Diamonds (Exact Balance)" : "💎 Diamonds (Positive Amount)"}
            value={diamondsInput}
            onChange={setDiamondsInput}
            accent="border-cyan-500/70"
            hint={`Current: ${curDiamonds} 💎`}
          />
          <FieldBox
            label={editMode === "SET" ? "🪙 Coins (Exact Balance)" : "🪙 Coins (Positive Amount)"}
            value={coinsInput}
            onChange={setCoinsInput}
            accent="border-yellow-500/70"
            hint={`Current: ${curCoins.toLocaleString()} 🪙`}
          />
          <FieldBox
            label={editMode === "SET" ? "💵 Real Money / Deposit ₹ (Exact)" : "💵 Real Money / Deposit ₹"}
            value={depositInput}
            onChange={setDepositInput}
            accent="border-emerald-500/70"
            hint={`Playable Deposit • Current: ₹${curDep}`}
          />
          <FieldBox
            label={editMode === "SET" ? "🏆 Real Cash / Winnings ₹ (Exact)" : "🏆 Real Cash / Winnings ₹"}
            value={winningsInput}
            onChange={setWinningsInput}
            accent="border-green-400/80"
            hint={`Withdrawable Real Cash • Current: ₹${curWin}`}
          />
          <FieldBox
            label={editMode === "SET" ? "🎁 Bonus Cash ₹ (Exact)" : "🎁 Bonus Cash ₹"}
            value={bonusInput}
            onChange={setBonusInput}
            accent="border-amber-400/70"
            hint={`Bonus Bucket • Current: ₹${curBon}`}
          />
          <div className="space-y-1">
            <label className="text-[11px] font-black text-blue-200">🪪 KYC & VIP Flags</label>
            <select
              value={kycStatus}
              onChange={(e) => setKycStatus(e.target.value)}
              className="w-full bg-royal-900 border border-blue-700 rounded-xl px-3 py-2 text-xs text-white font-bold"
            >
              <option value="UNVERIFIED">KYC: UNVERIFIED</option>
              <option value="PENDING">KYC: PENDING</option>
              <option value="VERIFIED">KYC: VERIFIED ✅</option>
              <option value="REJECTED">KYC: REJECTED</option>
            </select>
            <div className="flex gap-3 pt-1">
              <label className="flex items-center gap-1.5 text-[11px] font-bold text-white cursor-pointer">
                <input type="checkbox" checked={noAds} onChange={(e) => setNoAds(e.target.checked)} className="accent-yellow-400" />
                🚫 No Ads
              </label>
              <label className="flex items-center gap-1.5 text-[11px] font-bold text-white cursor-pointer">
                <input type="checkbox" checked={kingPassActive} onChange={(e) => setKingPassActive(e.target.checked)} className="accent-yellow-400" />
                👑 Crown Pass
              </label>
            </div>
          </div>
        </div>

        <div>
          <label className="text-[11px] font-bold text-blue-200">📝 Reason / Passbook Audit Note</label>
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Manual UPI Verified / Tournament Prize / Balance Correction"
            className="w-full mt-1 bg-royal-900 border border-blue-700 rounded-xl px-3 py-2 text-xs text-white"
          />
        </div>

        {editMode === "SET" ? (
          <button
            disabled={saving}
            onClick={() => submitWalletUpdate(1)}
            className="w-full py-3 rounded-xl bg-gradient-to-b from-emerald-500 to-emerald-700 hover:from-emerald-400 border-2 border-emerald-200 font-black text-sm text-white shadow-lg disabled:opacity-50"
          >
            {saving ? "⏳ SAVING TO MONGODB..." : "💾 SAVE EXACT BALANCES & SYNC TO PHONE LIVE"}
          </button>
        ) : (
          <div className="grid grid-cols-2 gap-2.5">
            <button
              disabled={saving}
              onClick={() => submitWalletUpdate(1)}
              className="py-3 rounded-xl bg-gradient-to-b from-emerald-500 to-emerald-700 border border-emerald-200 font-black text-sm text-white disabled:opacity-50"
            >
              {saving ? "⏳..." : "➕ CREDIT (+) TO USER"}
            </button>
            <button
              disabled={saving}
              onClick={() => submitWalletUpdate(-1)}
              className="py-3 rounded-xl bg-gradient-to-b from-red-600 to-red-800 border border-red-300 font-black text-sm text-white disabled:opacity-50"
            >
              {saving ? "⏳..." : "➖ DEDUCT (-) FROM USER"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function StatPill({ label, value, color }) {
  return (
    <div className="rounded-xl bg-royal-900 border border-blue-800 px-2.5 py-2 text-center">
      <div className={`text-xs font-black ${color}`}>{value}</div>
      <div className="text-[10px] text-blue-300 font-semibold mt-0.5">{label}</div>
    </div>
  );
}

function FieldBox({ label, value, onChange, accent, hint }) {
  return (
    <div className="space-y-1">
      <label className="text-[11px] font-black text-white">{label}</label>
      <input
        type="number"
        min="0"
        step="any"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={`w-full bg-royal-900 border-2 ${accent} rounded-xl px-3 py-2 text-sm font-black text-white outline-none`}
      />
      <p className="text-[10px] text-blue-300">{hint}</p>
    </div>
  );
}
