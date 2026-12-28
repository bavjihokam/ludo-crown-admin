"use client";

import { useEffect, useState } from "react";
import { adminFetchJson } from "../lib/admin-fetch";

export default function ProOpsAdminPanel({ onNotify, onPublishCashSync, onPublishGrant, onRefreshParent }) {
  const [subTab, setSubTab] = useState("support");
  const [tickets, setTickets] = useState([]);
  const [escrows, setEscrows] = useState([]);
  const [fraudAlerts, setFraudAlerts] = useState([]);
  const [tournaments, setTournaments] = useState([]);
  const [weeklyData, setWeeklyData] = useState({ leaderboard: [], weeklyPoolInr: 850 });
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState("");

  const [replyMap, setReplyMap] = useState({});
  const [refundInrMap, setRefundInrMap] = useState({});

  const [trnTitle, setTrnTitle] = useState("🔥 Super ₹50 Supreme Score Cup");
  const [trnEntry, setTrnEntry] = useState("50");
  const [trnMax, setTrnMax] = useState("4");
  const [trnMins, setTrnMins] = useState("15");
  const [trnVariant, setTrnVariant] = useState("SUPREME");

  async function refreshAll() {
    setLoading(true);
    try {
      const [tRes, eRes, cupRes, wkRes] = await Promise.all([
        adminFetchJson("/api/support"),
        adminFetchJson("/api/rmg/escrow"),
        adminFetchJson("/api/tournaments"),
        adminFetchJson("/api/leaderboard/weekly")
      ]);
      if (tRes?.ok) setTickets(tRes.tickets || []);
      if (eRes?.ok) {
        setEscrows(eRes.escrows || []);
        setFraudAlerts(eRes.fraudAlerts || []);
      }
      if (cupRes?.ok) setTournaments(cupRes.tournaments || []);
      if (wkRes?.ok) setWeeklyData(wkRes);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refreshAll();
    const t = setInterval(refreshAll, 15000);
    return () => clearInterval(t);
  }, []);

  async function handleTicketReply(ticketId) {
    const key = `REP_${ticketId}`;
    const text = (replyMap[ticketId] || "").trim();
    if (!text || busyKey === key) return;
    setBusyKey(key);
    try {
      const res = await adminFetchJson("/api/support", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ticketId, action: "REPLY", sender: "ADMIN", text })
      });
      if (res.ok) {
        setReplyMap((prev) => ({ ...prev, [ticketId]: "" }));
        onNotify?.(`💬 Replied to ticket ${ticketId}`);
        refreshAll();
      } else {
        onNotify?.(`⚠️ ${res.error || "Reply failed"}`);
      }
    } finally {
      setBusyKey("");
    }
  }

  async function handleTicketRefund(ticket, coinsOnly = false) {
    const key = `REF_${ticket.ticketId}`;
    if (busyKey === key) return;
    let amt = 0;
    if (!coinsOnly) {
      const raw = String(refundInrMap[ticket.ticketId] ?? "50").trim();
      const parsed = Number(raw);
      if (raw === "" || !Number.isFinite(parsed) || parsed <= 0) {
        onNotify?.("⚠️ Enter a valid refund amount > ₹0");
        return;
      }
      amt = parsed;
    }
    const coins = coinsOnly ? 1000 : 0;
    setBusyKey(key);
    try {
      const res = await adminFetchJson("/api/support", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ticketId: ticket.ticketId,
          action: "ADMIN_REFUND",
          refundInr: amt,
          refundCoins: coins,
          text: (replyMap[ticket.ticketId] || "").trim()
        })
      });
      if (res.ok) {
        setReplyMap((prev) => ({ ...prev, [ticket.ticketId]: "" }));
        if (amt > 0) onPublishCashSync?.(ticket.playerId, `🎧 Support Refund ₹${amt} Credited!`);
        if (coins > 0) onPublishGrant?.(coins, 0, `Support Ticket ${ticket.ticketId} Credit`, ticket.playerId, res.grant?.grantId || "");
        onNotify?.(`✅ Ticket ${ticket.ticketId} Refunded & Resolved!`);
        refreshAll();
        onRefreshParent?.();
      } else {
        onNotify?.(`⚠️ ${res.error || "Refund failed"}`);
      }
    } finally {
      setBusyKey("");
    }
  }

  async function handleEscrowRefund(esc) {
    const key = `ESC_${esc.escrowId}`;
    if (busyKey === key) return;
    if (!window.confirm(`Refund ₹${esc.entryInr} escrow back to ${esc.playerName}?`)) return;
    setBusyKey(key);
    try {
      const res = await adminFetchJson("/api/rmg/escrow", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ escrowId: esc.escrowId, action: "REFUND", reason: "Super Admin Dispute Refund" })
      });
      if (res.ok) {
        onPublishCashSync?.(esc.playerId, `↩️ Escrow ₹${esc.entryInr} Refunded by Admin!`);
        onNotify?.(`↩️ Refunded Escrow ${esc.escrowId} (₹${esc.entryInr})`);
        refreshAll();
        onRefreshParent?.();
      } else {
        onNotify?.(`⚠️ ${res.error || "Escrow refund failed"}`);
      }
    } finally {
      setBusyKey("");
    }
  }

  async function handleCreateTournament() {
    if (!trnTitle.trim() || busyKey === "CREATE_TRN") return;
    const entry = Math.max(0, Math.round(Number(trnEntry) || 0));
    const maxP = Math.max(2, Math.min(4, Math.floor(Number(trnMax) || 4)));
    const mins = Math.max(1, Math.min(1440, Math.floor(Number(trnMins) || 15)));
    setBusyKey("CREATE_TRN");
    try {
      const res = await adminFetchJson("/api/tournaments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "CREATE",
          title: trnTitle.trim(),
          variant: trnVariant,
          isCash: entry > 0,
          entryInr: entry,
          maxPlayers: maxP,
          startsInMinutes: mins
        })
      });
      if (res.ok) {
        onNotify?.(`🏆 Created Tournament: ${res.tournament.title}`);
        refreshAll();
      } else {
        onNotify?.(`⚠️ ${res.error || "Create tournament failed"}`);
      }
    } finally {
      setBusyKey("");
    }
  }

  async function handleCompleteTournament(trn) {
    const key = `TRN_${trn.tournamentId}`;
    if (busyKey === key) return;
    if (!window.confirm(`Complete "${trn.title}" and distribute Top-3 prizes?`)) return;
    setBusyKey(key);
    try {
      const res = await adminFetchJson("/api/tournaments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "COMPLETE", tournamentId: trn.tournamentId })
      });
      if (res.ok) {
        onPublishCashSync?.("ALL", `🏆 ${trn.title} Prizes Distributed!`);
        onNotify?.(`🏆 Completed ${trn.title} (${res.winners?.length || 0} winners paid)!`);
        refreshAll();
        onRefreshParent?.();
      } else {
        onNotify?.(`⚠️ ${res.error || "Complete failed"}`);
      }
    } finally {
      setBusyKey("");
    }
  }

  async function handleDistributeWeeklyPrizes() {
    if (busyKey === "WEEKLY_PAY") return;
    if (!window.confirm("Distribute ₹850 Weekly Cash Prizes to Top-3 active winners and reset weeklyWins?")) return;
    setBusyKey("WEEKLY_PAY");
    try {
      const res = await adminFetchJson("/api/leaderboard/weekly", { method: "POST" });
      if (res.ok) {
        onPublishCashSync?.("ALL", "🏆 Weekly Cash Leaderboard Prizes Distributed!");
        onNotify?.(`🏆 Distributed Weekly Cash Prizes to Top ${res.payouts?.length || 0} players!`);
        refreshAll();
        onRefreshParent?.();
      } else {
        onNotify?.(`⚠️ ${res.error || "Weekly payout failed"}`);
      }
    } finally {
      setBusyKey("");
    }
  }

  const openTickets = tickets.filter((t) => t.status !== "RESOLVED").length;
  const lockedEscrows = escrows.filter((e) => e.status === "LOCKED").length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-2">
          {[
            ["support", `🎧 Support Inbox (${openTickets})`],
            ["security", `🛡️ Escrows (${lockedEscrows}) & Fraud (${fraudAlerts.length})`],
            ["tournaments", `🏆 Live Tournaments (${tournaments.length})`],
            ["weekly", "👑 Weekly Cash Leaderboard"]
          ].map(([id, lbl]) => (
            <button
              key={id}
              onClick={() => setSubTab(id)}
              className={`px-3 py-1.5 rounded-xl text-xs font-black border ${
                subTab === id ? "bg-royal-gold text-slate-950 border-white" : "bg-royal-800 text-white border-blue-800"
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
          {loading ? "Syncing..." : "🔄 Refresh Pro Ops"}
        </button>
      </div>

      {subTab === "support" && (
        <div className="rounded-2xl bg-royal-800/90 border border-royal-gold/60 p-4 space-y-3">
          <h3 className="text-sm font-black text-royal-gold">🎧 Customer Support & Dispute Tickets</h3>
          {tickets.length === 0 ? (
            <p className="text-xs text-blue-200">No support tickets yet. Players can raise tickets from App → Settings / Cash Wallet → 🎧 Help & Support.</p>
          ) : (
            <div className="space-y-3 max-h-[520px] overflow-y-auto">
              {tickets.map((t) => (
                <div key={t.ticketId} className="bg-royal-900 rounded-xl p-3 border border-blue-800 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-black text-royal-gold text-sm">{t.ticketId}</span>
                      <span className="ml-2 text-xs font-bold text-white">{t.playerName} ({t.playerId})</span>
                      <span className="ml-2 px-2 py-0.5 rounded bg-blue-900 text-[10px] font-black text-blue-200">{t.category}</span>
                      {t.refCode && <span className="ml-2 text-[10px] font-mono text-amber-300">Ref: {t.refCode}</span>}
                    </div>
                    <span className={`px-2 py-0.5 rounded text-[10px] font-black ${
                      t.status === "RESOLVED" ? "bg-emerald-700" : t.status === "REPLIED" ? "bg-blue-700" : "bg-red-700"
                    }`}>{t.status}</span>
                  </div>
                  <div className="space-y-1 bg-slate-950/60 rounded-lg p-2 max-h-36 overflow-y-auto">
                    {(t.messages || []).map((m, i) => (
                      <div key={i} className={`text-xs ${m.sender === "ADMIN" ? "text-emerald-300" : "text-blue-100"}`}>
                        <span className="font-black">{m.senderName}: </span>
                        <span>{m.text}</span>
                      </div>
                    ))}
                  </div>
                  {t.status !== "RESOLVED" && (
                    <div className="flex flex-wrap gap-2 items-center">
                      <input
                        value={replyMap[t.ticketId] || ""}
                        onChange={(e) => setReplyMap((prev) => ({ ...prev, [t.ticketId]: e.target.value }))}
                        placeholder="Type reply to player..."
                        className="flex-1 min-w-[160px] bg-royal-800 border border-blue-700 rounded-lg px-2.5 py-1.5 text-xs text-white"
                      />
                      <button
                        disabled={busyKey === `REP_${t.ticketId}`}
                        onClick={() => handleTicketReply(t.ticketId)}
                        className="px-3 py-1.5 rounded-lg bg-blue-600 text-xs font-black disabled:opacity-50"
                      >💬 Reply</button>
                      <input
                        type="number"
                        min="1"
                        value={refundInrMap[t.ticketId] ?? "50"}
                        onChange={(e) => setRefundInrMap((prev) => ({ ...prev, [t.ticketId]: e.target.value }))}
                        className="w-16 bg-royal-800 border border-emerald-600 rounded-lg px-2 py-1.5 text-xs text-emerald-300 font-black"
                        placeholder="₹"
                      />
                      <button
                        disabled={busyKey === `REF_${t.ticketId}`}
                        onClick={() => handleTicketRefund(t, false)}
                        className="px-3 py-1.5 rounded-lg bg-emerald-600 text-xs font-black disabled:opacity-50"
                      >💸 Refund ₹</button>
                      <button
                        disabled={busyKey === `REF_${t.ticketId}`}
                        onClick={() => handleTicketRefund(t, true)}
                        className="px-3 py-1.5 rounded-lg bg-amber-600 text-xs font-black disabled:opacity-50"
                      >🪙 +1K & Resolve</button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === "security" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="rounded-2xl bg-royal-800/90 border border-red-500/60 p-4 space-y-2">
            <h3 className="text-sm font-black text-red-400">🚨 Anti-Cheat & Fraud Guard Alerts ({fraudAlerts.length})</h3>
            {fraudAlerts.length === 0 ? (
              <p className="text-xs text-emerald-300">✅ Zero fraud alerts! Duplicate UTR blocker & Device-ID referral guard active.</p>
            ) : (
              <div className="space-y-2 max-h-80 overflow-y-auto">
                {fraudAlerts.map((a, idx) => (
                  <div key={a._id || idx} className="bg-red-950/60 border border-red-700 rounded-xl p-2.5 text-xs">
                    <div className="font-black text-red-300">[{a.type}] {a.playerName}</div>
                    <p className="text-red-100 mt-0.5">{a.details}</p>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-2xl bg-royal-800/90 border border-royal-gold/60 p-4 space-y-2">
            <h3 className="text-sm font-black text-royal-gold">🔒 Server Cash Match Escrows ({escrows.length})</h3>
            {escrows.length === 0 ? (
              <p className="text-xs text-blue-200">No cash match escrows locked yet.</p>
            ) : (
              <div className="space-y-2 max-h-80 overflow-y-auto">
                {escrows.map((e) => (
                  <div key={e.escrowId} className="flex items-center justify-between gap-2 bg-royal-900 rounded-xl p-2.5 border border-blue-800 text-xs">
                    <div>
                      <div className="font-black text-white">{e.playerName} • {e.roomCode} • ₹{e.entryInr}</div>
                      <div className="text-[11px] text-blue-300">
                        Status: <span className="font-black text-royal-gold">{e.status}</span>
                        {e.payoutInr > 0 ? ` • Paid ₹${e.payoutInr}` : ""}
                        {e.cashbackInr > 0 ? ` • VIP Cashback ₹${e.cashbackInr}` : ""}
                      </div>
                    </div>
                    {e.status === "LOCKED" && (
                      <button
                        disabled={busyKey === `ESC_${e.escrowId}`}
                        onClick={() => handleEscrowRefund(e)}
                        className="px-2.5 py-1 rounded-lg bg-amber-600 text-[11px] font-black disabled:opacity-50"
                      >↩️ Refund ₹</button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {subTab === "tournaments" && (
        <div className="rounded-2xl bg-royal-800/90 border border-royal-gold/60 p-4 space-y-4">
          <h3 className="text-sm font-black text-royal-gold">🏆 Create & Manage Live Scheduled Tournaments</h3>
          <div className="grid grid-cols-1 sm:grid-cols-6 gap-2">
            <input value={trnTitle} onChange={(e) => setTrnTitle(e.target.value)} placeholder="Cup Title" className="sm:col-span-2 bg-royal-900 border border-blue-700 rounded-xl px-3 py-2 text-xs text-white" />
            <input type="number" min="0" value={trnEntry} onChange={(e) => setTrnEntry(e.target.value)} placeholder="Entry ₹" className="bg-royal-900 border border-blue-700 rounded-xl px-2 py-2 text-xs text-white" />
            <select value={trnMax} onChange={(e) => setTrnMax(e.target.value)} className="bg-royal-900 border border-blue-700 rounded-xl px-2 py-2 text-xs text-white font-bold">
              <option value="2">2 Players</option>
              <option value="3">3 Players</option>
              <option value="4">4 Players</option>
            </select>
            <input type="number" min="1" value={trnMins} onChange={(e) => setTrnMins(e.target.value)} placeholder="Starts (min)" className="bg-royal-900 border border-blue-700 rounded-xl px-2 py-2 text-xs text-white" />
            <select value={trnVariant} onChange={(e) => setTrnVariant(e.target.value)} className="bg-royal-900 border border-blue-700 rounded-xl px-2 py-2 text-xs text-white font-bold">
              <option value="SUPREME">⏱️ Supreme Score</option>
              <option value="QUICK">⚡ Quick Ludo</option>
              <option value="CLASSIC">👑 Classic</option>
            </select>
          </div>
          <button
            disabled={busyKey === "CREATE_TRN"}
            onClick={handleCreateTournament}
            className="w-full sm:w-auto px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 font-black text-xs py-2 disabled:opacity-50"
          >
            {busyKey === "CREATE_TRN" ? "⏳ CREATING..." : "+ CREATE SCHEDULED CUP"}
          </button>

          <div className="space-y-2">
            {tournaments.map((c) => (
              <div key={c.tournamentId} className="flex flex-wrap items-center justify-between gap-2 bg-royal-900 rounded-xl p-3 border border-blue-800">
                <div>
                  <div className="font-black text-royal-gold text-sm">{c.title}</div>
                  <div className="text-xs text-blue-200">
                    Code: <span className="font-mono text-white">{c.roomCode}</span> • {c.variant} •{" "}
                    {c.isCash ? `Entry ₹${c.entryInr} → Pool ₹${c.prizePoolInr}` : `FREE → ${c.prizePoolCoins || 10000} Coins`} •{" "}
                    Registered: {(c.participants || []).length}/{c.maxPlayers} • Status: <span className="font-black text-emerald-400">{c.status}</span>
                  </div>
                </div>
                {c.status !== "COMPLETED" && (
                  <button
                    disabled={busyKey === `TRN_${c.tournamentId}`}
                    onClick={() => handleCompleteTournament(c)}
                    className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-xs font-black disabled:opacity-50"
                  >🏆 Pay Top-3 & Finish</button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {subTab === "weekly" && (
        <div className="rounded-2xl bg-royal-800/90 border border-royal-gold/60 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-black text-royal-gold">👑 Weekly Cash Leaderboard (Pool: ₹{weeklyData.weeklyPoolInr})</h3>
              <p className="text-xs text-blue-200">#1 ₹500 + 10K 🪙 • #2 ₹250 + 5K 🪙 • #3 ₹100 + 2.5K 🪙</p>
            </div>
            <button
              disabled={busyKey === "WEEKLY_PAY"}
              onClick={handleDistributeWeeklyPrizes}
              className="px-4 py-2 rounded-xl bg-gradient-to-b from-emerald-500 to-emerald-700 font-black text-xs border border-emerald-200 disabled:opacity-50"
            >
              {busyKey === "WEEKLY_PAY" ? "⏳ PAYING..." : "💸 PAY TOP-3 WEEKLY PRIZES NOW"}
            </button>
          </div>
          <div className="space-y-1.5">
            {(weeklyData.leaderboard || []).slice(0, 10).map((r, idx) => (
              <div key={r.userCode || idx} className="flex items-center justify-between bg-royal-900 rounded-xl px-3 py-2 border border-blue-800 text-xs">
                <div className="flex items-center gap-2">
                  <span className="font-black text-royal-gold w-6">#{r.rank}</span>
                  <span className="font-black text-white">{r.name}</span>
                  <span className="px-1.5 py-0.5 rounded bg-purple-900 text-purple-200 text-[10px] font-black">{r.vipTier} ({r.vipCashbackPct}% CB)</span>
                </div>
                <div className="font-bold text-blue-200">
                  W:{r.weeklyWins} • 🪙{Number(r.coins).toLocaleString()}
                  {r.prizeInr > 0 && <span className="ml-2 text-emerald-400 font-black">→ ₹{r.prizeInr}</span>}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
