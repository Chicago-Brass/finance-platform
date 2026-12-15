update public.ledger_rules r
set implementation_status='fully', dev_notes=v.notes, updated_at=now()
from (values
  ('STK-05', 'OPS PO line changes and the production stock sweep check raw quantities on linked Schedule MTAs. Post the additional allocated units at their posted stock cost.'),
  ('STK-06', 'The stock sweep restores released units at their original issue cost. An approved direct cancellation requires reciprocal Airtable links and a unique posted customer bill cost.')
) v(code,notes)
where r.rule_code=v.code and r.active and r.enabled and r.retired_at is null;
