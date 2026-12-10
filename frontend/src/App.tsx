import { lazy, Suspense, useEffect, useState } from "react";

import { HerdLab } from "./HerdLab";

// Pool / Trade pulls in Mesh (wallet + WASM); load it only when opened.
const PoolTrade = lazy(() => import("./PoolTrade"));

type Tab = "lab" | "pool";

export function App() {
  const fromHash = (): Tab => (window.location.hash === "#pool" ? "pool" : "lab");
  const [tab, setTabState] = useState<Tab>(fromHash);
  useEffect(() => {
    const on = () => setTabState(fromHash());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  const setTab = (t: Tab) => { window.location.hash = t === "pool" ? "pool" : ""; setTabState(t); };
  return (
    <>
      <header>
        <h1>Herd Breaker</h1>
        <span className="tag">A pool that stays calm when the bots panic</span>
        <nav>
          <button aria-current={tab === "lab" ? "page" : undefined} onClick={() => setTab("lab")}>Herd Lab</button>
          <button aria-current={tab === "pool" ? "page" : undefined} onClick={() => setTab("pool")}>Pool & Trade</button>
        </nav>
      </header>
      <main>
        {tab === "lab" ? (
          <HerdLab />
        ) : (
          <Suspense fallback={<div className="card"><p className="sub">Loading wallet tools…</p></div>}>
            <PoolTrade />
          </Suspense>
        )}
      </main>
    </>
  );
}
