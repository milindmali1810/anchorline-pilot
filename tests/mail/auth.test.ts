import { describe, expect, it } from "vitest";
import { checkSenderAuth, extractFromAddress, parseAuthenticationResults, parseHeaders } from "@/mail/auth";
import { AUTH_SENDER, googleAR, NOW, rawEmail } from "./fixtures";

const check = (raw: string, extra: { alreadySeen?: boolean; now?: Date } = {}) =>
  checkSenderAuth({ raw, now: extra.now ?? NOW, alreadySeen: extra.alreadySeen });

describe("sender authentication — accepted", () => {
  it("accepts a legit authorised email (Gmail header.i form)", () => {
    const r = check(rawEmail());
    expect(r.reasons).toEqual([]);
    expect(r.authenticated).toBe(true);
    expect(r.from).toBe(AUTH_SENDER);
    expect(r.messageId).toBe("<CAF1234abcd@mail.gmail.com>");
    expect(r.sentAt).toBe("2026-12-15T09:58:00.000Z");
  });

  it("accepts dkim=pass with header.d", () => {
    expect(check(rawEmail({ ar: [googleAR("pass header.d=pg27.mesaschool.co header.s=google")] })).authenticated).toBe(true);
  });

  it("matches the From address case-insensitively", () => {
    expect(check(rawEmail({ from: "SQUAD_1@PG27.MESASCHOOL.CO" })).authenticated).toBe(true);
  });

  it("does not require dmarc=pass (domain publishes p=none)", () => {
    const ar = `mx.google.com; dkim=pass header.i=@pg27.mesaschool.co; spf=softfail smtp.mailfrom=${AUTH_SENDER}; dmarc=none header.from=pg27.mesaschool.co`;
    expect(check(rawEmail({ ar: [ar] })).authenticated).toBe(true);
  });
});

