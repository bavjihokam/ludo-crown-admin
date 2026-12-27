"use client";

import { useState } from "react";

// Exact Ludo King 15x15 coordinate map matching Android LudoEngine.kt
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

function tokenXY(armIndex, tokenId, prog, finishProgress) {
  if (prog === -1) {
    const slot = (YARD_SLOTS[armIndex] || YARD_SLOTS[0])[tokenId] || [2, 11];
    return [slot[0], slot[1]];
  }
  if (prog >= finishProgress) {
    return FINISH_POS[armIndex] || [7.5, 7.5];
  }
  if (prog > 50) {
    const h = (HOME_STRETCH[armIndex] || HOME_STRETCH[0])[Math.min(4, prog - 51)] || [7, 7];
    return [h[0] + 0.5, h[1] + 0.5];
  }
  const g = (armIndex * 13 + prog) % 52;
  const c = OUTER_COORDS[g] || [6, 13];
  return [c[0] + 0.5, c[1] + 0.5];
}

export default function LiveBoardDirector({ liveMatch, onSendCmd }) {
  const [seatIdx, setSeatIdx] = useState(0);
  const [tokenId, setTokenId] = useState(0);
  const [stepInput, setStepInput] = useState(0);

  if (!liveMatch || !liveMatch.active) {
    return (
      <div className="rounded-2xl bg-royal-800/90 border-2 border-royal-gold/60 p-6 text-center space-y-3">
        <div className="text-4xl">📺🎲</div>
        <h2 className="text-lg font-black text-royal-gold">WAITING FOR ACTIVE MATCH ON ANDROID...</h2>
        <p className="text-xs text-blue-200 max-w-md mx-auto">
          Start ANY match in Ludo Crown v4.1 (Online, Computer, Pass N Play, Friends, Team Up, or Tournament) — the live 15×15 board, real-time dice controller, and goti teleporter will appear here automatically!
        </p>
      </div>
    );
  }

  const players = liveMatch.players || [];
  const safeSeat = Math.min(seatIdx, Math.max(0, players.length - 1));
  const selectedPlayer = players[safeSeat] || players[0];
  const fin = liveMatch.finishProgress || 56;
  const currentProg = selectedPlayer?.tokenProgress?.[tokenId] ?? -1;

  function teleportToCell(col, row) {
    if (!selectedPlayer) return;
    const arm = selectedPlayer.armIndex;
    // Check if clicked on home stretch of selected player
    const hs = HOME_STRETCH[arm] || [];
    const hsIdx = hs.findIndex(([x, y]) => x === col && y === row);
    if (hsIdx >= 0) {
      const p = 51 + hsIdx;
      setStepInput(p);
      onSendCmd("TELEPORT", `${safeSeat},${tokenId},${p}`);
      return;
    }
    // Check center home
    if (col >= 6 && col <= 8 && row >= 6 && row <= 8) {
      setStepInput(fin);
      onSendCmd("TELEPORT", `${safeSeat},${tokenId},${fin}`);
      return;
    }
    // Check outer track
    const gIdx = OUTER_COORDS.findIndex(([x, y]) => x === col && y === row);
    if (gIdx >= 0) {
      const rel = (gIdx - arm * 13 + 52) % 52;
      if (rel <= 50) {
        setStepInput(rel);
        onSendCmd("TELEPORT", `${safeSeat},${tokenId},${rel}`);
      }
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      {/* LEFT: Live 15x15 Interactive Board Mirror */}
      <div className="rounded-2xl bg-royal-800/95 border-2 border-royal-gold p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <span className="px-2 py-0.5 rounded bg-red-600 text-[10px] font-black mr-2">● LIVE MIRROR</span>
            <span className="text-xs font-black text-royal-gold">{liveMatch.matchType} • {liveMatch.variant}</span>
          </div>
          <span className="text-xs font-bold text-green-400">Dice: {liveMatch.diceValue}</span>
        </div>
        {liveMatch.isCashMatch && (
          <div className="rounded-xl bg-gradient-to-r from-emerald-900 to-emerald-700 border border-emerald-300 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-black text-white">💵 REAL MONEY CASH TABLE</span>
            <span className="font-black text-yellow-300">
              Entry ₹{liveMatch.cashEntryInr} • Pool ₹{liveMatch.cashPrizePoolInr} • House Rake ₹{liveMatch.cashRakeInr}
            </span>
          </div>
        )}
        <p className="text-xs text-blue-200 bg-royal-900 rounded-lg px-3 py-1.5 font-bold">
          {liveMatch.bannerText} (Click any board cell to teleport selected Goti!)
        </p>

        <svg viewBox="0 0 15 15" className="w-full max-w-[440px] mx-auto rounded-lg border-2 border-royal-gold bg-white select-none">
          {/* 15x15 Clickable Grid */}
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
          {/* Colored Starts & Home Stretches */}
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
          {/* 4 Corner Yards */}
          <rect x={0} y={0} width={6} height={6} fill="#DF2929" stroke="#111" strokeWidth="0.06" />
          <rect x={0.9} y={0.9} width={4.2} height={4.2} fill="#FFF" stroke="#111" strokeWidth="0.05" />
          <rect x={9} y={0} width={6} height={6} fill="#2FA347" stroke="#111" strokeWidth="0.06" />
          <rect x={9.9} y={0.9} width={4.2} height={4.2} fill="#FFF" stroke="#111" strokeWidth="0.05" />
          <rect x={0} y={9} width={6} height={6} fill="#2896F3" stroke="#111" strokeWidth="0.06" />
          <rect x={0.9} y={9.9} width={4.2} height={4.2} fill="#FFF" stroke="#111" strokeWidth="0.05" />
          <rect x={9} y={9} width={6} height={6} fill="#F5CA23" stroke="#111" strokeWidth="0.06" />
          <rect x={9.9} y={9.9} width={4.2} height={4.2} fill="#FFF" stroke="#111" strokeWidth="0.05" />

          {/* Center Triangles */}
          <polygon points="6,6 9,6 7.5,7.5" fill="#2FA347" stroke="#111" strokeWidth="0.05" onClick={() => teleportToCell(7, 7)} className="cursor-pointer" />
          <polygon points="6,6 6,9 7.5,7.5" fill="#DF2929" stroke="#111" strokeWidth="0.05" onClick={() => teleportToCell(7, 7)} className="cursor-pointer" />
          <polygon points="6,9 9,9 7.5,7.5" fill="#2896F3" stroke="#111" strokeWidth="0.05" onClick={() => teleportToCell(7, 7)} className="cursor-pointer" />
          <polygon points="9,6 9,9 7.5,7.5" fill="#F5CA23" stroke="#111" strokeWidth="0.05" onClick={() => teleportToCell(7, 7)} className="cursor-pointer" />

          {/* Safe Stars */}
          {[8, 21, 34, 47].map((idx) => {
            const [sx, sy] = OUTER_COORDS[idx];
            return <text key={idx} x={sx + 0.5} y={sy + 0.72} fontSize="0.7" textAnchor="middle" fill="#334155" pointerEvents="none">☆</text>;
          })}

          {/* Live Tokens */}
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

      {/* RIGHT: Real-Time Dice Override & Goti Position Controller */}
      <div className="space-y-4">
        <div className="rounded-2xl bg-royal-800/95 border-2 border-royal-gold/70 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-black text-royal-gold">🎲 LIVE DICE RESULT CONTROLLER</h3>
            <button
              onClick={() => onSendCmd("PAUSE", liveMatch.paused ? "false" : "true")}
              className={`px-3 py-1 rounded-lg text-xs font-black ${liveMatch.paused ? "bg-green-600" : "bg-amber-600"}`}
            >
              {liveMatch.paused ? "▶ RESUME" : "⏸ PAUSE"}
            </button>
          </div>
          <p className="text-xs text-blue-200">Change Current Rolled Dice Immediately:</p>
          <div className="grid grid-cols-6 gap-2">
            {[1, 2, 3, 4, 5, 6].map((d) => (
              <button
                key={d}
                onClick={() => onSendCmd("SET_DICE", `${d}`)}
                className={`py-2.5 rounded-xl font-black text-base border ${
                  liveMatch.diceValue === d ? "bg-royal-gold text-slate-950 border-white" : "bg-blue-700 hover:bg-blue-600 border-blue-400"
                }`}
              >
                {d}
              </button>
            ))}
          </div>
          <p className="text-xs text-blue-200 pt-1">
            Lock Next Dice Roll (Queued: <span className="text-royal-gold font-black">{liveMatch.queuedNextDice || "FAIR RNG"}</span>):
          </p>
          <div className="grid grid-cols-7 gap-1.5">
            {[0, 1, 2, 3, 4, 5, 6].map((d) => (
              <button
                key={d}
                onClick={() => onSendCmd("QUEUE_DICE", `${d}`)}
                className={`py-1.5 rounded-lg font-black text-xs ${
                  liveMatch.queuedNextDice === d ? "bg-red-600 border border-white" : "bg-royal-700"
                }`}
              >
                {d === 0 ? "RNG" : d}
              </button>
            ))}
          </div>
        </div>

        <div className="rounded-2xl bg-royal-800/95 border-2 border-royal-gold/70 p-4 space-y-3">
          <h3 className="text-sm font-black text-royal-gold">📍 GOTI (TOKEN) POSITION TELEPORTER</h3>

          {/* Select Player */}
          <div className="grid grid-cols-4 gap-2">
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

          {/* Select Token 1..4 */}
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

          {/* 1-Tap Teleport Presets */}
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

          {/* Exact Step Slider */}
          <div>
            <div className="flex justify-between text-xs font-bold mb-1">
              <span>Exact Step ({currentProg === -1 ? "Yard" : `Step ${currentProg}`})</span>
              <span className="text-royal-gold">Target: {stepInput} / {fin}</span>
            </div>
            <input
              type="range"
              min={-1}
              max={fin}
              value={stepInput}
              onChange={(e) => {
                const v = Number(e.target.value);
                setStepInput(v);
                onSendCmd("TELEPORT", `${safeSeat},${tokenId},${v}`);
              }}
              className="w-full accent-yellow-400"
            />
          </div>

          {/* Switch Turn & Declare Instant Winner */}
          <div className="grid grid-cols-2 gap-2 pt-1">
            <button
              onClick={() => onSendCmd("FORCE_TURN", `${safeSeat}`)}
              className="py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 border border-royal-gold font-black text-xs"
            >
              ⏭️ Give Turn to {selectedPlayer?.name}
            </button>
            <button
              onClick={() => onSendCmd("DECLARE_WINNER", `${safeSeat}`)}
              className="py-2.5 rounded-xl bg-gradient-to-b from-amber-400 to-amber-600 text-slate-950 border border-white font-black text-xs"
            >
              🏆 Make {selectedPlayer?.name} Winner
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
