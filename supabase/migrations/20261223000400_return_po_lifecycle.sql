-- Retain the historical MTA rule for audit only. Pending inventory belongs to the Return PO.
update public.ledger_rules set active=false, enabled=false, retired_at=coalesce(retired_at,now())
 where rule_code='STK-09' and source_table='tblwb6hTGQddUcwv3';

insert into public.ledger_rules
  (rule_code,display_code,category,chart_family,sort_order,trigger_name,source_table,
   source_label,airtable_sources,debit_label,credit_label,implementation_status,reversible,active,enabled,when_to_post,dev_notes)
select code,code,'inventory','Inventory',11,title,'tbluu8xLl2sH5K6Bl','OPS Return PO','OPS Return PO and linked items',
       dr,cr,'fully',false,true,true,criteria,criteria
from (values
  ('STK-09A','Open a vendor return','131.400','004.010','Record the original cost of returned customer units once at Return PO creation. Exclude units already restocked or disposed of.'),
  ('STK-09B','Complete a vendor return','004.014','131.400','On Fully Received, clear the stored opening by branch. No vendor credit is required.'),
  ('STK-09C','Cancel an open vendor return','004.010','131.400','On cancellation, undo the opening by branch. Never cancel a completed return.')
) v(code,title,dr,cr,criteria)
on conflict (rule_code) do nothing;

insert into public.ledger_rule_lines(rule_code,side,line_order,account_code,label,is_optional)
select r.rule_code,s.side::public.balance_side,1,a.code,a.name||' ('||a.code||')',false
from public.ledger_rules r
cross join lateral (values ('debit',r.debit_label),('credit',r.credit_label)) s(side,code)
join public.accounts a on a.code=s.code
where r.rule_code in ('STK-09A','STK-09B','STK-09C')
on conflict (rule_code,side,line_order) do nothing;

update public.ledger_rule_lines
set account_code='004.014', label='Unrecovered Return Costs (004.014)'
where side='credit' and line_order=1 and
 ((rule_code='INV-08' and account_code='131.400') or (rule_code='EXP-32' and account_code='004.010'));

update public.ledger_rules r
set trigger_name=v.title, when_to_post=v.criteria, dev_notes=v.criteria, fin_notes=v.criteria,
    credit_label=case when v.code='INV-08' then 'Return recovery (004.014), rebate (004.011) or display reimbursement (143.300)' when v.code='EXP-32' then 'Unrecovered Return Costs (004.014)' else r.credit_label end
from (values
 ('INV-08','Vendor issues a credit','Record a return credit or signed AP Product Return PO credit once on its invoice date. Debit AP and credit 004.014. Use 004.011 for a linked rebate or 143.300 for display reimbursement. The Return PO clears pending inventory independently.'),
 ('PAY-11','Apply vendor credit to a bill','For a sent payment, move Credits Applied from the source credit to the fully paid bill. Debit AP on the bill and credit AP on the source. No cash or COGS.'),
 ('EXP-32','Vendor issues a direct return refund invoice','For a negative refund invoice without a prior recovery, debit AP and credit 004.014 once. Never reduce COGS again.'),
 ('PAY-13','Receive a vendor cash refund','Debit the receiving account and credit AP for the sent refund share. Settle each recovery once.')
) v(code,title,criteria)
where r.rule_code=v.code and r.retired_at is null;

do $$
begin
  if (select count(*) from public.ledger_rule_lines where rule_code in ('STK-09A','STK-09B','STK-09C')) <> 6
     or (select count(*) from public.ledger_rule_lines where rule_code in ('INV-08','EXP-32') and side='credit' and account_code='004.014') <> 2 then
    raise exception 'Unexpected return or vendor recovery account mapping';
  end if;
end $$;

create table if not exists ledger_private.return_po_events (
  po_id text primary key,
  evidence jsonb not null,
  opening_id uuid not null unique references public.journal_entries(id),
  closing_id uuid unique references public.journal_entries(id),
  check (closing_id is distinct from opening_id)
);
alter table ledger_private.return_po_events enable row level security;
revoke all on ledger_private.return_po_events from public, anon, authenticated;
grant select,insert,update on ledger_private.return_po_events to service_role;

insert into public.ledger_rule_lines(rule_code,side,line_order,account_code,label,is_optional)
values ('INV-08','credit',2,'004.011','Purchase Discounts & Rebates (004.011)',true),
       ('INV-08','credit',3,'143.300','Display Fixtures & Equipment (143.300)',true)
on conflict(rule_code,side,line_order) do nothing;
