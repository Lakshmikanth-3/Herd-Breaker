import { lazy, Suspense, useState } from "react";

import { HerdLab } from "./HerdLab";

// Pool / Trade pulls in Mesh (wallet + WASM); load it only when opened.
const PoolTrade = lazy(() => import("./PoolTrade"));

type Tab = "lab" | "pool";

export function App() {
  const [tab, setTab] = useState<Tab>("lab");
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
