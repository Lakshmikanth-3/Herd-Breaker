import { useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_PARAMS, type OrderLike, simulateHerdBreaker, simulateSequential } from "herd-breaker-off-chain/math";

// The scroll story: the same 10 bots panic-sell into a normal pool (left)
// and into Herd Breaker (right), side by side. Scrolling plays the story.
// Every number comes from the same simulation as the Herd Lab.

const UNIT = 1_000_000n;
const POOL = { ra: 1_000_000n * UNIT, rb: 400_000n * UNIT };
const N = 10;
const ADA = 5_000;
const MARKET = 0.4;
const HALF_LIFE = 30_000;

// timeline, in story steps
const T_ALARM = 1;
const T_RUSH = 2;
const SEQ_STEP = 0.55;
const T_CLEAR0 = 3.6;
const WIN_STEP = 2.2;

const f4 = (x: number) => x.toFixed(4);
const pct = (x: number) => `${x.toFixed(1)}%`;
const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function useSim() {
  return useMemo(() => {
    const orders: OrderLike[] = Array.from({ length: N }, (_, i) => ({
      side: "SellA", amountIn: BigInt(ADA) * UNIT, minOut: 1n, submittedAt: i, deadline: 1e15,
    }));
    const seq = simulateSequential(POOL, orders, DEFAULT_PARAMS.feeBps);
    const herd = simulateHerdBreaker(POOL, orders, DEFAULT_PARAMS, { externalPrice: MARKET, arbHalfLifeMs: HALF_LIFE });
    // spot price just before each window (after the arbitrage that follows the previous one)
    const before = herd.windows.map((w, i) => {
      if (i === 0) return MARKET;
      const prev = herd.windows[i - 1];
      const wait = prev.capped ? Number(DEFAULT_PARAMS.cooldownMs) : Number(DEFAULT_PARAMS.windowMs);
      return MARKET + (prev.spotAfter - MARKET) * Math.pow(0.5, wait / HALF_LIFE);
    });
    const seqPrices = seq.fills.map((f) => f.price);
    const herdPrices = herd.fills.map((f) => f?.price ?? NaN);
    const winOf = herd.fills.map((f) => f?.window ?? -1);
    const end = T_CLEAR0 + (herd.windows.length - 1) * WIN_STEP + 1.6;
    return {
      seq, herd, before, seqPrices, herdPrices, winOf, end,
      seqWorst: Math.min(...seqPrices),
      herdWorst: Math.min(...herdPrices.filter((p) => !Number.isNaN(p))),
      seqDrop: ((MARKET - Math.min(...seq.fills.map((f) => f.spotAfter))) / MARKET) * 100,
      herdMaxMove: Math.max(...herd.windows.map((w) => Math.abs(w.moveBps))) / 100,
    };
  }, []);
}

type Sim = ReturnType<typeof useSim>;

// ------------------------------------------------------------ drawing

const W = 560;
const H = 470;
const TANK = { x: 330, y: 150, w: 190, h: 230 };
const PMIN = 0.355;
const PMAX = 0.405;
const yOf = (p: number) => TANK.y + TANK.h - ((clamp(p, PMIN, PMAX) - PMIN) / (PMAX - PMIN)) * TANK.h;

function Bot({ x, y, state, label, small }: { x: number; y: number; state: "calm" | "alarm" | "wait" | "done"; label?: string; small?: boolean }) {
  const s = small ? 0.8 : 1;
  const body = state === "alarm" ? "#ff7a6b" : state === "done" ? "#6f6f7d" : state === "wait" ? "#c9c4ff" : "#d9d9e3";
  return (
    <g transform={`translate(${x},${y}) scale(${s})`} style={{ transition: "transform .45s ease" }}>
      <line x1="0" y1="-20" x2="0" y2="-14" stroke={body} strokeWidth="2" />
      <circle cx="0" cy="-21" r="2.4" fill={state === "alarm" ? "#ffd166" : body} />
      <rect x="-9" y="-14" width="18" height="13" rx="4" fill={body} />
      <circle cx="-4" cy="-8" r="1.8" fill="#14141a" />
      <circle cx="4" cy="-8" r="1.8" fill="#14141a" />
      <rect x="-7" y="0" width="14" height="12" rx="3" fill={body} />
      {state === "alarm" && <text x="13" y="-14" fontSize="11" fill="#ffd166" fontWeight="700">!</text>}
      {label && (
        <text x="0" y="27" textAnchor="middle" fontSize="10.5" fontFamily="JetBrains Mono, monospace" fill={state === "done" ? "#ededf2" : "#8a8a98"}>{label}</text>
      )}
    </g>
  );
}

