// IMAP fetch of new inbound mail (owner: Security). Read-only: BODY.PEEK[] (imapflow `source`),
// never sets flags, never moves or deletes mail.
import { ImapFlow } from "imapflow";

export const MAX_MESSAGES_PER_POLL = 25;
export const MAX_MESSAGE_BYTES = 2_000_000; // larger messages are skipped (recorded by the caller)

export interface RawMessage {
  uid: number;
  source: Buffer | null; // null when over MAX_MESSAGE_BYTES
  size: number;
}

export interface FetchResult {
  uidValidity: string; // if this changes, UIDs were reset and the cursor must restart
  messages: RawMessage[];
}

export async function fetchNewMessages(sinceUid: number, env: Record<string, string | undefined> = process.env): Promise<FetchResult> {
  const user = env.MAIL_ADDRESS;
  const pass = env.MAIL_APP_PASSWORD;
  if (!user || !pass) throw new Error("MAIL_ADDRESS / MAIL_APP_PASSWORD not set");
  const client = new ImapFlow({ host: "imap.gmail.com", port: 993, secure: true, auth: { user, pass }, logger: false });
  await client.connect();
  try {
    const lock = await client.getMailboxLock("INBOX", { readOnly: true });
    try {
      const mailbox = client.mailbox;
      const uidValidity = mailbox ? String(mailbox.uidValidity) : "unknown";
      // First pass: uid + size only, so an oversized message is never downloaded.
      const heads: { uid: number; size: number }[] = [];
      for await (const m of client.fetch(`${sinceUid + 1}:*`, { uid: true, size: true }, { uid: true })) {
        if (m.uid > sinceUid) heads.push({ uid: m.uid, size: m.size ?? 0 }); // "n:*" can return the last message even if uid < n
      }
      heads.sort((a, b) => a.uid - b.uid);
      const messages: RawMessage[] = [];
      for (const h of heads.slice(0, MAX_MESSAGES_PER_POLL)) {
        if (h.size > MAX_MESSAGE_BYTES) {
          messages.push({ uid: h.uid, source: null, size: h.size });
          continue;
        }
        const m = await client.fetchOne(String(h.uid), { uid: true, source: true }, { uid: true });
        messages.push({ uid: h.uid, source: m && m.source ? m.source : null, size: h.size });
      }
      return { uidValidity, messages };
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => client.close());
  }
}

/** Where the inbox currently ends (no message is fetched). Used to start a fresh cursor at the end of the mailbox. */
export async function mailboxPosition(env: Record<string, string | undefined> = process.env): Promise<{ uidValidity: string; lastUid: number; exists: number }> {
  const user = env.MAIL_ADDRESS;
  const pass = env.MAIL_APP_PASSWORD;
  if (!user || !pass) throw new Error("MAIL_ADDRESS / MAIL_APP_PASSWORD not set");
  const client = new ImapFlow({ host: "imap.gmail.com", port: 993, secure: true, auth: { user, pass }, logger: false });
  await client.connect();
  try {
    const box = await client.mailboxOpen("INBOX", { readOnly: true });
    return { uidValidity: String(box.uidValidity), lastUid: Math.max(0, Number(box.uidNext) - 1), exists: box.exists };
  } finally {
    await client.logout().catch(() => client.close());
  }
}
