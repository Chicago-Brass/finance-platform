-- Activate the FIN worker's whole vendor-payment route after the worker has been deployed.
update public.ledger_rules
set enabled=true,implementation_status='fully',reversible=true,
    when_to_post='A regular sent bank or card payment covers posted AP Product purchase-order bills. Use the original payable and discount branch allocations.'
where rule_code='STK-07' and category='inventory' and retired_at is null;
