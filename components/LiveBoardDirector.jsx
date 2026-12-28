"use client";

import { useEffect, useState } from "react";

// Exact Ludo King 15x15 coordinate map matching Android LudoEngine.kt (4P)
const OUTER_COORDS = [
  [6,13],[6,12],[6,11],[6,10],[6,9],[5,8],[4,8],[3,8],[2,8],[1,8],[0,8],[0,7],[0,6],
  [1,6],[2,6],[3,6],[4,6],[5,6],[6,5],[6,4],[6,3],[6,2],[6,1],[6,0],[7,0],[8,0],
  [8,1],[8,2],[8,3],[8,4],[8,5],[9,6],[10,6],[11,6],[12,6],[13,6],[14,6],[14,7],[14,8],
  [13,8],[12,8],[11,8],[10,8],[9,8],[8,9],[8,10],[8,11],[8,12],[8,13],[8,14],[7,14],[6,14]
];

const HOME_STRETCH = {
  0: [[7,13],[7,12],[7,11],[7,10],[7,9]],
  1: [[1,7],[2,7],[3,7],[4,7],[5,7]],
  2: [[7,1],[7,2],[7,3],[7,4],[7,5]],
  3: [[13,7],[12,7],[11,7],[10,7],[9,7]]
};

const YARD_SLOTS = {
  0: [[2,11],[4,11],[2,13],[4,13]],
  1: [[2,2],[4,2],[2,4],[4,4]],
  2: [[11,2],[13,2],[11,4],[13,4]],
  3: [[11,11],[13,11],[11,13],[13,13]]
};

const FINISH_POS = { 0: [7.5, 8.3], 1: [6.7, 7.5], 2: [7.5, 6.7], 3: [8.3, 7.5] };

const COLOR_HEX = {
  BLUE: "#2896F3",
  RED: "#DF2929",
  GREEN: "#2FA347",
  YELLOW: "#F5CA23",
  PURPLE: "#9C27B0",
  ORANGE: "#FF6D00"
};

function getArmCount(finishProgress) {
  if (finishProgress >= 80) return 6;
  if (finishProgress >= 67) return 5;
  return 4;
}

// Radial 5P / 6P token coordinates inside 15x15 SVG viewBox (center = 7.5, 7.5)
function radialTokenXY(arms, armIndex, tokenId, prog, finishProgress) {
  const cx = 7.5;
  const cy = 7.5;
  const baseAngle = ((armIndex * (360 / arms) + 90) * Math.PI) / 180;
  const perp = baseAngle + Math.PI / 2;
  const outerLen = arms * 13;
  const maxOuter = outerLen - 2;

  if (prog === -1) {
    const yardAngle = baseAngle + (Math.PI / arms);
    const r = 5.4 + (tokenId >= 2 ? 0.85 : 0);
    const side = (tokenId % 2 === 0 ? -0.45 : 0.45);
    return [
      cx + Math.cos(yardAngle) * r + Math.cos(yardAngle + Math.PI / 2) * side,
      cy + Math.sin(yardAngle) * r + Math.sin(yardAngle + Math.PI / 2) * side
    ];
  }
  if (prog >= finishProgress) {
    return [cx + Math.cos(baseAngle) * 0.9, cy + Math.sin(baseAngle) * 0.9];
  }
  if (prog > maxOuter) {
    const hsStep = Math.min(4, prog - (maxOuter + 1)); // 0 (outer) -> 4 (inner)
    const r = 5.8 - hsStep * 0.95;
    return [cx + Math.cos(baseAngle) * r, cy + Math.sin(baseAngle) * r];
  }
  const g = ((armIndex * 13 + prog) % outerLen + outerLen) % outerLen;
  const aIdx = Math.floor(g / 13);
  const local = g % 13;
  const aAng = ((aIdx * (360 / arms) + 90) * Math.PI) / 180;
  const aPerp = aAng + Math.PI / 2;
  let r = 2.0;
  let side = 0;
  if (local <= 5) {
    r = 2.2 + local * 0.72;
    side = -0.62;
  } else if (local === 6) {
    r = 6.35;
    side = 0;
  } else {
    r = 5.8 - (local - 7) * 0.72;
    side = 0.62;
  }
  return [
    cx + Math.cos(aAng) * r + Math.cos(aPerp) * side,
    cy + Math.sin(aAng) * r + Math.sin(aPerp) * side
  ];
}

