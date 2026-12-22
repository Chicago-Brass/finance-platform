-- EXP-04 is the display code for internal EXP-15. Internal EXP-04 is prepaid.
do $mapping$
begin
  if not exists (select 1 from public.ledger_rules where rule_code='EXP-15' and display_code='EXP-04' and retired_at is null) then
    raise exception 'Check the display bill rule identity';
  end if;
  delete from public.ledger_rule_lines where rule_code='EXP-15' and side='debit' and account_code in ('004.010','922.000');
  update public.ledger_rule_lines set line_order=1, is_optional=false
    where rule_code='EXP-15' and side='debit' and account_code='006.005';
  if (select array_agg(side::text || account_code order by side::text) from public.ledger_rule_lines where rule_code='EXP-15')
      is distinct from array['credit211.100','debit006.005'] then
    raise exception 'Check display bill accounts';
  end if;
  update public.ledger_rules set dev_notes=split_part(dev_notes,'[Operations]',1) || $notes$[Operations]
Record the full display bill once. Ordinary purchases go to STK-04A or STK-04B.

[Record]
Invoices

[Primary]
Every day at 11:00 PM America/Chicago

[Secondary]
Dashboard Sync Button
Manual Webhook (full or single record)

[Filters]
Invoices.Invoice Type = "AP"
Invoices.Vendor Type (AP) = "AP - Product"
All linked purchase orders must be Display PO.

[Field Mapping]
Amount = Invoices.Invoice Amount - Invoices.Discount Lines Total
Date = Invoices.Invoice Date
Branch = Invoice branch, then a single verified transaction branch, then the Display PO transaction branch if all agree. Otherwise leave blank.
Debit = 006.005 for the full bill when every linked PO is a Display PO.
Credit = 211.100

[Other Field Mapping]
Vendor Reference = Invoices.Linked Vendors
Client Reference = Invoices.Linked Client
Staff Reference = Invoices.Linked Staff
Transaction Reference = Invoices.Linked Transaction
PO Reference = Invoices.Related Purchase Order
State References = Invoices.States & Sales Tax Rates
Source Record Name = Invoices.Invoice ID
Client Names = Primary names of linked client records, when available
Vendor Names = Primary names of linked vendor records, when available
Reference Number = Invoices.Invoice ID (Short), when one linked invoice is identified

[Account Mapping]
006.005: Display Library Replenishment -> Supabase 006.005
211.100: Accounts Payable -> Supabase 211.100$notes$ where rule_code='EXP-15';
  update public.ledger_rules set when_to_post='Post the customer share of the vendor bill to COGS and separate billed freight. Stock uses STK-04B. Display bills use EXP-04.'
    where rule_code='STK-04A';
  update public.ledger_rules set when_to_post='Post the stock share of the vendor bill to on-hand inventory and separate billed freight. Customer goods use STK-04A. Display bills use EXP-04.'
    where rule_code='STK-04B';
  insert into public.accounts (code,name,account_type,subtype,normal_balance,is_postable,active,description)
    values ('004.014','Unrecovered Return Costs','expense','cogs','debit',true,true,'Cost of goods returned to vendors that has not been recovered through a vendor credit or refund.')
    on conflict (code) do nothing;
  if not exists (select 1 from public.accounts where code='004.014' and name='Unrecovered Return Costs' and account_type='expense' and subtype='cogs' and normal_balance='debit' and is_postable and active) then
    raise exception 'Check the unrecovered return costs account';
  end if;
end $mapping$;
