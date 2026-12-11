// In-memory stand-in for the handful of SQL statements the news/intel/learning modules issue.
// It is a TEST DOUBLE: it mimics the semantics we rely on (unique keys, on-conflict-do-nothing, returning ids),
// not Postgres. Unknown statements throw so a test can never pass by silently ignoring a query.
import { randomUUID } from "node:crypto";
import type { Query } from "@/news/sources";

type Row = Record<string, unknown>;

export class FakeDb {
  sources = new Map<string, Row>();
  events: Row[] = [];
  assessments: Row[] = [];
  usage: Row[] = [];
  state = new Map<string, { value: unknown; updated_at: string }>();
  positions = new Map<string, Row>();
  history: Row[] = [];
  calls: { text: string; params: unknown[] }[] = [];

  query: Query = async <T,>(text: string, params: unknown[] = []): Promise<T[]> => {
    this.calls.push({ text, params });
    return this.exec(text.replace(/\s+/g, " ").trim(), params) as T[];
  };

  private exec(sql: string, p: unknown[]): Row[] {
    if (sql.startsWith("insert into news_sources")) {
      if (!this.sources.has(p[0] as string))
        this.sources.set(p[0] as string, { id: p[0], alpha: p[3], beta: p[4], credibility: p[5], sample_size: 0 });
      return [];
    }
    if (sql.startsWith("select id, dedupe_key, headline, symbols, published_at from news_events")) {
      const lo = Date.parse(p[0] as string);
      const hi = Date.parse(p[1] as string);
      return this.events.filter((e) => {
        const t = Date.parse(e.published_at as string);
        return t >= lo && t <= hi;
      });
    }
    if (sql.startsWith("insert into news_events")) {
      if (this.events.some((e) => e.source_id === p[0] && e.external_id === p[1])) return [];
      const id = randomUUID();
      this.events.push({
        id, source_id: p[0], external_id: p[1], canonical_url: p[2], headline: p[3], summary: p[4], body_excerpt: p[5],
        published_at: p[6], symbols: p[8], items: p[11], dedupe_key: p[12], raw: JSON.parse(p[13] as string),
      });
      return [{ id }];
    }
    if (sql.startsWith("select id, evidence_verified, injection_suspected, rejected_reason from event_assessments")) {
      return this.assessments.filter((a) => a.news_event_id === p[0] && a.prompt_version === p[1]).slice(0, 1);
    }
    if (sql.startsWith("insert into event_assessments")) {
      const id = randomUUID();
      const cols = ["news_event_id", "symbol", "model", "prompt_version", "category", "direction", "materiality",
        "direction_confidence", "mechanism", "evidence_quote", "evidence_verified", "injection_suspected", "rejected_reason", "ai_usage_id"];
      const row: Row = { id };
      cols.forEach((c, i) => (row[c] = p[i]));
      this.assessments.push(row);
      return [{ id }];
    }
    if (sql.startsWith("select coalesce(sum(cost_usd), 0)::text as total from ai_usage")) {
      const since = Date.parse(p[0] as string);
      const total = this.usage.filter((u) => Date.parse(u.at as string) >= since).reduce((s, u) => s + Number(u.cost_usd), 0);
      return [{ total: String(total) }];
    }
    if (sql.startsWith("select count(*)::int as n from ai_usage where purpose like 'assess:%'")) {
      const since = Date.parse(p[0] as string);
      return [{ n: this.usage.filter((u) => Date.parse(u.at as string) >= since && String(u.purpose).startsWith("assess:")).length }] as never[];
    }
    if (sql.startsWith("insert into ai_usage")) {
      const id = randomUUID();
      this.usage.push({ id, at: p[0], model: p[1], purpose: p[2], input_tokens: p[3], output_tokens: p[4], cache_read_tokens: p[5], cache_write_tokens: p[6], cost_usd: p[7], pricing_ref: p[8], request_id: p[9] });
      return [{ id }];
    }
    if (sql.startsWith("insert into system_state") && sql.includes("where system_state.updated_at <=")) {
      const cur = this.state.get(p[0] as string);
      const now = Date.parse(p[2] as string);
      if (cur && Date.parse(cur.updated_at) > now - Number(p[3]) * 1000) return [];
      this.state.set(p[0] as string, { value: JSON.parse(p[1] as string), updated_at: p[2] as string });
      return [{ key: p[0] }];
    }
    if (sql.startsWith("insert into system_state")) {
      this.state.set(p[0] as string, { value: JSON.parse(p[1] as string), updated_at: p[2] as string });
      return [];
    }
    if (sql.startsWith("select value from system_state")) {
      const cur = this.state.get(p[0] as string);
      return cur ? [{ value: cur.value }] : [];
    }
    if (sql.startsWith("select id, status, source_id, entry_avg_price")) {
      const pos = this.positions.get(p[0] as string);
      return pos ? [{ ...pos }] : [];
    }
    if (sql.startsWith("select alpha, beta, credibility, sample_size from news_sources")) {
      const s = this.sources.get(p[0] as string);
      return s ? [{ ...s }] : [];
    }
    if (sql.startsWith("insert into source_credibility_history")) {
      if (this.history.some((h) => h.source_id === p[0] && h.position_id === p[1])) return [];
      const id = String(this.history.length + 1);
      this.history.push({ id, source_id: p[0], position_id: p[1], prev_score: p[2], new_score: p[3], alpha: p[4], beta: p[5], sample_size: p[6], outcome: p[7], reason: p[8] });
      return [{ id }];
    }
    if (sql.startsWith("update news_sources set alpha")) {
      const s = this.sources.get(p[0] as string)!;
      Object.assign(s, { alpha: p[1], beta: p[2], credibility: p[3], sample_size: Number(s.sample_size) + 1 });
      return [];
    }
    if (sql.startsWith("update positions set learning_applied = true")) {
      const pos = this.positions.get(p[0] as string);
      if (pos) pos.learning_applied = true;
      return [];
    }
    throw new Error(`FakeDb: unhandled SQL: ${sql.slice(0, 120)}`);
  }
}