function tokenXY(armIndex, tokenId, prog, finishProgress) {
  const arms = getArmCount(finishProgress);
  if (arms > 4) {
    return radialTokenXY(arms, armIndex, tokenId, prog, finishProgress);
  }
  const maxOuter = 50;
  if (prog === -1) {
    const slot = (YARD_SLOTS[armIndex] || YARD_SLOTS[0])[tokenId] || [2, 11];
    return [slot[0], slot[1]];
  }
  if (prog >= finishProgress) {
    return FINISH_POS[armIndex] || [7.5, 7.5];
  }
  if (prog > maxOuter) {
    const h = (HOME_STRETCH[armIndex] || HOME_STRETCH[0])[Math.min(4, prog - 51)] || [7, 7];
    return [h[0] + 0.5, h[1] + 0.5];
  }
  const g = ((armIndex * 13 + prog) % 52 + 52) % 52;
  const c = OUTER_COORDS[g] || [6, 13];
  return [c[0] + 0.5, c[1] + 0.5];
}

export default function LiveBoardDirector({
  liveMatch,
  liveMatches = [],
  selectedRoomCode = "",
  onSelectRoom,
  onSendCmd,
  onRefreshLive
}) {
  const [diceSeatIdx, setDiceSeatIdx] = useState(0);
  const [repeatLock, setRepeatLock] = useState(false);
  const [seatIdx, setSeatIdx] = useState(0);
  const [tokenId, setTokenId] = useState(0);
  const [stepInput, setStepInput] = useState(0);

  const players = liveMatch?.players || [];
  const safeDiceSeat = Math.min(diceSeatIdx, Math.max(0, players.length - 1));
  const safeSeat = Math.min(seatIdx, Math.max(0, players.length - 1));
  const selectedPlayer = players[safeSeat] || players[0];
  const fin = liveMatch?.finishProgress || 56;
  const arms = getArmCount(fin);
  const currentProg = selectedPlayer?.tokenProgress?.[tokenId] ?? -1;
  const repeatSeats = liveMatch?.repeatLockSeats || [];
  const selectedDiceRepeat = repeatSeats.includes(safeDiceSeat);

  // Keep repeatLock & stepInput cleanly synced with live room/seat/token state!
  useEffect(() => {
    setRepeatLock(selectedDiceRepeat);
  }, [liveMatch?.roomCode, safeDiceSeat, selectedDiceRepeat]);

  useEffect(() => {
    setStepInput(currentProg);
  }, [liveMatch?.roomCode, safeSeat, tokenId, currentProg]);

  if (!liveMatch || !liveMatch.active) {
    return (
      <div className="rounded-3xl royal-glass-card border-2 border-royal-gold/55 p-8 text-center space-y-4">
        <div className="w-16 h-16 mx-auto rounded-2xl bg-gradient-to-b from-blue-600/30 to-royal-900 border border-royal-gold/60 flex items-center justify-center text-3xl shadow-lg">
          🎲
        </div>
        <h2 className="text-lg font-black bg-gradient-to-r from-yellow-200 to-amber-400 bg-clip-text text-transparent">
          WAITING FOR ACTIVE MATCH ON ANDROID...
        </h2>
        <p className="text-xs text-blue-200/90 max-w-md mx-auto leading-relaxed">
          Start ANY match in Ludo Crown v7.4 (Online, Cash Ludo, Computer, Pass N Play, Friends, Team Up, or Tournament) — the live board mirrors here instantly!
        </p>
        <button
          onClick={() => {
            onSendCmd("REQ_STATE", "NOW");
            onRefreshLive?.();
          }}
          className="px-5 py-2.5 rounded-xl bg-gradient-to-b from-blue-500 to-blue-700 border border-royal-gold/80 text-xs font-black royal-btn-3d"
        >
          ⚡ Instant Sync Board Now
        </button>
      </div>
    );
  }

  const diceTargetPlayer = players[safeDiceSeat] || players[0];
  const queuedMap = liveMatch.queuedDiceBySeat || {};
  const selectedDiceQueued = Number(queuedMap[String(safeDiceSeat)] || 0);

  function teleportToCell(col, row) {
    if (!selectedPlayer || arms > 4) return;
    const arm = selectedPlayer.armIndex;
    const hs = HOME_STRETCH[arm] || [];
    const hsIdx = hs.findIndex(([x, y]) => x === col && y === row);
    if (hsIdx >= 0) {
      const p = (fin - 5) + hsIdx;
      setStepInput(p);
      onSendCmd("TELEPORT", `${safeSeat},${tokenId},${p}`);
      return;
    }
    if (col >= 6 && col <= 8 && row >= 6 && row <= 8) {
      setStepInput(fin);
      onSendCmd("TELEPORT", `${safeSeat},${tokenId},${fin}`);
      return;
    }
    const gIdx = OUTER_COORDS.findIndex(([x, y]) => x === col && y === row);
    if (gIdx >= 0) {
      // Safe positive modulo so rel is ALWAYS in 0..51 (never negative!)
      const rel = ((gIdx - arm * 13) % 52 + 52) % 52;
      if (rel <= 50) {
        setStepInput(rel);
        onSendCmd("TELEPORT", `${safeSeat},${tokenId},${rel}`);
      }
    }
  }

  return (
    <div className="space-y-4">
      <div className="rounded-2xl royal-glass-card border border-royal-gold/55 p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-black text-yellow-200 tracking-wide">
            🎯 ACTIVE LIVE MATCHES SWITCHER ({liveMatches.length || 1} LIVE)
          </h3>
          <button
            onClick={() => {
              onSendCmd("REQ_STATE", "NOW");
              onRefreshLive?.();
            }}
            className="px-3 py-1.5 rounded-xl bg-gradient-to-b from-blue-500 to-blue-700 text-[11px] font-black border border-royal-gold/60 royal-btn-3d"
          >
            🔄 Refresh Rooms
          </button>
        </div>
        {liveMatches.length > 0 && (
          <div className="flex gap-2 overflow-x-auto pb-1">
            {liveMatches.map((m) => {
              const activeSel = (selectedRoomCode || liveMatch.roomCode) === m.roomCode;
              return (
                <button
                  key={m.roomCode}
                  onClick={() => onSelectRoom?.(m.roomCode)}
                  className={`shrink-0 text-left px-3 py-2 rounded-xl border-2 text-xs transition ${
                    activeSel
                      ? "bg-emerald-900/90 border-royal-gold text-white"
                      : "bg-royal-900 border-blue-800 text-blue-200 hover:border-royal-gold/70"
                  }`}
                >
                  <div className="font-black text-royal-gold flex items-center gap-1.5">
                    <span>{m.isCashMatch ? "💵" : "🎲"} {m.roomCode}</span>
                    {m.isCashMatch && <span className="px-1.5 py-0.5 rounded bg-emerald-600 text-[10px] text-white">₹{m.cashPrizePoolInr}</span>}
                  </div>
                  <div className="text-[10px] text-blue-200 truncate max-w-[180px]">
                    {m.matchType} • {m.variant} • {(m.playerNames || []).join(" vs ")}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-2xl royal-glass-card border-2 border-royal-gold/70 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <span className="px-2 py-0.5 rounded-full bg-red-600 text-[10px] font-black mr-2 shadow">● LIVE MIRROR</span>
              <span className="text-xs font-black text-yellow-200">{liveMatch.roomCode || "ROOM"} • {liveMatch.matchType} • {liveMatch.variant}</span>
            </div>
            <span className="text-xs font-bold text-emerald-300">
              Turn: {players[liveMatch.currentTurnSeat]?.colorName || "—"} • Last Dice: {liveMatch.diceValue}
            </span>
          </div>
          {liveMatch.isCashMatch && (
            <div className="rounded-xl bg-gradient-to-r from-emerald-950 via-emerald-800 to-emerald-950 border border-emerald-300/80 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs shadow">
              <span className="font-black text-white">💵 REAL MONEY CASH TABLE</span>
              <span className="font-black text-yellow-300">
                Entry ₹{liveMatch.cashEntryInr} • Pool ₹{liveMatch.cashPrizePoolInr} • House Rake ₹{liveMatch.cashRakeInr}
              </span>
            </div>
          )}
          <p className="text-xs text-blue-100 bg-royal-950/80 border border-blue-700/40 rounded-xl px-3 py-2 font-bold">
            {liveMatch.bannerText} {arms > 4 ? `(${arms}P Star Board — use Step Slider / Quick Teleport buttons!)` : "(Click any board cell to teleport selected Goti!)"}
          </p>

          <div className="w-full max-w-[448px] mx-auto p-2 rounded-2xl bg-gradient-to-br from-amber-950 via-amber-800 to-amber-950 border-2 border-royal-gold shadow-2xl">
          <svg viewBox="0 0 15 15" className="w-full rounded-xl border border-yellow-200/80 bg-white select-none">
            {arms > 4 ? (
              <g>
                <rect x={0} y={0} width={15} height={15} fill="#0F172A" />
                <circle cx={7.5} cy={7.5} r={6.7} fill="#1E293B" stroke="#F7C631" strokeWidth="0.12" />
                <circle cx={7.5} cy={7.5} r={1.6} fill="#F7C631" stroke="#0F172A" strokeWidth="0.08" />
                {Array.from({ length: arms }).map((_, aIdx) => {
                  const ang = ((aIdx * (360 / arms) + 90) * Math.PI) / 180;
                  const x2 = 7.5 + Math.cos(ang) * 6.4;
                  const y2 = 7.5 + Math.sin(ang) * 6.4;
                  const colHex = Object.values(COLOR_HEX)[aIdx % 6];
                  return (
                    <line key={aIdx} x1={7.5} y1={7.5} x2={x2} y2={y2} stroke={colHex} strokeWidth="0.45" strokeOpacity="0.65" />
                  );
                })}
              </g>
            ) : (
              <g>
                {Array.from({ length: 15 }).map((_, r) =>
                  Array.from({ length: 15 }).map((__, c) => (
                    <rect
                      key={`${c}-${r}`}
                      x={c}
                      y={r}
                      width={1}
                      height={1}
                      fill="#FFFFFF"
                      stroke="#334155"
                      strokeWidth="0.04"
                      className="cursor-pointer hover:fill-yellow-200"
                      onClick={() => teleportToCell(c, r)}
                    />
                  ))
                )}
                {[
                  [0, "#2896F3"],
                  [1, "#DF2929"],
                  [2, "#2FA347"],
                  [3, "#F5CA23"]
                ].map(([arm, hex]) => {
                  const st = OUTER_COORDS[arm * 13];
                  return (
                    <g key={arm}>
                      <rect x={st[0]} y={st[1]} width={1} height={1} fill={hex} stroke="#1E293B" strokeWidth="0.04" onClick={() => teleportToCell(st[0], st[1])} className="cursor-pointer" />
                      {HOME_STRETCH[arm].map(([x, y], i) => (
                        <rect key={i} x={x} y={y} width={1} height={1} fill={hex} stroke="#1E293B" strokeWidth="0.04" onClick={() => teleportToCell(x, y)} className="cursor-pointer" />
                      ))}
                    </g>
                  );
                })}
                <rect x={0} y={0} width={6} height={6} fill="#DF2929" stroke="#111" strokeWidth="0.06" />
                <rect x={0.9} y={0.9} width={4.2} height={4.2} fill="#FFF" stroke="#111" strokeWidth="0.05" />
                <rect x={9} y={0} width={6} height={6} fill="#2FA347" stroke="#111" strokeWidth="0.06" />
                <rect x={9.9} y={0.9} width={4.2} height={4.2} fill="#FFF" stroke="#111" strokeWidth="0.05" />
                <rect x={0} y={9} width={6} height={6} fill="#2896F3" stroke="#111" strokeWidth="0.06" />
                <rect x={0.9} y={9.9} width={4.2} height={4.2} fill="#FFF" stroke="#111" strokeWidth="0.05" />
                <rect x={9} y={9} width={6} height={6} fill="#F5CA23" stroke="#111" strokeWidth="0.06" />
                <rect x={9.9} y={9.9} width={4.2} height={4.2} fill="#FFF" stroke="#111" strokeWidth="0.05" />

                <polygon points="6,6 9,6 7.5,7.5" fill="#2FA347" stroke="#111" strokeWidth="0.05" onClick={() => teleportToCell(7, 7)} className="cursor-pointer" />
                <polygon points="6,6 6,9 7.5,7.5" fill="#DF2929" stroke="#111" strokeWidth="0.05" onClick={() => teleportToCell(7, 7)} className="cursor-pointer" />
                <polygon points="6,9 9,9 7.5,7.5" fill="#2896F3" stroke="#111" strokeWidth="0.05" onClick={() => teleportToCell(7, 7)} className="cursor-pointer" />
                <polygon points="9,6 9,9 7.5,7.5" fill="#F5CA23" stroke="#111" strokeWidth="0.05" onClick={() => teleportToCell(7, 7)} className="cursor-pointer" />

                {[8, 21, 34, 47].map((idx) => {
                  const [sx, sy] = OUTER_COORDS[idx];
                  return <text key={idx} x={sx + 0.5} y={sy + 0.72} fontSize="0.7" textAnchor="middle" fill="#334155" pointerEvents="none">☆</text>;
                })}
              </g>
            )}

            {players.map((p) =>
              (p.tokenProgress || []).map((prog, tIdx) => {
                const [cx, cy] = tokenXY(p.armIndex, tIdx, prog, fin);
                const isSelected = p.seatIndex === safeSeat && tIdx === tokenId;
                return (
                  <g
                    key={`${p.seatIndex}-${tIdx}`}
                    onClick={() => { setSeatIdx(p.seatIndex); setTokenId(tIdx); setStepInput(prog); }}
                    className="cursor-pointer"
                  >
                    {isSelected && <circle cx={cx} cy={cy} r={0.48} fill="none" stroke="#FACC15" strokeWidth="0.14" />}
                    <circle cx={cx} cy={cy} r={0.36} fill={COLOR_HEX[p.colorName] || "#2896F3"} stroke="#0F172A" strokeWidth="0.08" />
                    <text x={cx} y={cy + 0.14} fontSize="0.36" fontWeight="bold" textAnchor="middle" fill="#FFFFFF">{tIdx + 1}</text>
                  </g>
                );
              })
            )}
          </svg>
          </div>
        </div>

        <div className="space-y-4">
          <div className="rounded-2xl royal-glass-card border-2 border-royal-gold/65 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-black text-royal-gold">🎲 SET PLAYER DICE RESULT (NO AUTO-ROLL)</h3>
              <button
                onClick={() => onSendCmd("PAUSE", liveMatch.paused ? "false" : "true")}
                className={`px-3 py-1 rounded-lg text-xs font-black ${liveMatch.paused ? "bg-green-600" : "bg-amber-600"}`}
              >
                {liveMatch.paused ? "▶ RESUME" : "⏸ PAUSE"}
              </button>
            </div>
            <p className="text-[11px] text-emerald-300 font-bold">
              1) Select Player Color below → 2) Pick Dice Result (1–6). Player rolls the dice themselves — NO automatic roll happens!
            </p>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {players.map((p) => {
                const sel = p.seatIndex === safeDiceSeat;
                const armed = Number(queuedMap[String(p.seatIndex)] || 0);
                const isRep = repeatSeats.includes(p.seatIndex);
                const isTurn = liveMatch.currentTurnSeat === p.seatIndex;
                return (
                  <button
                    key={p.seatIndex}
                    onClick={() => {
                      setDiceSeatIdx(p.seatIndex);
                      setRepeatLock(isRep);
                    }}
                    style={{
                      backgroundColor: sel ? (COLOR_HEX[p.colorName] || "#2563EB") : "#0F172A",
                      borderColor: sel ? "#FFFFFF" : (COLOR_HEX[p.colorName] || "#334155")
                    }}
                    className="py-2 px-2 rounded-xl text-xs font-black border-2 flex flex-col items-center gap-0.5 transition"
                  >
                    <span className="truncate max-w-full text-white">
                      {isTurn ? "▶ " : ""}{p.colorName}
                    </span>
                    <span className="text-[10px] text-blue-100 truncate max-w-full">{p.name}</span>
                    <span className={`px-1.5 py-0.5 rounded text-[10px] font-black ${armed > 0 ? "bg-yellow-400 text-slate-950" : "bg-slate-800 text-slate-300"}`}>
                      {armed > 0 ? `🔒 ${armed}${isRep ? " 🔁" : ""}` : "Fair RNG"}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="flex items-center justify-between pt-1">
              <span className="text-xs font-bold text-blue-200">
                Next Roll for <span className="text-royal-gold font-black">{diceTargetPlayer?.colorName} ({diceTargetPlayer?.name})</span>:
              </span>
              <label className="flex items-center gap-1.5 text-[11px] font-black text-yellow-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={repeatLock}
                  onChange={(e) => {
                    const nextRep = e.target.checked;
                    setRepeatLock(nextRep);
                    if (selectedDiceQueued > 0) {
                      onSendCmd("SET_PLAYER_DICE", `${safeDiceSeat},${selectedDiceQueued},${nextRep ? 1 : 0}`);
                    }
                  }}
                  className="w-4 h-4 accent-yellow-400"
                />
                🔁 Keep Locked
              </label>
            </div>

            <div className="grid grid-cols-7 gap-1.5">
              {[0, 1, 2, 3, 4, 5, 6].map((d) => {
                const active = selectedDiceQueued === d;
                return (
                  <button
                    key={d}
                    onClick={() => {
                      if (d === 0) setRepeatLock(false);
                      onSendCmd("SET_PLAYER_DICE", `${safeDiceSeat},${d},${d === 0 ? 0 : repeatLock ? 1 : 0}`);
                    }}
                    className={`py-2.5 rounded-xl font-black text-sm border transition ${
                      active
                        ? d === 0
                          ? "bg-slate-600 text-white border-white"
                          : "bg-royal-gold text-slate-950 border-white scale-105"
                        : "bg-blue-700 hover:bg-blue-600 text-white border-blue-400"
                    }`}
                  >
                    {d === 0 ? "RNG" : d}
                  </button>
                );
              })}
            </div>

            <div className="flex justify-between items-center pt-1">
              <span className="text-[11px] text-blue-200">
                Status: {selectedDiceQueued > 0
                  ? `✅ When ${diceTargetPlayer?.colorName} rolls, dice will show ${selectedDiceQueued} (${selectedDiceRepeat ? "Every Roll" : "Next 1 Roll"})`
                  : `🎲 Fair random RNG for ${diceTargetPlayer?.colorName}`}
              </span>
              <button
                onClick={() => {
                  setRepeatLock(false);
                  onSendCmd("CLEAR_ALL_DICE", "0");
                }}
                className="px-2.5 py-1 rounded-lg bg-red-800 hover:bg-red-700 text-[10px] font-black"
              >
                Reset All RNG
              </button>
            </div>
          </div>

          <div className="rounded-2xl bg-royal-800/95 border-2 border-royal-gold/70 p-4 space-y-3">
            <h3 className="text-sm font-black text-royal-gold">📍 GOTI (TOKEN) POSITION TELEPORTER</h3>

            <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
              {players.map((p) => (
                <button
                  key={p.seatIndex}
                  onClick={() => { setSeatIdx(p.seatIndex); setStepInput(p.tokenProgress?.[tokenId] ?? -1); }}
                  style={{ backgroundColor: p.seatIndex === safeSeat ? (COLOR_HEX[p.colorName] || "#2563EB") : "#0F172A" }}
                  className={`py-2 px-1 rounded-xl text-xs font-black border-2 truncate ${
                    p.seatIndex === safeSeat ? "border-white text-white" : "border-blue-900 text-blue-200"
                  }`}
                >
                  {p.name}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-4 gap-2">
              {[0, 1, 2, 3].map((tid) => {
                const pr = selectedPlayer?.tokenProgress?.[tid] ?? -1;
                return (
                  <button
                    key={tid}
                    onClick={() => { setTokenId(tid); setStepInput(pr); }}
                    className={`py-2 rounded-xl text-xs font-black border ${
                      tokenId === tid ? "bg-blue-600 border-royal-gold" : "bg-royal-900 border-blue-900"
                    }`}
                  >
                    <div>Goti #{tid + 1}</div>
                    <div className="text-royal-gold text-[10px]">{pr === -1 ? "Yard" : pr >= fin ? "HOME" : `Step ${pr}`}</div>
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-5 gap-1.5">
              {[
                ["🏠 Yard", -1],
                ["🚩 Start", 0],
                ["⭐ Star", 8],
                ["🛤️ Home", fin - 5],
                ["🏆 Win", fin]
              ].map(([lbl, prog]) => (
                <button
                  key={lbl}
                  onClick={() => { setStepInput(prog); onSendCmd("TELEPORT", `${safeSeat},${tokenId},${prog}`); }}
                  className="py-2 rounded-lg bg-green-700 hover:bg-green-600 font-black text-[10px]"
                >
                  {lbl}
                </button>
              ))}
            </div>

            <div>
              <div className="flex justify-between text-xs font-bold mb-1">
                <span>Exact Step ({currentProg === -1 ? "Yard" : `Step ${currentProg}`})</span>
                <span className="text-royal-gold">Target: {stepInput} / {fin}</span>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="range"
                  min={-1}
                  max={fin}
                  value={stepInput}
                  onChange={(e) => setStepInput(Number(e.target.value))}
                  onMouseUp={() => onSendCmd("TELEPORT", `${safeSeat},${tokenId},${stepInput}`)}
                  onTouchEnd={() => onSendCmd("TELEPORT", `${safeSeat},${tokenId},${stepInput}`)}
                  className="flex-1 accent-yellow-400"
                />
                <button
                  onClick={() => onSendCmd("TELEPORT", `${safeSeat},${tokenId},${stepInput}`)}
                  className="px-3 py-1 rounded-lg bg-royal-gold text-slate-950 font-black text-xs"
                >
                  Move
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                onClick={() => onSendCmd("FORCE_TURN", `${safeSeat}`)}
                className="py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 border border-royal-gold font-black text-xs"
              >
                ⏭️ Give Turn to {selectedPlayer?.name}
              </button>
              <button
                onClick={() => {
                  if (window.confirm(`Declare ${selectedPlayer?.name} winner of room ${liveMatch.roomCode}?`)) {
                    onSendCmd("DECLARE_WINNER", `${safeSeat}`);
                  }
                }}
                className="py-2.5 rounded-xl bg-gradient-to-b from-amber-400 to-amber-600 text-slate-950 border border-white font-black text-xs"
              >
                🏆 Make {selectedPlayer?.name} Winner
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
