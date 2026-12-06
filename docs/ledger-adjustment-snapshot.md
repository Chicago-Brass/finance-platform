# Ledger adjustment snapshots

Design draft. A source edit after posting should create a separate adjustment journal when
the accounting amount changes. Preserve the original journal and the links associated with it.
The daily worker should fetch only records that need an adjustment check.

## Airtable fields

Add one long-text `Ledger Snapshot` field and one `Needs Adjustment` formula to each ledger
source table. Reuse existing financial input fields and add lookup or rollup helpers where a
source depends on records in another table. A snapshot is scoped to the production ledger in
shared FIN. Staging and develop use their own baselines.

The snapshot starts with a versioned comparison key and ends with the posted accounting detail.
The comparison key uses effective source values. The tail records the actual posted date, rule,
branch, debit and credit accounts, signed cents, and journal IDs per posting.

```text
v1|100000|2026-11-19|Chicago|recAccountId|#|{"posted":[{"rule":"INV-04","date":"2026-11-19","branch":"Chicago","debit":"121.100","credit":"004.001","cents":100000}]}
```

Encode text components, use the same cents rounding in Airtable and Supabase, and distinguish
zero from blank. Use one deterministic account key with stable record IDs. A source account can
map to a different ledger account. Preserve both identities. Include inputs that select the
rule, such as invoice kind, in the comparison key when relevant.

## Invoice comparison formula

This is a template for the invoice fields. `Ledger Input Branch` represents the branch input
including the linked transaction fallback where relevant. `Ledger Input Account IDs` must be a
lookup of stable IDs with a deterministic order. The worker and formula must agree on all
comparison components before the formula is enabled.

```text
IF(
  FIND("|#|", {Ledger Snapshot} & "") > 0,
  LEFT({Ledger Snapshot}, FIND("|#|", {Ledger Snapshot}) - 1) != (
    "v1|" &
    IF(
      LEN({Invoice Amount} & "") = 0,
      "~",
      IF({Invoice Amount} < 0, -1, 1) * ROUND(ABS({Invoice Amount}) * 100, 0) & ""
    ) & "|" &
    IF({Invoice Date}, DATETIME_FORMAT({Invoice Date}, "YYYY-MM-DD"), "~") & "|" &
    ENCODE_URL_COMPONENT({Ledger Input Branch} & "") & "|" &
    ENCODE_URL_COMPONENT(ARRAYJOIN({Ledger Input Account IDs}, ","))
  ),
  0
)
```

A blank snapshot stays out of the adjustment view. Initialize existing postings from verified
Supabase data and source evidence. A backfill that copies today's Airtable values into every
snapshot can hide changes that occurred after posting. Send uncertain baselines to review.

## Source coverage

| Source | Changes to detect |
| --- | --- |
| Invoices | Invoice Amount, Invoice Date, effective branch, linked account, and invoice kind |
| Invoice Lines | Line amount and account, relevant parent or line date, and branch used by the rule |
| Payments | Payment Amount, Payment Date, selected bank or card, and linked branches and allocations when used |
| Shipping Records | Ship Out Date, shipped item values and branches, and selected deposit invoice. Recheck the cap in Supabase. |
| Prepay Expenses / Bad Debt | Amount Deducted, Applied Date, and the account and branch inputs used by the rule |
| Depreciation Table | Amount Depreciated, Date, and the configured Overhead branch and account mapping |
| Loan Records | Funding amount, effective date, branch, and linked liability or asset account |
| Direct Journal Entries | Date Approved and each posting line's signed amount, debit, credit, and branch |

When a posting depends on multiple lines, compare a stable line signature or use a linked-record
change signal to reread the source. Amount and line count alone miss reassignment between accounts
or branches. Keep source dates separate from any approved adjustment posting date.

## Posting and retry

1. Fetch flagged records during the daily run. Keep existing `postedKeys` intact.
2. Re-evaluate the relevant already-posted rules. Under the source lock, compare the proposed
   result with the original journals and all active adjustments. Create a separate journal
   for a real amount difference on the same account and branch.
3. Route changed dates, accounts, branches, rule ownership, and ambiguous source links to review.
   An invoice-only change does not repost cash. Review changed payment allocations separately.
4. Append the adjustment ID and its original journal link to `Ledger References`, then advance
   the snapshot after successful verification. Write the evaluated snapshot even if the source is
   edited again during posting, so the later edit stays flagged. A retry reconciles existing
   journals and repairs the reference without adding the same adjustment a second time.

| Test case | Expected result |
| --- | --- |
| Amount changes from $1,000 to $1,200 | One +$200 adjustment |
| Retry at $1,200, or retry after delayed writeback | No additional journal |
| Amount then drops to $1,150 | One -$50 adjustment |
| Account or branch changes at the same total | Review the accounting move |
| Source date changes at the same total | Review the posting-date correction |
| Two lines swap accounts at the same total and count | Flag the line-level change |

Prove the formula in develop before enabling it in FIN. Also verify concurrent edits, failed
writeback, reversal of a source with adjustments, and closed-period review.
