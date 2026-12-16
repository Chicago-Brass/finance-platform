-- Match production for future members. Keep existing grants unchanged.
alter table public.app_users alter column can_view_maintenance set default false;

-- Keep stable rule identifiers, historical links and current enabled flags.
update public.ledger_rules r
set trigger_name = v.title, when_to_post = v.description
from (values
  ('STK-01', 'Track confirmed PO commitments through shipment',
   'Each night, track all costed units on confirmed standard POs, including unallocated units. Reduce the outstanding cost for shipped MTA quantities using Shipped Out Date, capped at the ordered quantity. Tracking only.'),
  ('STK-07', 'Pay the vendor by bank or company card',
   'Post one sent bank or company card payment when all linked product bills are posted and at least one is an inventory bill. Include display shares in the same payment and preserve branch and discount allocations.'),
  ('EXP-15', 'Record a display vendor bill',
   'Post display-only bills to Display Library Replenishment. Ordinary product bills use STK-04A/B. Separate mixed PO types before posting.'),
  ('EXP-16', 'Pay a display vendor by bank',
   'Post display-only bank payments here. Use STK-07 for payments that include an inventory bill.'),
  ('PAY-08', 'Pay a display vendor by company card',
   'Post display-only company card payments here. Use STK-07 for payments that include an inventory bill.')
) v(code,title,description)
where r.rule_code=v.code and r.retired_at is null;

update public.ledger_rules
set debit_label='Display Library Replenishment (006.005)',
    dev_notes=replace(dev_notes,'Display Library Replenishment (006.005) for Display bills. For regular purchases, Cost of Goods Sold (004.010) and Freight In (922.000).','Display Library Replenishment (006.005) for display bills. Ordinary purchases use STK-04A/B.')
where rule_code='EXP-15' and retired_at is null;
