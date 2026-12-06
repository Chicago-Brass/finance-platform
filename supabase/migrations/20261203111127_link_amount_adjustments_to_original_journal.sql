set local lock_timeout = '5s';

alter table public.journal_entries
  add column adjusts_entry_id uuid references public.journal_entries (id),
  add constraint journal_entries_valid_adjustment_link check (
    (adjusts_entry_id is null or (reverses_entry_id is null and adjusts_entry_id <> id))
    and (reverses_entry_id is not null or source_entry_key not like 'amount-adjustment:%' or adjusts_entry_id is not null)
  );

-- The deployed amount adjustment writer already embeds the original journal ID in its key.
create function ledger_private.set_amount_adjustment_original() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.adjusts_entry_id := substring(new.source_entry_key from
    '^amount-adjustment:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):')::uuid;
  return new;
end;
$$;

create trigger journal_amount_adjustment_link
  before insert on public.journal_entries
  for each row
  when (new.reverses_entry_id is null and new.source_entry_key like 'amount-adjustment:%')
  execute function ledger_private.set_amount_adjustment_original();

create index journal_entries_adjusts_entry_id_idx
  on public.journal_entries (adjusts_entry_id)
  where adjusts_entry_id is not null;

comment on column public.journal_entries.adjusts_entry_id is
  'Original journal for an amount adjustment. Multiple adjustments can reference the same original journal.';
