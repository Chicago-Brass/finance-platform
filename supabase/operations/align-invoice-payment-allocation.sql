-- Apply the reviewed invoice-share mapping without changing enablement, identities or journals.
update public.ledger_rules
set dev_notes = regexp_replace(dev_notes, E'Amount = [^\n\r]*',
 'Amount = ' || case when rule_code in ('PAY-29','PAY-13') then '-(Payments.Amount * SUM(Matching Invoices.Payment Proportion For Batch Allocation))' else 'Payments.Amount * SUM(Matching Invoices.Payment Proportion For Batch Allocation)' end, 'g'),
 updated_at = now()
where rule_code in ('EXP-02','EXP-14','EXP-16','EXP-17','EXP-27','INV-13','INV-16','INV-17','INV-18','PAY-29','PAY-08','PAY-13','PAY-20','PAY-21','PAY-23','PAY-24','PAY-27') and retired_at is null;
