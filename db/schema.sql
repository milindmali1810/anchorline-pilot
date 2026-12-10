-- Anchorline pilot — authoritative schema (owner: Director). Idempotent: safe to re-run.
-- Money/qty: numeric. Time: timestamptz (UTC). Append-only tables are marked; app code never UPDATEs them.

create extension if not exists pgcrypto;

-- ---------- policy (append-only versions) ----------
create table if not exists policy_versions (
  version        integer primary key,
  params         jsonb       not null,            -- validated by src/contracts/policy.ts
  source         text        not null check (source in ('default','email','system')),
  source_email_id uuid,
  reason         text        not null,
  effective_at   timestamptz not null default now(),
  created_at     timestamptz not null default now()
);

create table if not exists system_state (          -- small mutable flags (kill switch etc.)
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now()
);

-- ---------- news & intelligence ----------
create table if not exists news_sources (
  id            text primary key,                  -- e.g. 'sec_edgar_8k', 'alpaca:benzinga', 'prnewswire'
  name          text not null,
  kind          text not null check (kind in ('filing','newswire','aggregator','exchange','macro')),
  prior_alpha   numeric not null,                  -- Beta prior for predictive usefulness
  prior_beta    numeric not null,
  alpha         numeric not null,
  beta          numeric not null,
  credibility   numeric not null,                  -- bounded posterior mean used by scoring
  sample_size   integer not null default 0,
  updated_at    timestamptz not null default now()
);

create table if not exists news_events (
  id             uuid primary key default gen_random_uuid(),
  source_id      text not null references news_sources(id),
  external_id    text not null,                    -- accession no., Alpaca news id, RSS guid
  canonical_url  text not null,
  headline       text not null,
  summary        text,
  body_excerpt   text,                             -- retrieved text the LLM may quote from
  published_at   timestamptz not null,
  source_updated_at timestamptz,
  retrieved_at   timestamptz not null default now(),
  symbols        text[] not null default '{}',
  cik            text,
  form_type      text,
  items          text[] not null default '{}',
  dedupe_key     text not null,                    -- cluster key for syndicated copies
  raw            jsonb,
  unique (source_id, external_id)
);
create index if not exists news_events_published_idx on news_events (published_at desc);
create index if not exists news_events_dedupe_idx on news_events (dedupe_key);

create table if not exists event_assessments (    -- append-only
  id                   uuid primary key default gen_random_uuid(),
  news_event_id        uuid not null references news_events(id),
  symbol               text,
  model                text,
  prompt_version       text not null,
  category             text,
  direction            text check (direction in ('bullish','bearish','neutral','unclear')),
  materiality          numeric,
  direction_confidence numeric,
  mechanism            text,
  evidence_quote       text,
  evidence_verified    boolean not null default false,
  injection_suspected  boolean not null default false,
  rejected_reason      text,
  ai_usage_id          uuid,
  created_at           timestamptz not null default now()
);
create index if not exists event_assessments_event_idx on event_assessments (news_event_id);

create table if not exists candidates (            -- append-only: every scored opportunity, traded or not
  id              uuid primary key default gen_random_uuid(),
  assessment_id   uuid not null references event_assessments(id),
  symbol          text not null,
  scored_at       timestamptz not null default now(),
  factors         jsonb not null,                  -- each factor value + weight
  score           numeric not null,
  threshold       numeric not null,
  decision        text not null check (decision in ('trade','reject')),
  reject_reason   text,
  policy_version  integer not null references policy_versions(version),
  market          jsonb                            -- quote/bar snapshot used
);
create index if not exists candidates_scored_idx on candidates (scored_at desc);

