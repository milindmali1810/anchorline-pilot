import { describe, expect, it } from "vitest";
import { type TxRunner, applyOutcome, classifyOutcome, updateBeta } from "@/learning/credibility";
import { FakeDb } from "../intel/fakeDb";

describe("updateBeta", () => {
  it("a win adds to alpha and raises credibility", () => {
    const r = updateBeta({ alpha: 6, beta: 4 }, 1);
    expect(r).toMatchObject({ alpha: 7, beta: 4 });
    expect(r.credibility).toBeCloseTo(7 / 11, 10);
  });

  it("a loss adds to beta and lowers credibility", () => {
    const r = updateBeta({ alpha: 6, beta: 4 }, 0);
    expect(r).toMatchObject({ alpha: 6, beta: 5 });
    expect(r.credibility).toBeCloseTo(6 / 11, 10);
  });

  it("small samples stay within [0.2, 0.9]", () => {
    expect(updateBeta({ alpha: 1, beta: 1 }, 0).credibility).toBeCloseTo(1 / 3, 10);
    let s = { alpha: 1, beta: 1 };
    for (let i = 0; i < 5; i++) s = updateBeta(s, 0);
    expect(updateBeta(s, 0).mean).toBeLessThan(0.2);
    expect(updateBeta(s, 0).credibility).toBe(0.2);
    let w = { alpha: 1, beta: 1 };
    for (let i = 0; i < 20; i++) w = updateBeta(w, 1);
    expect(updateBeta(w, 1).credibility).toBe(0.9);
  });

  it("rejects invalid outcomes and priors", () => {
    expect(() => updateBeta({ alpha: 6, beta: 4 }, 1.5)).toThrow();
    expect(() => updateBeta({ alpha: 0, beta: 4 }, 1)).toThrow();
  });
});

describe("classifyOutcome", () => {
  it("counts slippage: a tiny gross gain that nets negative is a loss", () => {
    // 100 sh, 50.00 → 50.04: gross 4.00, slippage (50+50.04)*100*5/10000 = 5.00 → net -1.00
    expect(classifyOutcome({ entryAvgPrice: "50", exitAvgPrice: "50.04", exitQty: "100", realizedPnl: null })).toMatchObject({ outcome: 0, netPnl: "-1.00" });
    expect(classifyOutcome({ entryAvgPrice: "50", exitAvgPrice: "51", exitQty: "100", realizedPnl: null })).toMatchObject({ outcome: 1, netPnl: "94.95" });
  });

  it("requires positive r_ex at exit when it is known", () => {
    const t = { entryAvgPrice: "50", exitAvgPrice: "51", exitQty: "100", realizedPnl: "100" };
    expect(classifyOutcome({ ...t, rExAtExit: -0.002 })!.outcome).toBe(0);
    expect(classifyOutcome({ ...t, rExAtExit: 0.004 })!.outcome).toBe(1);
  });
});

function setup(pos: Record<string, unknown>) {
  const db = new FakeDb();
  db.sources.set("edgar:8-K", { id: "edgar:8-K", alpha: "6", beta: "4", credibility: "0.6", sample_size: 0 });
  db.positions.set("p1", { id: "p1", status: "closed", source_id: "edgar:8-K", entry_avg_price: "50", exit_avg_price: "51", exit_qty: "100", realized_pnl: "100", learning_applied: false, ...pos });
  const runTx: TxRunner = (fn) => fn(db.query);
  return { db, runTx };
}

describe("applyOutcome", () => {
  it("applies one Beta update per closed position and is idempotent", async () => {
    const { db, runTx } = setup({});
    const first = await applyOutcome("p1", { runTx });
    expect(first).toMatchObject({ status: "applied", outcome: 1, next: { alpha: 7, beta: 4 } });
    expect(db.sources.get("edgar:8-K")).toMatchObject({ alpha: 7, beta: 4, sample_size: 1 });
    expect(db.positions.get("p1")!.learning_applied).toBe(true);
    const again = await applyOutcome("p1", { runTx });
    expect(again.status).toBe("already_applied");
    expect(db.history).toHaveLength(1);
    expect(db.sources.get("edgar:8-K")).toMatchObject({ alpha: 7, beta: 4, sample_size: 1 });
  });

  it("a history conflict (crash between writes) is a no-op, not a second update", async () => {
    const { db, runTx } = setup({});
    db.history.push({ id: "h0", source_id: "edgar:8-K", position_id: "p1" });
    const r = await applyOutcome("p1", { runTx });
    expect(r.status).toBe("already_applied");
    expect(db.sources.get("edgar:8-K")).toMatchObject({ alpha: "6", beta: "4" });
    expect(db.positions.get("p1")!.learning_applied).toBe(true);
  });

  it("records a loss with the numbers used", async () => {
    const { db, runTx } = setup({ exit_avg_price: "49", realized_pnl: "-100" });
    const r = await applyOutcome("p1", { runTx });
    expect(r).toMatchObject({ status: "applied", outcome: 0, next: { alpha: 6, beta: 5 } });
    expect(String(db.history[0].reason)).toContain("net -104.95");
  });

  it("does nothing for open positions or positions without a source", async () => {
    const open = setup({ status: "open" });
    expect((await applyOutcome("p1", { runTx: open.runTx })).status).toBe("not_closed");
    const nosrc = setup({ source_id: null });
    expect((await applyOutcome("p1", { runTx: nosrc.runTx })).status).toBe("no_source");
    expect(open.db.history).toHaveLength(0);
    expect(nosrc.db.history).toHaveLength(0);
  });
});
