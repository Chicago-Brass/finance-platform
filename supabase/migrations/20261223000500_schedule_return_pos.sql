create or replace function ledger_private.dispatch_return_pos() returns bigint
language plpgsql security invoker set search_path='' as $$
declare
  endpoint text;
  secret text;
  request_id bigint;
begin
  if (select count(*) from public.ledger_rules where rule_code in ('STK-09A','STK-09B','STK-09C') and active and enabled and retired_at is null) <> 3 then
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
    body:=jsonb_build_object('mode','return-po-sync','dryRun',false),
    timeout_milliseconds:=115000) into request_id;
  return request_id;
end;
$$;
revoke all on function ledger_private.dispatch_return_pos() from public, anon, authenticated, service_role;

comment on function ledger_private.dispatch_return_pos() is
  'Use the production webhook to check Return PO openings, completions and cancellations.';

-- Only production has the matching dispatcher endpoint. Run once an hour.
do $job$
begin
  if exists (select from vault.decrypted_secrets where name='ledger_daily_url'
      and decrypted_secret like 'https://inzobaubbikyiekcfarj.supabase.co/functions/v1/ledger-daily%') then
    perform cron.schedule('ledger-return-pos','17 * * * *','select ledger_private.dispatch_return_pos()');
  end if;
end $job$;
