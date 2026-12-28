"use client";

import { useEffect, useState } from "react";

export default function AnalyticsEnterprisePanel({ config, dbPlayers, onPushConfig, onNotify, onPublishCashSync, onRefreshParent }) {
  const [analytics, setAnalytics] = useState({ totals: {}, series: [], topSpenders: [] });
  const [clubs, setClubs] = useState([]);
  const [agents, setAgents] = useState([]);
  const [lifafas, setLifafas] = useState([]);
  const [loading, setLoading] = useState(false);

  // Drop Lifafa form
  const [lfAmount, setLfAmount] = useState("100");
  const [lfType, setLfType] = useState("CASH_BONUS");
  const [lfMax, setLfMax] = useState("5");
  const [lfNote, setLfNote] = useState("🧧 Royal Surprise Cash Drop!");
  // Issue Scratch Card form
  const [scrTarget, setScrTarget] = useState("");
  const [scrAmt, setScrAmt] = useState("25");
  const [scrType, setScrType] = useState("CASH_BONUS");

  async function refreshAll() {
    setLoading(true);
    try {
      const [aRes, cRes, afRes, rwRes] = await Promise.all([
        fetch("/api/admin/analytics", { cache: "no-store" }).then((r) => r.json()).catch(() => null),
        fetch("/api/clubs", { cache: "no-store" }).then((r) => r.json()).catch(() => null),
        fetch("/api/affiliate", { cache: "no-store" }).then((r) => r.json()).catch(() => null),
        fetch("/api/rewards", { cache: "no-store" }).then((r) => r.json()).catch(() => null)
      ]);
      if (aRes?.ok) setAnalytics(aRes);
      if (cRes?.ok) setClubs(cRes.clubs || []);
      if (afRes?.ok) setAgents(afRes.agents || []);
      if (rwRes?.ok) setLifafas(rwRes.lifafas || []);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refreshAll();
  }, []);

  useEffect(() => {
    if (!scrTarget && dbPlayers?.length) setScrTarget(dbPlayers[0].playerId);
  }, [dbPlayers, scrTarget]);

  async function handleDropLifafa() {
    const res = await fetch("/api/rewards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "CREATE_LIFAFA",
        creatorId: "ADMIN",
        creatorName: "👑 Super Admin",
        rewardType: lfType,
        totalAmount: Number(lfAmount) || 100,
        maxClaims: Number(lfMax) || 5,
        note: lfNote
      })
    }).then((r) => r.json());
    if (res.ok) {
      onPublishCashSync?.("ALL", `🧧 Lucky Lifafa Dropped! Code: ${res.lifafa.code}`);
      onNotify?.(`🧧 Dropped Lifafa ${res.lifafa.code} (${lfMax} claims)!`);
      refreshAll();
    }
  }

  async function handleIssueScratch() {
    if (!scrTarget) return;
    const pl = dbPlayers.find((p) => p.playerId === scrTarget);
    const res = await fetch("/api/rewards", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "ISSUE_SCRATCH",
        playerId: scrTarget,
        playerName: pl?.name || scrTarget,
        rewardType: scrType,
        amount: Number(scrAmt) || 25,
        reason: "Super Admin VIP Scratch Card"
      })
    }).then((r) => r.json());
    if (res.ok) {
      onPublishCashSync?.(scrTarget, "🎟️ You received a VIP Scratch Card! Open Rewards to scratch!");
      onNotify?.(`🎟️ Issued Scratch Card to ${pl?.name || scrTarget}!`);
      refreshAll();
    }
  }

  async function handlePayoutClanWar() {
    const res = await fetch("/api/clubs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "PAYOUT_CLAN_WAR" })
    }).then((r) => r.json());
    if (res.ok) {
      onPublishCashSync?.("ALL", "🏟️ Weekly Clan War Chest Paid to Top-3 Clubs!");
      onNotify?.("🏟️ Clan War Chest distributed!");
      refreshAll();
      onRefreshParent?.();
    }
  }

  async function handleUpdateAgentRate(playerId, rate) {
    const res = await fetch("/api/affiliate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "ADMIN_SET_RATE", playerId, commissionRatePct: rate })
    }).then((r) => r.json());
    if (res.ok) {
      onNotify?.(`🤝 Set ${playerId} Affiliate Commission to ${rate}%`);
      refreshAll();
    }
  }

  const t = analytics.totals || {};
  const series = analytics.series || [];
  const maxVal = Math.max(100, ...series.map((s) => Math.max(s.deposits, s.withdrawals, s.rake)));

  return (
    <div className="space-y-4">
      {/* 1. 7-DAY P&L KPIs + CSV EXPORTS */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
        <KpiBox icon="📥" label="7d Deposits" val={`₹${(t.deposits7d || 0).toLocaleString()}`} color="text-emerald-400" />
        <KpiBox icon="📤" label="7d Payouts" val={`₹${(t.withdrawals7d || 0).toLocaleString()}`} color="text-amber-300" />
        <KpiBox icon="🏦" label="7d House Rake" val={`₹${(t.rake7d || 0).toLocaleString()}`} color="text-royal-gold" />
        <KpiBox icon="💹" label="7d Net Flow" val={`₹${(t.netFlow7d || 0).toLocaleString()}`} color={(t.netFlow7d || 0) >= 0 ? "text-green-400" : "text-red-400"} />
        <KpiBox icon="🏟️" label="Royal Clubs" val={t.clubsCount || 0} color="text-blue-300" />
        <KpiBox icon="🧧" label="Active Lifafas" val={t.activeLifafas || 0} color="text-pink-300" />
      </div>

      {/* SVG 7-Day Financial Chart */}
      <div className="rounded-2xl bg-royal-800/90 border border-royal-gold/60 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-black text-royal-gold">📊 7-Day Financial Analytics (Deposits vs Withdrawals vs Rake)</h3>
          <button onClick={refreshAll} className="px-3 py-1 rounded-lg bg-blue-700 text-xs font-black">
            {loading ? "Loading..." : "🔄 Refresh"}
          </button>
        </div>
        <div className="grid grid-cols-7 gap-2 items-end h-36 bg-royal-900 rounded-xl p-3 border border-blue-900">
          {series.map((d) => (
            <div key={d.date} className="flex flex-col items-center gap-1 h-full justify-end">
              <div className="flex items-end gap-1 h-24 w-full justify-center">
                <div title={`Deposits ₹${d.deposits}`} style={{ height: `${Math.max(4, (d.deposits / maxVal) * 100)}%` }} className="w-2.5 bg-emerald-500 rounded-t" />
                <div title={`Withdraws ₹${d.withdrawals}`} style={{ height: `${Math.max(4, (d.withdrawals / maxVal) * 100)}%` }} className="w-2.5 bg-red-500 rounded-t" />
                <div title={`Rake ₹${d.rake}`} style={{ height: `${Math.max(4, (d.rake / maxVal) * 100)}%` }} className="w-2.5 bg-yellow-400 rounded-t" />
              </div>
              <span className="text-[10px] text-blue-200 font-bold">{d.date}</span>
            </div>
          ))}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex gap-3 text-[11px] font-bold">
            <span className="text-emerald-400">■ Deposits</span>
            <span className="text-red-400">■ Withdrawals</span>
            <span className="text-yellow-300">■ House Rake</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {["deposits", "withdrawals", "players", "kyc", "ledger"].map((kind) => (
              <a
                key={kind}
                href={`/api/admin/analytics?export=${kind}`}
                className="px-2.5 py-1 rounded-lg bg-emerald-700 hover:bg-emerald-600 text-[11px] font-black text-white"
              >
                ⬇️ {kind.toUpperCase()} CSV
              </a>
            ))}
          </div>
        </div>
      </div>

      {/* 2. COMPLIANCE & ENTERPRISE SWITCHES (TDS, AFFILIATE %, TURBO MOVES) */}
      <div className="rounded-2xl bg-royal-800/90 border border-royal-gold/60 p-4 space-y-3">
        <h3 className="text-sm font-black text-royal-gold">🛡️ RMG Compliance (Auto-TDS), Affiliate % & Turbo Mode</h3>
        <label className="flex items-center justify-between bg-royal-900 rounded-xl px-3 py-2 cursor-pointer">
          <span className="text-xs font-bold">🧾 Auto-TDS Calculation on Withdrawals ({config.tdsPercent ?? 30}% Tax Receipt)</span>
          <input
            type="checkbox"
            checked={Boolean(config.tdsEnabled)}
            onChange={(e) => onPushConfig("TDS_TOGGLE", `tdsEnabled=${e.target.checked}`, { tdsEnabled: e.target.checked })}
            className="w-5 h-5 accent-yellow-400"
          />
        </label>
        <div className="flex flex-wrap gap-2 items-center">
          <span className="text-xs font-bold text-blue-200">Default Lifetime Affiliate Commission %:</span>
          {[5, 10, 15, 20, 25].map((pct) => (
            <button
              key={pct}
              onClick={() => onPushConfig("AFFILIATE_PCT", `${pct}%`, { defaultAffiliatePercent: pct })}
              className={`px-3 py-1 rounded-lg text-xs font-black ${(config.defaultAffiliatePercent ?? 15) === pct ? "bg-royal-gold text-slate-950" : "bg-royal-700"}`}
            >
              {pct}%
            </button>
          ))}
        </div>
      </div>

      {/* 3. DROP LUCKY LIFAFA & ISSUE SCRATCH CARDS */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-2xl bg-royal-800/90 border border-pink-400/60 p-4 space-y-2.5">
          <h3 className="text-sm font-black text-pink-300">🧧 Drop Global Lucky Lifafa (Red Packet)</h3>
          <div className="grid grid-cols-3 gap-2">
            <select value={lfType} onChange={(e) => setLfType(e.target.value)} className="bg-royal-900 border border-blue-700 rounded-xl px-2 py-2 text-xs text-white font-bold">
              <option value="CASH_BONUS">💵 ₹ Bonus</option>
              <option value="COINS">🪙 Coins</option>
            </select>
            <input value={lfAmount} onChange={(e) => setLfAmount(e.target.value)} placeholder="Total Amt" className="bg-royal-900 border border-blue-700 rounded-xl px-2 py-2 text-xs text-white" />
            <input value={lfMax} onChange={(e) => setLfMax(e.target.value)} placeholder="Max Claims" className="bg-royal-900 border border-blue-700 rounded-xl px-2 py-2 text-xs text-white" />
          </div>
          <input value={lfNote} onChange={(e) => setLfNote(e.target.value)} placeholder="Lifafa Message" className="w-full bg-royal-900 border border-blue-700 rounded-xl px-3 py-2 text-xs text-white" />
          <button onClick={handleDropLifafa} className="w-full py-2 rounded-xl bg-pink-600 hover:bg-pink-500 font-black text-xs">
            🧧 DROP LUCKY LIFAFA LIVE
          </button>
          {lifafas.slice(0, 3).map((l) => (
            <div key={l.code} className="text-[11px] bg-royal-900 rounded-lg px-2.5 py-1.5 flex justify-between">
              <span className="font-black text-royal-gold">{l.code} • {l.rewardType === "CASH_BONUS" ? `₹${l.perClaim}/user` : `${l.perClaim} 🪙/user`}</span>
              <span className="text-blue-200">{l.claimedCount}/{l.maxClaims} claimed</span>
            </div>
          ))}
        </div>

        <div className="rounded-2xl bg-royal-800/90 border border-emerald-400/60 p-4 space-y-2.5">
          <h3 className="text-sm font-black text-emerald-300">🎟️ Issue VIP Scratch Card to Player</h3>
          <select value={scrTarget} onChange={(e) => setScrTarget(e.target.value)} className="w-full bg-royal-900 border border-blue-700 rounded-xl px-3 py-2 text-xs text-white font-bold">
            {(dbPlayers || []).map((p) => (
              <option key={p.playerId} value={p.playerId}>{p.name} ({p.playerId})</option>
            ))}
          </select>
          <div className="grid grid-cols-2 gap-2">
            <select value={scrType} onChange={(e) => setScrType(e.target.value)} className="bg-royal-900 border border-blue-700 rounded-xl px-2 py-2 text-xs text-white font-bold">
              <option value="CASH_BONUS">💵 ₹ Cash Bonus</option>
              <option value="COINS">🪙 Coins</option>
              <option value="DIAMONDS">💎 Diamonds</option>
            </select>
            <input value={scrAmt} onChange={(e) => setScrAmt(e.target.value)} placeholder="Prize Amount" className="bg-royal-900 border border-blue-700 rounded-xl px-3 py-2 text-xs text-white" />
          </div>
          <button onClick={handleIssueScratch} className="w-full py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 font-black text-xs">
            🎟️ SEND SCRATCH CARD NOW
          </button>
        </div>
      </div>

      {/* 4. CLUBS CLAN WARS & AFFILIATE AGENTS */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-2xl bg-royal-800/90 border border-royal-gold/60 p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-black text-royal-gold">🏟️ Clubs & Weekly Clan Wars ({clubs.length})</h3>
            <button onClick={handlePayoutClanWar} className="px-3 py-1 rounded-lg bg-amber-600 text-[11px] font-black">🏆 Pay Top-3 Chests</button>
          </div>
          {clubs.length === 0 ? (
            <p className="text-xs text-blue-200">No Royal Clubs created yet. Players can create/join Clubs inside the Android app!</p>
          ) : (
            clubs.slice(0, 6).map((c, idx) => (
              <div key={c.clubId} className="flex items-center justify-between bg-royal-900 rounded-xl px-3 py-2 text-xs">
                <div>
                  <span className="font-black text-royal-gold">#{idx + 1} {c.emblem} {c.name} [{c.tag}]</span>
                  <p className="text-[10px] text-blue-200">Members: {(c.members || []).length}/{c.maxMembers} • Leader: {c.leaderName}</p>
                </div>
                <span className="font-black text-emerald-400">{c.warPoints} pts</span>
              </div>
            ))
          )}
        </div>

        <div className="rounded-2xl bg-royal-800/90 border border-royal-gold/60 p-4 space-y-2.5">
          <h3 className="text-sm font-black text-royal-gold">🤝 Affiliate / Agent Partners</h3>
          {agents.slice(0, 6).map((a) => (
            <div key={a.playerId} className="flex items-center justify-between gap-2 bg-royal-900 rounded-xl px-3 py-2 text-xs">
              <div>
                <div className="font-black text-white">{a.name} <span className="text-royal-gold">({a.referralCode})</span></div>
                <div className="text-[10px] text-blue-200">Refs: {a.referralCount} • Earned: ₹{a.totalEarnedInr} • Claimable: ₹{a.claimableInr}</div>
              </div>
              <div className="flex gap-1">
                {[10, 15, 20].map((r) => (
                  <button
                    key={r}
                    onClick={() => handleUpdateAgentRate(a.playerId, r)}
                    className={`px-2 py-1 rounded text-[10px] font-black ${a.commissionRatePct === r ? "bg-emerald-600" : "bg-royal-700"}`}
                  >{r}%</button>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function KpiBox({ icon, label, val, color }) {
  return (
    <div className="rounded-xl bg-royal-800 border border-royal-gold/50 p-2.5 text-center">
      <div className="text-xl">{icon}</div>
      <div className={`text-sm font-black mt-0.5 ${color}`}>{val}</div>
      <div className="text-[10px] text-blue-200 font-bold">{label}</div>
    </div>
  );
}