function Tank({ price, label, breaker }: { price: number; label: string; breaker?: number }) {
  const top = yOf(price);
  const drop = ((MARKET - price) / MARKET) * 100;
  return (
    <g>
      <text x={TANK.x} y={TANK.y - 30} fontSize="12" fill="#8a8a98" fontFamily="JetBrains Mono, monospace">{label}</text>
      <rect x={TANK.x} y={TANK.y} width={TANK.w} height={TANK.h} rx="10" fill="#101016" stroke="#2a2a33" />
      <rect x={TANK.x + 1} y={top} width={TANK.w - 2} height={TANK.y + TANK.h - top - 1} rx="9" fill="url(#water)" style={{ transition: "y .35s ease, height .35s ease" }} />
      {/* market price */}
      <line x1={TANK.x - 8} x2={TANK.x + TANK.w + 8} y1={yOf(MARKET)} y2={yOf(MARKET)} stroke="#ededf2" strokeDasharray="5 4" strokeWidth="1.5" />
      <text x={TANK.x + TANK.w} y={yOf(MARKET) - 7} textAnchor="end" fontSize="11" fill="#ededf2" fontFamily="JetBrains Mono, monospace">market 0.4000</text>
      {breaker !== undefined && (
        <g>
          <line x1={TANK.x - 8} x2={TANK.x + TANK.w + 8} y1={yOf(breaker)} y2={yOf(breaker)} stroke="#ff7a6b" strokeWidth="2" />
          <text x={TANK.x - 12} y={yOf(breaker) + 4} textAnchor="end" fontSize="11" fill="#ff7a6b" fontFamily="JetBrains Mono, monospace">breaker −3%</text>
        </g>
      )}
      {/* pool price readout */}
      <text x={TANK.x + 12} y={clamp(top + 22, TANK.y + 22, TANK.y + TANK.h - 8)} fontSize="17" fontWeight="600" fill="#0b0b0e" fontFamily="JetBrains Mono, monospace">{f4(price)}</text>
      <text x={TANK.x + TANK.w / 2} y={TANK.y + TANK.h + 24} textAnchor="middle" fontSize="12" fill={drop > 3.05 ? "#ff7a6b" : "#b9b9c6"} fontFamily="JetBrains Mono, monospace">
        pool price {drop > 0.05 ? `−${pct(drop)} vs market` : "= market"}
      </text>
    </g>
  );
}

function Defs() {
  return (
    <defs>
      <linearGradient id="water" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#9fc3ff" />
        <stop offset="1" stopColor="#338ced" />
      </linearGradient>
    </defs>
  );
}

// bot slots: a 5x2 grid on the left of each panel
const slot = (i: number, row: number) => ({ x: 40 + (i % 5) * 52, y: row + Math.floor(i / 5) * 62 });

