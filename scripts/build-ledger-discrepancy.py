"""Build a NEW Airtable versus posted Finance snapshot from private extracts.

Usage: python3 scripts/build-ledger-discrepancy.py AIRTABLE_DIR LEDGER_DIR OUTPUT_DIR AS_OF VERSION [FREIGHT_EVIDENCE] [COST_EVIDENCE]
"""
import json
import os
import re
import runpy
import sys
from collections import defaultdict
from decimal import Decimal
from pathlib import Path
from urllib.parse import urlparse

from discrepancy_references import DiscrepancyReferences

os.umask(0o077)
airtable, ledger, output, as_of, version, *evidence_paths = sys.argv[1:]
ledger, output = Path(ledger), Path(output)
sys.argv = [sys.argv[0], airtable, str(output), as_of, version]
source = runpy.run_path(str(Path(__file__).with_name("build-converted-discrepancy.py")))
apportion = source["apportioned_cents"]
rounded = source["rounded"]
save = source["save"]
year = as_of[:4]
freight_evidence = None
if evidence_paths:
    freight_evidence = json.loads(Path(evidence_paths[0]).read_text())
    if freight_evidence["asOf"] != as_of:
        raise ValueError("Supplier bill evidence must cover the report snapshot date")

def read(name):
    return json.loads((ledger / f"{name}.json").read_text(), parse_float=Decimal)

def dollars(value):
    return Decimal(str(value))

cost_evidence = json.loads(Path(evidence_paths[1]).read_text()) if len(evidence_paths) > 1 else None
if cost_evidence and cost_evidence["asOf"] != as_of:
    raise ValueError("Cost evidence must cover the report snapshot date")

lines = read("statement-lines")
milestones = read("statement-converted")
accounts = {row["code"]: row["name"] for row in read("statement-accounts")}
rules = {row["rule_code"]: row for row in read("statement-rules")}
tables = source["TABLES"]
data = source["data"]
references = DiscrepancyReferences(data, lines)
ledger_dates = [line["entry"]["entry_date"] for line in lines]
ledger_start = min(ledger_dates)

# Use the accounts contributing to the Airtable categories, including Shipping
# Insurance and Freight In where the Airtable operating category includes them.
payroll = ["005.001", "005.002", "005.003", "005.004", "005.005", "005.006", "005.101", "005.102",
           "005.103", "005.201", "005.301", "005.302", "525.300"]
operating = ["007.001", "007.002", "007.003", "007.011", "007.012", "008.001", "008.003", "008.004",
             "009.001", "009.002", "009.003", "009.004", "009.005", "009.006", "009.007", "009.008",
             "009.009", "009.011", "009.012", "009.013", "151.200", "922.000"]
mapping = {
    "sales": ([], "004.001 Product Revenue (Converted)", "Finance uses the converted-sales reporting row. The original Product Revenue row uses recognized revenue."),
    "coordination": (["004.002"], "004.002 Coordination Fees Charged", "Airtable counts positive fees on converted transactions. Finance recognizes it when an invoice or shipment posts."),
    "cogs": (["004.010"], "004.010 Cost of Goods Sold", "Airtable uses item conversion dates and excludes returns and display transactions. Finance uses journal dates. The rows below show identified stock credits and the remaining net cost difference."),
    "freight-in": (["922.000"], "922.000 Freight In, excluding operating expenses", "Airtable uses the Freight field on AP invoices with a Confirmed or Fully Received PO. A shared order can repeat its full freight on several bills. Finance excludes bills assigned to Operating Expenses here."),
    "freight-out": (["004.003"], "004.003 Freight Charged to Clients", "Both sides measure customer freight. Airtable assigns it to converted items. Finance recognizes it on posted invoices and shipments. Amounts are grouped by transaction. Carrier costs in 004.013 have no matching NEW card and are excluded."),
    "discounts": (["004.011"], "004.011 Purchase Discounts & Rebates", "Both sides show discounts as reductions. Airtable counts applied discount lines coded to 004.011 by paid date. Finance also includes rebates posted from whole invoices."),
    "payroll": (payroll, "Personnel · 005 payroll accounts and 525.300 Workers Compensation", "Airtable counts qualifying invoice lines. Finance also includes insurance posted directly from bills. Workers Compensation appears separately below."),
    "workers-comp": (["525.300"], "525.300 Workers Compensation", ""),
    "occupancy": (["006.001", "006.002", "006.003", "006.004"], "006.001–006.004 · Rent, Utilities, Safety & Security, and Cleaning", "Display Library is a separate line in this comparison."),
    "operating-expenses": (operating, "Selected 007, 008 and 009 expenses, plus 151.200 and operating bills in 922.000",
        "This follows the accounts in the NEW Airtable category. Interest expense is shown as a positive cost. Shipping insurance also appears separately. Stock freight is counted only in Freight In."),
    "trashed-product": (["004.012", "009.102"], "004.012 Returns Disposed Of and warehouse disposals from 009.102",
        "For comparison with the Airtable disposal chart, this section combines customer returns in 004.012 with warehouse disposals in 009.102. The income statement keeps them separate."),
    "display-library": (["006.005"], "006.005 Display Library Replenishment", "Airtable uses display PO bill totals. Finance uses the amount posted to 006.005, including bills originally tagged 143.300."),
    "shipping-insurance": (["009.013"], "009.013 Shipping Insurance Premiums", ""),
    "misc-income": (["010.001"], "010.001 Miscellaneous Income", "Airtable counts non-product AR invoices by invoice date. Finance also includes card rewards."),
    "interest-dividends": (["010.003"], "010.003 Interest & Dividend Income", "Airtable uses the FIN invoice and invoice date. Finance shows all posted income on this account."),
    "inventory-adjustments": (["009.102"], "009.102 Inventory Adjustments, excluding warehouse disposals",
        "Airtable uses the original extended cost on adjusted PO lines. Finance uses signed postings after excluding disposals."),
    "depreciation": (["009.101"], "009.101 Depreciation Expense", "Airtable shows a schedule that includes future amounts in All time. Finance shows posted depreciation."),
}
credit_positive = {"coordination", "freight-out", "misc-income", "interest-dividends"}
active_mta = {row["record_id"]: row for row in milestones}
display_freight_bills = {
    (row["entry"]["source_record_id"], rounded((dollars(row["debit"]) - dollars(row["credit"])) * 100))
    for row in lines if row["account_code"] == "922.000" and row["entry"]["entry_date"] <= as_of
}
ap_invoices_by_po = defaultdict(set)
ar_invoices_by_transaction = defaultdict(list)
for invoice_id, invoice in data["new-ap"].items():
    if invoice.get("Invoice Type") == "AP":
        for order in invoice.get("Related Purchase Order", []):
            ap_invoices_by_po[order].add(invoice_id)
    elif invoice.get("Invoice Type") == "AR":
        for transaction in invoice.get("Linked Transaction", []):
            ar_invoices_by_transaction[transaction].append(invoice_id)

