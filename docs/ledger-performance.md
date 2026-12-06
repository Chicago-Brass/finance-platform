# Ledger import performance

EXP-01 preloads the distinct Chart of Accounts records linked to each batch of up to 25 invoices.
The existing evaluator then uses that invocation's record cache. Missing linked accounts are
still rejected per invoice; discovery filters and financial posting transactions are unchanged.

## Develop benchmark

On 18 November 2026 Chicago time, a full 494-source EXP-01 import was run, verified, cleared
and repeated with account prefetching. Both runs produced identical financial lines, branches
and reference arrays. A fresh replay skipped all 494 journals without changing their rows.

| Measurement | Before | After |
| --- | ---: | ---: |
| Total caller time | 122.71 s | 75.19 s |
| Worker execution across continuations | 118.49 s | 69.87 s |
| Airtable GET requests | 312 | 55 |
| Chart of Accounts GET requests | 277 | 20 |
| Observed JavaScript heap maximum | 18.62 MiB | 18.72 MiB |
| Batch median, up to 50 sources | 10.89 s | 6.53 s |
| Batch p95, ten batches | 21.06 s | 12.18 s |

Caller time decreased 38.7%; request count decreased 82.4%. These are two actual runs with
variable network/database latency, not a statistically controlled production latency guarantee.
The optimized run spent 39.01 s in posting, 11.98 s in checkpoint operations and 6.82 s loading
schema. Those are the next measured targets; do not weaken transaction or checkpoint durability
merely to reduce query counts.

## Isolation and limits

The benchmark used the real runner, category evaluator, database writer and checkpoint store
inside a temporary authenticated develop Edge function. Its Airtable client enforced GET-only
access. Production posting markers were excluded from develop duplicate decisions, and develop
journals supplied the duplicate check. Production data and FIN link values were untouched.

Live Airtable PATCH/readback was intentionally excluded, so these timings do not represent the
entire production writeback path. Memory was sampled at stage boundaries and can miss brief
peaks. The Edge runtime returned RSS=0, so total process/container memory was unavailable.
Nested phase durations are inclusive and must not be added together indiscriminately.
The temporary function and its read-only credential must be removed after benchmarking.

Future profiling should record caller and worker time separately, API request counts/bytes,
network versus pacing time, evaluation time, database posting and checkpoint time, memory,
per-source errors and final stored results. Use the same source scope before and after changes.
Never replace production journal links with development IDs. Explicitly authorized live FIN tests
can use reviewed unlinked sources behind an exact source/table/field allowlist, then clear only their
approved test metadata. See [environment isolation](../knowledge-base/environments.md).

## Incremental category validation

Validate one grouped rule completely before moving to its counterpart or the next family:

1. Select the grouped `rules` code, explicit accounting dates and owning table. A `source`
   restricts a manual request to one `{tableId, recordId}` without changing business conditions.
2. Run the full agreed category scope through the endpoint and follow its continuations. Inspect
   per-source errors even when HTTP is 200. Compare actual journals, account pairs, signed amounts,
   references and branches with the evaluated source data and application report calculations.
3. Verify actual Airtable writeback, exact replay, lost responses, confirmed failed-write rollback
   and uncertain saves. A targeted retry must check the database even if a partial save already
   left the category marker in Airtable; it must retain the original journal.
4. Reverse selected existing sources in the approved database. Preserve originals, verify opposite
   lines and expected report-balance changes, and replay the reversal without creating another.
   Do not toggle a checkbox whose native automation targets a different database.
5. Restore the agreed development dataset and clear only the approved ledger metadata fields on
   the approved sources. Production-linked sources and financial input fields remain unchanged.
6. Publish the normal endpoint code, remove temporary test access, record measured bottlenecks
   and update the rule's status. Apply a shared improvement only after proving its behavior.

The database-only benchmark above excluded live writeback. The later EXP-01 live run posted and
verified 493 previously unlinked sources in 352.23 seconds, using 493 PATCHes and 576 GETs.
These figures are not a before/after speed comparison with the earlier database-only run.
Writeback/readback traffic is now the primary request-volume target. Any future batching must
preserve individual source failure isolation and the existing uncertainty/deletion protections.

### Operating Expense payment reads

The grouped EXP-02 payment counterpart (permanent posting identity EXP-14) now preloads linked
invoices and distinct invoice/funding accounts for each source batch. Its category evaluator,
amounts and source failure checks remain unchanged. Missing linked records still fail only their
own source. Both normal and test continuations preserve the grouped `rules` selection.

The same 396-source read-only preview fell from 272.18 seconds and 789 Airtable requests to
29.56 seconds and 77 requests, with identical proposed dates, accounts and amounts. The separate
complete posting/writeback run took 315.25 seconds over 14 invocations: 396 PATCHes and 511 GETs.
This is not a before/after comparison of complete posting latency. Maximum sampled ending heap
was 18.73 MiB; RSS was unavailable and these samples can miss brief peaks. Airtable fetch waits
to response headers totaled 208.08 seconds; the remaining runtime includes pacing, SQL,
checkpoints and invocation overhead. Fetch waits and pacing estimates must not be added blindly.

Full replay produced no new journals or source writes. Financial report calculations retained
the existing invoice dataset and verified the exact invoice/payment pairs clear AP. Mixed-account
payment batches require separate source-ownership review; successful transport and balanced
journals alone do not establish complete business coverage.

The later invoice-share update corrected the 46 mixed EXP-02 batches without changing the other
350 payment amounts. All 391 groups with a matching invoice in the retained dataset now clear AP;
the five missing-invoice groups are unchanged. The shared allocator covers 17 invoice-filtered
Payment Amount routes and reuses the existing linked reads. Source writeback and reversal were
verified on corrected development data, then temporary source metadata/access was removed.
Excluded invoice portions still require their own qualifying rule; they are not silently posted
through the operating-expense category.

## Scheduled discovery and batch reads

The deployed worker checks groups of rules that share an Airtable table during scheduled
discovery. Empty groups skip their individual queries. Matching groups use the exact rule
filters. Batch reads also reuse linked invoice and account data across records in the same
batch. These changes leave the posting and writeback path in place.

The production before/after benchmark used the same 47 enabled rules, source creation floor
of November 17, 2026 midnight Central, and explicit accounting windows. Dry-run mode exercised
production discovery and evaluation without posting journals or writing to Airtable.

| Accounting window | Matches | Airtable requests before / after | Elapsed before / after |
| --- | ---: | ---: | ---: |
| January 1, 2026 | 0 | 55 / 18 | 22.79 s / 11.19 s |
| November 17-18, 2026 | 28 | 307 / 157 | 117.18 s / 58.73 s |

All 28 proposed journal payloads and the final counters matched exactly. Both versions completed
the two-day window in five invocations. The optimized two-day run spent 25.32 seconds on
discovery and 27.19 seconds on reads and evaluation. The dry run did not measure live posting
or Airtable writeback. Production records those timings on the normal posting path.
