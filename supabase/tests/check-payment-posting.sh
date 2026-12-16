#!/bin/sh
set -eu

test_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
project_dir=$(CDPATH= cd -- "$test_dir/../.." && pwd)
set -- "$project_dir"/supabase/migrations/*.sql
if [ ! -f "$1" ]; then
  printf '%s\n' 'Expected ledger migrations.' >&2
  exit 1
fi
container_name="cb-ledger-payment-check-$$"
cleanup() {
  docker rm -f -v "$container_name" >/dev/null 2>&1 || true
}
trap cleanup EXIT HUP INT TERM

# Isolated disposable database: loopback-only ephemeral port, no shared volumes or project credentials.
docker run --rm -d --name "$container_name" -p 127.0.0.1::5432 \
  -e POSTGRES_PASSWORD=local-only-ledger-check \
  public.ecr.aws/supabase/postgres:17.11.0.004 \
  postgres -D /var/lib/postgresql/data -c listen_addresses='*' -c shared_preload_libraries=pg_net >/dev/null
attempt=0
until docker exec "$container_name" sh -c 'tr "\000" " " < /proc/1/cmdline | grep -q "/bin/postgres " && pg_isready -U postgres' >/dev/null 2>&1; do
  attempt=$((attempt + 1))
  if [ "$attempt" -ge 30 ]; then
    docker logs "$container_name"
    exit 1
  fi
  sleep 1
done
docker exec "$container_name" createdb -U postgres ledger_check
docker exec "$container_name" psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d ledger_check \
  -c 'create schema extensions; create extension supabase_vault; create extension pg_net with schema extensions;'
for file in "$test_dir/fixtures/supabase-platform.sql" "$@" "$project_dir/supabase/seed.sql"; do
  # Later rule migrations reference the chart before the remaining catalog is seeded.
  case "$file" in
    *20261123065202_payroll_insurance_withholding.sql)
      sed -n '/^insert into public.accounts /,/^on conflict do nothing;/{p; /^on conflict do nothing;/q;}' "$project_dir/supabase/seed.sql" |
        docker exec -i "$container_name" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d ledger_check ;;
  esac
  docker exec -i "$container_name" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d ledger_check < "$file"
done
docker exec -i "$container_name" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d ledger_check < "$test_dir/fixtures/open-periods.sql"
# Verify the retained manual capabilities before proving the Edge writer does not call them.
docker exec -i "$container_name" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d ledger_check < "$test_dir/fixtures/reference-array-capabilities.sql"
# Prove the Edge code writes tables directly; the existing financial trigger guards remain active.
docker exec "$container_name" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d ledger_check \
  -c 'drop function public.create_journal_entry(jsonb,jsonb,boolean); drop function public.reverse_journal_entry(uuid,date,text);'
port=$(docker port "$container_name" 5432/tcp | sed 's/.*://')
# Historical migrations commit their own transactions. Give each replay a clean copy
# so one old catalog cannot change rule flags or labels for later suites.
database="postgres://postgres:local-only-ledger-check@127.0.0.1:$port"
for suite in expense-catalog finalized-catalog tchart-labels payment-categories; do
  docker exec "$container_name" createdb -U postgres -T ledger_check ledger_replay
  LEDGER_TEST_DATABASE_URL="$database/ledger_replay" node --test "$test_dir/$suite.test.mjs"
  docker exec "$container_name" dropdb -U postgres ledger_replay
done
LEDGER_TEST_DATABASE_URL="$database/ledger_check" node --test --test-concurrency=1 \
  "$test_dir/post-airtable-payment.test.mjs" \
  "$test_dir/reverse-airtable-ledger.test.mjs" \
  "$test_dir/shipping-deposit.test.mjs" \
  "$test_dir/daily-payment-worker.test.mjs" \
  "$test_dir/ledger-writeback.test.mjs" \
  "$test_dir/period-management.test.mjs" \
  "$test_dir/journal-deletion.test.mjs" \
  "$project_dir/supabase/functions/ledger-payment/enabled.test.mjs" \
  "$test_dir/manual-journals.test.mjs" \
  "$test_dir/rule-progress.test.mjs" \
  "$test_dir/source-cancellation.test.mjs"
