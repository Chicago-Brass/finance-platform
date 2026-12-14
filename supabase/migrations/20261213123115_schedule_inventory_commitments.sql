-- Define the confirmed-PO dispatcher. Install its cron job only on production.
create or replace function ledger_private.dispatch_inventory_commitments(p_now timestamptz default now()) returns bigint
language plpgsql security invoker set search_path='' as $$
declare
  local_day date := (p_now at time zone 'America/Chicago')::date;
  start_day date := local_day - 1;
  run_key text := 'inventory:commitments:' || start_day::text || ':' || local_day::text;
  endpoint text;
  secret text;
  request_id bigint;
begin
  if extract(hour from p_now at time zone 'America/Chicago') <> 23 then return null; end if;
  if not exists(select from public.ledger_rules where rule_code='STK-01' and active and enabled and retired_at is null) then
    return null;
  end if;
  if exists(select from public.ledger_daily_runs r
            where r.run_key=dispatch_inventory_commitments.run_key and r.state->>'inventoryDone'='true') then
    return null;
  end if;
  select decrypted_secret into endpoint from vault.decrypted_secrets where name='ledger_daily_url';
  select decrypted_secret into secret from vault.decrypted_secrets where name='ledger_webhook_secret';
  if endpoint is null or secret is null or endpoint !~ '/functions/v1/ledger-daily(\?.*)?$' then return null; end if;
  endpoint := regexp_replace(endpoint, '/ledger-daily(\?.*)?$', '/ledger-inventory?forceFunctionRegion=us-west-2');
  select net.http_post(url:=endpoint,
    headers:=jsonb_build_object('Content-Type','application/json','x-ledger-secret',secret,'x-region','us-west-2'),
    body:=jsonb_build_object('mode','sync-commitments','from',start_day::text,'to',local_day::text),
    timeout_milliseconds:=105000) into request_id;
  return request_id;
end;
$$;
revoke all on function ledger_private.dispatch_inventory_commitments(timestamptz) from public, anon, authenticated, service_role;
comment on function ledger_private.dispatch_inventory_commitments(timestamptz) is
  'Refresh confirmed standard customer purchase order commitments during the nightly production cycle.';
