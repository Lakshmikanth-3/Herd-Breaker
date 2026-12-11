import { lazy, Suspense, useEffect, useRef, useState } from "react";

import { Story } from "./Story";
import type { Mode } from "./three/Scene";

const Scene = lazy(() => import("./three/Scene").then((m) => ({ default: m.Scene })));

// Landing page. A fixed 3D world sits behind the page; each section sets the
// story beat as it scrolls into view.

type Section = { id: string; mode: Mode };

const SECTIONS: Section[] = [
  { id: "hero", mode: "hero" },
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
          A batch-clearing pool on Cardano. One fair price per window, 
          a price breaker and a cooldown, enforced on-chain.
        </p>
        <div className="ctas">
          <a className="btn-glow" href="#/lab">Enter app</a>
          <a className="btn-line" href="#/learn">Learn more</a>
        </div>
      </section>

      <Story />

      <section id="chain" ref={reg("chain")} className="sec sec-right">
        <h2 className="display-2">Verified<br />on-chain</h2>
        <p className="mono">
          Anyone can run a clearer. The smart contract does not trust it: 
          it checks every payout, the price, the cap and the cooldown 
          before a batch becomes a block.
        </p>
        <div className="receipts">
          <p className="mono label">Live on Cardano preprod · real transactions</p>
          <ul>
            <li><a href="https://preprod.cardanoscan.io/transaction/26908585a984da28d089f8fb668285e4ecbb8b3cff9c25eb35840cfb097fbf74" target="_blank" rel="noreferrer"><span>10 bots place sell orders</span><code>26908585a9…</code></a></li>
            <li><a href="https://preprod.cardanoscan.io/transaction/3b8ba338baa0101d713b0ebb9094b50221b355ebc5461e270baacf15bbdaaa9c" target="_blank" rel="noreferrer"><span>Window 1: 6 orders, one price, breaker → cooldown</span><code>3b8ba338ba…</code></a></li>
            <li><a href="https://preprod.cardanoscan.io/transaction/2634f8d2a00b694e174a25d763e876a71c3253a82ae70cd8b15fd8516ca39162" target="_blank" rel="noreferrer"><span>Window 2: last 4 orders after cooldown</span><code>2634f8d2a0…</code></a></li>
          </ul>
        </div>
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
