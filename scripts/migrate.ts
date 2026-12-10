// Applies db/schema.sql + db/seed.sql and inserts policy v1 from DEFAULT_POLICY. Idempotent.
// Usage: npx tsx --env-file=.env.local scripts/migrate.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { withTx } from "../src/lib/db";
import { DEFAULT_POLICY, PolicyParams } from "../src/contracts/policy";

async function main() {
  const root = join(__dirname, "..");
  const schema = readFileSync(join(root, "db", "schema.sql"), "utf8");
  const seed = readFileSync(join(root, "db", "seed.sql"), "utf8");
  PolicyParams.parse(DEFAULT_POLICY); // refuse to seed an invalid default
  await withTx(async (c) => {
    await c.query(schema);
    await c.query(seed);
    await c.query(
      `insert into policy_versions (version, params, source, reason)
       values (1, $1, 'default', 'Initial pilot policy from docs/STRATEGY.md (CRO-approved defaults)')
       on conflict (version) do nothing`,
      [JSON.stringify(DEFAULT_POLICY)],
    );
  });
  const host = new URL(process.env.DATABASE_URL!).host;
  console.log(`migrated: ${host}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