function SeqPanel({ t, sim }: { t: number; sim: Sim }) {
  const filledCount = t < T_RUSH ? 0 : clamp(Math.floor((t - T_RUSH) / SEQ_STEP) + 1, 0, N);
  const price = filledCount === 0 ? MARKET : sim.seq.fills[filledCount - 1].spotAfter;
  const last = filledCount > 0 ? filledCount - 1 : -1;
  let status = "Pool price matches the market.";
  if (t >= T_ALARM && filledCount === 0) status = "Every bot sells at once…";
  if (last >= 0) {
    const p = sim.seqPrices[last];
    status = `Bot ${last + 1} fills alone at ${f4(p)} — ${pct(((MARKET - p) / MARKET) * 100)} below market`;
  }
  if (filledCount === N) status = `Last bot got ${f4(sim.seqWorst)}. Pool crashed ${pct(sim.seqDrop)} in one block.`;
  return (
    <figure className="story-panel">
      <figcaption><b>Normal pool</b><span className="mono">fills orders one at a time</span></figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Normal pool. ${status}`}>
        <Defs />
        <text x="16" y="40" fontSize="12" fill="#8a8a98" fontFamily="JetBrains Mono, monospace">queue</text>
        <text x="16" y="262" fontSize="12" fill="#8a8a98" fontFamily="JetBrains Mono, monospace">filled · price each bot got</text>
        {Array.from({ length: N }, (_, i) => {
          const done = i < filledCount;
          const pos = done ? slot(i, 300) : slot(i, 90);
          return <Bot key={i} x={pos.x} y={pos.y} state={done ? "done" : t >= T_ALARM ? "alarm" : "calm"} label={done ? f4(sim.seqPrices[i]) : undefined} />;
        })}
        <Tank price={price} label="pool price (USDM per ADA)" />
      </svg>
      <p className={`story-status ${filledCount === N ? "bad" : ""}`}>{status}</p>
    </figure>
  );
}

function HerdPanel({ t, sim }: { t: number; sim: Sim }) {
  const wins = sim.herd.windows;
  const cleared = t < T_CLEAR0 ? 0 : clamp(Math.floor((t - T_CLEAR0) / WIN_STEP) + 1, 0, wins.length);
  // price: during a window gap, ease from spotAfter back toward the next "before" (arbitrage)
  let price = MARKET;
  if (cleared > 0) {
    const w = cleared - 1;
    const since = (t - (T_CLEAR0 + w * WIN_STEP)) / WIN_STEP;
    const next = sim.before[w + 1] ?? wins[w].spotAfter;
    price = lerp(wins[w].spotAfter, next, clamp((since - 0.35) / 0.6));
  }
  const curWin = Math.min(cleared, wins.length - 1);
  const breaker = sim.before[curWin] * (1 - Number(DEFAULT_PARAMS.maxBatchMoveBps) / 10_000);
  const inTray = t >= T_RUSH;
  let status = "Pool price matches the market.";
  if (t >= T_ALARM && !inTray) status = "Every bot sells at once…";
  if (inTray && cleared === 0) status = "All 10 orders wait in one batch window. Nobody goes first.";
  if (cleared > 0) {
    const w = wins[cleared - 1];
    status = `Window ${cleared}: ${w.orders} bots clear at ONE price, ${f4(w.price)}` +
      (w.capped && cleared < wins.length ? " · breaker hit → cooldown, arbitrage refills" : "");
  }
  if (cleared === wins.length) status = `Everyone filled. Worst price ${f4(sim.herdWorst)}; pool never moved more than ${pct(sim.herdMaxMove)} per window.`;
  return (
    <figure className="story-panel hb">
      <figcaption><b>Herd Breaker</b><span className="mono">one price per window, breaker, cooldown</span></figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Herd Breaker. ${status}`}>
        <Defs />
        <text x="16" y="40" fontSize="12" fill="#8a8a98" fontFamily="JetBrains Mono, monospace">{inTray ? "batch window" : "queue"}</text>
        {inTray && <rect x="12" y="52" width="290" height="140" rx="12" fill="rgba(201,196,255,.06)" stroke="#c9c4ff" strokeDasharray="6 5" />}
        <text x="16" y="262" fontSize="12" fill="#8a8a98" fontFamily="JetBrains Mono, monospace">filled · same price per window</text>
        {Array.from({ length: N }, (_, i) => {
          const w = sim.winOf[i];
          const done = w >= 0 && w < cleared;
          const pos = done ? slot(i, 300) : slot(i, 90);
          const state = done ? "done" : inTray ? "wait" : t >= T_ALARM ? "alarm" : "calm";
          return <Bot key={i} x={pos.x} y={pos.y} state={state} label={done ? f4(sim.herdPrices[i]) : undefined} />;
        })}
        {cleared > 0 && cleared <= wins.length && (
          <text x="16" y={H - 14} fontSize="12" fill="#c9c4ff" fontFamily="JetBrains Mono, monospace">
            {wins.slice(0, cleared).map((w, i) => `W${i + 1}: ${w.orders}×${f4(w.price)}`).join("  ")}
          </text>
        )}
        <Tank price={price} label="pool price (USDM per ADA)" breaker={inTray && cleared < wins.length ? breaker : undefined} />
      </svg>
      <p className="story-status good">{status}</p>
    </figure>
  );
}

