update public.ledger_rules
set dev_notes=replace(dev_notes,'Ordered or Delivered','Order or Delivered')
where rule_code='TAX-01';
