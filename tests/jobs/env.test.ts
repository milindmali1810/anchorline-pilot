import { describe, expect, it } from "vitest";
import type { AccountState } from "@/contracts/trading";
import type { AlpacaClient, ClientOptions } from "@/broker/alpaca";
import { CredentialsMissingError, brokerConfig, connectBroker, devRunProblems } from "@/jobs/env";

const PILOT = { ALPACA_KEY_ID: "PK-PILOT", ALPACA_SECRET_KEY: "pilot-secret", ALPACA_EXPECTED_ACCOUNT_NUMBER: "PA-PILOT" };
const DEV = { ALPACA_DEV_KEY_ID: "PK-DEV", ALPACA_DEV_SECRET_KEY: "dev-secret" };

function account(accountNumber: string, status = "ACTIVE"): AccountState {
  return {
    accountNumber,
    status,
    tradingBlocked: false,
    accountBlocked: false,
    shortingEnabled: false,
    multiplier: "1",
    equity: "100000",
    lastEquity: "100000",
    cash: "100000",
    longMarketValue: "0",
    fetchedAt: "2026-12-11T00:00:00Z",
  };
}

/** Records the keys the client was built with; getAccount answers per key id. */
function factory(accounts: Record<string, AccountState>) {
  const built: ClientOptions[] = [];
  const make = (o: ClientOptions) => {
    built.push(o);
    return { getAccount: async () => accounts[o.keyId] } as unknown as AlpacaClient;
  };
  return { built, make };
}

describe("broker credentials by environment", () => {
  it("production uses the PILOT keys and verifies the pinned account", async () => {
    const f = factory({ "PK-PILOT": account("PA-PILOT") });
    const s = await connectBroker({ VERCEL_ENV: "production", ...PILOT, ...DEV }, f.make);
    expect(f.built.map((b) => b.keyId)).toEqual(["PK-PILOT"]);
    expect(s).toMatchObject({ mode: "pilot", expectedAccountNumber: "PA-PILOT" });
  });

  it("production refuses an account that is not the pinned one", async () => {
    const f = factory({ "PK-PILOT": account("PA-SOMEONE-ELSE") });
    await expect(connectBroker({ VERCEL_ENV: "production", ...PILOT }, f.make)).rejects.toThrow(/mismatch/);
  });

  it("production without the pinned account number is 'credentials missing'", () => {
    expect(() => brokerConfig({ VERCEL_ENV: "production", ALPACA_KEY_ID: "k", ALPACA_SECRET_KEY: "s" })).toThrow(CredentialsMissingError);
  });

  it("outside production the pilot keys are NEVER used, even when they are the only keys present", async () => {
    for (const VERCEL_ENV of [undefined, "preview", "development"]) {
      const f = factory({ "PK-PILOT": account("PA-PILOT") });
      await expect(connectBroker({ VERCEL_ENV, ...PILOT }, f.make)).rejects.toThrow(CredentialsMissingError);
      expect(f.built).toEqual([]);
    }
  });

  it("outside production the DEV keys are used and the dev account must not be the pilot account", async () => {
    const ok = factory({ "PK-DEV": account("PA-DEV") });
    const s = await connectBroker({ VERCEL_ENV: "preview", ...PILOT, ...DEV }, ok.make);
    expect(ok.built.map((b) => b.keyId)).toEqual(["PK-DEV"]);
    expect(s).toMatchObject({ mode: "dev", expectedAccountNumber: "PA-DEV" });

    const clash = factory({ "PK-DEV": account("PA-PILOT") });
    await expect(connectBroker({ ...PILOT, ...DEV }, clash.make)).rejects.toThrow(/PILOT account/);
  });
});

describe("dev dry-run preflight", () => {
  const dbs = { DATABASE_URL: "postgresql://u:p@ep-dev-1.neon.tech/db", DATABASE_URL_PROD: "postgresql://u:p@ep-main-2.neon.tech/db" };

  it("passes with a non-production database host and the dev keys", () => {
    expect(devRunProblems({ ...dbs, ...DEV })).toEqual([]);
  });

  it("refuses the production database, a missing prod URL, missing dev keys, or VERCEL_ENV=production", () => {
    expect(devRunProblems({ ...DEV, DATABASE_URL: dbs.DATABASE_URL_PROD, DATABASE_URL_PROD: dbs.DATABASE_URL_PROD })).toContain(
      "DATABASE_URL points at the production database host",
    );
    expect(devRunProblems({ ...DEV, DATABASE_URL: dbs.DATABASE_URL }).join()).toMatch(/DATABASE_URL_PROD missing/);
    expect(devRunProblems({ ...dbs, ...PILOT }).join()).toMatch(/ALPACA_DEV_KEY_ID/);
    expect(devRunProblems({ ...dbs, ...DEV, VERCEL_ENV: "production" }).join()).toMatch(/production/);
  });
});
