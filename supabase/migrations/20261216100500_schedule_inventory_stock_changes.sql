create table ledger_private.inventory_stock_checks (
  line_record_id text primary key check (line_record_id ~ '^rec[A-Za-z0-9]{14}$'),
  checked_at timestamptz not null
);
alter table ledger_private.inventory_stock_checks enable row level security;
revoke all on ledger_private.inventory_stock_checks from public, anon, authenticated;
grant select, insert, update on ledger_private.inventory_stock_checks to service_role;

create or replace function ledger_private.dispatch_inventory_stock_changes() returns bigint
language plpgsql security invoker set search_path='' as $$
declare
  endpoint text;
  secret text;
  request_id bigint;
begin
  if not exists(select from public.ledger_rules where rule_code in ('STK-05','STK-06') and active and enabled and retired_at is null) then
    return null;
  end if;
  select decrypted_secret into endpoint from vault.decrypted_secrets where name='ledger_daily_url';
  select decrypted_secret into secret from vault.decrypted_secrets where name='ledger_webhook_secret';
  if endpoint is null or secret is null or endpoint !~ '^https://inzobaubbikyiekcfarj\.supabase\.co/functions/v1/ledger-daily(\?.*)?$' then
    return null;
  end if;
  endpoint := regexp_replace(endpoint, '/ledger-daily(\?.*)?$', '/ledger-inventory?forceFunctionRegion=us-west-2');
  select net.http_post(url:=endpoint,
    headers:=jsonb_build_object('Content-Type','application/json','x-ledger-secret',secret,'x-region','us-west-2'),
    body:=jsonb_build_object('mode','sync-stock-changes'),
    timeout_milliseconds:=115000) into request_id;
  return request_id;
end;
$$;
revoke all on function ledger_private.dispatch_inventory_stock_changes() from public, anon, authenticated, service_role;

comment on function ledger_private.dispatch_inventory_stock_changes() is
  'Use the production webhook to check stock snapshots and recent approved customer order cancellations.';
