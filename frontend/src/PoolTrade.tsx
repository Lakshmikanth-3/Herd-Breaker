import { useCallback, useEffect, useMemo, useState } from "react";
import { BlockfrostProvider, BrowserWallet, KoiosProvider } from "@meshsdk/core";
import {
  chainTime, HerdBreaker, HerdSettingsInstance, type OrderState, type Params, type PoolDeployment,
  PRICE_DEN, quoteOrder, type SettingsDeployment, settingsRefFor, type Side,
} from "herd-breaker-off-chain";
import type { UTxO } from "@meshsdk/core";

// Pool + Trade: read the live pool, place / cancel orders with a CIP-30
// wallet. Needs VITE_BLOCKFROST_PROJECT_ID (or VITE_KOIOS_TOKEN) and the
// deployment file written by the off-chain CLI (`pool-create`).

type Deployment = { settings: SettingsDeployment; pool: PoolDeployment };

const env = import.meta.env;
const network = (env.VITE_CARDANO_NETWORK ?? "preprod") as "preprod" | "preview" | "mainnet";

function makeProvider() {
  if ((env.VITE_PROVIDER ?? "blockfrost") === "koios") {
    const koios = new KoiosProvider(network === "mainnet" ? "api" : network, env.VITE_KOIOS_TOKEN || undefined); // an empty token is a 403
    // Koios sends no CORS allow-origin header, so browsers block direct calls.
    // VITE_KOIOS_PROXY (e.g. "/koios") routes them through this site instead:
    // vercel.json and vite.config.ts forward it to the Koios API.
    if (env.VITE_KOIOS_PROXY) {
      (koios as unknown as { _axiosInstance: { defaults: { baseURL: string } } })._axiosInstance.defaults.baseURL = env.VITE_KOIOS_PROXY;
    }
    return koios;
  }
  if (!env.VITE_BLOCKFROST_PROJECT_ID) return null;
  return new BlockfrostProvider(env.VITE_BLOCKFROST_PROJECT_ID);
}

const scan = (h: string) => `https://${network === "mainnet" ? "" : network + "."}cardanoscan.io/transaction/${h}`;
const koiosBase = env.VITE_KOIOS_PROXY ?? `https://${network === "mainnet" ? "api" : network}.koios.rest/api/v1`;
const HERD_N = 10;

const fmt = (x: bigint) => (Number(x) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 4 });

/** Public indexers can lag a few seconds behind the chain, so a build may use a UTxO that was just spent. */
function explain(e: unknown) {
  const text = e instanceof Error ? e.message : String(e);
  return /ledger refused|submitter's error/.test(text)
    ? "the network did not accept the transaction, usually because the chain data was a few seconds old. Wait for the lists below to update, then try again."
    : text;
}

/** An order prepared elsewhere (the MCP server links here): #/pool?side=sell&amount=5&min=1.8&minutes=60 */
function formFromHash() {
  const q = new URLSearchParams(window.location.hash.split("?")[1] ?? "");
  const num = (k: string, d: string) => { const v = q.get(k); return v !== null && Number(v) >= 0 && v.trim() !== "" ? v : d; };
  return {
    side: q.get("side") === "buy" ? "BuyA" : "SellA",
    amount: num("amount", "10"), minOut: num("min", "0"), minutes: num("minutes", "60"),
  };
}