ar_posting_rules = defaultdict(set)
for posting in read("statement-invoice-postings"):
    if posting["entry_date"] <= as_of:
        ar_posting_rules[posting["source_record_id"]].add(posting["rule_code"])
product_bills = {
    invoice for line in lines
    if line["account_code"] == "004.010" and line["entry"].get("rule_code") == "STK-04A"
    and line["entry"]["entry_date"] <= as_of
    for invoice in line.get("invoice_ref") or []
}

def airtable_key(section, row):
    if section in {"freight-out", "cogs"}:
        links = data["new-mta"][row["id"]].get("Transaction", [])
        return links[0] if len(links) == 1 else row["id"]
    if section == "sales":
        return row["id"]
    if section in ("payroll", "workers-comp"):
        fields = data["new-lines"][row["id"]]
        account = row["account"]
        return source["first"](fields, "Linked Invoice") or row["id"], "525.300" if account == "525300" else account
    return row["key"]

def valid_source(url):
    try:
        parsed = urlparse(url or "")
        return url if parsed.scheme == "https" and parsed.hostname == "airtable.com" else None
    except ValueError:
        return None

def ledger_key(section, row, airtable_keys):
    if section == "sales":
        return row["key"]
    entry = row["entry"]
    if section == "freight-out":
        invoices = row.get("invoice_ref") or []
        links = [data["new-ap"].get(i, {}).get("Linked Transaction", []) for i in invoices]
        if links and all(len(link) == 1 and link == links[0] for link in links):
            return links[0][0]
        return None
    candidates = list(dict.fromkeys([value for value in (
        row.get("airtable_record_id"), entry.get("source_record_id"), *(row.get("airtable_record_ids") or []),
        *(row.get("invoice_ref") or [])
    ) if value]))
    if section in ("payroll", "workers-comp"):
        candidates = [(value, row["account_code"]) for value in candidates]
    elif section == "coordination":
        transaction_ids = set(candidates)
        for value in candidates:
            transaction_ids.update(data["new-ap"].get(value, {}).get("Linked Transaction", []))
        candidates = list(dict.fromkeys(
            source["tx_key"](value, fields) for value in sorted(transaction_ids)
            if (fields := data["new-tx"].get(value) or data["old-tx"].get(value))
        ))
    had_match = [key for key in candidates if key in airtable_keys]
    return had_match[0] if len(had_match) == 1 else None

def posted_for(section, codes):
    if section == "sales":
        return [{
            "id": row["record_id"], "date": row["event_date"], "amount": dollars(row["amount"]),
            "key": row["record_id"],
            "label": data["new-mta"].get(row["record_id"], {}).get("Name", row["record_id"]),
            "table": tables["new-mta"][0], "kind": "Converted sales milestone", "account_code": "004.001C",
        } for row in active_mta.values() if row["amount"]]
    result = []
    for row in lines:
        code, entry = row["account_code"], row["entry"]
        if code not in codes:
            continue
        rule = entry.get("rule_code")
        if code == "009.102":
            disposal = rule in ("STK-10", "STK-11") or (
                not rule and (entry.get("description") or "").startswith("Warehouse stock disposal - ")
            )
            if disposal != (section == "trashed-product"):
                continue
        if code == "922.000":
            invoice = data["new-ap"].get(entry.get("source_record_id"), {})
            is_operating = source["is_any"](invoice, "Category (from Linked Chart of Accounts)", *source["opex"])
            if is_operating != (section == "operating-expenses"):
                continue
        value = dollars(row["debit"]) - dollars(row["credit"])
        if not value:
            continue
        if section in credit_positive:
            value = -value
        result.append({**row, "id": str(row["id"]), "date": entry["entry_date"], "amount": value,
                       "label": entry.get("source_record_name") or entry.get("reference_number") or entry.get("description")
                       or f"Journal {entry['entry_number']}"})
    return result

def audit_record(row, side, cents):
    common = {key: row[key] for key in ("id", "label", "date")}
    record = {**common, "side": side, "sourceCents": cents, "cents": cents if side == "Ledger" else -cents}
    if "table" in row:
        record.update(table=row["table"], kind=row["kind"])
    else:
        entry = row["entry"]
        rule = rules.get(entry.get("rule_code"), {})
        record.update(kind=f"{row['account_code']} · {rule.get('display_code') or entry.get('rule_code') or 'Journal'}",
                      sourceUrl=valid_source(row.get("audit_link")) or valid_source(entry.get("audit_link")),
                      entry=entry["entry_number"])
    return record

