-- Keep invoice rebates separate from inventory recoveries and discount lines.
update public.ledger_rules r set when_to_post=v.criteria, dev_notes=v.criteria, fin_notes=v.criteria,
  credit_label=v.credit
from (values
 ('EXP-37','Uncanceled negative AP - Credit or AP - Expenses (Non-Sales Tax) invoice linked only to 004.011. Debit AP and credit 004.011 on the invoice date. AP credits settle by application or refund. Only expense receipts use EXP-38.','Purchase Discounts & Rebates (004.011)'),
 ('INV-08','Exclude 004.011 rebates handled by EXP-37. Record a vendor return credit or negative AP Product return once on the invoice date. Debit AP and credit 004.014. Use 143.300 for display reimbursement.','Return recovery (004.014) or display reimbursement (143.300)')
) v(code,criteria,credit)
where r.rule_code=v.code and r.retired_at is null;

delete from public.ledger_rule_lines where rule_code='INV-08' and side='credit' and account_code='004.011';
