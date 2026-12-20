#!/bin/sh
# Load the schema only in the disposable payment and report test containers.
set -eu
container_name=$1
database_name=$2
test_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
project_dir=$(CDPATH= cd -- "$test_dir/../.." && pwd)
docker exec "$container_name" psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d "$database_name" \
  -c 'create schema extensions; create extension supabase_vault; create extension pg_net with schema extensions;'
# The scheduling migration reads the empty Vault view as postgres in this disposable DB.
docker exec "$container_name" psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d "$database_name" \
  -c 'grant execute on function vault._crypto_aead_det_decrypt to postgres;'
# Keep separate sessions per migration, without a Docker round trip for every file.
docker cp "$project_dir/supabase/migrations" "$container_name:/tmp/migrations"
docker cp "$project_dir/supabase/seed.sql" "$container_name:/tmp/seed.sql"
docker cp "$test_dir/fixtures/supabase-platform.sql" "$container_name:/tmp/platform.sql"
docker exec -i "$container_name" sh -eu -s -- "$database_name" <<'SH'
database_name=$1
for file in /tmp/platform.sql /tmp/migrations/*.sql /tmp/seed.sql; do
  case "$file" in
    *20261123065202_payroll_insurance_withholding.sql)
      sed -n '/^insert into public.accounts /,/^on conflict do nothing;/{p; /^on conflict do nothing;/q;}' /tmp/seed.sql |
        psql -X -q -v ON_ERROR_STOP=1 -U postgres -d "$database_name" ;;
  esac
  psql -X -q -v ON_ERROR_STOP=1 -U postgres -d "$database_name" < "$file"
done
SH