LEDGER_EXPLANATIONS = {
    ("payroll", "EXP-01"): ("Insurance bills posted directly",
        "Finance includes these employee insurance bills in Payroll and Other Expenses. Airtable builds this chart from invoice lines. These bills had no qualifying lines in the chart."),
    ("discounts", "EXP-37"): ("Rebates recorded directly from vendor invoices",
        "Finance counts these vendor rebates when they are posted from invoices. Airtable counts paid discount lines with the Purchase Discounts and Rebates account. These invoice amounts sit outside that filter."),
    ("misc-income", "PAY-27"): ("Credit card rewards included in Finance",
        "Finance includes cash rewards from card statements in Miscellaneous Income. The Airtable card counts qualifying customer invoices, so it leaves these rewards out."),
    ("inventory-adjustments", "MAN-01"): ("Manual inventory journal",
        "Finance includes this direct journal in Inventory Adjustments. The Airtable chart reads original costs on purchase order lines. It has no corresponding amount from this manual journal."),
    ("freight-in", "STK-04A"): ("Billed freight outside the Airtable chart",
        "These lines add freight to Finance. Airtable requires a freight amount on a bill linked to a confirmed or fully received purchase order. The posted amounts have no equal match under those filters."),
    ("freight-out", "MAN-01"): ("Freight recorded through a manual journal",
        "Finance includes this journal's freight revenue. The Airtable card totals freight allocated to converted items. We found no equal item amount linked to this entry."),
}

AIRTABLE_EXPLANATIONS = {
    "discounts": ("Paid discount lines without a matching posting",
        "The Airtable lines have the discount account and a paid date in the period. We found no posted discount journal linked to these source invoices by the snapshot date."),
    "sales": ("Converted items missing from the Finance snapshot",
        "The Airtable card includes the listed items based on their conversion dates. Finance had no matching active converted-sales entry at the snapshot cut-off. This shows the gap at that date. The item links and conversion dates are below."),
    "payroll": ("13th-month payroll lines without a matching journal",
        "Airtable adds the listed accrual amounts from invoice lines. No matching Finance posting was found for these lines. These accruals go through direct journals, so this difference does not show a failed payroll automation."),
    "occupancy": ("Occupancy bill without a matching posting",
        "Airtable counts the bill at its invoice date. The bill already appeared in Airtable when we checked, but had no linked posted journal by the snapshot cut-off."),
    "operating-expenses": ("Expense bills without matching postings",
        "Airtable counts each bill once it has an invoice date and an expense category. These bills had no matching posted journal by the snapshot cut-off. Payment status alone does not mean the expense journal has posted."),
}

REMAINDER_EXPLANATIONS = {
    "freight-in": "After removing the repeated amounts and other identified differences, these costs still need a bill-level match. A purchase order can show one freight charge across several bills. The rollup alone does not tell us which supplier bill charged it or how much.",
    "freight-out": "This is the net of converted-item freight and posted freight that we could not match by transaction or explain by timing. Some linked amounts differ and some records lack one clear transaction link. The billed amounts still need verification.",
    "discounts": "Some posted payment discounts could not be paired to a paid Airtable discount line, and some Airtable lines could not be paired to a journal. This is the net difference after those amounts offset each other and after the invoice rebates shown above.",
    "trashed-product": "After removing the ALL.STRIKE.PLATE line, this is the net difference between Airtable's disposed purchase order line costs and Finance's posted customer-return and warehouse disposals. The records do not establish an item-by-item match.",
    "inventory-adjustments": "Airtable sums original costs on purchase order lines marked as inventory adjustments. Those costs do not tell us the signed value approved for the physical count. The posted count adjustments and manual journal are shown separately.",
}

# Only group unmatched amounts that lack an independently demonstrated cause.
UNRESOLVED_GROUPS = {
    "freight-in": {"shared-freight-unallocated", "product-bill-without-freight"},
    "trashed-product": {"airtable-unmatched", "ledger-009-102-stk-10", "ledger-004-012-stk-10", "warehouse-disposal"},
}


def matched_difference(section, key, left, right, chart, posted, left_cents, right_cents):
    """Link a matched difference to its invoice or transaction with only its net amount."""
    if len(left) == 1:
        row = left[0]
    elif section == "freight-out" and key in data["new-tx"]:
        fields = data["new-tx"][key]
        row = {"id": key, "table": tables["new-tx"][0], "kind": "Transaction",
               "date": max(r["date"] for r in left), "label": str(fields.get("Transaction ID") or key)}
    else:
        return ([audit_record(row, "NEW", left_cents[row["id"]]) for row in left]
                + [audit_record(row, "Ledger", right_cents[row["id"]]) for row in right])

    record = audit_record(row, "NEW", chart)
    record["cents"] = posted - chart
    record["kind"] += f" · Airtable ${chart / 100:,.2f} · Finance ${posted / 100:,.2f}"
    if len(right) == 1 and "entry" in right[0]:
        record["entry"] = right[0]["entry"]["entry_number"]
        record["date"] = right[0]["date"]
    return [record]