-- ---------- execution ----------
create table if not exists positions (            -- one row per open→flat lifecycle
  id               uuid primary key default gen_random_uuid(),
  symbol           text not null,
  status           text not null check (status in ('opening','open','closing','closed','cancelled')),
  candidate_id     uuid references candidates(id),
  news_event_id    uuid references news_events(id),
  source_id        text references news_sources(id),
  rationale        text not null,
  policy_version   integer not null references policy_versions(version),
  entry_session    date,                           -- US/Eastern session date of first fill
  deadline_at      timestamptz,                    -- must be flat before this
  qty              numeric not null default 0,     -- current shares held (from fills)
  entry_qty        numeric not null default 0,
  entry_avg_price  numeric,
  exit_qty         numeric not null default 0,
  exit_avg_price   numeric,
  realized_pnl     numeric,
  exit_reason      text,
  stop_order_id    text,
  opened_at        timestamptz,
  closed_at        timestamptz,
  learning_applied boolean not null default false,
  created_at       timestamptz not null default now()
);
create unique index if not exists positions_one_active_per_symbol
  on positions (symbol) where status in ('opening','open','closing');

create table if not exists trade_intents (        -- persisted BEFORE any broker call
  id               uuid primary key default gen_random_uuid(),
  position_id      uuid references positions(id),
  candidate_id     uuid references candidates(id),
  symbol           text not null,
  side             text not null check (side in ('buy','sell')),
  purpose          text not null check (purpose in ('entry','exit','stop','trim','cancel_stop')),
  order_type       text not null check (order_type in ('limit','market','stop')),
  qty              numeric not null,
  limit_price      numeric,
  stop_price       numeric,
  client_order_id  text not null unique,
  rationale        text not null,
  risk_checks      jsonb not null,                 -- array of {check, passed, detail}
  risk_passed      boolean not null,
  policy_version   integer not null references policy_versions(version),
  status           text not null check (status in ('blocked','pending','submitted','unknown','acknowledged','failed')),
  error            text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create table if not exists orders (                -- mirror of Alpaca orders (broker is authoritative)
  id                text primary key,              -- Alpaca order id
  client_order_id   text not null unique,
  intent_id         uuid references trade_intents(id),
  symbol            text not null,
  side              text not null,
  type              text not null,
  time_in_force     text not null,
  qty               numeric,
  limit_price       numeric,
  stop_price        numeric,
  status            text not null,
  filled_qty        numeric not null default 0,
  filled_avg_price  numeric,
  submitted_at      timestamptz,
  broker_updated_at timestamptz,
  raw               jsonb not null,
  synced_at         timestamptz not null default now()
);

create table if not exists fills (                 -- append-only, from /v2/account/activities/FILL
  id               text primary key,               -- Alpaca activity id
  order_id         text not null,
  symbol           text not null,
  side             text not null,
  qty              numeric not null,
  price            numeric not null,
  transaction_time timestamptz not null,
  fill_type        text not null,                  -- fill | partial_fill
  position_id      uuid references positions(id),
  raw              jsonb not null
);
create index if not exists fills_order_idx on fills (order_id);

create table if not exists portfolio_snapshots (   -- append-only
  id                 bigserial primary key,
  taken_at           timestamptz not null default now(),
  equity             numeric not null,
  cash               numeric not null,
  long_market_value  numeric not null,
  last_equity        numeric,                       -- broker's prior-close equity
  open_positions     integer not null,
  raw                jsonb not null
);
create index if not exists portfolio_snapshots_taken_idx on portfolio_snapshots (taken_at desc);

-- ---------- learning ----------
create table if not exists source_credibility_history (  -- append-only
  id           bigserial primary key,
  source_id    text not null references news_sources(id),
  position_id  uuid not null references positions(id),
  prev_score   numeric not null,
  new_score    numeric not null,
  alpha        numeric not null,
  beta         numeric not null,
  sample_size  integer not null,
  outcome      numeric not null,                   -- in [0,1]
  reason       text not null,
  created_at   timestamptz not null default now(),
  unique (source_id, position_id)                  -- one update per source per trade
);

-- ---------- email ----------
create table if not exists inbound_emails (
  id              uuid primary key default gen_random_uuid(),
  message_id      text not null unique,
  imap_uid        bigint,
  from_addr       text,
  subject         text,
  sent_at         timestamptz,
  received_at     timestamptz not null default now(),
  auth            jsonb not null,                  -- parsed Authentication-Results + verdict
  authenticated   boolean not null,
  body_text       text,                            -- new content only (quotes stripped)
  status          text not null check (status in ('quarantined','ignored','applied','rejected','clarification_requested','error')),
  decision        jsonb,                           -- interpreted change, validation, reasons
  policy_version  integer references policy_versions(version),
  processed_at    timestamptz
);

create table if not exists outbound_emails (
  id                  uuid primary key default gen_random_uuid(),
  kind                text not null check (kind in ('daily_report','policy_ack','final_report','alert','clarification','ignored')),
  idempotency_key     text not null unique,        -- e.g. daily_report:2026-12-14
  to_addr             text not null,
  subject             text not null,
  body_text           text not null,
  body_html           text,
  status              text not null check (status in ('pending','sent','failed')),
  provider_message_id text,
  provider_response   text,
  attempts            integer not null default 0,
  last_error          text,
  created_at          timestamptz not null default now(),
  sent_at             timestamptz
);

-- ---------- operations ----------
create table if not exists job_leases (
  job        text primary key,
  holder     text not null,
  expires_at timestamptz not null
);

create table if not exists job_runs (
  id          bigserial primary key,
  job         text not null,
  trigger     text not null,                       -- scheduler | backup | manual
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  status      text not null check (status in ('running','ok','skipped','error')),
  detail      jsonb
);
create index if not exists job_runs_started_idx on job_runs (job, started_at desc);

create table if not exists ai_usage (              -- append-only, one row per API call
  id                 uuid primary key default gen_random_uuid(),
  at                 timestamptz not null default now(),
  model              text not null,
  purpose            text not null,
  input_tokens       integer not null,
  output_tokens      integer not null,
  cache_read_tokens  integer not null default 0,
  cache_write_tokens integer not null default 0,
  cost_usd           numeric not null,
  pricing_ref        text not null,                -- where the per-token price came from
  request_id         text
);

create table if not exists cost_entries (           -- non-AI costs, explicitly classified
  id          bigserial primary key,
  day         date not null,
  category    text not null,                       -- hosting | database | email | market_data | news
  amount_usd  numeric,                             -- null = unknown (never silently zero)
  basis       text not null check (basis in ('billed','measured','estimate','free_tier_confirmed','unknown')),
  note        text not null,
  unique (day, category)
);

create table if not exists incidents (
  id          bigserial primary key,
  at          timestamptz not null default now(),
  severity    text not null check (severity in ('critical','high','medium','low')),
  kind        text not null,
  message     text not null,
  detail      jsonb,
  resolved_at timestamptz
);

-- ---------- stakeholders ----------
create table if not exists families (
  id                  text primary key,            -- 'family-01' .. 'family-14'
  display_name        text not null,
  allocation_fraction numeric not null,
  illustrative        boolean not null default true
);

create table if not exists access_links (
  token_hash  text primary key,                    -- sha256 of the token; token itself never stored
  role        text not null check (role in ('karthik','owner','family')),
  family_id   text references families(id),
  label       text not null,
  created_at  timestamptz not null default now(),
  revoked_at  timestamptz
);

-- Contract change (AI request, 2026-12-11): assess each event once per prompt version.
create unique index if not exists event_assessments_event_prompt_uq
  on event_assessments (news_event_id, prompt_version);
-- Contract change (AI request): link a syndicated copy to the first copy of its cluster.
alter table news_events add column if not exists duplicate_of uuid references news_events(id);

-- Contract change (Security request, 2026-12-11): outbound kinds for clarification + ignored acks.
alter table outbound_emails drop constraint if exists outbound_emails_kind_check;
alter table outbound_emails add constraint outbound_emails_kind_check
  check (kind in ('daily_report','policy_ack','final_report','alert','clarification','ignored'));
-- cost_entries.day is an IST calendar date (src/costs, src/mail/report).
