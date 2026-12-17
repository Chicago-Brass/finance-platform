-- Align the saved rule descriptions with the live T-Chart and deployed posting logic.
-- The catalog accepts the historical payroll expense account without changing new payout routing.

update public.ledger_rules
set debit_label = 'State Sales Tax Expense: Illinois (007.008), Wisconsin (007.009), or Minnesota (007.010)',
    dev_notes = regexp_replace(
      regexp_replace(dev_notes, '\[Debit\][^[]*', $debit$[Debit]
State Sales Tax Expense: Illinois (007.008), Wisconsin (007.009), or Minnesota (007.010)

$debit$),
      '\[Filters\][^[]*\[Field Mapping\][^[]*', $mapping$[Filters]
Active AP invoice. Vendor Type (AP) = AP - Expenses (Sales Tax).
Linked Chart of Accounts identifies exactly one supported state from either 212.100 / 007.008 (Illinois), 212.200 / 007.009 (Wisconsin), or 212.300 / 007.010 (Minnesota).

[Field Mapping]
Amount = Invoice Amount minus signed Discount Lines Total (gross before discount).
Date = Invoices.Invoice Date.
Use the invoice branch first. If blank, use Chicago for Illinois, Milwaukee for Wisconsin, or Minneapolis for Minnesota. Other populated invoice branches map to Overhead.
Debit 007.008, 007.009, or 007.010 by state and credit 211.100.

$mapping$)
where rule_code = 'EXP-33';

update public.ledger_rules
set dev_notes = regexp_replace(dev_notes, '\[Account Mapping\][^[]*', $accounts$[Account Mapping]
Illinois 212.100 or 007.008 maps to 007.008 Sales Tax Expense.
Wisconsin 212.200 or 007.009 maps to 007.009 Sales Tax Expense.
Minnesota 212.300 or 007.010 maps to 007.010 Sales Tax Expense.
Credit 211.100 Accounts Payable.
$accounts$)
where rule_code = 'EXP-33';

update public.ledger_rules
set credit_label = 'Linked payment account (Fifth Third 112.100, Nickel FIN 0747, Fidelity 112.200, AMEX 231.101, or Chase 231.102)',
    dev_notes = regexp_replace(
      regexp_replace(dev_notes, '\[Credit\][^[]*', $credit$[Credit]
Linked payment account (Fifth Third 112.100, Nickel FIN 0747, Fidelity 112.200, AMEX 231.101, or Chase 231.102)

$credit$),
      '\[Filters\][^[]*\[Field Mapping\][^[]*', $mapping$[Filters]
Sent regular payment with Cancel Payment unchecked.
Active AP invoice. Vendor Type (AP) = AP - Expenses (Sales Tax).
Linked Chart of Accounts identifies exactly one supported state from either 212.100 / 007.008 (Illinois), 212.200 / 007.009 (Wisconsin), or 212.300 / 007.010 (Minnesota).

[Field Mapping]
Amount = eligible invoice share of the actual Payment Amount.
Date = Payments.Payment Date.
Use the invoice branch first. If blank, use Chicago for Illinois, Milwaukee for Wisconsin, or Minneapolis for Minnesota. Other populated invoice branches map to Overhead.
A payment covering different branches has no single branch assignment.
Debit 211.100 and credit the linked payment account.

$mapping$)
where rule_code = 'EXP-34';

update public.ledger_rules
set dev_notes = regexp_replace(dev_notes, '\[Account Mapping\][^[]*', $accounts$[Account Mapping]
Debit 211.100 Accounts Payable.
Credit the linked payment account: Fifth Third (112.100), Nickel (FIN 0747 to Supabase 112.300), Fidelity (112.200), AMEX (231.101), or Chase (231.102).

$accounts$)
where rule_code = 'EXP-34';

update public.ledger_rules
set dev_notes = regexp_replace(dev_notes, '\[Filters\][^[]*\[Field Mapping\][^[]*', $mapping$[Filters]
Sent regular payment with Cancel Payment unchecked.
The linked active AP - Staff invoice must be Fully Paid and have a 005.103 13th Month Pay line with a Line Amount.
A qualifying line must belong to exactly one matching invoice.

[Field Mapping]
Amount = sum of matching 005.103 invoice lines by invoice. Validate the qualifying payroll invoice lines against their share of the sent payment.
Date = Payments.Payment Date.
Use invoice branch first, then employee branch. Keep Chicago, Milwaukee and Minneapolis. Map other populated branches to Overhead. Leave missing or mixed branch attribution blank.
Debit 241.300 and credit the linked payment account.

$mapping$)
where rule_code = 'EXP-23';

update public.ledger_rules
set dev_notes = regexp_replace(dev_notes, '\[Account Mapping\][^[]*(\[Notes\][^[]*)?', $accounts$[Account Mapping]
241.300 Accrued Bonus & Commission is the standard debit. Corrected historical payouts retain 005.103.
Linked payment accounts include Fifth Third (112.100), Nickel (FIN 0747 to Supabase 112.300), Fidelity (112.200), AMEX (231.101), and Chase (231.102).

[Notes]
T-Chart display code EXP-28. Finance books monthly 13th-month accruals through MAN-01 (debit 005.103, credit 241.300). The payment clears 241.300. Corrected historical payouts booked directly to 005.103 retain that account on replay and amount verification.
$accounts$)
where rule_code = 'EXP-23';

update public.ledger_rules
set dev_notes = regexp_replace(dev_notes, '\[Notes\][^[]*', $notes$[Notes]
One parent entry creates one journal containing all linked line pairs. Optional linked invoices supply reference arrays only.
For the monthly 13th-month accrual, use an approved standalone journal that debits 005.103 13th Month Pay and credits 241.300 Accrued Bonus & Commission. Use the accounting date and branch approved by Finance.
$notes$)
where rule_code = 'MAN-01';

update public.ledger_rules
set dev_notes = regexp_replace(dev_notes, '(?m)^Branch = .*$', $branch$Branch = For sales-tax discounts, use the invoice branch first, then the state identified by the linked legacy or expense account. Map Illinois to Chicago, Wisconsin to Milwaukee, and Minnesota to Minneapolis. Other populated invoice branches map to Overhead. For AP Product, allocate the Applied discount debit across the original payable branches. Include freight when vendor terms allow it or freight is the whole bill. The discount credit posts to Overhead.$branch$)
where rule_code = 'PAY-10';

insert into public.ledger_rule_lines (rule_code, side, line_order, account_code, label, is_optional)
values ('EXP-23', 'debit', 2, '005.103', '13th Month Pay (005.103) - corrected historical payouts', true)
on conflict (rule_code, side, line_order)
do update set account_code = excluded.account_code, account_selector = null,
  label = excluded.label, is_optional = excluded.is_optional;
