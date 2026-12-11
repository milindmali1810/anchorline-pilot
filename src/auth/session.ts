// Stakeholder sessions (owner: Director core; Security extends in src/auth/links.ts).
// Cookie = base64url(JSON payload) + "." + HMAC-SHA256 signature. Server-side only.
import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { io } from "next/cache";
import { Role, type Session } from "@/contracts/trading";

export const SESSION_COOKIE = "al_session";
const MAX_AGE_S = 60 * 60 * 24 * 30;

function secret(): string {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error("SESSION_SECRET missing or too short");
  return s;
}

const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");
const sign = (data: string) => createHmac("sha256", secret()).update(data).digest("base64url");

export function encodeSession(s: Session): string {
  const payload = b64(JSON.stringify({ ...s, iat: Math.floor(Date.now() / 1000) }));
  return `${payload}.${sign(payload)}`;
}

export function decodeSession(token: string | undefined): Session | null {
  if (!token) return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const o = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (typeof o.iat !== "number" || Date.now() / 1000 - o.iat > MAX_AGE_S) return null;
    const role = Role.safeParse(o.role);
    if (!role.success) return null;
    if (role.data === "family" && typeof o.familyId !== "string") return null;
    return role.data === "family" ? { role: "family", familyId: o.familyId } : { role: role.data };
  } catch {
    return null;
  }
}

export async function getSession(): Promise<Session | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  await io(); // decodeSession reads the clock (expiry); keep it out of the prerendered shell (Cache Components)
  return decodeSession(token);
}

export const sessionCookieOptions = {
  httpOnly: true,
  secure: true,
  sameSite: "lax" as const,
  path: "/",
  maxAge: MAX_AGE_S,
};

/** Throws if the current session lacks one of the roles. Call at the top of every protected page/route. */
export async function requireRole(...roles: Role[]): Promise<Session> {
  const s = await getSession();
  if (!s || !roles.includes(s.role)) throw new AccessDenied();
  return s;
}

export class AccessDenied extends Error {
  constructor() {
    super("access denied");
  }
}
