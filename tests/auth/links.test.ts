import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), connection: async () => {} }));
vi.mock("@/lib/db", () => ({
  q: vi.fn(async () => {
    throw new Error("DB must not be called in this test");
  }),
}));

import { decodeSession, encodeSession, SESSION_COOKIE } from "@/auth/session";
import { DESTINATION, generateToken, hashToken, isWellFormedToken, resolveAccessLink, sessionFromLink } from "@/auth/links";

beforeAll(() => {
  process.env.SESSION_SECRET = "test-secret-that-is-long-enough-0123456789";
});

describe("access-link tokens", () => {
  it("are 32 random bytes in base64url and unique", () => {
    const a = generateToken();
    const b = generateToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(a, "base64url")).toHaveLength(32);
    expect(a).not.toBe(b);
  });

  it("are stored only as a sha256 hash", () => {
    const t = generateToken();
    const h = hashToken(t);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(h).not.toContain(t);
  });

  it("malformed tokens are rejected before any DB lookup", async () => {
    expect(isWellFormedToken("short")).toBe(false);
    expect(isWellFormedToken("a".repeat(42) + "=")).toBe(false);
    await expect(resolveAccessLink("../../etc/passwd")).resolves.toBeNull();
  });

  it("maps link rows to sessions; revoked or broken rows give none", () => {
    expect(sessionFromLink({ role: "karthik", family_id: null, revoked_at: null })).toEqual({ role: "karthik" });
    expect(sessionFromLink({ role: "family", family_id: "family-03", revoked_at: null })).toEqual({ role: "family", familyId: "family-03" });
    expect(sessionFromLink({ role: "family", family_id: null, revoked_at: null })).toBeNull();
    expect(sessionFromLink({ role: "karthik", family_id: null, revoked_at: "2026-12-12T00:00:00Z" })).toBeNull();
    expect(sessionFromLink({ role: "admin", family_id: null, revoked_at: null })).toBeNull();
    expect(sessionFromLink(undefined)).toBeNull();
    expect(DESTINATION).toEqual({ karthik: "/karthik", owner: "/owner", family: "/family" });
  });
});

describe("session token tampering", () => {
  it("round-trips a genuine session", () => {
    expect(decodeSession(encodeSession({ role: "family", familyId: "family-01" }))).toEqual({ role: "family", familyId: "family-01" });
  });

  it("rejects an edited payload (family → karthik) with the old signature", () => {
    const [, sig] = encodeSession({ role: "family", familyId: "family-01" }).split(".");
    const forged = Buffer.from(JSON.stringify({ role: "karthik", iat: Math.floor(Date.now() / 1000) })).toString("base64url");
    expect(decodeSession(`${forged}.${sig}`)).toBeNull();
  });

  it("rejects a changed signature, a missing signature and garbage", () => {
    const tok = encodeSession({ role: "owner" });
    const [p, s] = tok.split(".");
    expect(decodeSession(`${p}.${s.slice(0, -1)}${s.endsWith("A") ? "B" : "A"}`)).toBeNull();
    expect(decodeSession(p)).toBeNull();
    expect(decodeSession("not.a-token")).toBeNull();
    expect(decodeSession(undefined)).toBeNull();
  });

  it("rejects a token signed with a different secret", () => {
    const tok = encodeSession({ role: "owner" });
    process.env.SESSION_SECRET = "another-secret-that-is-long-enough-987654321";
    expect(decodeSession(tok)).toBeNull();
    process.env.SESSION_SECRET = "test-secret-that-is-long-enough-0123456789";
  });
});

describe("/a/[token] route", () => {
  it("returns a bare 404 for an unknown token without touching the DB", async () => {
    const { GET } = await import("@/app/a/[token]/route");
    const res = await GET(new Request("https://app.test/a/bad") as never, { params: Promise.resolve({ token: "bad" }) } as never);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("Not found");
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("returns 503 (not 404) when the DB is unavailable for a well-formed token", async () => {
    const { GET } = await import("@/app/a/[token]/route");
    const token = generateToken();
    const res = await GET(new Request(`https://app.test/a/${token}`) as never, { params: Promise.resolve({ token }) } as never);
    expect(res.status).toBe(503);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("sets the signed session cookie and redirects for a valid link", async () => {
    const db = await import("@/lib/db");
    vi.mocked(db.q).mockResolvedValueOnce([{ role: "family", family_id: "family-07", revoked_at: null }] as never);
    const { GET } = await import("@/app/a/[token]/route");
    const token = generateToken();
    const res = await GET(new Request(`https://app.test/a/${token}`) as never, { params: Promise.resolve({ token }) } as never);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://app.test/family");
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain(`${SESSION_COOKIE}=`);
    expect(cookie.toLowerCase()).toContain("httponly");
    const value = decodeURIComponent(cookie.split(";")[0].split("=").slice(1).join("="));
    expect(decodeSession(value)).toEqual({ role: "family", familyId: "family-07" });
    expect(vi.mocked(db.q).mock.calls.at(-1)?.[1]).toEqual([hashToken(token)]);
  });
});
