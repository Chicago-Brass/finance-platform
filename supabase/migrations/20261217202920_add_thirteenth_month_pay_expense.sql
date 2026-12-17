insert into public.accounts (code, name, account_type, subtype, normal_balance, is_bank, is_postable, active)
values ('005.103', '13th Month Pay', 'expense', 'payroll', 'debit', false, true, true)
on conflict (code) do nothing;
