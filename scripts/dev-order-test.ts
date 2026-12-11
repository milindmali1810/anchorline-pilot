// End-to-end order test on the DEV paper account (owner: Director). Places REAL paper orders on the DEV account
// only: buy 1 share (marketable limit) → wait for the fill via reconcile → protective stop → market exit → flat.
// The risk engine rejects every entry before the pilot window (14 Dec), so this test hands the execution engine a
// decision explicitly marked as a DEV test. Everything after that (intents, broker orders, fills, reconcile,
// stop, exit) is the production code path.
// Usage (US market hours): npx tsx --env-file=.env.local scripts/dev-order-test.ts [SYMBOL]
// Refuses unless: DATABASE_URL is not the production host, the DEV keys are set, and the account is not PILOT.
import { AlpacaClient } from "../src/broker/alpaca";
import { exitPosition, openPosition, placeProtectiveStop, reconcile } from "../src/execution/engine";
import { q } from "../src/lib/db";
import { D } from "../src/lib/money";

const symbol = (process.argv[2] ?? "F").toUpperCase();
const env = process.env;
const host = (u?: string) => (u ? new URL(u).host : "");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (step: string, data: unknown = "") => console.log(`[${new Date().toISOString()}] ${step}`, typeof data === "string" ? data : JSON.stringify(data));

async function positionRow(id: string) {
  const r = await q<{ status: string; entry_qty: string | null; entry_avg_price: string | null; exit_avg_price: string | null; realized_pnl: string | null; stop_order_id: string | null }>(
    "select status, entry_qty::text, entry_avg_price::text, exit_avg_price::text, realized_pnl::text, stop_order_id from positions where id = $1",
    [id],
  );
  return r[0];
}

async function waitFor(client: AlpacaClient, id: string, want: string[], label: string, timeoutMs = 180_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    await reconcile(client);
    const p = await positionRow(id);
    if (p && want.includes(p.status)) return p;
    await sleep(3_000);
  }
  throw new Error(`timed out waiting for ${label} (position ${id})`);
}

async function main() {
  if (!env.DATABASE_URL || host(env.DATABASE_URL) === host(env.DATABASE_URL_PROD)) throw new Error("refusing: DATABASE_URL must be the DEV database");
  if (!env.ALPACA_DEV_KEY_ID || !env.ALPACA_DEV_SECRET_KEY) throw new Error("refusing: DEV Alpaca keys are not set");
  const client = new AlpacaClient({ keyId: env.ALPACA_DEV_KEY_ID, secretKey: env.ALPACA_DEV_SECRET_KEY });
  const acct = await client.getAccount();
  const num = acct.accountNumber;
  if (!num || num === env.ALPACA_EXPECTED_ACCOUNT_NUMBER) throw new Error("refusing: these keys are the PILOT account");
  log("account", { account: num, cash: acct.cash, equity: acct.equity });

  const clock = await client.getClock();
  if (!clock.isOpen) throw new Error(`market closed; next open ${clock.nextOpen}`);
  const held = (await client.getPositions()).find((p) => p.symbol === symbol);
  if (held) throw new Error(`DEV account already holds ${symbol}; close it first`);

  // 1. Entry: 1 share, marketable limit (ask + 1%, so a fast open cannot leave the test order unfilled).
  const quote = await client.getLatestQuote(symbol);
  const limit = D(quote.ask).mul("1.01").toDecimalPlaces(2).toFixed(2);
  log("quote", quote);
  const now = new Date().toISOString();
  const opened = await openPosition(client, {
    proposal: { purpose: "entry", symbol, side: "buy", orderType: "limit", qty: "1", limitPrice: limit, rationale: "[DEV TEST] end-to-end order path check on the DEV paper account; not a pilot trade" },
    decision: { approved: true, checks: [{ check: "dev_order_test", passed: true, detail: `DEV account ${num}; risk engine bypassed for this test only` }], policyVersion: 1, evaluatedAt: now },
  });
  log("entry submitted", opened);
  if (!opened.positionId || !["acknowledged", "submitted"].includes(opened.submit.status)) throw new Error("entry not accepted");
  const id = opened.positionId;

  // 2. Fill → position open (reconcile pulls orders + fills from the broker).
  const filled = await waitFor(client, id, ["open"], "entry fill");
  log("entry filled", filled);

  // 3. Protective stop 3% below the fill.
  const stop = D(filled.entry_avg_price!).mul("0.97").toDecimalPlaces(2).toFixed(2);
  const st = await placeProtectiveStop(client, id, stop, { policyVersion: 1 });
  log("stop placed", st);
  const openOrders = (await client.listOrders({ status: "open" })).filter((o) => o.symbol === symbol);
  log("broker open orders", openOrders.map((o) => ({ side: o.side, type: o.type, stop: o.stopPrice, status: o.status })));

  // 4. Exit at market (cancels our stop first), then wait until closed.
  const ex = await exitPosition(client, id, "manual_flatten", { type: "market", policyVersion: 1 });
  log("exit submitted", ex);
  const closed = await waitFor(client, id, ["closed"], "exit fill");
  log("position closed", closed);

  // 5. Broker is flat in the symbol with no open orders left.
  const after = (await client.getPositions()).find((p) => p.symbol === symbol);
  const left = (await client.listOrders({ status: "open" })).filter((o) => o.symbol === symbol);
  const intents = await q("select purpose, side, order_type, qty::text, status from trade_intents where position_id = $1 order by created_at", [id]);
  const fills = await q("select side, qty::text, price::text, transaction_time::text from fills where position_id = $1 order by transaction_time", [id]);
  log("final", { flat: !after, openOrdersLeft: left.length, intents, fills });
  if (after || left.length) throw new Error("NOT flat after the test");
  console.log("DEV ORDER TEST PASSED");
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error("DEV ORDER TEST FAILED:", e instanceof Error ? e.message : e);
    process.exit(1);
  },
);
