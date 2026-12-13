import { lazy, Suspense, useEffect, useState } from "react";

import { HerdLab } from "./HerdLab";
import { Landing, Mark } from "./Landing";
import { Learn } from "./Learn";

// Pool & Trade pulls in Mesh (wallet + WASM); load it only when opened.
const PoolTrade = lazy(() => import("./PoolTrade"));

type Route = "home" | "learn" | "lab" | "pool";

function routeFromHash(): Route {
  const h = window.location.hash.replace(/^#\/?/, "").split("?")[0];
  return h === "learn" || h === "lab" || h === "pool" ? h : "home";
}

export function App() {
  const [route, setRoute] = useState<Route>(routeFromHash);
  useEffect(() => {
    const on = () => { setRoute(routeFromHash()); window.scrollTo(0, 0); };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);

  if (route === "home") return <Landing />;

  return (
    <div className="app">
      <header className="topbar solid">
        <a className="brand" href="#/"><Mark /> Herd Breaker</a>
        <nav className="topnav">
          <a href="#/learn" aria-current={route === "learn" ? "page" : undefined}>How it works</a>
          <a href="#/lab" aria-current={route === "lab" ? "page" : undefined}>Herd Lab</a>
          <a href="#/pool" aria-current={route === "pool" ? "page" : undefined}>Pool & Trade</a>
        </nav>
      </header>
      {route === "learn" && <Learn />}
      {route === "lab" && <main className="page"><HerdLab /></main>}
      {route === "pool" && (
        <main className="page">
          <Suspense fallback={<div className="card"><p className="sub">Loading wallet tools…</p></div>}>
            <PoolTrade />
          </Suspense>
        </main>
      )}
    </div>
  );
}
