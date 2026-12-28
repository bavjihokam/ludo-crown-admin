"use client";

import { useEffect, useState } from "react";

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
    if (editMode === "SET") {
      if (field === "coins") setCoinsInput(String(Math.max(0, (Number(coinsInput) || 0) + amount)));
      if (field === "diamonds") setDiamondsInput(String(Math.max(0, (Number(diamondsInput) || 0) + amount)));
      if (field === "deposit") setDepositInput(String(Math.max(0, (Number(depositInput) || 0) + amount)));
      if (field === "winnings") setWinningsInput(String(Math.max(0, (Number(winningsInput) || 0) + amount)));
      if (field === "bonus") setBonusInput(String(Math.max(0, (Number(bonusInput) || 0) + amount)));
    } else {
      if (field === "coins") setCoinsInput(String((Number(coinsInput) || 0) + amount));
      if (field === "diamonds") setDiamondsInput(String((Number(diamondsInput) || 0) + amount));
      if (field === "deposit") setDepositInput(String((Number(depositInput) || 0) + amount));
      if (field === "winnings") setWinningsInput(String((Number(winningsInput) || 0) + amount));
      if (field === "bonus") setBonusInput(String((Number(bonusInput) || 0) + amount));
    }
  }

  async function submitWalletUpdate(sign = 1) {
    setSaving(true);
    try {
      const payload = {
        playerId: player.playerId,
        mode: editMode,
        kycStatus,
        noAds,
        kingPassActive,
        reason: reason.trim() || "Admin User-Wise Wallet Update",
        source: "WEB_ADMIN"
      };

      if (editMode === "SET") {
        payload.setCoins = Math.max(0, Math.round(Number(coinsInput) || 0));
        payload.setDiamonds = Math.max(0, Math.round(Number(diamondsInput) || 0));
        payload.setCashDeposit = Math.max(0, Number(depositInput) || 0);
        payload.setCashWinnings = Math.max(0, Number(winningsInput) || 0);
        payload.setCashBonus = Math.max(0, Number(bonusInput) || 0);
      } else {
        payload.coinsDelta = Math.round((Number(coinsInput) || 0) * sign);
        payload.diamondsDelta = Math.round((Number(diamondsInput) || 0) * sign);
        payload.cashDepositDelta = (Number(depositInput) || 0) * sign;
        payload.cashWinningsDelta = (Number(winningsInput) || 0) * sign;
        payload.cashBonusDelta = (Number(bonusInput) || 0) * sign;
      }

      const res = await fetch("/api/players", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      }).then((r) => r.json());

      if (!res?.ok) {
        onNotify?.(`⚠️ ${res?.error || "Failed to update user wallet"}`);
        return;
      }

      const updated = res.player || player;
      const summary = `🪙${updated.coins} • 💎${updated.diamonds} • Dep ₹${updated.cashDeposit} • Cash ₹${updated.cashWinnings} • Bon ₹${updated.cashBonus}`;
      // Push live MQTT sync so player's Android phone immediately refreshes all 5 buckets!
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
    } catch (e) {
      onNotify?.(`⚠️ Network error: ${e.message}`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-3">
      <div className="w-full max-w-2xl max-h-[92vh] overflow-y-auto rounded-2xl bg-royal-800 border-2 border-royal-gold shadow-2xl p-4 sm:p-5 space-y-4">
        {/* Header */}
        <div className="flex items-start justify-between gap-2 border-b border-blue-800 pb-3">
          <div>
            <h3 className="text-base font-black text-royal-gold">
              💼 EDIT USER WALLET — {player.name}
            </h3>
            <p className="text-xs text-blue-200 mt-0.5">
              ID: <span className="font-mono text-white font-bold">{player.playerId}</span>
              {player.userCode ? ` • ${player.userCode}` : ""} • Total Real Money:{" "}
              <span className="text-emerald-400 font-black">₹{curTotalCash.toLocaleString()}</span>
            </p>
          </div>
          <button
            onClick={onClose}
            className="px-3 py-1 rounded-lg bg-red-700 hover:bg-red-600 text-xs font-black text-white"
          >
            ✕ CLOSE
          </button>
        </div>

        {/* Live 5-Bucket Summary */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          <StatPill label="Coins" value={`🪙 ${curCoins.toLocaleString()}`} color="text-yellow-300" />
          <StatPill label="Diamonds" value={`💎 ${curDiamonds.toLocaleString()}`} color="text-cyan-300" />
          <StatPill label="Real Money (Dep)" value={`💵 ₹${curDep}`} color="text-emerald-300" />
          <StatPill label="Real Cash (Win)" value={`🏆 ₹${curWin}`} color="text-green-400" />
          <StatPill label="Bonus Cash" value={`🎁 ₹${curBon}`} color="text-amber-300" />
        </div>

        {/* Mode Switcher */}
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

        {/* Quick Preset Chips */}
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

        {/* 5 Currency Inputs */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <FieldBox
            label={editMode === "SET" ? "💎 Diamonds (Exact Balance)" : "💎 Diamonds (Amount to +/-)"}
            value={diamondsInput}
            onChange={setDiamondsInput}
            accent="border-cyan-500/70"
            hint={`Current: ${curDiamonds} 💎`}
          />
          <FieldBox
            label={editMode === "SET" ? "🪙 Coins (Exact Balance)" : "🪙 Coins (Amount to +/-)"}
            value={coinsInput}
            onChange={setCoinsInput}
            accent="border-yellow-500/70"
            hint={`Current: ${curCoins.toLocaleString()} 🪙`}
          />
          <FieldBox
            label={editMode === "SET" ? "💵 Real Money / Deposit ₹ (Exact)" : "💵 Real Money / Deposit ₹ (+/-)"}
            value={depositInput}
            onChange={setDepositInput}
            accent="border-emerald-500/70"
            hint={`Playable Deposit • Current: ₹${curDep}`}
          />
          <FieldBox
            label={editMode === "SET" ? "🏆 Real Cash / Winnings ₹ (Exact)" : "🏆 Real Cash / Winnings ₹ (+/-)"}
            value={winningsInput}
            onChange={setWinningsInput}
            accent="border-green-400/80"
            hint={`Withdrawable Real Cash • Current: ₹${curWin}`}
          />
          <FieldBox
            label={editMode === "SET" ? "🎁 Bonus Cash ₹ (Exact)" : "🎁 Bonus Cash ₹ (+/-)"}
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

        {/* Audit Note */}
        <div>
          <label className="text-[11px] font-bold text-blue-200">📝 Reason / Passbook Audit Note</label>
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Manual UPI Verified / Tournament Prize / Balance Correction"
            className="w-full mt-1 bg-royal-900 border border-blue-700 rounded-xl px-3 py-2 text-xs text-white"
          />
        </div>

        {/* Action Buttons */}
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
        step="any"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={`w-full bg-royal-900 border-2 ${accent} rounded-xl px-3 py-2 text-sm font-black text-white outline-none`}
      />
      <p className="text-[10px] text-blue-300">{hint}</p>
    </div>
  );
}
