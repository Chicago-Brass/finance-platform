update public.ledger_rules
set dev_notes = 'For Paychex AP non-sales-tax bills with invoice lines, use the eligible lines and keep their existing line record journal keys. Line amounts must reconcile to the invoice amount. For bills without lines, require one approved invoice account and use the invoice amount. Use the invoice date and branch for both formats.'
where rule_code = 'EXP-35';

update public.ledger_rules
set dev_notes = 'Settle the eligible Paychex share of the actual sent Regular Payment, using linked bills in either format. Use Payment Date and Account to Pay/Receive. General operating expense bill and payment rules exclude Paychex.'
where rule_code = 'EXP-36';
