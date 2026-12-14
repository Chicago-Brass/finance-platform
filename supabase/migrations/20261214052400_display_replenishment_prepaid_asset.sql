begin;

insert into public.accounts (
  code, name, account_type, subtype, normal_balance, is_bank, is_postable, active, airtable_record_id
) values (
  '006.005', 'Display Library Replenishment', 'expense', 'opex', 'debit', false, true, true, 'recbxxHeyomOIi2zq'
)
on conflict (code) do nothing;

do $check$
begin
  if not exists (
    select from public.accounts
    where code = '006.005'
      and name = 'Display Library Replenishment'
      and account_type = 'expense' and subtype = 'opex'
      and normal_balance = 'debit' and is_postable and active
      and airtable_record_id = 'recbxxHeyomOIi2zq'
  ) then
    raise exception '006.005 conflicts with the Display Library Replenishment account';
  end if;
end
$check$;

update public.accounts
set name = 'Prepaid Asset'
where code = '135.000' and name in ('Prepaid Expenses', 'Prepaid Assets');

update public.ledger_rules
set debit_label = replace(debit_label, 'Display Fixtures & Equipment (143.300)', 'Display Library Replenishment (006.005)'),
    dev_notes = replace(
      replace(
        replace(dev_notes, 'Display Fixtures & Equipment (143.300)', 'Display Library Replenishment (006.005)'),
        'Debit = 143.300 when all Related Purchase Orders', 'Debit = 006.005 when all Related Purchase Orders'
      ),
      '143.300: Display Fixtures & Equipment -> Supabase 143.300', '006.005: Display Library Replenishment -> Supabase 006.005'
    )
where rule_code = 'EXP-15';

update public.ledger_rule_lines
set account_code = '006.005', label = 'Display Library Replenishment (006.005)'
where rule_code = 'EXP-15' and side = 'debit' and account_code = '143.300';

update public.ledger_rules
set trigger_name = case rule_code
      when 'EXP-03' then 'Record a prepaid asset vendor bill'
      when 'EXP-04' then 'Amortize a prepaid asset'
      when 'EXP-17' then 'Pay a prepaid asset vendor bill'
    end,
    chart_family = replace(chart_family, 'Prepaid Expenses', 'Prepaid Asset'),
    debit_label = replace(debit_label, 'Prepaid Expenses', 'Prepaid Asset'),
    credit_label = replace(credit_label, 'Prepaid Expenses', 'Prepaid Asset'),
    fin_notes = replace(fin_notes, 'Prepaid Expenses', 'Prepaid Asset'),
    dev_notes = replace(replace(dev_notes, 'Prepaid Expenses', 'Prepaid Asset'), '135.000: Prepaid Assets ->', '135.000: Prepaid Asset ->')
where rule_code in ('EXP-03', 'EXP-04', 'EXP-17');

update public.ledger_rule_lines
set label = 'Prepaid Asset (135.000)'
where account_code = '135.000' and rule_code in ('EXP-03', 'EXP-04');

-- Serialize removal against new references. Non-selector dependencies still
-- prevent deletion through their foreign keys.
select code from public.accounts where code = '132.100' for update;

do $check$
begin
  if exists (
    select from public.accounts
    where code = '132.100' and name <> 'Vendor Deposits / PO Pre-Payments'
  ) or exists (
    select from public.account_selector_members
    where account_code = '132.100'
      and selector not in ('invoice_linked_account', 'invoice_payment_account')
  ) then
    raise exception '132.100 does not match the reviewed account and selectors';
  end if;
end
$check$;

delete from public.account_selector_members
where account_code = '132.100' and selector in ('invoice_linked_account', 'invoice_payment_account');

delete from public.accounts where code = '132.100';

commit;
