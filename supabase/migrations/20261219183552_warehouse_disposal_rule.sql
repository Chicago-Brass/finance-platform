insert into public.ledger_rules
  (rule_code, display_code, category, chart_family, sort_order, trigger_name, source_table,
   source_label, airtable_sources, debit_label, credit_label, implementation_status, reversible, active, enabled)
values ('STK-11', 'STK-11', 'inventory', 'Inventory', 13, 'Dispose of on-hand warehouse stock', 'tblWJa1fBZ5N3Gr2R',
        'OPS PO Lines', 'OPS and FIN PO Lines', '009.102', '131.300', 'fully', true, true, true)
on conflict (rule_code) do nothing;

insert into public.ledger_rule_lines (rule_code, side, line_order, account_code, label, is_optional)
values ('STK-11', 'debit', 1, '009.102', 'Inventory Adjustments (009.102)', false),
       ('STK-11', 'credit', 1, '131.300', 'On-Hand Stock (131.300)', false)
on conflict (rule_code, side, line_order) do nothing;
