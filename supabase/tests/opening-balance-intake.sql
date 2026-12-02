begin;

set local role service_role;
do $$
declare
  fixture_date constant date := '2026-12-30';
  batch_id uuid;
  journal_id uuid;
  posted_lines integer;
begin
  if exists (select from ledger_private.opening_balance_batches b where b.opening_date = fixture_date) then
    raise exception 'Fixture date is already in use.';
  end if;
  if has_function_privilege('authenticated', 'ledger_private.post_opening_balance_batch(uuid)', 'execute') then
    raise exception 'Opening balance posting must be restricted to the service role.';
  end if;

  batch_id := ledger_private.stage_opening_balance_line(fixture_date, 'loan', '232.100', 'credit', 125.50);
  if ledger_private.stage_opening_balance_line(fixture_date, 'loan', '232.100', 'credit', 125.50) <> batch_id then
    raise exception 'A repeated input must reuse the opening batch.';
  end if;
  begin
    perform ledger_private.post_opening_balance_batch(batch_id);
    raise exception 'Expected a credit-only batch to fail posting.';
  exception when raise_exception then
    if sqlerrm not like 'Opening balances do not balance%' then raise; end if;
  end;
  if exists (select from public.journal_entries e where e.source_table = 'opening_balance_batches' and e.source_record_id = batch_id::text) then
    raise exception 'An unbalanced batch leaked into the ledger.';
  end if;

  perform ledger_private.stage_opening_balance_line(fixture_date, 'other-opening-account', '112.100', 'debit', 125.50);
  journal_id := ledger_private.post_opening_balance_batch(batch_id);
  if ledger_private.post_opening_balance_batch(batch_id) <> journal_id then
    raise exception 'Posting a second time must return the original journal.';
  end if;
  select count(*) into posted_lines
  from public.journal_entries e join public.journal_lines l on l.entry_id = e.id
  where e.id = journal_id and e.status = 'posted' and e.entry_date = fixture_date
    and ((l.account_code = '232.100' and l.credit = 125.50 and l.debit = 0)
      or (l.account_code = '112.100' and l.debit = 125.50 and l.credit = 0));
  if posted_lines <> 2 then raise exception 'Expected two balanced posted lines.'; end if;

  begin
    perform ledger_private.stage_opening_balance_line(fixture_date, 'loan', '232.100', 'credit', 999);
    raise exception 'Expected published batch edits to fail.';
  exception when raise_exception then
    if sqlerrm <> 'The opening balance batch is already posted.' then raise; end if;
  end;
end
$$;

rollback;
