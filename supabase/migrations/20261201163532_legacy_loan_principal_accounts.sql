insert into public.accounts
  (code,name,account_type,subtype,normal_balance,is_bank,is_postable,active,airtable_record_id)
values
  ('232.200','Note Due Officers','liability','debt','credit',false,true,true,'recU1Uo2xTO9fYT96'),
  ('232.300','Note Due Prior Owners','liability','debt','credit',false,true,true,'recJtjICFaSDAaYsP')
on conflict (code) do nothing;

update public.ledger_rules
set dev_notes = concat_ws(E'\n\n', nullif(dev_notes,''),
  '[Loan repayment] For a fully paid older AP bill with a separate interest invoice, post the sole principal line to 232.100, 232.200, or 232.300 only when both invoice amounts reconcile to the same Sent Regular Payment. EXP-01 and EXP-02 handle the separate interest invoice.')
where rule_code = 'PAY-16'
  and coalesce(dev_notes,'') not like '%[Loan repayment]%';