export default function PoolTrade() {
  const [dep, setDep] = useState<Deployment | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [wallets, setWallets] = useState<{ id: string; name: string }[]>([]);
  const [wallet, setWallet] = useState<BrowserWallet | null>(null);
  const [pool, setPool] = useState<{ ra: bigint; rb: bigint; nextAt: number; cooling: boolean; ref: { num: bigint; den: bigint }; params: Params } | null>(null);
  const [orders, setOrders] = useState<(OrderState & { utxo: UTxO })[]>([]);
  const [mine, setMine] = useState<string>("");
  const [now, setNow] = useState(Date.now());
  const [form, setForm] = useState(formFromHash);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; tx?: string } | null>(null);
  const [cleared, setCleared] = useState("");
  const [herdAda, setHerdAda] = useState("10");
  const [batches, setBatches] = useState<{ tx: string; time: number }[]>([]);
  // One provider for the page: a new one per render would restart the refresh loop every time.
  const provider = useMemo(makeProvider, []);

  useEffect(() => {
    fetch(env.VITE_DEPLOYMENT_JSON ?? "./deployment.preprod.json")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`deployment file: HTTP ${r.status}`))))
      .then(setDep)
      .catch((e) => setErr(String(e.message ?? e)));
    BrowserWallet.getAvailableWallets().then((ws) => setWallets(ws.map((w) => ({ id: w.id, name: w.name }))));
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const client = useCallback(() => {
    if (!provider || !dep) return null;
    const w = wallet ?? ({} as never);
    return {
      herd: new HerdBreaker({ provider, network, wallet: w, networkId: network === "mainnet" ? 1 : 0 }),
      settings: new HerdSettingsInstance({ provider, network, wallet: w, deployment: dep.settings }),
    };
  }, [provider, dep, wallet]);

  const refresh = useCallback(async () => {
    const c = client();
    if (!c || !dep) return;
    try {
      const st = await c.settings.read();
      const p = await c.herd.readPool(dep.pool);
      setPool({
        ra: p.ra, rb: p.rb,
        nextAt: c.herd.nextClearAt(p.state, st.params),
        cooling: p.state.cooldownUntil > Date.now(),
        ref: { num: p.state.pRefNum, den: p.state.pRefDen }, params: st.params,
      });
      setOrders(await c.herd.listOrders(dep.pool, st.params.clearerFeeLovelace));
      // recent transactions at the pool address: pool creation and every batch clear
      const poolAddress = c.herd.scripts(dep.pool).poolAddress;
      const r = await fetch(`${koiosBase}/address_txs`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ _addresses: [poolAddress] }),
      });
      if (r.ok) {
        const rows = (await r.json()) as { tx_hash: string; block_time: number }[];
        setBatches(rows.sort((a, b) => b.block_time - a.block_time).slice(0, 6).map((x) => ({ tx: x.tx_hash, time: x.block_time * 1000 })));
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }, [client, dep]);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 15_000);
    return () => clearInterval(t);
  }, [refresh]);

  async function connect(id: string) {
    const w = await BrowserWallet.enable(id);
    setWallet(w);
    const addr = await w.getChangeAddress();
    setMine(addr);
  }

  async function run(label: string, f: () => Promise<{ sign(): Promise<unknown>; submit(): Promise<unknown>; txHash: string }>, next = "") {
    setBusy(true);
    setMsg({ text: "Building the transaction, then your wallet asks you to sign…" });
    try {
      const built = await f();
      await built.sign();
      await built.submit();
      setMsg({ text: `${label}. ${next}`, tx: built.txHash });
      setTimeout(refresh, 20_000);
    } catch (e) {
      setMsg({ text: `${label} failed: ${explain(e)}` });
    } finally {
      setBusy(false);
    }
  }

  const placed = "Once it shows under Waiting orders (about a minute), anyone can clear the batch, including you.";

  /** Clearing is permissionless: build the next batch here and let the contract check it. */
  async function clearBatch() {
    const cl = client();
    if (!cl || !dep) throw new Error("not connected");
    const st = await cl.settings.fetch();
    const res = await cl.herd.buildClear(dep.pool, st.utxo, st.state.params, await chainTime(provider!));
    if (!res) throw new Error("nothing can clear now: no live order fits the breaker and its minimum");
    setCleared(`${res.batch.included.length} order${res.batch.included.length === 1 ? "" : "s"} at one price, ${(Number(res.batch.num) / Number(PRICE_DEN)).toFixed(6)} USDM/ADA. Pool moved ${(res.batch.moveBps / 100).toFixed(2)}%${res.batch.capped ? ", so a cooldown starts" : ""}.`);
    return res.built;
  }

  if (!provider) {
    return (
      <div className="card">
        <h2>Pool & Trade</h2>
        <p className="sub">Set <code>VITE_BLOCKFROST_PROJECT_ID</code> (or <code>VITE_PROVIDER=koios</code>) in <code>frontend/.env.local</code> — see <code>.env.example</code>. The Herd Lab works without it.</p>
      </div>
    );
  }
  if (err && !dep) return <div className="card"><h2>Pool & Trade</h2><p className="sub warn">{err}</p></div>;

  const spot = pool ? Number(pool.rb) / Number(pool.ra) : 0;
  const wait = pool ? Math.max(0, Math.ceil((pool.nextAt - now) / 1000)) : 0;
  const c = client();
  // A batch is valid for about two minutes, so an order this close to its deadline can no longer join one.
  const live = orders.filter((o) => o.deadline > now + 130_000);
  const amountNum = Number(form.amount);
  const quote = pool && amountNum > 0 && amountNum < 1e9
    ? quoteOrder({ ra: pool.ra, rb: pool.rb }, pool.ref, orders, { side: form.side as Side, amountIn: BigInt(Math.round(amountNum * 1e6)) }, pool.params, now)
    : null;
  const outToken = form.side === "SellA" ? "USDM" : "ADA";

  return (
    <>
      <div className="card">
        <h2>Pool</h2>
        {pool ? (
          <div className="tiles">
            <div className="tile"><div className="label">Reserves</div><div className="row"><span className="v">{fmt(pool.ra)} ADA</span></div><div className="row"><span className="v">{fmt(pool.rb)} USDM</span></div></div>
            <div className="tile"><div className="label">Pool price</div><div className="row"><span className="v">{spot.toFixed(6)} USDM/ADA</span></div></div>
            <div className="tile"><div className="label">Next batch</div><div className="row"><span className="v">{wait === 0 ? "ready" : `in ${Math.floor(wait / 60)}:${String(wait % 60).padStart(2, "0")}`}</span></div></div>
            <div className="tile"><div className="label">Breaker</div><div className="row"><span className="v">
              <span className="status-dot" style={{ background: pool.cooling ? "var(--warn)" : "var(--good)" }} />
              {pool.cooling ? "Cooling down" : "Open"}
            </span></div></div>
          </div>
        ) : <p className="sub">Reading pool…</p>}
        {err && <p className="note warn">{err}</p>}
      </div>

      <div className="card">
        <h2>Trade</h2>
        {!wallet ? (
          <div className="controls">
            {wallets.length === 0 && <span className="note">No CIP-30 wallet found in this browser.</span>}
            {wallets.map((w) => <button key={w.id} className="btn secondary" onClick={() => connect(w.id)}>Connect {w.name}</button>)}
          </div>
        ) : (
          <>
            <p className="sub">Connected: {mine.slice(0, 18)}…{mine.slice(-6)}. Your order joins the next batch; everyone in it gets the same price.</p>
            <div className="controls">
              <label className="field">Side
                <select value={form.side} onChange={(e) => setForm({ ...form, side: e.target.value })}>
                  <option value="SellA">Sell ADA for USDM</option>
                  <option value="BuyA">Buy ADA with USDM</option>
                </select>
              </label>
              <label className="field">Amount ({form.side === "SellA" ? "ADA" : "USDM"})
                <input value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} inputMode="decimal" />
              </label>
              <label className="field">Minimum to receive
                <input value={form.minOut} onChange={(e) => setForm({ ...form, minOut: e.target.value })} inputMode="decimal" />
              </label>
              <label className="field">Deadline (minutes)
                <input value={form.minutes} onChange={(e) => setForm({ ...form, minutes: e.target.value })} inputMode="numeric" />
              </label>
              <button className="btn" disabled={busy || !c || !dep} onClick={() => run("Order placed", () => c!.herd.placeOrder(dep!.pool, {
                side: form.side as "SellA" | "BuyA",
                amountIn: BigInt(Math.round(Number(form.amount) * 1e6)),
                minOut: BigInt(Math.round(Number(form.minOut) * 1e6)),
                deadline: Date.now() + Number(form.minutes) * 60_000,
              }, pool?.params.clearerFeeLovelace), placed)}>Place order</button>
            </div>
            {quote && (
              <p className="note" style={{ marginTop: 10 }}>
                {quote.expectedOut !== null
                  ? <>Next batch estimate: about {fmt(quote.expectedOut)} {outToken}. </>
                  : <>This order doesn’t fit the next batch under the breaker, so it would wait. </>}
                Lowest the breaker allows in one window: {fmt(quote.worstCaseOut)} {outToken}.{" "}
                <button className="btn secondary" onClick={() => setForm({ ...form, minOut: (Number(quote.worstCaseOut) / 1e6).toString() })}>Use as minimum</button>
              </p>
            )}
          </>
        )}
        {wallet && c && dep && (
          <div className="herd-box">
            <h3>Simulate a herd</h3>
            <p className="sub">Act as {HERD_N} AI agents: place {HERD_N} sell orders in one transaction, all in the same window. Watch them clear together at one price, with the breaker and cooldown enforced by the contract. These demo orders accept any price.</p>
            <div className="controls">
              <label className="field">ADA per agent
                <input value={herdAda} onChange={(e) => setHerdAda(e.target.value)} inputMode="decimal" />
              </label>
              <button className="btn" disabled={busy} onClick={() => run(`${HERD_N} agent orders placed`, () => {
                const now0 = Date.now();
                return c.herd.placeOrders(dep.pool, Array.from({ length: HERD_N }, (_, i) => ({
                  side: "SellA" as const,
                  amountIn: BigInt(Math.round(Number(herdAda) * 1e6)),
                  minOut: 1n,
                  deadline: now0 + 60 * 60_000,
                  submittedAt: now0 + i,
                })), pool?.params.clearerFeeLovelace);
              }, placed)}>Release the herd</button>
            </div>
          </div>
        )}
        {msg && <p className="note" style={{ marginTop: 10 }}>{msg.text}{msg.tx && <> · <a href={scan(msg.tx)} target="_blank" rel="noreferrer">view transaction</a></>}</p>}
      </div>

      <div className="card">
        <h2>Waiting orders ({live.length})</h2>
        {live.length > 0 && (
          <div className="controls" style={{ marginBottom: 12 }}>
            <button className="btn" disabled={busy || !wallet || wait > 0} onClick={() => run("Batch sent", clearBatch)}>Clear this batch</button>
            <span className="note">{!wallet ? "Connect a wallet above to clear it." : wait > 0 ? `Opens in ${wait} s (${pool?.cooling ? "cooldown" : "window"}).` : `Anyone can clear. You earn ${pool ? fmt(pool.params.clearerFeeLovelace) : "0.3"} ADA per order, minus the network fee.`}</span>
          </div>
        )}
        {cleared && <p className="note">Last batch you built: {cleared}</p>}
        <table>
          <thead><tr><th>Side</th><th>Amount</th><th>Min out</th><th>Deadline</th><th></th></tr></thead>
          <tbody>
            {[...orders].sort((a, b) => a.submittedAt - b.submittedAt).map((o) => (
              <tr key={o.utxo.input.txHash + o.utxo.input.outputIndex}>
                <td>{o.side === "SellA" ? "Sell ADA" : "Buy ADA"}</td>
                <td>{fmt(o.amountIn)}</td>
                <td>{fmt(o.minOut)}</td>
                <td>{o.deadline < now ? "Expired" : new Date(o.deadline).toLocaleTimeString()}</td>
                <td>{o.ownerAddr === mine && c && dep && (
                  <button className="btn secondary" disabled={busy} onClick={() => run("Cancelled", () => c.herd.cancelOrder(dep.pool, o))}>Cancel</button>
                )}
                {o.ownerAddr !== mine && wallet && c && dep && o.deadline + 60_000 < now && (
                  <button className="btn secondary" disabled={busy} onClick={() => run("Refund sent to the owner", async () => c.herd.expireOrder(dep.pool, o, await chainTime(provider)))}>Refund owner</button>
                )}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="card">
        <h2>Recent pool transactions</h2>
        <p className="sub">Every batch clear spends the pool, so each row here is the pool’s creation or a batch the contract accepted.</p>
        {batches.length === 0 ? <p className="note">Loading…</p> : (
          <table>
            <thead><tr><th>Time</th><th>Transaction</th></tr></thead>
            <tbody>
              {batches.map((b) => (
                <tr key={b.tx}><td>{new Date(b.time).toLocaleString()}</td><td><a href={scan(b.tx)} target="_blank" rel="noreferrer"><code>{b.tx.slice(0, 16)}…</code></a></td></tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {dep && <p className="note">Settings NFT {settingsRefFor(dep.settings, network === "mainnet" ? 1 : 0).policyId.slice(0, 12)}… · pool seed {dep.pool.seed.txHash.slice(0, 12)}…#{dep.pool.seed.outputIndex}</p>}
    </>
  );
}
