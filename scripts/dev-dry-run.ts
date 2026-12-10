// Run ONE tick locally against the DEV database and the DEV Alpaca paper account (owner: Director).
// Usage: npx tsx --env-file=.env.local scripts/dev-dry-run.ts [--no-orders] [--assess]
//   --no-orders  read paths only: every order-placing/cancelling step is replaced by a stub that reports what it
//                would have done, and the broker client's submitOrder/cancelOrder throw as a second guard.
//   --assess     let the entry pipeline (LLM assessment, scoring, risk) run on a non-pilot session. Risk still
//                rejects with pilot_window before 14 Dec, so this never places an entry. Spends a little AI budget.
// Refuses unless DATABASE_URL's host differs from DATABASE_URL_PROD's and the DEV Alpaca keys are present.
import { AlpacaClient, type BrokerOrder } from "../src/broker/alpaca";
import { devRunProblems } from "../src/jobs/env";
import { defaultTickDeps } from "../src/jobs/deps";
import { runTick, type TickDeps } from "../src/jobs/tick";
import { runJob } from "../src/jobs/runtime";

class NoOrdersClient extends AlpacaClient {
  async submitOrder(): Promise<BrokerOrder> {
    throw new Error("dev-dry-run --no-orders: submitOrder is disabled");
  }
  async cancelOrder(): Promise<void> {
    throw new Error("dev-dry-run --no-orders: cancelOrder is disabled");
  }
}

function noOrders(deps: TickDeps): TickDeps {
  const blocked = (what: string) => ({ status: "blocked" as const, clientOrderId: null, error: `dry run: would ${what}` });
  return {
    ...deps,
    placeProtectiveStop: async (_c, id, stop) => blocked(`place stop ${stop} for position ${id}`),
    exitPosition: async (_c, id, reason) => ({ status: "blocked", error: `dry run: would exit position ${id} (${reason})` }),
    cancelOpenEntries: async () => ({ cancelled: [], failed: [] }),
    openPosition: async (_c, input) => ({
      positionId: null,
      submit: blocked(`buy ${input.proposal.qty} ${input.proposal.symbol} @ ${input.proposal.limitPrice}`),
    }),
  };
}

async function main() {
  const args = process.argv.slice(2);
  const problems = devRunProblems(process.env);
  if (problems.length) {
    console.error(`refusing to run:\n - ${problems.join("\n - ")}`);
    process.exit(2);
  }
  const readOnly = args.includes("--no-orders");
  const base = defaultTickDeps({ clientFactory: readOnly ? (o) => new NoOrdersClient(o) : undefined });
  const deps = readOnly ? noOrders(base) : base;
  console.log(`dev dry run: database ${new URL(process.env.DATABASE_URL!).host}, broker DEV keys, ${readOnly ? "--no-orders" : "orders ENABLED on the DEV account"}`);
  const out = await runJob("tick", "manual", (ctx) => runTick(ctx, deps, { entriesOutsidePilot: args.includes("--assess") }), {
    leaseSeconds: 240,
  });
  console.log(JSON.stringify(out, null, 2));
  if (out.status === "error") process.exit(1);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