describe("sender authentication — rejected", () => {
  it("rejects an unauthorised sender even with valid DKIM for its own domain", () => {
    const r = check(rawEmail({ from: "Mr Anand <karthik.anand@example.com>", ar: [googleAR("pass header.i=@example.com header.s=20230601")] }));
    expect(r.authenticated).toBe(false);
    expect(r.reasons.join()).toMatch(/not the authorised sender/);
    expect(r.claimsAuthorisedSender).toBe(false);
  });

  it("rejects a spoofed From with failing DKIM and flags it as a spoof", () => {
    const r = check(rawEmail({ ar: [googleAR("fail (bad signature) header.i=@pg27.mesaschool.co")] }));
    expect(r.authenticated).toBe(false);
    expect(r.claimsAuthorisedSender).toBe(true);
    expect(r.reasons.join()).toMatch(/no dkim=pass/);
  });

  it("rejects a spoofed From with no DKIM signature at all", () => {
    const r = check(rawEmail({ ar: [`mx.google.com; spf=fail smtp.mailfrom=${AUTH_SENDER}; dmarc=fail (p=NONE) header.from=pg27.mesaschool.co`] }));
    expect(r.authenticated).toBe(false);
  });

  it("rejects a quoted display-name spoof", () => {
    const r = check(rawEmail({ from: `"${AUTH_SENDER}" <evil@x.com>` }));
    expect(r.authenticated).toBe(false);
    expect(r.from).toBe("evil@x.com");
  });

  it("rejects an unquoted display-name spoof", () => {
    const r = check(rawEmail({ from: `${AUTH_SENDER} <evil@x.com>` }));
    expect(r.authenticated).toBe(false);
    expect(r.from).toBe("evil@x.com");
  });

  it("rejects a forged pass header placed BELOW the real (failing) one", () => {
    const r = check(
      rawEmail({
        ar: [googleAR("fail header.i=@pg27.mesaschool.co")],
        belowAr: [googleAR("pass header.d=pg27.mesaschool.co")],
      }),
    );
    expect(r.authenticated).toBe(false);
    expect(r.dkim).toEqual([{ result: "fail", domain: "pg27.mesaschool.co" }]);
  });

  it("ignores a forged pass header from a different authserv-id above the real one", () => {
    const r = check(rawEmail({ ar: [`evil.example.com; dkim=pass header.d=pg27.mesaschool.co`, googleAR("fail header.i=@pg27.mesaschool.co")] }));
    expect(r.authenticated).toBe(false);
    expect(r.authservId).toBe("mx.google.com");
  });

  it("does not treat a look-alike authserv-id as Google", () => {
    const r = check(rawEmail({ ar: [`mx.google.com.evil.net; dkim=pass header.d=pg27.mesaschool.co`] }));
    expect(r.authenticated).toBe(false);
    expect(r.reasons.join()).toMatch(/no Authentication-Results header from mx.google.com/);
  });

  it("does not trust ARC-Authentication-Results", () => {
    const r = check(rawEmail({ ar: [], arc: "mx.google.com; dkim=pass header.d=pg27.mesaschool.co" }));
    expect(r.authenticated).toBe(false);
  });

  it("ignores dkim=pass hidden inside a comment", () => {
    const r = check(rawEmail({ ar: [googleAR("fail (dkim=pass header.d=pg27.mesaschool.co) header.i=@pg27.mesaschool.co")] }));
    expect(r.authenticated).toBe(false);
  });

  it("rejects dkim=pass for a different or parent domain", () => {
    expect(check(rawEmail({ ar: [googleAR("pass header.d=mesaschool.co")] })).authenticated).toBe(false);
    expect(check(rawEmail({ ar: [googleAR("pass header.d=pg27.mesaschool.co.attacker.net")] })).authenticated).toBe(false);
  });

  it("rejects a stale Date (> 48 h) and accepts 47 h", () => {
    expect(check(rawEmail({ date: "Sun, 13 Dec 2026 09:00:00 +0000" })).reasons.join()).toMatch(/48 h/);
    expect(check(rawEmail({ date: "Sun, 13 Dec 2026 11:00:00 +0000" })).authenticated).toBe(true);
  });

  it("rejects a Date more than 10 min in the future and accepts 5 min", () => {
    expect(check(rawEmail({ date: "Tue, 15 Dec 2026 10:15:00 +0000" })).reasons.join()).toMatch(/future/);
    expect(check(rawEmail({ date: "Tue, 15 Dec 2026 10:05:00 +0000" })).authenticated).toBe(true);
  });

  it("rejects a missing or unparseable Date", () => {
    expect(check(rawEmail({ date: null })).authenticated).toBe(false);
    expect(check(rawEmail({ date: "yesterday-ish" })).authenticated).toBe(false);
  });

  it("rejects a replayed Message-ID", () => {
    const r = check(rawEmail(), { alreadySeen: true });
    expect(r.authenticated).toBe(false);
    expect(r.reasons.join()).toMatch(/replay/);
  });

  it("rejects a missing Message-ID", () => {
    expect(check(rawEmail({ messageId: null })).reasons.join()).toMatch(/Message-ID/);
  });

  it("rejects two From headers and multi-address From", () => {
    expect(check(rawEmail({ fromHeaders: [AUTH_SENDER, "evil@x.com"] })).authenticated).toBe(false);
    expect(check(rawEmail({ from: `${AUTH_SENDER}, evil@x.com` })).authenticated).toBe(false);
  });

  it("rejects mail with no Authentication-Results", () => {
    expect(check(rawEmail({ ar: [] })).authenticated).toBe(false);
  });
});

describe("header parsing helpers", () => {
  it("unfolds continuation lines and keeps order", () => {
    const h = parseHeaders("A: 1\r\nB: two\r\n  parts\r\nA: 3\r\n\r\nbody: not a header");
    expect(h).toEqual([
      { name: "A", value: "1" },
      { name: "B", value: "two parts" },
      { name: "A", value: "3" },
    ]);
  });

  it("parses Authentication-Results with version and properties", () => {
    const a = parseAuthenticationResults("mx.google.com 1; dkim=pass (2048-bit key) header.d=Pg27.mesaschool.co header.s=google; spf=pass smtp.mailfrom=a@b.c");
    expect(a.authservId).toBe("mx.google.com");
    expect(a.results[0]).toEqual({ method: "dkim", result: "pass", props: { "header.d": "Pg27.mesaschool.co", "header.s": "google" } });
  });

  it("extracts addresses safely", () => {
    expect(extractFromAddress(`"Karthik (CIO)" <${AUTH_SENDER}>`)).toBe(AUTH_SENDER);
    expect(extractFromAddress(`Karthik <${AUTH_SENDER}> <evil@x.com>`)).toBeNull();
    expect(extractFromAddress(`"evil@x.com"@pg27.mesaschool.co`)).toBeNull();
    expect(extractFromAddress(`team: ${AUTH_SENDER};`)).toBeNull();
  });
});
