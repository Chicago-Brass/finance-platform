-- Route tax through the deposit liability until the first positive shipment.
delete from public.ledger_rule_lines
where rule_code='INV-12' and side='credit' and account_code in ('212.100','212.200','212.300');

insert into public.ledger_rule_lines (rule_code,side,line_order,account_code,label,is_optional)
select 'INV-14','credit',s.n,a.code,a.name || ' (' || a.code || ')',true
from (values (4,'212.100'),(5,'212.200'),(6,'212.300')) s(n,code)
join public.accounts a on a.code=s.code
on conflict (rule_code,side,line_order) do update
set account_code=excluded.account_code, account_selector=null, label=excluded.label, is_optional=true;

with routing(code,label,mapping,accounts) as (values
 ('INV-12','Customer Deposits (221.100)',
  'On Invoice Date debit Accounts Receivable for the gross deposit and credit Customer Deposits. Sales tax stays in Customer Deposits until shipment.',
  'Debit 121.100 and credit 221.100 for the full invoice amount.'),
 ('INV-14','Product Revenue (004.001), Coordination (004.002), Freight (004.003), and applicable Sales Tax Payable (212.100, 212.200, 212.300)',
  'On Ship Out Date release the shipped product value and first shipment charges within the gross deposit. Release freight, positive coordination and eligible tax once on the first positive shipment. Preserve pre-2026 opening treatment.',
  'Debit 221.100. Credit product 004.001, coordination 004.002, freight 004.003 and applicable state tax payable (IL 212.100, WI 212.200, MN 212.300).'))
update public.ledger_rules r set credit_label=label,
  dev_notes=regexp_replace(regexp_replace(regexp_replace(dev_notes,
    '\[Credit\][^[]*','[Credit]' || chr(10) || label || chr(10) || chr(10)),
    '\[Field Mapping\][^[]*','[Field Mapping]' || chr(10) || mapping || chr(10) || chr(10)),
    '\[Account Mapping\][^[]*','[Account Mapping]' || chr(10) || accounts || chr(10) || chr(10))
from routing where r.rule_code=code;
