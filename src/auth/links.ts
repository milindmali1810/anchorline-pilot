// Stakeholder access links (owner: Security; builds on src/auth/session.ts).
// A link is /a/<token>; the token is 32 random bytes (base64url). Only sha256(token) is stored.
import { createHash, randomBytes } from "node:crypto";
import { Role, type Session } from "@/contracts/trading";
import { q } from "@/lib/db";

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/; // 32 bytes → 43 base64url chars, no padding

export const generateToken = () => randomBytes(32).toString("base64url");
export const hashToken = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");
export const isWellFormedToken = (token: string) => TOKEN_RE.test(token);

export const DESTINATION: Record<Role, string> = { karthik: "/karthik", owner: "/owner", family: "/family" };

/** Create a link and return the token (shown once; never stored). Used by an operator script. */
export async function createAccessLink(role: Role, label: string, familyId?: string): Promise<string> {
  const r = Role.parse(role);
  if (r === "family" && !familyId) throw new Error("family links need a familyId");
  if (r !== "family" && familyId) throw new Error("only family links take a familyId");
  if (!label.trim()) throw new Error("label required");
  const token = generateToken();
  await q("insert into access_links (token_hash, role, family_id, label) values ($1, $2, $3, $4)", [
    hashToken(token),
    r,
    familyId ?? null,
    label.slice(0, 200),
  ]);
  return token;
}

/** Revoke a link by its token. Returns true if a live link was revoked. */
export async function revokeAccessLink(token: string): Promise<boolean> {
  const rows = await q("update access_links set revoked_at = now() where token_hash = $1 and revoked_at is null returning token_hash", [hashToken(token)]);
  return rows.length > 0;
}

/** Pure: turn a stored link row into a session, or null if the row is unusable. */
export function sessionFromLink(row: { role: string; family_id: string | null; revoked_at: string | Date | null } | undefined): Session | null {
  if (!row || row.revoked_at) return null;
  const role = Role.safeParse(row.role);
  if (!role.success) return null;
  if (role.data === "family") return row.family_id ? { role: "family", familyId: row.family_id } : null;
  return { role: role.data };
}

/** Look up a live (non-revoked) link. Malformed tokens never reach the DB. */
export async function resolveAccessLink(token: string): Promise<Session | null> {
  if (!isWellFormedToken(token)) return null;
  const rows = await q<{ role: string; family_id: string | null; revoked_at: string | null }>(
    "select role, family_id, revoked_at from access_links where token_hash = $1 and revoked_at is null",
    [hashToken(token)],
  );
  return sessionFromLink(rows[0]);
}