def verified_supplier_freight(reasons, evidence):
    """Replace the purchase order rollup remainder with amounts checked on supplier bills."""
    unresolved = {}
    for reason in list(reasons):
        if reason[0] in UNRESOLVED_GROUPS["freight-in"]:
            for row in reasons.pop(reason):
                unresolved[row["id"]] = row
    evidence_ids = {order["chartInvoice"] for order in evidence["orders"]}
    if set(unresolved) != evidence_ids or len(evidence_ids) != len(evidence["orders"]):
        raise ValueError("Supplier evidence no longer matches the unresolved chart invoices")
    billed_records, prior_records = [], []
    for order in evidence["orders"]:
        chart = unresolved[order["chartInvoice"]]
        if chart["sourceCents"] != order["chartCents"]:
            raise ValueError("Airtable freight differs from the verified snapshot")
        for category, records in (("confirmed", billed_records), ("prior", prior_records)):
            for bill in order[category]:
                invoice = bill["invoice"] or bill["split"][0]
                fields = data["new-ap"][invoice]
                if order["purchaseOrder"] not in fields.get("Related Purchase Order", []):
                    raise ValueError("Supplier bill no longer links to the verified purchase order")
                row = {
                    "id": invoice, "label": fields.get("Invoice ID") or invoice, "date": bill["date"],
                    "table": tables["new-ap"][0], "kind": "Supplier bill",
                }
                record = audit_record(row, "NEW", bill["amount"])
                if bill["journal"]:
                    record["kind"] += " · Journal " + ", ".join(f"{j:06d}" for j in bill["journal"])
                if len(bill["journal"]) == 1:
                    record["entry"] = bill["journal"][0]
                if not bill["invoice"]:
                    record["label"] += " · one supplier bill split across two Finance entries"
                    record["counterpart"] = {"id": bill["split"][1], "table": tables["new-ap"][0]}
                records.append(record)
    reasons[("freight-confirmed-in-cost", "Supplier freight posted within product cost",
             "The supplier bills show these freight charges. Finance posted the full bill amounts to product cost, "
             "with no separate Freight In line. The amount shown is only the freight on each bill. "
             "For the INOX final bill, the charge appears once across two Finance entries.")] = billed_records
    reasons[("freight-prior-supplier-bills", "Freight charged on supplier bills from 2025",
             "Airtable brings purchase order freight into 2026 when another invoice on the same order is counted. "
             "These supplier bills show that this part was already charged in 2025.")] = prior_records
    remaining = sum(r["cents"] for r in unresolved.values()) - sum(
        r["cents"] for r in billed_records + prior_records
    )
    exceptions = evidence["exceptions"]
    if remaining != -sum(entry["cents"] for entry in exceptions):
        raise ValueError("Supplier freight exceptions do not add up to the remaining net difference")
    for index, entry in enumerate(exceptions, 1):
        label = entry["label"]
        description = entry["description"]
        if len(entry["billIds"]) == 1:
            invoice = entry["billIds"][0]
            fields = data["new-ap"][invoice]
            row = {"id": invoice, "label": fields.get("Invoice ID") or invoice,
                   "date": fields.get("Invoice Date"), "table": tables["new-ap"][0], "kind": "Supplier bill"}
            detail = [audit_record(row, "NEW", entry["cents"])]
        else:
            detail = -entry["cents"]
        reasons[(f"freight-verified-exception-{index}", label, description)] = detail
    return reasons

def focus_reasons(section, reasons):
    result = {}
    unresolved = 0
    for reason, records in reasons.items():
        key, label, description = reason
        if isinstance(records, int):
            result[reason] = records
            continue
        if key in UNRESOLVED_GROUPS.get(section, ()):
            unresolved += sum(r["cents"] for r in records)
            continue
        if key == "rounding":
            result[(key, label, description)] = sum(r["cents"] for r in records)
            continue
        if key in {"airtable-before-ledger", "airtable-future-dated"} and len(records) > 250:
            # This is one date-range difference. A listing of thousands of items adds no detail about a posting issue.
            result[(key, label, f"{description} This covers {len(records):,} Airtable records.")] = sum(r["cents"] for r in records)
            continue
        result[reason] = records
    if unresolved:
        result[("unresolved-net", "Remaining net difference", REMAINDER_EXPLANATIONS[section])] = unresolved
    return result

def ledger_reason(section, row):
    if section == "sales":
        return ("ledger-milestones", "Converted sales reporting records", "Active converted sales records in Finance without an equal amount in the NEW chart.")
    entry = row["entry"]
    code = row["account_code"]
    rule_id = entry.get("rule_code") or ""
    if section == "discounts" and rule_id == "PAY-10":
        line = data["new-lines"].get(entry.get("source_record_id"))
        if line is not None and line.get("Line Type") == "Discount" and not line.get("Chart of Accounts"):
            return ("discounts-blank-account", "Posted discounts missing an Airtable account",
                    "Finance posted these payment discounts to Purchase Discounts and Rebates. The linked Airtable discount lines have a blank chart-of-accounts field, so the Airtable card excludes them.")
    if section == "freight-out" and rule_id in {"INV-14", "INV-15"}:
        key = ledger_key(section, row, {})
        transaction = data["new-tx"].get(key)
        if (transaction and not transaction.get("Converted Date") and not transaction.get("Clear to Purchase (Converted)")
                and rounded(source["number"](transaction, "Freight") * 100) == rounded(row["amount"] * 100)):
            return ("freight-billed-no-conversion-date", "Billed freight on transactions without a conversion date",
                    "The posted freight matches the freight on the linked transaction. The transaction has no conversion date. Finance counts the invoice or shipment, and the Airtable chart only counts items with a conversion date.")
    if section == "freight-in" and rule_id == "STK-04A":
        bill = data["new-ap"].get(entry.get("source_record_id"))
        if bill and bill.get("Freight") == 0 and source["is_any"](bill, "PO Status", "Confirmed", "Fully Received"):
            return ("billed-freight-zero-in-airtable", "Freight posted on bills that show zero in Airtable",
                    "Finance posted positive freight to these bills. Each bill meets the purchase order status filter, "
                    "but its Airtable Freight field is zero. The chart reads that field, so it omits these posted amounts.")
    custom = LEDGER_EXPLANATIONS.get((section, rule_id))
    if custom:
        return (f"ledger-{code.replace('.', '-')}-{rule_id.lower()}", *custom)
    rule = rules.get(rule_id, {})
    short = rule.get("display_code") or rule_id
    if short != rule_id:
        short = f"{short} (ledger {rule_id})"
    if code == "009.102" and not rule_id and section == "trashed-product":
        return ("warehouse-disposal", "Warehouse stock disposals", "Direct journals identified as warehouse stock disposal in Finance.")
    if section == "inventory-adjustments" and rule_id in {"STK-12A", "STK-12B"}:
        return (f"count-{rule_id.lower()}", "Posted count overages" if rule_id == "STK-12B" else "Posted count shortages",
                "Finance records the signed count adjustment. The NEW card only includes lines with Inventory Adjustment as the line source.")
    label = f"{code} {accounts[code]}"
    trigger = rule.get("trigger_name")
    description = f"{label}. {trigger}" if trigger else f"{label}. Posted journals with no rule assigned."
    if trigger:
        description = f"{label}. Ledger entries from this posting rule."
    identifier = re.sub(r"[^a-z0-9-]", "-", f"ledger-{code}-{rule_id or 'direct'}".lower())
    return identifier, f"{short} · {trigger}" if short and trigger else f"{label} · Direct journals", description

