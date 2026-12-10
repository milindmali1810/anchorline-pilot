// Broker client construction for jobs (owner: Director).
// Production (VERCEL_ENV=production) uses the PILOT keys and must prove it is connected to the pinned paper account.
// Everywhere else uses the DEV keys only. There is no fallback from dev to pilot keys: a missing dev key is an error.
import type { AccountState } from "@/contracts/trading";
import { AlpacaClient, verifyAccountIdentity, type ClientOptions } from "@/broker/alpaca";

export type Env = Record<string, string | undefined>;
export type BrokerMode = "pilot" | "dev";

/** Thrown when the keys this environment is allowed to use are not configured. The tick records it and skips. */
export class CredentialsMissingError extends Error {
  constructor(detail: string) {
    super(`credentials missing: ${detail}`);
    this.name = "CredentialsMissingError";
  }
}

export interface BrokerConfig {
  mode: BrokerMode;
  keyId: string;
  secretKey: string;
  /** Pinned account number (pilot). Null in dev: the dev account has no pin, but must not be the pilot account. */
  expectedAccountNumber: string | null;
}

const val = (env: Env, k: string) => env[k]?.trim() || "";

export const isProduction = (env: Env) => env.VERCEL_ENV === "production";

/** Pure: which keys this environment may use. Never returns the pilot keys outside production. */
export function brokerConfig(env: Env): BrokerConfig {
  if (isProduction(env)) {
    const keyId = val(env, "ALPACA_KEY_ID");
    const secretKey = val(env, "ALPACA_SECRET_KEY");
    const expected = val(env, "ALPACA_EXPECTED_ACCOUNT_NUMBER");
    const missing = [!keyId && "ALPACA_KEY_ID", !secretKey && "ALPACA_SECRET_KEY", !expected && "ALPACA_EXPECTED_ACCOUNT_NUMBER"].filter(Boolean);
    if (missing.length) throw new CredentialsMissingError(`${missing.join(", ")} (production)`);
    return { mode: "pilot", keyId, secretKey, expectedAccountNumber: expected };
  }
  const keyId = val(env, "ALPACA_DEV_KEY_ID");
  const secretKey = val(env, "ALPACA_DEV_SECRET_KEY");
  const missing = [!keyId && "ALPACA_DEV_KEY_ID", !secretKey && "ALPACA_DEV_SECRET_KEY"].filter(Boolean);
  if (missing.length) {
    throw new CredentialsMissingError(`${missing.join(", ")} (non-production uses the DEV paper account only; the pilot keys are never used here)`);
  }
  return { mode: "dev", keyId, secretKey, expectedAccountNumber: null };
}

const hostOf = (u: string | undefined): string | null => {
  if (!u?.trim()) return null;
  try {
    return new URL(u).host.toLowerCase();
  } catch {
    return null;
  }
};

/**
 * Pure preflight for local dry runs: [] when safe, else the reasons to refuse. Requires a database host different
 * from production's, the DEV Alpaca keys, and a non-production environment.
 */
export function devRunProblems(env: Env): string[] {
  const out: string[] = [];
  if (isProduction(env)) out.push("VERCEL_ENV=production: dry runs are local/dev only");
  const dev = hostOf(env.DATABASE_URL);
  const prod = hostOf(env.DATABASE_URL_PROD);
  if (!dev) out.push("DATABASE_URL missing or unparseable");
  if (!prod) out.push("DATABASE_URL_PROD missing or unparseable (needed to prove DATABASE_URL is not production)");
  if (dev && prod && dev === prod) out.push("DATABASE_URL points at the production database host");
  if (!val(env, "ALPACA_DEV_KEY_ID") || !val(env, "ALPACA_DEV_SECRET_KEY")) out.push("ALPACA_DEV_KEY_ID / ALPACA_DEV_SECRET_KEY missing");
  return out;
}

export interface BrokerSession {
  client: AlpacaClient;
  mode: BrokerMode;
  account: AccountState;
  /** What the risk engine's account_identity check compares against. */
  expectedAccountNumber: string;
}

export type ClientFactory = (opts: ClientOptions) => AlpacaClient;
const defaultFactory: ClientFactory = (opts) => new AlpacaClient(opts);

/**
 * Build the client and check which account it reaches. Pilot: verifyAccountIdentity (pinned number, ACTIVE,
 * not blocked). Dev: refuses if the dev keys turn out to reach the pinned pilot account.
 */
export async function connectBroker(env: Env = process.env, factory: ClientFactory = defaultFactory): Promise<BrokerSession> {
  const cfg = brokerConfig(env);
  const client = factory({ keyId: cfg.keyId, secretKey: cfg.secretKey });
  if (cfg.mode === "pilot") {
    const account = await verifyAccountIdentity(client, cfg.expectedAccountNumber!);
    return { client, mode: "pilot", account, expectedAccountNumber: cfg.expectedAccountNumber! };
  }
  const account = await client.getAccount();
  const pilot = val(env, "ALPACA_EXPECTED_ACCOUNT_NUMBER");
  if (pilot && account.accountNumber === pilot) {
    throw new Error("DEV keys reach the pinned PILOT account; refusing to run dev work against the assessed account");
  }
  return { client, mode: "dev", account, expectedAccountNumber: account.accountNumber };
}
