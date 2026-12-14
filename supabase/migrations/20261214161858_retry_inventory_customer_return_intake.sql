create table if not exists ledger_private.inventory_return_retries (
  record_id text primary key check (record_id ~ '^rec[A-Za-z0-9]{14}$'),
  retry_at timestamptz not null default now()
);
alter table ledger_private.inventory_return_retries enable row level security;
revoke all on ledger_private.inventory_return_retries from public, anon, authenticated;
grant select, insert, update, delete on ledger_private.inventory_return_retries to service_role;

create or replace function ledger_private.dispatch_inventory_return_retries() returns bigint
language plpgsql security invoker set search_path='' as $$
declare
  endpoint text;
  secret text;
  request_id bigint;
begin
  if not exists(select from ledger_private.inventory_return_retries where retry_at <= now()) or
     not exists(select from public.ledger_rules where rule_code in ('STK-08','STK-09','STK-10') and enabled and active and retired_at is null) then
    return null;
  end if;
  select decrypted_secret into endpoint from vault.decrypted_secrets where name='ledger_daily_url';
  select decrypted_secret into secret from vault.decrypted_secrets where name='ledger_webhook_secret';
  if endpoint is null or secret is null or endpoint !~ '/functions/v1/ledger-daily(\?.*)?$' then return null; end if;
  endpoint := regexp_replace(endpoint, '/ledger-daily(\?.*)?$', '/ledger-inventory?forceFunctionRegion=us-west-2');
  select net.http_post(url:=endpoint,
    headers:=jsonb_build_object('Content-Type','application/json','x-ledger-secret',secret,'x-region','us-west-2'),
    body:=jsonb_build_object('mode','customer-return-retries'),
    timeout_milliseconds:=105000) into request_id;
  return request_id;
end;
$$;
revoke all on function ledger_private.dispatch_inventory_return_retries() from public, anon, authenticated, service_role;
