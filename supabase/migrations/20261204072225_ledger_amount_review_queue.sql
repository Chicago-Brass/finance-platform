create table public.ledger_amount_reviews (
  source_table text not null,
  source_record_id text not null,
  rule_code text not null,
  reason text not null,
  updated_at timestamptz not null default now(),
  primary key (source_table,source_record_id,rule_code)
);
create index ledger_amount_reviews_recent on public.ledger_amount_reviews(updated_at desc,source_table,source_record_id,rule_code);
alter table public.ledger_amount_reviews enable row level security;
create policy "app users read" on public.ledger_amount_reviews
  for select to authenticated using ((select public.current_app_role()) is not null);
revoke all on public.ledger_amount_reviews from public,anon,authenticated;
grant select on public.ledger_amount_reviews to authenticated;
grant select,insert,update,delete on public.ledger_amount_reviews to service_role;
