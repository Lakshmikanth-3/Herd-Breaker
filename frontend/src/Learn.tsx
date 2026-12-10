import { lazy, Suspense, useState } from "react";

import type { Mode } from "./three/Scene";

const Scene = lazy(() => import("./three/Scene").then((m) => ({ default: m.Scene })));

// "How it works" for anyone, kids included: a five-chapter 3D story with a
// live price meter (pool price vs market price).

type Chapter = { mode: Mode; kicker: string; title: string; body: string[] };

const CHAPTERS: Chapter[] = [
  {
    mode: "hero",
    kicker: "Chapter 1 · The pool",
    title: "This is a trading pool",
    body: [
      "Think of a pond with two kinds of coins in it: blue ADA coins and green USDM coins.",
      "You can swap: put ADA in, take USDM out. The water level is the pool price: right now, 1 ADA buys 0.40 USDM.",
      "Outside, the market price is 0.40 too. When they match, everything is calm.",
    ],
  },
  {
    mode: "robots",
    kicker: "Chapter 2 · The robots",
    title: "Robots do the trading",
    body: [
      "Lots of trading today is done by AI robots, also called bots.",
      "Many of them were built the same way, so they think the same way. If one decides to sell, they all decide to sell.",
    ],
  },
  {
    mode: "panic",
    kicker: "Chapter 3 · The panic",
    title: "The alarm rings and everyone runs",
    body: [
      "A scary signal goes off. Every robot rushes to sell its ADA at the same moment.",
      "A normal pool lets them in one at a time. Each robot pushes the price down for the next one.",
      "The last robot gets the worst deal, and the pool price falls far below the market price. That's a crash.",
    ],
  },
  {
    mode: "batch",
    kicker: "Chapter 4 · Herd Breaker",
    title: "Wait together, pay the same, go slow",
    body: [
      "Herd Breaker puts all the robots that arrive together into one batch (the glowing box).",
      "The whole batch goes in at once and every robot gets the same price. Nobody is last in line.",
      "A gate (the breaker) lets the price drop at most 3% per batch. Then a clock starts a short cooldown.",
      "During the cooldown, a helper robot (an arbitrage trader) brings the price back up toward the market price.",
    ],
  },
  {
    mode: "chain",
    kicker: "Chapter 5 · On-chain",
    title: "Every batch is checked and written down",
    body: [
      "Each batch becomes a block on the Cardano blockchain.",
      "A smart contract checks it first: right price for everyone, right amounts, the gate and the clock respected. If anything is wrong, the batch is rejected.",
      "No boss needed. Anyone can send a batch, and the rules are the same for everybody.",
    ],
  },
];

export function Learn() {
  const [i, setI] = useState(0);
  const [price, setPrice] = useState(1);
  const [run, setRun] = useState(0);
  const ch = CHAPTERS[i];
  const pool = 0.4 * price;
  const drop = (1 - price) * 100;

  return (
    <div className="learn">
      <Suspense fallback={<div className="learn-canvas" />}>
        <Scene key={run} mode={ch.mode} onPrice={(p) => setPrice((old) => (Math.abs(old - p) > 0.0005 ? p : old))} className="learn-canvas" />
      </Suspense>

      <aside className="learn-panel">
        <p className="mono kicker">{ch.kicker}</p>
        <h1 className="display-2">{ch.title}</h1>
        {ch.body.map((p, k) => <p key={k} className="learn-text">{p}</p>)}

        <div className="meter" aria-label="Pool price compared with market price">
          <div className="meter-row"><span className="mono">Market price</span><b>0.4000</b></div>
          <div className="meter-row"><span className="mono">Pool price</span><b className={drop > 4 ? "bad" : drop > 0.5 ? "warn" : ""}>{pool.toFixed(4)}</b></div>
          <div className="bar"><div className="fill" style={{ width: `${Math.max(0, Math.min(100, (price - 0.88) / 0.12 * 100))}%` }} /><div className="cap" title="3% breaker" /></div>
          <p className="mono small">{drop < 0.3 ? "Calm: pool matches the market." : `Pool is ${drop.toFixed(1)}% below the market.`}{ch.mode === "batch" ? " The line marks the 3% breaker." : ""}</p>
        </div>

        <div className="learn-nav">
          <button className="btn-line" disabled={i === 0} onClick={() => setI(i - 1)}>Back</button>
          <div className="dots">{CHAPTERS.map((_, k) => <button key={k} aria-label={`Chapter ${k + 1}`} className={k === i ? "on" : ""} onClick={() => setI(k)} />)}</div>
          {i < CHAPTERS.length - 1
            ? <button className="btn-glow" onClick={() => setI(i + 1)}>Next</button>
            : <a className="btn-glow" href="#/lab">Try the Herd Lab</a>}
        </div>
        {(i === 2 || i === 3) && <button className="replay mono" onClick={() => setRun(run + 1)}>↻ Replay</button>}
      </aside>
    </div>
  );
}
