-- Prospective catalog only. Historical journals require a separate reconciled cutover.
insert into public.ledger_rule_lines (rule_code,side,line_order,account_code,label,is_optional)
select r.rule_code, case when r.rule_code='EXP-33' then 'debit' else 'credit' end::public.balance_side,
       s.n + case r.rule_code when 'INV-12' then 1 when 'INV-15' then 3 else 0 end,
       a.code, a.name || ' (' || a.code || ')', r.rule_code <> 'EXP-33' or s.n > 1
from public.ledger_rules r
cross join (values (1,'212.100'),(2,'212.200'),(3,'212.300')) s(n,code)
join public.accounts a on a.code=s.code
where r.rule_code in ('INV-12','INV-15','EXP-33')
on conflict (rule_code,side,line_order) do update
set account_code=excluded.account_code, account_selector=null, label=excluded.label, is_optional=excluded.is_optional;

with routing(code, label, mapping, accounts) as (values
 ('INV-12','Customer Deposits (221.100) and applicable Sales Tax Payable (212.100, 212.200, 212.300)',
  'On Invoice Date debit 121.100 for Invoice Amount. Credit the entire eligible tax once and the remainder to 221.100. Freight and coordination stay in deposits until shipment. Use the transaction securing branch.',
  'Read Total Sales Tax from the linked transaction rollup. Transactions.States & Sales Tax Rates determines IL 212.100, WI 212.200 or MN 212.300. No tax split outside these states.'),
 ('INV-15','Product Revenue (004.001), Coordination (004.002), Freight (004.003) and applicable Sales Tax Payable (212.100, 212.200, 212.300)',
  'On Invoice Date debit 121.100 for Invoice Amount. The first eligible full invoice splits sales tax, freight and positive coordination. Credit remaining product to 004.001. Balance invoices credit only 004.001. Use the transaction securing branch.',
  'Freight 004.003 and coordination 004.002. Read Total Sales Tax from the transaction rollup. Transactions.States & Sales Tax Rates determines IL 212.100, WI 212.200 or MN 212.300. No tax split outside these states.'),
 ('INV-14',null,
  'On Ship Out Date debit 221.100 up to the remaining deposit after sales tax. Release freight and positive coordination on the first positive shipment. Use the funding invoice securing branch. Preserve pre-2026 opening treatment.',
  'Credit product 004.001, coordination 004.002 and freight 004.003. Never release sales tax into revenue.'),
 ('EXP-33','State Sales Tax Payable (IL 212.100, WI 212.200, MN 212.300)',
  'On Invoice Date debit the state liability and credit 211.100 for Invoice Amount minus signed Discount Lines Total. Use the invoice branch then the state branch.',
  'IL 212.100 or 007.008 maps to 212.100. WI 212.200 or 007.009 maps to 212.200. MN 212.300 or 007.010 maps to 212.300.'))
update public.ledger_rules r
set debit_label=case when code='EXP-33' then label else debit_label end,
    credit_label=case when code in ('INV-12','INV-15') then label else credit_label end,
    dev_notes=regexp_replace(regexp_replace(
      case when label is null then dev_notes else regexp_replace(dev_notes,
        case when code='EXP-33' then '\[Debit\][^[]*' else '\[Credit\][^[]*' end,
        case when code='EXP-33' then '[Debit]' else '[Credit]' end || chr(10) || label || chr(10) || chr(10)) end,
      '\[Field Mapping\][^[]*','[Field Mapping]' || chr(10) || mapping || chr(10) || chr(10)),
      '\[Account Mapping\][^[]*','[Account Mapping]' || chr(10) || accounts || chr(10) || chr(10))
from routing where r.rule_code=code;
