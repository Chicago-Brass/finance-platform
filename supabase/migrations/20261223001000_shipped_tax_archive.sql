-- Before images for the authorized shipment-tax conversion. No app write access.
create table ledger_private.shipped_tax_conversion_archive (
 journal_id uuid primary key, original_header jsonb not null, original_lines jsonb not null,
 archived_at timestamptz not null default now()
);
alter table ledger_private.shipped_tax_conversion_archive enable row level security;
revoke all on ledger_private.shipped_tax_conversion_archive from public,anon,authenticated,service_role;