def airtable_reason(row):
    if row["date"] is None:
        return ("airtable-undated", "Undated Airtable records", "The NEW card includes these records without a reporting date.")
    if row["date"] < ledger_start:
        return ("airtable-before-ledger", "Earlier Airtable history", f"The All time Airtable card includes these amounts from before Finance ledger history starts on {ledger_start}. The two reports cover different date ranges.")
    if row["date"] > as_of:
        return ("airtable-future-dated", "Future amounts on the Airtable schedule", "The All time Airtable schedule includes amounts dated after the snapshot. Finance includes only entries posted through the snapshot date, so that future schedule value appears only on the Airtable side.")
    return ("airtable-unmatched", "Airtable records without an equal ledger match",
            "These amounts contribute to the NEW chart. The comparison could not pair them to equal amounts using verified source links.")

def unmatched_reason(section, row, key, repeated):
    reason = airtable_reason(row)
    if row["id"] in repeated:
        return ("repeated-po-freight", "Same PO freight on multiple invoices",
                "Airtable shows the full purchase order freight on each bill. These are the extra copies after counting it once per order in this period.")
    if section == "trashed-product" and data["po-lines"][row["id"]].get("Item No.") == "ALL.STRIKE.PLATE":
        return ("placeholder-disposal", "Placeholder item in the Airtable disposal total",
                "The Airtable chart includes the cost of 995 units under ALL.STRIKE.PLATE. Inventory guidance treats this item as a placeholder, and we found no matching disposal journal for this line.")
    if reason[0] != "airtable-unmatched":
        return reason
    explanation = AIRTABLE_EXPLANATIONS.get(section)
    if explanation:
        return ("airtable-unmatched", *explanation)
    if section == "coordination":
        invoices = ar_invoices_by_transaction[row["id"]]
        codes = set().union(*(ar_posting_rules[i] for i in invoices))
        if "INV-15" in codes:
            return ("coordination-full", "Full or balance invoice posted without a matching fee",
                    "Airtable counts the fee from the converted transaction. Finance has a full or balance invoice for the same transaction, but no linked coordination fee amount was found. The invoice breakdown determines whether the fee was billed.")
        if "INV-12" in codes:
            return ("coordination-deposit", "Coordination fee on a transaction with a posted deposit",
                    "Airtable counts the fee at conversion. Finance has posted the deposit, with no linked fee recognized by the snapshot date. The fee normally appears when the related revenue is posted.")
        return ("coordination-unmatched", "Converted coordination fee awaiting a match",
                "Airtable counts this transaction's fee at conversion. No corresponding fee or posted full invoice could be verified for the period.")
    if section == "display-library" and (row["id"], rounded(row["amount"] * 100)) in display_freight_bills:
        return ("display-posted-freight", "Display purchase billed as freight",
                "Airtable counts this invoice under Display Library because it links to a display purchase order. Finance posted the same invoice amount to Freight In, so it is outside the Display Library account.")
    if section == "inventory-adjustments":
        date = row["date"]
        return (f"adjustment-source-{date}", f"Original item cost on {date} count lines",
                "Airtable shows the original cost on these purchase order lines. The matching OPS records have no adjustment direction. A count date and original cost alone do not specify whether stock went up or down, or the amount Finance should post.")
    if section == "freight-in":
        orders = data["new-ap"][row["id"]].get("Related Purchase Order", [])
        if len(orders) == 1 and len(ap_invoices_by_po[orders[0]]) > 1:
            return ("shared-freight-unallocated", "Freight on a shared purchase order",
                    "Several bills link to this order. This is the remaining share of the Airtable rollup after repeats are removed. A supplier bill is needed to identify which invoice actually carries it.")
        if row["id"] in product_bills:
            return ("product-bill-without-freight", "Product cost posted without an equal freight line",
                    "The bill has a product cost journal. Airtable shows PO freight, which requires bill-level evidence before reclassifying cost.")
        return ("freight-no-product-posting", "No linked product bill posting found",
                "Airtable includes freight based on the purchase order status. The linked bills in this group had no posted product bill through the snapshot. The chart can pick up the order freight before the bill reaches Finance.")
    if section == "freight-out":
        if key == row["id"]:
            return ("freight-ambiguous-source", "Multiple transaction links on the item",
                    "The item cannot be assigned to one transaction for comparison.")
        invoices = ar_invoices_by_transaction[key]
        if not invoices:
            if data["new-mta"][row["id"]].get("Order Status") == "Quote":
                return ("freight-quotes", "Converted quotes included in Airtable freight",
                        "The Airtable freight card includes converted quotes. These transactions have no linked sales invoice, so the chart shows estimated freight ahead of billing.")
            return ("freight-no-ar-invoice", "No linked FIN sales invoice found",
                    "The NEW chart already counts converted item freight. The transaction has no linked FIN sales invoice in this snapshot.")
        if row["date"][:4] == year and all(
            (data["new-ap"][i].get("Invoice Date") or "9999")[:4] < year for i in invoices
        ):
            return ("freight-earlier-invoice", "Converted this year with earlier invoices",
                    "Only invoices from prior years are linked to this transaction. Airtable uses the item's conversion date for freight.")
        codes = set().union(*(ar_posting_rules[i] for i in invoices))
        if "INV-15" in codes:
            return ("freight-full-invoice", "Full or balance invoice posted without matching freight",
                    "Finance posted a full or balance invoice on this transaction. No matching freight line was found in this period. Check the billed breakdown before correcting revenue.")
        if "INV-12" in codes:
            return ("freight-deposit-invoice", "Deposit invoice posted, no matching freight recognition",
                    "Finance posted the deposit. Customer freight is recognized on shipment or final billing. Airtable counts it at conversion.")
        if all(data["new-ap"][i].get("Invoice Amount") == 0 for i in invoices):
            return ("freight-zero-invoice", "Converted freight on transactions with zero-dollar invoices",
                    "The Airtable chart includes freight from the converted items. All linked sales invoices have a zero amount. Finance has no billed freight for them in this snapshot.")
        return ("freight-invoice-no-posting", "Invoice linked without a matching sales posting",
                "The transaction has a FIN invoice. Finance has no posted deposit or full invoice linked to it in this snapshot.")
    return reason

