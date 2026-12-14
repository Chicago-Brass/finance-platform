do $migration$
declare
  definition text := pg_get_functiondef('ledger_private.dispatch_inventory_commitments(timestamptz)'::regprocedure);
begin
  execute replace(replace(definition, 'run_key text :=', 'checkpoint_key text :='),
    'dispatch_inventory_commitments.run_key', 'checkpoint_key');
end;
$migration$;
