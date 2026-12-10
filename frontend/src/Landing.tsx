import { lazy, Suspense, useEffect, useRef, useState } from "react";

import type { Mode } from "./three/Scene";

const Scene = lazy(() => import("./three/Scene").then((m) => ({ default: m.Scene })));

// Landing page. A fixed 3D world sits behind the page; each section sets the
// story beat as it scrolls into view.

type Section = { id: string; mode: Mode };

const SECTIONS: Section[] = [
  { id: "hero", mode: "hero" },
  { id: "bots", mode: "robots" },
  { id: "panic", mode: "panic" },
  { id: "fix", mode: "batch" },
  { id: "numbers", mode: "hero" },
  { id: "chain", mode: "chain" },
  { id: "trust", mode: "trust" },
  { id: "cta", mode: "hero" },
];

export function Mark({ size = 18 }: { size?: number }) {
  // logo: a pool line broken by a breaker bar
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M2 15c3 0 3-3 6-3s3 3 6 3 3-3 6-3" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <path d="M12 3v18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export function Landing() {
  const [mode, setMode] = useState<Mode>("hero");
  const refs = useRef<Record<string, HTMLElement | null>>({});

  useEffect(() => {
    const io = new IntersectionObserver(
      (entries) => {
        const best = entries.filter((e) => e.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
        if (best) {
          const s = SECTIONS.find((x) => x.id === best.target.id);
          if (s) setMode(s.mode);
        }
      },
      { threshold: [0.35, 0.6] },
    );
    Object.values(refs.current).forEach((el) => el && io.observe(el));
    return () => io.disconnect();
  }, []);

  const reg = (id: string) => (el: HTMLElement | null) => { refs.current[id] = el; };

  return (
    <div className="landing">
      <Suspense fallback={null}>
        <Scene mode={mode} className="landing-canvas" />
      </Suspense>
      <div className="landing-vignette" />

      <header className="topbar">
        <a className="brand" href="#/"><Mark /> Herd Breaker</a>
        <nav className="topnav">
          <a href="#/learn">How it works</a>
          <a href="#/lab">Herd Lab</a>
          <a href="#/pool">Trade</a>
        </nav>
      </header>

      <section id="hero" ref={reg("hero")} className="sec sec-hero">
        <h1 className="display">Trading that stays calm<br />when the bots panic</h1>
        <p className="mono lead">
          A batch-clearing pool on Cardano. One fair price per window,<br />
          a price breaker and a cooldown, enforced on-chain.
        </p>
        <div className="ctas">
          <a className="btn-glow" href="#/lab">Enter app</a>
          <a className="btn-line" href="#/learn">Learn more</a>
        </div>
      </section>

      <section id="bots" ref={reg("bots")} className="sec sec-left">
        <h2 className="display-2">AI bots trade<br />the same way</h2>
        <p className="mono">
          More and more DEX trading is done by AI agents.<br />
          Most of them read the same signals and run the same strategies.
        </p>
      </section>

      <section id="panic" ref={reg("panic")} className="sec sec-right">
        <h2 className="display-2">One alarm.<br />Every bot sells.</h2>
        <p className="mono">
          A normal pool fills them one after another. Each one pays the price the<br />
          last one left. The last bot in line gets the worst price, and the pool<br />
          price crashes far below the market price in a single block.
        </p>
      </section>

      <section id="fix" ref={reg("fix")} className="sec sec-left">
        <h2 className="display-2">Batch them.<br />Same price.<br />Slow the fall.</h2>
        <div className="steps">
          <div><span className="num">01</span><b>Batch</b><p className="mono">Orders in the same window clear together at one fair price.</p></div>
          <div><span className="num">02</span><b>Breaker</b><p className="mono">The pool price can move at most 3% per window.</p></div>
          <div><span className="num">03</span><b>Cooldown</b><p className="mono">After a capped window the pool pauses, so arbitrage can refill it.</p></div>
        </div>
      </section>

      <section id="numbers" ref={reg("numbers")} className="sec sec-split">
        <div>
          <h2 className="display-2">No more<br />last in line</h2>
          <p className="mono">10 bots each sell 5,000 ADA into a<br />1M ADA / 400k USDM pool at the same moment.</p>
        </div>
        <table className="cmp">
          <thead><tr><th></th><th><Mark size={12} /> Herd Breaker</th><th>Normal pool</th></tr></thead>
          <tbody>
            <tr><td>Worst price</td><td className="hi">0.3922</td><td>0.3635</td></tr>
            <tr><td>Pool crash</td><td className="hi">≤3% / window</td><td>9.3%</td></tr>
            <tr><td>Same window</td><td className="hi">1 price</td><td>10 prices</td></tr>
            <tr><td>Speed</td><td>4 windows</td><td>1 block</td></tr>
          </tbody>
          <caption className="mono">Simulation, arbitrage half-life 30 s. Try it in the Herd Lab.</caption>
        </table>
      </section>

      <section id="chain" ref={reg("chain")} className="sec sec-right">
        <h2 className="display-2">Verified<br />on-chain</h2>
        <p className="mono">
          Anyone can run a clearer. The smart contract does not trust it:<br />
          it checks every payout, the price, the cap and the cooldown<br />
          before a batch becomes a block.
        </p>
      </section>

      <section id="trust" ref={reg("trust")} className="sec sec-trust">
        <h2 className="display">Built for trust</h2>
        <div className="facts">
          <div><b>54</b><span className="mono">on-chain tests, incl. attacks</span></div>
          <div><b>4 / 4</b><span className="mono">end-to-end tests pass on a devnet</span></div>
          <div><b>1</b><span className="mono">price per batch, checked by the contract</span></div>
        </div>
        <p className="mono label">Built with</p>
        <div className="wordmarks">
          <span>Cardano</span><span>Aiken</span><span>MeshJS</span><span>contracts-library</span><span>Yaci DevKit</span>
        </div>
      </section>

      <section id="cta" ref={reg("cta")} className="sec sec-hero">
        <h2 className="display">Fair prices.<br />Calm pools.</h2>
        <div className="ctas">
          <a className="btn-glow" href="#/lab">Enter app</a>
          <a className="btn-line" href="#/learn">Learn more</a>
        </div>
      </section>

      <footer className="foot">
        <a className="brand big" href="#/"><Mark size={24} /> Herd Breaker</a>
        <div className="mono">
          <a href="https://github.com/Lakshmikanth-3/Herd-Breaker" target="_blank" rel="noreferrer">GitHub</a>
          <span>Cardano DevX Hackathon 2026</span>
        </div>
      </footer>
    </div>
  );
}