def transaction_cents(section, rows, card):
    # Match at transaction precision before distributing its cents among items.
    groups = defaultdict(list)
    for row in rows:
        groups[airtable_key(section, row)].append(row)
    totals = [{"id": key, "amount": sum(r["amount"] for r in items)} for key, items in groups.items()]
    targets = apportion(totals, card)
    cents = {}
    for key, items in groups.items():
        cents.update(apportion(items, None, allocated_cents=targets[key]))
    return cents

def repeated_freight(rows, ledger_groups):
    groups = defaultdict(list)
    for row in rows:
        orders = data["new-ap"][row["id"]].get("Related Purchase Order", [])
        if len(orders) == 1:
            groups[orders[0]].append(row)
    extra = set()
    for items in groups.values():
        if len(items) < 2 or len({r["amount"] for r in items}) != 1:
            continue
        items.sort(key=lambda r: (r["id"] not in ledger_groups, r["date"] or "", r["id"]))
        extra.update(r["id"] for r in items[1:] if r["id"] not in ledger_groups)
    return extra

def unmatched_freight_records(key, reason, items, cents):
    # A transaction shows the attributable freight once, even if it has hundreds of items.
    fields = data["new-tx"].get(key)
    if fields is None or reason[0] == "airtable-before-ledger" or len(items) == 1:
        return [audit_record(row, "NEW", cents[row["id"]]) for row in items]
    value = sum(cents[row["id"]] for row in items)
    row = {"id": key, "table": tables["new-tx"][0], "kind": "Transaction",
           "date": max(row["date"] for row in items),
           "label": f"Transaction {fields.get('Transaction ID') or key}"}
    return [audit_record(row, "NEW", value)]

def split_changes(section_id, airtable_rows, ledger_rows, airtable_cents, ledger_cents, prior_rows):
    airtable_groups, ledger_groups = defaultdict(list), defaultdict(list)
    for row in airtable_rows:
        airtable_groups[airtable_key(section_id, row)].append(row)
    for row in ledger_rows:
        key = ledger_key(section_id, row, airtable_groups)
        if key is None:
            key = ("unlinked", row["id"])
        ledger_groups[key].append(row)
    prior_freight = defaultdict(Decimal)
    if section_id == "freight-out":
        for item in prior_rows:
            if item["date"] and item["date"][:4] < year:
                prior_freight[airtable_key(section_id, item)] += item["amount"]
    repeated = repeated_freight(airtable_rows, ledger_groups) if section_id == "freight-in" else set()
    reasons = defaultdict(list)
    for key in dict.fromkeys((*airtable_groups, *ledger_groups)):
        left, right = airtable_groups[key], ledger_groups[key]
        if left and right:
            chart = sum(airtable_cents[row["id"]] for row in left)
            posted = sum(ledger_cents[row["id"]] for row in right)
            if chart == posted:
                continue
            reason = ("linked-different", "Linked source records with different amounts",
                      "The NEW records and Finance entries share a source. Their totals differ in this period.")
            if chart == -posted:
                reason = ("opposite-signs", "Same amount, opposite signs", "Airtable adds the amount. Finance subtracts it as a credit." if chart > 0 else "Airtable subtracts the amount. Finance adds it.")
            elif abs(chart - posted) == 1 and section_id in ("sales", "freight-out") and abs(
                sum(r["amount"] for r in left) - sum(r["amount"] for r in right)
            ) < Decimal("0.01"):
                reason = ("rounding", "Fractional cents", "Airtable sums precise item values. Rounding the total and rounding individual entries can differ by a cent.")
            if reason[0] == "linked-different":
                descriptions = {
                    "coordination": "The coordination amount on the posted invoice differs from the fee on its linked transaction. The row shows the difference between the two amounts.",
                    "display-library": "Airtable and Finance both include these invoices. The posted expense differs from the Airtable invoice amount. The amounts shown are the difference per invoice.",
                    "freight-out": "Finance recognized a different freight amount from the sum of the converted items on this transaction. The row shows only that difference.",
                    "discounts": "The posted payment discount and the paid Airtable discount line show different amounts for the same bill. The row shows only the difference.",
                }
                if section_id in descriptions:
                    reason = ("linked-different", "Different amounts on linked records", descriptions[section_id])
            reasons[reason].extend(matched_difference(section_id, key, left, right, chart, posted, airtable_cents, ledger_cents))
        else:
            if section_id == "freight-out":
                items_by_reason = defaultdict(list)
                for row in left:
                    items_by_reason[unmatched_reason(section_id, row, key, repeated)].append(row)
                for reason, items in items_by_reason.items():
                    reasons[reason].extend(unmatched_freight_records(key, reason, items, airtable_cents))
            else:
                for row in left:
                    reason = unmatched_reason(section_id, row, key, repeated)
                    reasons[reason].append(audit_record(row, "NEW", airtable_cents[row["id"]]))
            prior_match = key in prior_freight and rounded(prior_freight[key] * 100) == sum(ledger_cents[r["id"]] for r in right)
            for row in right:
                reason = ledger_reason(section_id, row)
                if prior_match:
                    reason = ("prior-conversion", "Converted before this year, posted this year",
                              "The posted freight matches earlier converted items on the same transaction. Only Finance includes it this year.")
                reasons[reason].append(audit_record(row, "Ledger", ledger_cents[row["id"]]))
    return reasons

