// Create the three stakeholder access links (owner: Director). Only sha256(token) is stored; the full URLs are
// printed once, here, and never written anywhere else. Re-running creates NEW links (old ones stay valid until
// revoked with revokeAccessLink).
// Usage:
//   npx tsx --env-file=.env.local scripts/create-access-links.ts https://<app>          (DATABASE_URL, e.g. dev)
//   npx tsx --env-file=.env.local scripts/create-access-links.ts https://<app> --prod   (DATABASE_URL_PROD)
import { createAccessLink } from "../src/auth/links";
import type { Role } from "../src/contracts/trading";

const LINKS: { role: Role; label: string; familyId?: string }[] = [
  { role: "karthik", label: "Karthik (investment head)" },
  { role: "owner", label: "Owner" },
  { role: "family", label: "Family 01", familyId: "family-01" },
];

async function main() {
  const args = process.argv.slice(2);
  const prod = args.includes("--prod");
  const appUrl = (args.find((a) => !a.startsWith("--")) ?? "").replace(/\/+$/, "");
  if (!/^https?:\/\/[^\s/]+/.test(appUrl)) {
    console.error("usage: npx tsx --env-file=.env.local scripts/create-access-links.ts <APP_URL> [--prod]");
    process.exit(2);
  }
  if (prod) {
    if (!process.env.DATABASE_URL_PROD) {
      console.error("--prod given but DATABASE_URL_PROD is not set");
      process.exit(2);
    }
    process.env.DATABASE_URL = process.env.DATABASE_URL_PROD; // read lazily by src/lib/db.ts
  }
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL is not set");
    process.exit(2);
  }
  console.log(`database: ${new URL(process.env.DATABASE_URL).host} (${prod ? "PRODUCTION" : "DATABASE_URL"})`);
  for (const l of LINKS) {
    const token = await createAccessLink(l.role, l.label, l.familyId);
    console.log(`${l.role}${l.familyId ? ` (${l.familyId})` : ""}: ${appUrl}/a/${token}`);
  }
  console.log("Store these URLs somewhere safe now: they cannot be recovered (only their hashes are in the database).");
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
