import { useMemo, useState } from "react";
import { arbitrage, compare, DEFAULT_PARAMS, type OrderLike, simulateSequential } from "herd-breaker-off-chain/math";

import { LineChart } from "./LineChart";

// Herd Lab: release N agents that all sell at once, into a classic AMM and
// into Herd Breaker, and compare what each agent got. Runs on the same math
// the on-chain verifier mirrors. Arbitrage between windows is an explicit,
// adjustable model assumption.

const UNIT = 1_000_000n;
const POOL = { ra: 1_000_000n * UNIT, rb: 400_000n * UNIT };
const fmtP = (p: number) => p.toFixed(4);
const pct = (x: number) => `${x.toFixed(2)}%`;

export function HerdLab() {
  const [n, setN] = useState(10);
  const [ada, setAda] = useState(5_000);
  const [halfLife, setHalfLife] = useState(30);
  const [cap, setCap] = useState(300);

  const r = useMemo(() => {
    const orders: OrderLike[] = Array.from({ length: n }, (_, i) => ({
      side: "SellA", amountIn: BigInt(ada) * UNIT, minOut: 1n, submittedAt: i, deadline: 1e15,
    }));
    const params = { ...DEFAULT_PARAMS, maxBatchMoveBps: BigInt(cap), capTriggerBps: BigInt(Math.round(cap * 0.8)) };
    return compare(POOL, orders, params, halfLife * 1000);
  }, [n, ada, halfLife, cap]);

  const start = r.startPrice;
  const filled = r.herd.prices.filter((p) => p !== null).length;
  const perAgent = [
    {
      name: "Herd Breaker", color: "var(--series-1)",
      points: r.herd.prices.map((p, i) => ({ x: i + 1, y: p ?? NaN })).filter((p) => !Number.isNaN(p.y)),
    },
    {
      name: "Sequential AMM", color: "var(--series-2)",
      points: r.sequential.prices.map((p, i) => ({ x: i + 1, y: p })),
    },
  ];

  // Pool price over time. Sequential: all trades land in one block (t = 0).
  const herdSpot = [{ x: 0, y: start }, ...r.herd.windows.map((w) => ({ x: w.t / 1000, y: w.spotAfter }))];
  // Sequential crashes in one block, then gets the same arbitrage model,
  // sampled at the same times as the Herd Breaker windows.
  const end = Math.max(r.herd.totalMs / 1000, 10);
  const seqAfter = useMemo(() => {
    const orders: OrderLike[] = Array.from({ length: n }, () => ({
      side: "SellA", amountIn: BigInt(ada) * UNIT, minOut: 1n, submittedAt: 0, deadline: 1e15,
    }));
    return simulateSequential(POOL, orders, DEFAULT_PARAMS.feeBps).pool;
  }, [n, ada]);
  const times = [...new Set([...r.herd.windows.map((w) => w.t / 1000), end])].filter((t) => t > 0);
  const seqSpot = [
    { x: 0, y: start },
    { x: 0.001, y: Number(seqAfter.rb) / Number(seqAfter.ra) },
    ...times.map((t) => {
      const p = arbitrage(seqAfter, start, t * 1000, halfLife * 1000);
      return { x: t, y: Number(p.rb) / Number(p.ra) };
    }),
  ];

  const better = ((r.herd.worst - r.sequential.worst) / r.sequential.worst) * 100;
  const noArb = halfLife === 0;

  return (
    <>
      <div className="card">
        <h2>Herd Lab</h2>
        <p className="sub">
          Pool: 1,000,000 ADA / 400,000 USDM (0.4000 USDM per ADA). {n} agents each sell {ada.toLocaleString()} ADA in the same moment.
        </p>
        <div className="controls">
          <label>Agents <output>{n}</output>
            <input type="range" min={1} max={50} value={n} onChange={(e) => setN(+e.target.value)} />
          </label>
          <label>ADA per agent <output>{ada.toLocaleString()}</output>
            <input type="range" min={500} max={20_000} step={500} value={ada} onChange={(e) => setAda(+e.target.value)} />
          </label>
          <label>Breaker cap per window <output>{(cap / 100).toFixed(1)}%</output>
            <input type="range" min={100} max={1000} step={50} value={cap} onChange={(e) => setCap(+e.target.value)} />
          </label>
          <label>Arbitrage half-life (model) <output>{noArb ? "none" : `${halfLife} s`}</output>
            <input type="range" min={0} max={300} step={5} value={halfLife} onChange={(e) => setHalfLife(+e.target.value)} />
          </label>
        </div>
      </div>

      <div className="card">
        <div className="tiles">
          <div className="tile">
            <div className="label">Worst price an agent got (USDM per ADA)</div>
            <div className="row"><span className="k"><span className="swatch" style={{ background: "var(--series-2)" }} />Sequential</span><span className="v">{fmtP(r.sequential.worst)}</span></div>
            <div className="row"><span className="k"><span className="swatch" style={{ background: "var(--series-1)" }} />Herd Breaker</span><span className="v">{fmtP(r.herd.worst)}</span></div>
          </div>
          <div className="tile">
            <div className="label">Average price</div>
            <div className="row"><span className="k">Sequential</span><span className="v">{fmtP(r.sequential.avg)}</span></div>
            <div className="row"><span className="k">Herd Breaker</span><span className="v">{fmtP(r.herd.avg)}</span></div>
          </div>
          <div className="tile">
            <div className="label">Deepest pool price drop</div>
            <div className="row"><span className="k">Sequential</span><span className="v">{pct(r.sequential.maxDropPct)}</span></div>
            <div className="row"><span className="k">Herd Breaker</span><span className="v">{pct(r.herd.maxDropPct)}</span></div>
          </div>
          <div className="tile">
            <div className="label">Time to fill everyone</div>
            <div className="row"><span className="k">Sequential</span><span className="v">1 block</span></div>
            <div className="row"><span className="k">Herd Breaker</span><span className="v">{r.herd.windows.length} windows · {Math.round(r.herd.totalMs / 1000)} s</span></div>
          </div>
        </div>
        <p className="note" style={{ marginTop: 12 }}>
          {noArb ? (
            <span className="warn">
              With no arbitrage between windows, batching only spreads the loss evenly: the average price is the same as the
              sequential pool. The gain comes from slowing down long enough for the market to respond.
            </span>
          ) : (
            <>
              The worst-off agent gets <strong>{better >= 0 ? `${better.toFixed(1)}% more` : `${(-better).toFixed(1)}% less`}</strong> than
              in the sequential pool, and agents in the same window get the same price. The pool price moves at most{" "}
              <strong>{(cap / 100).toFixed(1)}% per window</strong>; across windows the total drop can be a little more,
              because arbitrage only partly refills the pool.
            </>
          )}
          {filled < n && <span className="warn"> {n - filled} orders did not fill within 200 windows.</span>}
        </p>
      </div>

      <div className="grid2">
        <div className="card">
          <h2>Price each agent received</h2>
          <p className="sub">In order of arrival. Sequential: every agent pays for the ones before it.</p>
          <LineChart
            series={perAgent.map((s) => ({ ...s, step: s.name === "Herd Breaker" }))}
            xLabel="Agent #" yLabel="USDM per ADA"
            formatX={(x) => String(Math.round(x))} formatY={fmtP}
            refLine={{ y: start, label: "start 0.4000" }}
          />
        </div>
        <div className="card">
          <h2>Pool price over time</h2>
          <p className="sub">Both pools get the same arbitrage model. The sequential pool crashes at once; Herd Breaker never moves more than the cap per window.</p>
          <LineChart
            series={[
              { name: "Herd Breaker", color: "var(--series-1)", points: herdSpot, step: true },
              { name: "Sequential AMM", color: "var(--series-2)", points: seqSpot, step: true },
            ]}
            xLabel="Seconds" yLabel="USDM per ADA"
            formatX={(x) => `${Math.round(x)}`} formatY={fmtP}
            refLine={{ y: start, label: "start" }}
          />
        </div>
      </div>

      <div className="card">
        <h2>Herd Breaker windows</h2>
        <table>
          <thead><tr><th>Window</th><th>Time</th><th>Orders</th><th>Uniform price</th><th>Pool move</th><th>Breaker</th></tr></thead>
          <tbody>
            {r.herd.windows.map((w, i) => (
              <tr key={i}>
                <td>{i + 1}</td><td>{w.t / 1000} s</td><td>{w.orders}</td><td>{fmtP(w.price)}</td>
                <td>{(w.moveBps / 100).toFixed(2)}%</td>
                <td>{w.capped ? "cap reached → cooldown" : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <details>
          <summary>Every agent's fill (table view)</summary>
          <table>
            <thead><tr><th>Agent</th><th>Sequential</th><th>Herd Breaker</th></tr></thead>
            <tbody>
              {r.sequential.prices.map((p, i) => (
                <tr key={i}><td>{i + 1}</td><td>{fmtP(p)}</td><td>{r.herd.prices[i] === null ? "unfilled" : fmtP(r.herd.prices[i]!)}</td></tr>
              ))}
            </tbody>
          </table>
        </details>
        <p className="note" style={{ marginTop: 10 }}>
          Model assumptions: 0.30% swap fee; arbitrage closes half of the gap to the external price (0.40) every half-life;
          no other traders. The arbitrage model is ours, not measured market data.
        </p>
      </div>
    </>
  );
}
