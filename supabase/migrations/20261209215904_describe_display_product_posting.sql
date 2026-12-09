update public.ledger_rules
set trigger_name = 'Record a product or display vendor bill',
    debit_label = 'Display Fixtures & Equipment (143.300) for Display; otherwise Cost of Goods Sold (004.010) and Freight In (922.000)',
    dev_notes = concat_ws(E'\n\n', nullif(dev_notes, ''),
      '[Display purchases]' || E'\n' ||
      'Use the linked FIN PO Type. Bills linked only to Display POs debit 143.300 for the gross bill and credit 211.100. Display and other POs use separate bills. Standard, return and replacement purchases keep their existing routing. Display branch follows the invoice, then its linked transaction, then the Display PO transaction when all identified branches agree.')
where rule_code = 'EXP-15'
  and position('[Display purchases]' in coalesce(dev_notes, '')) = 0;

insert into public.ledger_rule_lines (rule_code, side, line_order, account_code, label, is_optional)
values ('EXP-15', 'debit', 3, '143.300', 'Display Fixtures & Equipment (143.300)', true)
on conflict (rule_code, side, line_order) do update
set account_code = excluded.account_code,
    label = excluded.label,
    is_optional = excluded.is_optional;

update public.ledger_rules
set trigger_name = 'Record a product or display vendor bank payment',
    dev_notes = concat_ws(E'\n\n', nullif(dev_notes, ''),
      '[Display purchases]' || E'\n' ||
      'A sent bank payment covering only Display bills is labeled Display vendor bank payment. Debit 211.100 and credit the linked bank account using the existing payment amount and allocation. Mixed payments and card purchases retain their existing routing.')
where rule_code = 'EXP-16'
  and position('[Display purchases]' in coalesce(dev_notes, '')) = 0;