def disposal_discrepancies(airtable_rows, ledger_rows, airtable_cents, posted_cents):
    chart = {row["id"]: row for row in airtable_rows}
    ledger = defaultdict(list)
    for row in ledger_rows:
        ledger[row["entry"]["entry_number"]].append(row)
    paired, used_ids = [], set()
    for pair in cost_evidence["disposalPairs"]:
        row = chart.pop(pair["fin"])
        related = [
            line for line in ledger[pair["entry"]]
            if pair["ops"] in {line["entry"].get("source_record_id"), line.get("airtable_record_id"),
                               *(line.get("airtable_record_ids") or [])}
        ]
        actual = sum(posted_cents[line["id"]] for line in related)
        if (not related or actual != pair["posted"] or pair["chart"] != airtable_cents[row["id"]]
                or any(line["id"] in used_ids for line in related)):
            raise ValueError("Disposal evidence no longer ties to the journal and Airtable line")
        used_ids.update(line["id"] for line in related)
        if actual != pair["chart"]:
            record = audit_record(row, "NEW", pair["chart"])
            record.update(cents=actual - pair["chart"], entry=pair["entry"], date=pair["date"])
            paired.append(record)
    if used_ids != set(posted_cents):
        raise ValueError("Disposal evidence does not reconcile every posted line")
    reasons = {("disposal-linked-cost", "Original item cost differs from posted disposal cost",
                "The purchase order lines and posted journals refer to the same disposed stock. Airtable uses original item cost, "
                "while Finance used the cost posted on disposal. Each row shows only the value difference."): paired}
    for row in chart.values():
        if not airtable_cents[row["id"]]:
            continue
        reason = unmatched_reason("trashed-product", row, row["id"], set())
        if reason[0] != "placeholder-disposal":
            reason = ("disposal-no-journal", "Disposal lines without a matching journal in this account",
                      "Airtable includes these purchase order lines. No posted disposal entry was linked to them. There is a same-date $63.75 manual "
                      "inventory journal, but it does not identify the disposed item, so the report keeps that possible match separate.")
        reasons.setdefault(reason, []).append(audit_record(row, "NEW", airtable_cents[row["id"]]))
    return reasons


def cogs_timing_records(posted_rows, posted_cents):
    by_entry = defaultdict(list)
    for row in posted_rows:
        if row["entry"].get("rule_code") == "STK-04A":
            by_entry[row["entry"]["entry_number"]].append(row)
    records = []
    used = set()
    for proof in cost_evidence["cogsPrior"]:
        transaction = proof["transaction"]
        rows = [row for entry in proof["entries"] for row in by_entry[entry]]
        invoices = {invoice for row in rows for invoice in row.get("invoice_ref") or []}
        if (not invoices or any(data["new-ap"].get(i, {}).get("Linked Transaction") != [transaction] for i in invoices)
                or proof["cents"] != sum(posted_cents[row["id"]] for row in rows)
                or any(row["id"] in used for row in rows)):
            raise ValueError("Prior conversion evidence no longer reconciles")
        used.update(row["id"] for row in rows)
        records.extend(audit_record(row, "Ledger", posted_cents[row["id"]]) for row in rows)
    return records


def cogs_freight_records(posted_rows, posted_cents):
    by_entry = defaultdict(int)
    for row in posted_rows:
        by_entry[row["entry"]["entry_number"]] += posted_cents[row["id"]]
    records = []
    for order in freight_evidence["orders"]:
        for bill in order["confirmed"]:
            if (bill["gross"] != sum(by_entry[j] for j in bill["journal"])
                    or bill["amount"] > bill["gross"] or not bill["journal"]):
                raise ValueError("Supplier freight bill no longer ties to product cost")
            invoice = bill["invoice"] or bill["split"][0]
            row = {"id": invoice, "date": bill["date"], "table": tables["new-ap"][0], "kind": "Supplier invoice freight",
                   "label": data["new-ap"][invoice].get("Invoice ID") or invoice}
            record = audit_record(row, "NEW", bill["amount"])
            record["cents"] = bill["amount"]
            if len(bill["journal"]) == 1:
                record["entry"] = bill["journal"][0]
            else:
                record["kind"] += " · Journals " + ", ".join(f"{j:06d}" for j in bill["journal"])
            records.append(record)
    return records

