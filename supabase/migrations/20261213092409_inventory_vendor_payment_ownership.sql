update public.ledger_rules
set enabled=true,
    when_to_post='When a verified vendor bank or company-card payment settles an already posted AP Product bill.',
    implementation_status='partial'
where rule_code='STK-07' and category='inventory';
