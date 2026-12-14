-- Publish only the Schedule return and dedicated OPS count rules.
update public.ledger_rules
set enabled = true,
    reversible = true,
    implementation_status = 'fully'
where (source_table = 'tblwb6hTGQddUcwv3' and rule_code in ('STK-08','STK-09','STK-10'))
   or (source_table = 'tblWJa1fBZ5N3Gr2R' and rule_code in ('STK-12A','STK-12B'));
