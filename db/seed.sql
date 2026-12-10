-- Seed data (idempotent). Priors are DOCUMENTED ASSUMPTIONS from docs/STRATEGY.md §3, not measured facts.

insert into news_sources (id, name, kind, prior_alpha, prior_beta, alpha, beta, credibility) values
  ('edgar:8-K',              'SEC EDGAR 8-K filings',             'filing',     6, 4, 6, 4, 0.6),
  ('prnewswire:release',     'PR Newswire company releases',      'newswire',   5, 5, 5, 5, 0.5),
  ('alpaca:press_release',   'Alpaca News — press releases',      'aggregator', 5, 5, 5, 5, 0.5),
  ('alpaca:staff',           'Alpaca News — staff/analyst',       'aggregator', 4, 5, 4, 5, 0.444444),
  ('nasdaq:halts',           'Nasdaq trade halts (risk gate)',    'exchange',   1, 1, 1, 1, 0.5)
on conflict (id) do nothing;

-- 14 client families. Equal split is ILLUSTRATIVE: the brief gives no real allocation.
insert into families (id, display_name, allocation_fraction, illustrative)
select format('family-%s', lpad(i::text, 2, '0')),
       format('Family %s', lpad(i::text, 2, '0')),
       1.0 / 14,
       true
from generate_series(1, 14) as i
on conflict (id) do nothing;

insert into system_state (key, value) values
  ('entries_suspended', '{"suspended": false, "reason": null}'),
  ('pilot', '{"start_session": "2026-12-14", "end_session": "2026-12-18"}'),
  ('mail_cursor', '{"uidValidity": "", "lastUid": 0}')
on conflict (key) do nothing;
-- policy_versions v1 is inserted by `npm run db:migrate` from DEFAULT_POLICY (single source of truth in code).
