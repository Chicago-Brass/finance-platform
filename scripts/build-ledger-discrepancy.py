"""Build an OLD Airtable versus posted Finance snapshot from private extracts.

Usage: python3 scripts/build-ledger-discrepancy.py AIRTABLE_DIR LEDGER_DIR OUTPUT_DIR AS_OF VERSION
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

os.umask(0o077)
airtable, ledger, output, as_of, version = sys.argv[1:]
ledger, output = Path(ledger), Path(output)
sys.argv = [sys.argv[0], airtable, str(output), as_of, version]
source = runpy.run_path(str(Path(__file__).with_name("build-converted-discrepancy.py")))
apportion = source["apportioned_cents"]
rounded = source["rounded"]
save = source["save"]
year = as_of[:4]

def read(name):
    return json.loads((ledger / f"{name}.json").read_text(), parse_float=Decimal)

def dollars(value):
    return Decimal(str(value))

lines = read("statement-lines")
milestones = read("statement-converted")
accounts = {row["code"]: row["name"] for row in read("statement-accounts")}
rules = {row["rule_code"]: row for row in read("statement-rules")}
tables = source["TABLES"]
data = source["data"]
ledger_dates = [line["entry"]["entry_date"] for line in lines]
ledger_start = min(ledger_dates)

# Use the accounts contributing to the Airtable categories, including Shipping
# Insurance and Freight In where the legacy operating category includes them.
payroll = ["005.001", "005.002", "005.003", "005.004", "005.005", "005.006", "005.101", "005.102",
           "005.103", "005.201", "005.301", "005.302", "525.300"]
operating = ["007.001", "007.002", "007.003", "007.011", "007.012", "008.001", "008.003", "008.004",
             "009.001", "009.002", "009.003", "009.004", "009.005", "009.006", "009.007", "009.008",
             "009.009", "009.011", "009.012", "009.013", "151.200", "922.000"]
mapping = {
    "sales": ([], "004.001 Product Revenue (Converted)", "Finance uses the converted-sales reporting row. The original Product Revenue row uses recognized revenue."),
    "coordination": (["004.002"], "004.002 Coordination Fees Charged", "OLD counts coordination on converted transactions. Finance recognizes it when an invoice or shipment posts."),
    "cogs": (["004.010"], "004.010 Cost of Goods Sold", "OLD measures converted item costs. Finance uses posted journal dates and includes COGS credits and reversals."),
    "freight-in": (["922.000"], "922.000 Freight In", "OLD uses the freight field on legacy bills. Finance uses posted freight costs."),
    "freight-out": (["004.003"], "004.003 Freight Charged to Clients", "Both sides measure customer freight. OLD assigns it to converted items. Finance recognizes it on posted invoices and shipments."),
    "discounts": (["004.011"], "004.011 Purchase Discounts & Rebates", "Amounts use positive dollars for credits, so they can be compared with OLD. The OLD formula omits manual credits and rebates for product bills."),
    "payroll": (payroll, "Personnel · 005 payroll accounts and 525.300 Workers Compensation", "Workers Compensation is also shown separately below."),
    "workers-comp": (["525.300"], "525.300 Workers Compensation", ""),
    "occupancy": (["006.001", "006.002", "006.003", "006.004"], "006.001–006.004 · Rent, Utilities, Safety & Security, and Cleaning", "Display Library is a separate line in this comparison."),
    "operating-expenses": (operating, "Selected 007, 008 and 009 expenses, plus 151.200 Software and 922.000 Freight In",
        "This follows the accounts in the OLD Airtable category. Interest expense is shown as a positive cost. Shipping insurance and freight also appear in their own comparisons."),
    "trashed-product": (["004.012", "009.102"], "004.012 Returns Disposed Of and 009.102 disposal-rule activity",
        "Finance includes the disposal postings in 009.102. Inventory count and other adjustment postings are shown in Inventory Adjustments instead."),
    "display-library": (["006.005"], "006.005 Display Library Replenishment", "OLD applies its display PO and invoice-status filters. Finance shows postings to the expense account."),
    "shipping-insurance": (["009.013"], "009.013 Shipping Insurance Premiums", ""),
    "misc-income": (["010.001"], "010.001 Miscellaneous Income", "OLD requires a payment-linked check date. Finance shows all posted income on this account."),
    "interest-dividends": (["010.003"], "010.003 Interest & Dividend Income", "OLD requires a payment-linked check date. Finance shows all posted income on this account."),
    "inventory-adjustments": (["009.102"], "009.102 Inventory Adjustments, excluding the customer-return disposal rule",
        "Airtable has one inventory chart. Finance uses the posted non-disposal share of the account."),
    "depreciation": (["009.101"], "009.101 Depreciation Expense", "Airtable shows a schedule that includes future amounts in All time. Finance shows posted depreciation."),
}
credit_positive = {"coordination", "freight-out", "discounts", "misc-income", "interest-dividends"}
sources_by_table = {value[0]: key for key, value in tables.items()}
active_mta = {row["record_id"]: row for row in milestones}

def airtable_source_name(row):
    code = sources_by_table[row["table"]]
    return code, data[code][row["id"]]

def airtable_key(section, row):
    if section == "sales":
        return row["key"]
    table, fields = airtable_source_name(row)
    if table == "old-ap":
        return source["old_ap_key"](row["id"], fields)
    if table == "old-payroll":
        invoice, _ = source["legacy_payroll_key"](row["id"], fields)
        account = source["accounts"].get(source["first"](fields, "Chart of Accounts"), {}).get("Account Number")
        return invoice, "525.300" if account == "525300" else account
    if table in ("po-lines", "depreciation"):
        return row["id"]
    return row["key"]

def valid_source(url):
    try:
        parsed = urlparse(url or "")
        return url if parsed.scheme == "https" and parsed.hostname == "airtable.com" else None
    except ValueError:
        return None

def ledger_key(section, row, old_keys):
    if section == "sales":
        return row["key"]
    entry = row["entry"]
    candidates = list(dict.fromkeys([value for value in (
        row.get("airtable_record_id"), entry.get("source_record_id"), *(row.get("airtable_record_ids") or [])
    ) if value]))
    if section in ("payroll", "workers-comp"):
        candidates = [(value, row["account_code"]) for value in candidates]
    elif section in ("cogs", "freight-out"):
        candidates = list(dict.fromkeys(
            source["mta_key"](value, fields) for value in candidates
            if (fields := data["new-mta"].get(value) or data["old-mta"].get(value))
        ))
    elif section == "coordination":
        transaction_ids = set(candidates)
        for value in candidates:
            transaction_ids.update(data["new-ap"].get(value, {}).get("Linked Transaction", []))
        candidates = list(dict.fromkeys(
            source["tx_key"](value, fields) for value in sorted(transaction_ids)
            if (fields := data["new-tx"].get(value) or data["old-tx"].get(value))
        ))
    had_match = [key for key in candidates if key in old_keys]
    return had_match[0] if len(had_match) == 1 else None

def posted_for(section, codes):
    if section == "sales":
        return [{
            "id": row["record_id"], "date": row["event_date"], "amount": dollars(row["amount"]),
            "key": source["mta_key"](row["record_id"], data["new-mta"].get(row["record_id"], {})),
            "label": data["new-mta"].get(row["record_id"], {}).get("Name", row["record_id"]),
            "table": tables["new-mta"][0], "kind": "Converted sales milestone", "account_code": "004.001C",
        } for row in active_mta.values() if row["amount"]]
    result = []
    for row in lines:
        code, entry = row["account_code"], row["entry"]
        if code not in codes:
            continue
        rule = entry.get("rule_code")
        if section == "trashed-product" and code == "009.102" and rule != "STK-10":
            continue
        if section == "inventory-adjustments" and rule == "STK-10":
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

def ledger_reason(section, row):
    if section == "sales":
        return ("ledger-milestones", "Converted sales reporting records", "Active converted sales records in Finance without an equal amount in the OLD chart.")
    entry = row["entry"]
    code = row["account_code"]
    rule_id = entry.get("rule_code") or ""
    rule = rules.get(rule_id, {})
    short = rule.get("display_code") or rule_id
    label = f"{code} {accounts[code]}"
    trigger = rule.get("trigger_name")
    description = f"{label}. {trigger}" if trigger else f"{label}. Posted journals with no rule assigned."
    if trigger:
        description = f"{label}. Ledger entries from this posting rule."
    identifier = re.sub(r"[^a-z0-9-]", "-", f"ledger-{code}-{rule_id or 'direct'}".lower())
    return identifier, f"{short} · {trigger}" if short and trigger else f"{label} · Direct journals", description

def old_reason(section, row):
    if row["date"] is None:
        return ("old-undated", "Undated Airtable records", "The OLD card includes these records without a reporting date.")
    if row["date"] < ledger_start:
        return ("old-before-ledger", "Airtable records before the ledger starts", f"These Airtable records are earlier than the first ledger posting on {ledger_start}.")
    if row["date"] > as_of:
        return ("old-future-dated", "Airtable dates after the ledger snapshot", "The Airtable card includes these dated amounts. They are after this ledger snapshot.")
    if section == "cogs" and row["return"] and row["amount"] < 0:
        return ("legacy-cogs-credits", "Legacy return credits", "The OLD cost chart includes these negative item costs.")
    return ("old-unmatched", "Airtable records without an equal ledger match",
            "These amounts contribute to the OLD chart. The comparison could not pair them to equal amounts using verified source links.")

def split_changes(section_id, old, new, old_cents, new_cents):
    old_groups, new_groups = defaultdict(list), defaultdict(list)
    for row in old:
        old_groups[airtable_key(section_id, row)].append(row)
    for row in new:
        key = ledger_key(section_id, row, old_groups)
        if key is None:
            key = ("unlinked", row["id"])
        new_groups[key].append(row)
    reasons = defaultdict(list)
    for key in dict.fromkeys((*old_groups, *new_groups)):
        left, right = old_groups[key], new_groups[key]
        if left and right:
            if sum(old_cents[row["id"]] for row in left) == sum(new_cents[row["id"]] for row in right):
                continue
            reason = ("linked-different", "Linked source records with different amounts",
                      "The OLD records and Finance entries share a source. Their totals differ in this period.")
            reasons[reason].extend(audit_record(row, "OLD", old_cents[row["id"]]) for row in left)
            reasons[reason].extend(audit_record(row, "Ledger", new_cents[row["id"]]) for row in right)
        else:
            for row in left:
                reasons[old_reason(section_id, row)].append(audit_record(row, "OLD", old_cents[row["id"]]))
            for row in right:
                reasons[ledger_reason(section_id, row)].append(audit_record(row, "Ledger", new_cents[row["id"]]))
    return reasons

snapshot = {"version": version, "asOf": as_of, "year": int(year), "periods": {}}
for period, card_index in (("all", 0), ("ytd", 1)):
    result = []
    for section_id, title, old_rows, new_rows, cards, _, limited_year in source["sections"]:
        if section_id not in mapping:
            continue
        codes, mapped, note = mapping[section_id]
        from_single_chart = old_rows is None
        old = source["scoped"]((new_rows if from_single_chart else old_rows) or [], period, limited_year)
        new = [row for row in posted_for(section_id, codes) if row["date"] <= as_of and (
            period != "ytd" and not limited_year or row["date"].startswith(year)
        )]
        old_card = None if cards is None else cards[card_index][int(from_single_chart)]
        old_cents = apportion(old, old_card)
        new_cents = apportion(new, None)
        old_total, new_total = sum(old_cents.values()), sum(new_cents.values())
        if old_card is not None and old_total != old_card:
            raise ValueError(f"{section_id}/{period}: source records do not reproduce the OLD chart")
        reasons = split_changes(section_id, old, new, old_cents, new_cents)
        entries = []
        for (reason_id, label, description), records in reasons.items():
            cents = sum(row["cents"] for row in records)
            if not cents:
                continue
            entries.append({"id": reason_id, "label": label, "description": description, "count": len(records), "cents": cents})
            records.sort(key=lambda row: (-abs(row["cents"]), row["id"]))
            for start in range(0, len(records), 250):
                save(output / version / period / section_id / reason_id / f"{start // 250 + 1}.json", {"records": records[start:start + 250]})
        entries.sort(key=lambda row: (-abs(row["cents"]), row["id"]))
        delta = new_total - old_total
        if sum(row["cents"] for row in entries) != delta:
            raise ValueError(f"{section_id}/{period}: reason amounts do not tie out")
        if period == "all":
            note += (" The Airtable card is already filtered to the current year, so Finance uses that year here too."
                     if limited_year else f" Posted ledger history in this snapshot starts on {ledger_start}.")
        result.append({"id": section_id, "title": title, "mapping": mapped, "note": note.strip(),
                       "oldCents": old_total, "newCents": new_total, "differenceCents": delta, "reasons": entries})
        print(period, section_id, old_total, new_total, delta, sum(row["count"] for row in entries))
    snapshot["periods"][period] = result
save(output / "ledger-summary.json", snapshot)
