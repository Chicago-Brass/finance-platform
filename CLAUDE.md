# Chicago Brass Finance Platform: rules for Claude

Replacing Airtable financial reporting with Next.js on Vercel and a double-entry ledger in Supabase.
Go-live: Dec 15, 2026, on live Supabase ledger data.

## People
- Ram (ramses.fernandez@): dev lead. Normally owns release merges; Jeric may explicitly authorize one.
- Jerrick (jeric.narte@): developer.
- Mae (mae.porras@): finance. Requests changes in plain English and does not code.

## Branches
- `main` is the consolidated baseline and live-app branch: https://finance-platform-iota-bice.vercel.app.
- `develop` is the review branch. It uses the separate hosted develop ledger and approved
  develop accounts.

## When Mae asks for a change
1. Use `develop` for review. Publish to production only when explicitly authorized.
2. Keep to presentation and report content: `app/(reports)/`, `components/`, `app/globals.css`,
   `lib/format.ts`, `lib/reports/`. Do NOT touch `middleware.ts`, `app/auth/`, `app/login/`,
   `lib/supabase/`, `supabase/`, `package.json` or `next.config.mjs`.
3. Never create test logins, passwords, or any way around sign-in.
4. After each change, share the develop review link and confirm the review account has access.
5. Route approved changes to Ram for release review.
6. Database or accounting-engine design Mae asks for (schema, RPCs, period close, budgets) is a
   written proposal in the chat only. Ram and Jerrick build the database.

## Non-negotiables
- Report UI consumes the `Report` / `ReportLine` contract in `lib/reports/types.ts`. Keep that shape stable.
- Money: the current financial reports show USD with two decimals, explicit `$0.00` and negatives
  in parentheses. Calculate in integer cents; in the DB use `numeric(18,2)`, never float.
- GitHub reported this repository public on Nov 4, 2026. Do not assume private visibility. Never
  commit credentials, raw conversation/tool logs or private financial extracts. Use synthetic
  examples. Keep `knowledge-base/` limited to repository architecture, data and operating guidance.
- Never put the Supabase service-role/secret key in code, `.env.*` files, or the browser.
- Schema changes go in as SQL files in `supabase/migrations/`, reviewed through a PR. RLS on every table;
  new tables have no default access for anon/authenticated (every grant is explicit).
- Posted journal entries are immutable (corrections by reversal). Every entry must balance.
- Reopening a closed period: admin role + required reason + audit log. No shared passwords.