const CAPTIONS: { at: number; title: string; text: string }[] = [
  { at: 0, title: "A calm trading pool", text: "1M ADA and 400k USDM. The pool price equals the market price: 1 ADA = 0.4000 USDM." },
  { at: T_ALARM, title: "One alarm. Every bot sells.", text: `10 AI trading bots read the same signal and each sell ${ADA.toLocaleString()} ADA at the same moment.` },
  { at: T_RUSH, title: "Same herd, two pools", text: "Left: a normal pool fills them one by one. Each sale pushes the price down for the next bot." },
  { at: T_CLEAR0, title: "Herd Breaker clears a batch", text: "Right: orders in the same window share one price. The smart contract checks the price and stops the drop at the 3% breaker." },
  { at: T_CLEAR0 + WIN_STEP, title: "Cooldown, then the next window", text: "After the breaker, the pool pauses. Arbitrage brings the price back toward the market before the next batch." },
];

export function Story() {
  const sim = useSim();
  const ref = useRef<HTMLElement>(null);
  const [t, setT] = useState(0);
  const total = sim.end + 1.6;

  useEffect(() => {
    const onScroll = () => {
      const el = ref.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const span = r.height - window.innerHeight;
      setT(clamp(-r.top / Math.max(1, span)) * total);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => { window.removeEventListener("scroll", onScroll); window.removeEventListener("resize", onScroll); };
  }, [total]);

  const cap = [...CAPTIONS].reverse().find((c) => t >= c.at)!;
  const done = t >= sim.end;
  return (
    <section id="story" ref={ref} className="story" style={{ height: `${Math.round(total * 70)}vh` }}>
      <div className="story-sticky">
        <div className="story-head">
          <p className="mono kicker">The problem and the fix · scroll to play</p>
          <h2 className="display-2">{done ? "No more last in line" : cap.title}</h2>
          <p className="story-text">{done ? "Same 10 bots, same pool. Herd Breaker gives everyone in a window the same fair price and keeps the pool from crashing." : cap.text}</p>
          <div className="story-progress" aria-hidden="true"><div style={{ width: `${(t / total) * 100}%` }} /></div>
        </div>
        <div className="story-panels">
          <SeqPanel t={t} sim={sim} />
          <HerdPanel t={t} sim={sim} />
        </div>
        <div className={`story-score ${done ? "on" : ""}`} aria-hidden={!done}>
          <table className="cmp">
            <thead><tr><th></th><th>Normal pool</th><th>Herd Breaker</th></tr></thead>
            <tbody>
              <tr><td>Worst price a bot got</td><td>{f4(sim.seqWorst)}</td><td className="hi">{f4(sim.herdWorst)}</td></tr>
              <tr><td>Biggest pool drop</td><td>{pct(sim.seqDrop)} in one block</td><td className="hi">≤ {pct(sim.herdMaxMove)} per window</td></tr>
              <tr><td>Prices in one window</td><td>{N} different</td><td className="hi">1 shared</td></tr>
              <tr><td>Time to fill everyone</td><td>1 block</td><td>{sim.herd.windows.length} windows</td></tr>
            </tbody>
          </table>
          <p className="mono small">Simulation of this project’s own clearing math; arbitrage half-life {HALF_LIFE / 1000} s. Change the numbers in the <a href="#/lab">Herd Lab</a>.</p>
        </div>
      </div>
    </section>
  );
}
