// Synthetic RFC 822 fixtures for tests. FIXTURE DATA — not real mail.
export const NOW = new Date("2026-12-15T10:00:00Z");
export const AUTH_SENDER = "squad_1@pg27.mesaschool.co";

export const googleAR = (dkim = "pass header.i=@pg27.mesaschool.co header.s=google header.b=AbCdEf12", extra = "") =>
  `mx.google.com;\r\n       dkim=${dkim};\r\n       spf=pass (google.com: domain of ${AUTH_SENDER} designates 209.85.220.41 as permitted sender) smtp.mailfrom=${AUTH_SENDER};\r\n       dmarc=pass (p=NONE sp=NONE dis=NONE) header.from=pg27.mesaschool.co${extra}`;

export interface MailOpts {
  from?: string;
  fromHeaders?: string[];
  ar?: string[]; // Authentication-Results values, top first, placed where Gmail puts them
  belowAr?: string[]; // extra Authentication-Results headers placed lower (e.g. attacker-supplied)
  arc?: string;
  date?: string | null;
  messageId?: string | null;
  subject?: string;
  body?: string;
  mime?: string; // full MIME body incl. Content-Type header lines (overrides body)
}

export function rawEmail(o: MailOpts = {}): string {
  const H: string[] = [];
  H.push("Delivered-To: anchorline.pilot@gmail.com");
  H.push("Received: by 2002:a05:6a10:1234 with SMTP id abc;\r\n        Tue, 15 Dec 2026 01:59:00 -0800 (PST)");
  if (o.arc) H.push(`ARC-Authentication-Results: i=1; ${o.arc}`);
  H.push(`Return-Path: <${AUTH_SENDER}>`);
  for (const a of o.ar ?? [googleAR()]) H.push(`Authentication-Results: ${a}`);
  H.push("DKIM-Signature: v=1; a=rsa-sha256; c=relaxed/relaxed; d=pg27.mesaschool.co; s=google; h=from:date:message-id:subject:to; bh=xyz=; b=abc=");
  for (const a of o.belowAr ?? []) H.push(`Authentication-Results: ${a}`);
  H.push("MIME-Version: 1.0");
  for (const f of o.fromHeaders ?? [o.from ?? `Karthik Anand <${AUTH_SENDER}>`]) H.push(`From: ${f}`);
  if (o.date !== null) H.push(`Date: ${o.date ?? "Tue, 15 Dec 2026 15:28:00 +0530"}`);
  if (o.messageId !== null) H.push(`Message-ID: ${o.messageId ?? "<CAF1234abcd@mail.gmail.com>"}`);
  H.push(`Subject: ${o.subject ?? "Pilot condition change"}`);
  H.push("To: anchorline.pilot@gmail.com");
  const body = o.mime ?? `Content-Type: text/plain; charset="UTF-8"\r\n\r\n${(o.body ?? "Please reduce the maximum position size to 5%.").replace(/\n/g, "\r\n")}\r\n`;
  return H.join("\r\n") + "\r\n" + body;
}
