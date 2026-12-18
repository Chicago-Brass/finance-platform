create function ledger_private.dispatch_mta_sales_sync() returns bigint
language plpgsql security invoker set search_path = '' as $$
declare
  endpoint text;
  secret text;
  nightly boolean := extract(hour from now() at time zone 'America/Chicago') = 23;
  request_id bigint;
begin
  if not nightly and not exists (select 1 from ledger_private.mta_sales_scans where completed_at is null) then
    return null;
  end if;
  select decrypted_secret into endpoint from vault.decrypted_secrets where name = 'ledger_daily_url';
  select decrypted_secret into secret from vault.decrypted_secrets where name = 'ledger_webhook_secret';
  if secret is null or endpoint is null
    or endpoint !~ '^https://inzobaubbikyiekcfarj\.supabase\.co/functions/v1/ledger-daily(\?.*)?$' then
    return null;
  end if;
  select net.http_post(
    url := regexp_replace(endpoint, '/ledger-daily(\?.*)?$', '/ledger-mta-sales'),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-ledger-secret', secret, 'x-region', 'us-west-2'),
    body := jsonb_build_object('nightly', nightly, 'resumeOnly', not nightly),
    timeout_milliseconds := 55000
  ) into request_id;
  return request_id;
end;
$$;
revoke all on function ledger_private.dispatch_mta_sales_sync() from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from vault.decrypted_secrets where name = 'ledger_daily_url'
      and decrypted_secret ~ '^https://inzobaubbikyiekcfarj\.supabase\.co/functions/v1/ledger-daily(\?.*)?$') then
    perform cron.schedule('ledger-mta-sales-sync', '* * * * *', 'select ledger_private.dispatch_mta_sales_sync()');
  end if;
end;
$$;