def cogs_discrepancies(posted_rows, posted_cents, total_difference):
    """Show the signed stock credits and keep unallocated costs at their net amount."""
    credit_explanations = {
        "STK-09": ("Returns sent back to the vendor",
            "Finance reduced COGS when the returned goods were routed back to the supplier."),
        "STK-10": ("Returned goods disposed of",
            "Finance moved the cost of these returned goods out of COGS when they were disposed of."),
        "STK-08": ("Returned goods put back into stock",
            "Finance moved the cost out of COGS and back to inventory when the goods were returned to stock."),
    }
    credit_records = defaultdict(list)
    for row in posted_rows:
        rule = row["entry"].get("rule_code")
        if rule in credit_explanations:
            credit_records[rule].append(audit_record(row, "Ledger", posted_cents[row["id"]]))

    reasons = {}
    credits = 0
    for rule, (label, explanation) in credit_explanations.items():
        records = credit_records[rule]
        cents = sum(row["cents"] for row in records)
        if cents:
            reasons[(f"cogs-{rule.lower()}", label,
                     explanation + " The Airtable chart excludes returns, so it has no matching credit.")] = records
            credits += cents

    if cost_evidence:
        timing = cogs_timing_records(posted_rows, posted_cents)
        reasons[("cogs-prior-conversion", "Vendor costs posted this year for earlier conversions",
                 "These 2026 vendor bills equal the converted item costs on the same transactions from an earlier year. That places the costs in Finance YTD but outside Airtable YTD.")] = timing
        credits += sum(row["cents"] for row in timing)
    if freight_evidence:
        freight = cogs_freight_records(posted_rows, posted_cents)
        reasons[("cogs-supplier-freight", "Supplier freight included in product cost",
                 "Supplier documents identify the freight amounts. Finance posted them within COGS. The rows show only the freight, which increases the Finance side and offsets part of the gap.")] = freight
        credits += sum(row["cents"] for row in freight)
    unresolved = total_difference - credits
    if unresolved:
        description = (
            "Net difference after the identified movements, booking dates and freight above. Airtable uses conversion dates. Finance uses bill and inventory dates. "
            "Some bills cover several transactions or lack item links. The available links do not establish which records account for this balance."
        )
        # No record page: the underlying gross amounts cannot be attributed as discrepancies.
        reasons[("cogs-unresolved", "Remaining net cost difference", description)] = unresolved
    return reasons

snapshot = {"version": version, "asOf": as_of, "year": int(year), "periods": {}}
result = []
for section_id, title, _, new_rows, cards, _, limited_year in source["sections"]:
    if section_id not in mapping:
        continue
    codes, mapped, note = mapping[section_id]
    airtable_rows = source["scoped"](new_rows or [], "ytd", True)
    ledger_rows = [row for row in posted_for(section_id, codes) if row["date"] <= as_of and row["date"].startswith(year)]
    airtable_card = None if cards is None else cards[1][1]
    airtable_cents = (transaction_cents(section_id, airtable_rows, airtable_card)
                      if section_id in {"freight-out", "cogs"} else apportion(airtable_rows, airtable_card))
    ledger_cents = apportion(ledger_rows, None)
    airtable_total, ledger_total = sum(airtable_cents.values()), sum(ledger_cents.values())
    if airtable_card is not None and airtable_total != airtable_card:
        raise ValueError(f"{section_id}/ytd: source records do not reproduce the NEW chart")
    delta = ledger_total - airtable_total
    reasons = (cogs_discrepancies(ledger_rows, ledger_cents, delta) if section_id == "cogs"
               else split_changes(section_id, airtable_rows, ledger_rows, airtable_cents, ledger_cents,
                                  new_rows))
    if section_id == "trashed-product" and cost_evidence:
        reasons = disposal_discrepancies(airtable_rows, ledger_rows, airtable_cents, ledger_cents)
    if section_id == "freight-in" and freight_evidence:
        reasons = verified_supplier_freight(reasons, freight_evidence)
    reasons = focus_reasons(section_id, reasons)
    entries = []
    for (reason_id, label, description), records in reasons.items():
        if isinstance(records, int):
            if records:
                entries.append({"id": reason_id, "label": label, "description": description, "count": 0, "cents": records})
            continue
        cents = sum(row["cents"] for row in records)
        if not cents:
            continue
        entries.append({"id": reason_id, "label": label, "description": description, "count": len(records), "cents": cents})
        records.sort(key=lambda row: (-abs(row["cents"]), row["id"]))
        for record in records:
            references.attach(record)
        for start in range(0, len(records), 250):
            save(output / version / "ytd" / section_id / reason_id / f"{start // 250 + 1}.json", {"records": records[start:start + 250]})
    entries.sort(key=lambda row: (row["id"] in {"cogs-unresolved", "unresolved-net"}, -abs(row["cents"]), row["id"]))
    if sum(row["cents"] for row in entries) != delta:
        raise ValueError(f"{section_id}/ytd: reason amounts do not tie out")
    if section_id == "inventory-adjustments":
        note += " This view filters by Inventory Adjusted date. Airtable’s Sum card covers all years."
    result.append({"id": section_id, "title": title, "mapping": mapped, "note": note.strip(),
                   "oldCents": airtable_total, "newCents": ledger_total, "differenceCents": delta, "reasons": entries})
    print("ytd", section_id, airtable_total, ledger_total, delta, sum(row["count"] for row in entries))
snapshot["periods"]["ytd"] = result
save(output / "new-ledger-summary.json", snapshot)
