-- A fresh catalog must match the installed worker's write capability.
update public.ledger_rules
set enabled=false
where category='inventory' and implementation_status='partial';
