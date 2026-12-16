// Local audit only. Read private JSON from stdin and emit decisions without posting or saving snapshots.
import { readFileSync } from 'node:fs';
import { planReturnMovement } from '../../supabase/functions/ledger-inventory/return-stock.ts';

const { date, rows } = JSON.parse(readFileSync(0, 'utf8'));
const counts = new Map();
for (const { source, line } of rows) {
  for (const id of [source.mta, line.id]) counts.set(id, (counts.get(id) ?? 0) + 1);
}
const results = rows.map(({ source, line, baseline, history }) => {
  const keys = { line: line.id, mta: source.mta };
  if (counts.get(source.mta) !== 1 || counts.get(line.id) !== 1)
    return { ...keys, held: 'Shared return or destination requires allocation.' };
  try {
    return { ...keys, movement: planReturnMovement(source, line, date, baseline, history) };
  } catch (error) {
    return { ...keys, held: error.message };
  }
});
console.log(JSON.stringify(results, null, 2));
