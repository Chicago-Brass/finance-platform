"""Build a private Converted audit snapshot from read-only Airtable extracts.

Usage: python3 scripts/build-converted-discrepancy.py EXTRACT_DIR OUTPUT_DIR AS_OF
Never add either directory to Git. The extracts are JSON arrays of Airtable API records.
"""
import json
import os
import re
import sys
from collections import defaultdict
from decimal import Decimal, ROUND_FLOOR, ROUND_HALF_UP
from pathlib import Path

from discrepancy_references import DiscrepancyReferences

os.umask(0o077)
extract_dir, output_dir = map(Path, sys.argv[1:3])
as_of = sys.argv[3]
year = as_of[:4]
version = sys.argv[4] if len(sys.argv) > 4 else "audit-" + as_of

TABLES = {
    "old-mta": ("tblNcoC7APgbJ3kgf", "MTA", "Name"),
    "new-mta": ("tblDhJAJFVYBQ4plD", "MTA", "Name"),
    "old-tx": ("tblU1M7EGpWI2H71S", "Transaction", "Transaction ID"),
    "new-tx": ("tblKAChQnBIblK2gS", "Transaction", "Transaction ID"),
    "old-ap": ("tblvXOX5dTdz1YuTo", "Invoice", "Invoice Name"),
    "new-ap": ("tbldQXuqNEp8G5pfs", "Invoice", "Invoice ID"),
    "old-ar": ("tblf5FnTXJcLX8ec6", "Invoice", "Invoice No."),
    "old-payroll": ("tbl8h4WAptj3OswKH", "Payroll line", "Name"),
    "new-lines": ("tblV26TC0f6CKDneL", "Invoice line", "Invoice Line ID"),
    "po-lines": ("tblenG3gmoYXO8Gh9", "PO line", "Item No."),
    "depreciation": ("tblC0dbO5UMXzHma9", "Depreciation record", "Name"),
}

def load(name):
    return json.loads((extract_dir / f"{name}.json").read_text(), parse_float=Decimal)

def values(fields, key):
    value = fields.get(key)
    if value is None:
        return []
    return value if isinstance(value, list) else [value]

def first(fields, key):
    return next(iter(values(fields, key)), None)

def number(fields, key):
    value = first(fields, key)
    return Decimal(str(value)) if isinstance(value, (int, float, Decimal)) else Decimal(0)

def is_any(fields, key, *choices):
    return any(v in choices for v in values(fields, key))

def chart_date(fields, key):
    value = first(fields, key)
    return value[:10] if isinstance(value, str) and re.match(r"^\d{4}-\d{2}-\d{2}", value) else None

def rounded(value):
    return int(value.quantize(Decimal(1), rounding=ROUND_HALF_UP))

def apportioned_cents(rows, card_cents, *, allocated_cents=None):
    """Distribute fractional cents while preserving the rounded chart total."""
    exact = [row["amount"] * 100 for row in rows]
    floor = [int(value.to_integral_value(rounding=ROUND_FLOOR)) for value in exact]
    total = sum(exact, Decimal(0))
    target = rounded(total)
    # Airtable rounds its floating-point sums. Use the card's cent only when
    # the exact source sum is at the half-cent boundary.
    if card_cents is not None and abs(total - card_cents) <= Decimal("0.500001"):
        target = card_cents
    # A parent transaction may have received the extra cent from the chart total.
    if allocated_cents is not None:
        if abs(total - allocated_cents) >= 1:
            raise ValueError("Transaction allocation exceeds rounding tolerance")
        target = allocated_cents
    remaining = target - sum(floor)
    order = sorted(range(len(rows)), key=lambda i: (exact[i] - floor[i], rows[i]["id"]), reverse=True)
    for i in order[:remaining]:
        floor[i] += 1
    return dict(zip((row["id"] for row in rows), floor))

data = {}
for source in TABLES:
    records = {row["id"]: row["fields"] for row in load(source)}
    if (extract_dir / f"{source}-extra.json").exists():
        for row in load(f"{source}-extra"):
            if row["id"] in records:
                records[row["id"]].update(row["fields"])
    data[source] = records

references = DiscrepancyReferences(data)

accounts = {r["id"]: r["fields"] for r in load("coa")}
new_mta_keys = {}
for record_id, fields in data["new-mta"].items():
    source_id = first(fields, "Record ID - MTA on Schedule Base")
    if source_id:
        new_mta_keys[record_id] = source_id
mta_exact_ids = set(new_mta_keys.values()) & data["old-mta"].keys()

def matches_account(fields, key, *codes):
    return any(accounts.get(record_id, {}).get("Account Number") in codes for record_id in values(fields, key))

def old_ap_key(record_id, fields):
    return first(fields, "link to new Invoices migrated") or (
        re.search(r"\brec[A-Za-z0-9]{14}\b", fields.get("[dev] Migration Notes", "")).group()
        if re.search(r"\brec[A-Za-z0-9]{14}\b", fields.get("[dev] Migration Notes", "")) else record_id
    )

def mta_name(fields):
    return " ".join(str(fields.get("Name", "")).lower().split())

old_names = {mta_name(fields) for fields in data["old-mta"].values()}
new_names = {mta_name(fields) for fields in data["new-mta"].values()}
shared_mta_names = (old_names & new_names) - {""}
mta_by_name = {"old-mta": defaultdict(list), "new-mta": defaultdict(list)}
for source, names in mta_by_name.items():
    for record_id, fields in data[source].items():
        names[mta_name(fields)].append((record_id, fields))

def mta_key(record_id, fields):
    if record_id in mta_exact_ids:
        return record_id
    source = new_mta_keys.get(record_id)
    if source in mta_exact_ids:
        return source
    name = mta_name(fields)
    return ("name", name) if name in shared_mta_names else record_id

def tx_key(record_id, fields):
    return first(fields, "Transaction ID") or record_id

def legacy_payroll_key(record_id, fields):
    invoice = first(fields, "Linked Salary Invoice")
    fin_id = old_ap_key(invoice, data["old-ap"].get(invoice, {})) if invoice else record_id
    return (fin_id, tuple(sorted(values(fields, "Chart of Accounts"))))

def new_line_key(record_id, fields):
    return (first(fields, "Linked Invoice") or record_id, tuple(sorted(values(fields, "Chart of Accounts"))))

def legacy_payroll_invoice_date(record_id, fields):
    invoice, _ = legacy_payroll_key(record_id, fields)
    return (invoice, chart_date(fields, "Invoice Date"))

def new_payroll_invoice_date(record_id, fields):
    return (first(fields, "Linked Invoice") or record_id, chart_date(fields, "Invoice Date"))

def record_label(record_id, fields, title, source):
    label = str(first(fields, title) or record_id).strip()
    if source == "old-payroll":
        label = re.sub(r" *- *\d{4}-\d{2}-\d{2}T[\d:.]+Z$", "", label).strip(" -")
    if source == "new-lines":
        account = accounts.get(first(fields, "Chart of Accounts"), {}).get("Account Name")
        if account:
            label += f" · {account.strip()}"
    return label

def input_rows(source, date_field, amount_field, condition, key=None):
    table, kind, title = TABLES[source]
    result = []
    for record_id, fields in data[source].items():
        amount = number(fields, amount_field)
        if not amount or not condition(fields):
            continue
        result.append({
            "id": record_id, "label": record_label(record_id, fields, title, source),
            "date": chart_date(fields, date_field), "kind": kind, "table": table,
            "amount": amount, "key": key(record_id, fields) if key else record_id,
            "account": accounts.get(first(fields, "Chart of Accounts"), {}).get("Account Number"),
            "return": fields.get("MTA Return or Not?") in ("Return", "Return Item", "Return MTA") or
                is_any(fields, "Transaction Type", "Return Transaction") or (
                    source == "old-mta" and number(fields, "Extended Cost") < 0
                ),
        })
    return result

def has(fields, key):
    return bool(first(fields, key))

def not_display_or_return(f):
    return not is_any(f, "Transaction Type", "Display Transaction", "Return Transaction")

def old_order(f):
    return has(f, "Converted Date (from Transaction)") and is_any(f, "Status", "Order", "Delivered")

def new_converted(f):
    return has(f, "Converted Date (Rollup)")

def paid_old_income(f, invoice_type):
    return f.get("Invoice Type") == "Non-Product Invoice" and f.get("Non-Product Invoice Type") == invoice_type and has(f, "Check Date (from Payment) (from Payment Linked)")

def new_vendor_expense(f):
    return f.get("Vendor Type (AP)") == "AP - Expenses (Non-Sales Tax)"

def old_vendor_expense(f):
    return has(f, "Invoice Date") and is_any(f, "Type (from Vendor)", "Expense")

opex = ("OpEx - FIN (007)", "OpEx - General (009)", "OpEx - Tech (008)")
always = lambda f: True
records = input_rows
old_mta = "Converted Date (from Transaction)"
new_mta = "Converted Date (Rollup)"
invoice_date = "Invoice Date"
account_old = "Chart of Accounts"
account_new = "Linked Chart of Accounts"
identity = lambda record_id, fields: record_id

sections = []
chart_cards = json.loads((extract_dir / "chart-cards.json").read_text())
manual_evidence_path = extract_dir / "verified-manual-discounts.json"
manual_discounts = {}
if manual_evidence_path.exists():
    for verified in load("verified-manual-discounts"):
        invoice_ids = verified["fin_invoice_ids"]
        if len(invoice_ids) == 1 and verified["manual_discount_amount"] > 0:
            manual_discounts[invoice_ids[0]] = (
                set(verified["line_ids"]), rounded(verified["new_graph_magnitude"] * 100)
            )
def add(section_id, title, old, new, note="", *, limited_year=False):
    sections.append((section_id, title, old, new, chart_cards.get(section_id), note, limited_year))

# Chart comparisons use the linked editor snapshot.
add("sales", "Sales", records("old-mta", old_mta, "Extended", lambda f: old_order(f) or (
    number(f, "Extended") < 0 and not is_any(f, "To do When Received Back", "Request Back to Vendor")
), mta_key), records("new-mta", new_mta, "Extended Price", lambda f: new_converted(f) and not is_any(f, "Transaction Type", "Display Transaction"), mta_key),
    "OLD uses Extended and accepts ordered items or certain negative items. NEW uses Extended Price and excludes display transactions.")
add("coordination", "Coordination Fees Charged",
    records("old-tx", "Converted Date", "Coordination", lambda f: is_any(f, "Status *", "Order", "Delivered") and has(f, "Converted Date"), tx_key),
    records("new-tx", "Clear to Purchase (Converted)", "Coordination", lambda f: has(f, "Clear to Purchase (Converted)") and not_display_or_return(f) and number(f, "Coordination") > 0, tx_key),
    "Both charts use the coordination fee from the transaction. Their conversion and eligibility filters differ.")
add("cogs", "Cost of Goods Sold",
    records("old-mta", old_mta, "Extended Cost", lambda f: old_order(f) and f.get("MTA Type") != "Display Item", mta_key),
    records("new-mta", new_mta, "Extended Cost", lambda f: new_converted(f) and not_display_or_return(f) and not has(f, "Return Reason") and is_any(f, "Order Status", "Delivered", "Order"), mta_key),
    "Both charts use Extended Cost. NEW excludes return transactions and rows with a return reason.")
add("freight-in", "Freight & Handling In", records("old-ap", invoice_date, "Freight/Handling", lambda f: has(f, invoice_date), old_ap_key),
    records("new-ap", invoice_date, "Freight", lambda f: f.get("Invoice Type") == "AP" and is_any(f, "PO Status", "Confirmed", "Fully Received"), identity),
    "OLD sums invoice freight. NEW requires a confirmed or fully received purchase order.")
add("freight-out", "Freight & Handling Out", records("old-mta", old_mta, "Freight", old_order, mta_key),
    records("new-mta", new_mta, "Freight per MTA", lambda f: new_converted(f) and not_display_or_return(f) and not has(f, "Return Reason") and number(f, "Freight per MTA") > 0, mta_key),
    "Both chart amounts come from Airtable’s item-level freight. The filters differ by status, returns and display items.")
add("discounts", "Purchased Discounts & Rebate",
    records("old-ap", invoice_date, "Discounts/Rebates ", lambda f: has(f, "Payment Date (from Payments - NEW)") and f.get("PAID IN AX?") == "NOT PAID IN AX", old_ap_key),
    records("new-lines", "Paid Date", "Line Amount ", lambda f: f.get("Line Type") == "Discount" and f.get("Discount Line Status") == "Applied"
            and has(f, "Paid Date") and matches_account(f, account_old, "004.011", "913000"),
            lambda i, f: first(f, "Linked Invoice") or i),
    "OLD uses the legacy Discounts/Rebates formula. For product invoices it uses the regular discount taken and leaves out the separate Manual Discount Amount. FIN migrated applied vendor credits, rewards and rebates from that field into discount lines, along with ordinary early-payment discounts. OLD uses Invoice Date. NEW uses Paid Date and includes only applied discounts. The table keeps Airtable’s signs, so use the absolute-dollar comparison to see the increase in discounts.")
add("payroll", "Payroll and Other Expenses",
    records("old-payroll", invoice_date, "Amount", lambda f: has(f, invoice_date), legacy_payroll_invoice_date),
    records("new-lines", invoice_date, "Line Amount ", lambda f: (has(f, "Employee") and number(f, "Line Amount ") >= 0) or matches_account(f, account_old, "005.004", "005.301", "005.006", "525300"), new_payroll_invoice_date),
    "Both displayed cards use the current-year view. The charts also include several non-payroll expense accounts.", limited_year=True)
add("workers-comp", "Workers Compensation",
    records("old-payroll", invoice_date, "Amount", lambda f: matches_account(f, account_old, "525300"), legacy_payroll_key),
    records("new-lines", invoice_date, "Line Amount ", lambda f: has(f, invoice_date) and matches_account(f, account_old, "525300"), new_line_key),
    "Both charts use Invoice Date. The NEW view is filtered to the current year, including on its All Time card.")
add("occupancy", "Occupancy Expenses",
    records("old-ap", invoice_date, "Total Invoiced Amount", lambda f: old_vendor_expense(f) and is_any(f, "Category (from Chart of Accounts)", "Occupancy (006)"), old_ap_key),
    records("new-ap", invoice_date, "Invoice Amount", lambda f: new_vendor_expense(f) and is_any(f, "Category (from Linked Chart of Accounts)", "Occupancy (006)"), identity),
    "Both Airtable totals already use the current-year report scope.", limited_year=True)
add("operating-expenses", "Operating Expenses",
    records("old-ap", invoice_date, "Total Invoiced Amount", lambda f: old_vendor_expense(f) and is_any(f, "Category (from Chart of Accounts)", *opex), old_ap_key),
    records("new-ap", invoice_date, "Invoice Amount", lambda f: is_any(f, "Category (from Linked Chart of Accounts)", *opex), identity),
    "Both Airtable totals already use the current-year report scope. OLD also requires an Expense vendor.", limited_year=True)
add("trashed-product", "Trashed Product Expense",
    records("old-mta", "Item Conversion Date", "Extended Cost Absolute for Return", lambda f: has(f, "Item Conversion Date") and f.get("To do When Received Back") == "For Disposal" and "ALL.STRIKE.PLATE" not in str(f.get("Name", ""))),
    records("po-lines", "Stock Disposed Date", "Original Cost Extended", lambda f: has(f, "Dispose Stock")),
    "The second OLD card is filtered to the current year despite its All Time label. OLD uses item conversion dates. NEW uses disposal dates on PO lines.")
# Match historical disposals only when the item number and cost identify one line on each side.
disposals = next(section for section in sections if section[0] == "trashed-product")
disposals_by_item = defaultdict(list)
for row in disposals[3]:
    item = str(first(data["po-lines"][row["id"]], "Item No.") or "").strip().casefold()
    if item:
        disposals_by_item[item, rounded(row["amount"] * 100)].append(row)
legacy_disposal_matches = defaultdict(list)
for row in disposals[2]:
    item = row["label"].rsplit(" - ", 1)[-1].strip().casefold()
    key = item, rounded(row["amount"] * 100)
    if len(disposals_by_item.get(key, [])) == 1:
        legacy_disposal_matches[key].append(row)
for key, rows in legacy_disposal_matches.items():
    if len(rows) == 1:
        rows[0]["key"] = disposals_by_item[key][0]["id"]

add("display-library", "Display Library Replenishment",
    records("old-ap", invoice_date, "Invoice Total (Official)", lambda f: matches_account(f, account_old, "006.005") and is_any(f, "PO Type Indicator (from POs)", "This is a Display PO.") and is_any(f, "Invoice Status", "Paid", "Pay"), old_ap_key),
    records("new-ap", invoice_date, "Invoice Amount", lambda f: f.get("Invoice Type") == "AP" and has(f, "Related Purchase Order") and is_any(f, "PO Type", "Display PO")
            and not is_any(f, "PO Status", "Assembling", "Sent, Not Confirmed", "Pending, Questions / Issues", "Cancelled", "Inventory Adjustment"), identity),
    "OLD requires both a display PO and a Pay or Paid invoice. NEW follows the display purchase order and its status.")
add("shipping-insurance", "Shipping Insurance Premiums",
    records("old-ap", invoice_date, "Invoice Total (Official)", lambda f: matches_account(f, account_old, "009.013") and is_any(f, "Invoice Status", "Pay", "Paid"), old_ap_key),
    records("new-ap", invoice_date, "Invoice Amount", lambda f: f.get("Invoice Type") == "AP" and new_vendor_expense(f) and matches_account(f, account_new, "009.013"), identity),
    "Both charts include shipping insurance invoices. OLD uses Pay or Paid status and NEW uses the expense vendor type.")
add("misc-income", "Miscellaneous Income",
    records("old-ar", "Check Date (from Payment) (from Payment Linked)", "Invoice Total", lambda f: paid_old_income(f, "Misc Income")),
    records("new-ap", invoice_date, "Invoice Amount", lambda f: f.get("Vendor Type (AR)") == "AR - Non-Product" and matches_account(f, account_new, "010.001")),
    "OLD requires a legacy non-product invoice with a payment check date. NEW finds AR invoices assigned to Miscellaneous Income.")
add("interest-dividends", "Interest and Dividends",
    records("old-ar", "Check Date (from Payment) (from Payment Linked)", "Invoice Total", lambda f: paid_old_income(f, "Interest and Dividends")),
    records("new-ap", invoice_date, "Invoice Amount", lambda f: f.get("Invoice Type") == "AR" and f.get("Vendor Type (AR)") == "AR - Non-Product" and matches_account(f, account_new, "010.003", "931000")),
    "OLD requires a legacy non-product invoice with a payment check date. NEW finds AR invoices assigned to Interest and Dividends.")
add("inventory-adjustments", "Inventory Adjustments (work in progress)", None,
    records("po-lines", "Inventory Adjusted", "Original Cost Extended", lambda f: has(f, "Inventory Adjusted") and f.get("Line Source") == "Inventory Adjustment"),
    "Airtable has one chart for inventory adjustments. Year to date is calculated from the adjustment date because the Airtable card shows only the full total.")
add("sales-tax-discrepancy", "Sales Tax Discrepancy", None, [],
    "Airtable has one sales tax discrepancy chart with no qualifying amounts.")
add("depreciation", "Depreciation by Time Span", None, records("depreciation", "Date", "Amount Depreciated", always),
    "All time is the full depreciation schedule, including future amounts. Year to date includes only scheduled amounts for this year.")
add("error-account", "Error Account", None, None,
    "The Airtable section has a heading and no amount or records table.")

REASONS = {
    "rounding": ("Rounding on matched amounts", "The source amounts match at reporting precision. Airtable’s fractional-cent calculation changes the displayed amounts by a few cents."),
    "legacy-quote": ("Quote items counted by NEW", "The items are marked Quote in both tables. The OLD chart requires Order or Delivered. The NEW chart counts qualifying converted items regardless of Quote status."),
    "undated-return-sales": ("Return amounts with no OLD conversion date", "The OLD All Time card includes these negative item amounts. The NEW chart requires a conversion date."),
    "cogs-order-status": ("A cost item has no NEW order status", "The OLD item qualifies as an order. The corresponding NEW item has a blank order status, so the NEW chart excludes its cost."),
    "legacy-returns": ("Return credits included in OLD", "These negative item costs come out of the comparison when NEW excludes them."),
    "date-scope": ("Dates put the same record in different periods", "The related records use dates that fall in different reporting periods."),
    "date-or-value": ("Amount or date changed on linked records", "The matched records contributed different totals within the selected period."),
    "old-only": ("Included only in OLD", "The legacy view includes these amounts. No qualifying NEW counterpart was matched in this period."),
    "new-only": ("Included only in NEW", "The new view includes these amounts. No qualifying OLD counterpart was matched in this period."),
    "legacy-negative-coordination": ("Legacy negative coordination fee", "OLD records the negative fee. The NEW chart includes only positive coordination fees."),
    "freight-zero-in-new": ("Linked NEW invoices show zero freight", "The legacy invoice has a freight charge. Its linked FIN invoice has zero in the Freight field used by the NEW chart."),
    "freight-po-filter": ("Purchase order status excluded from NEW", "A linked FIN invoice has freight, but its purchase order is neither Confirmed nor Fully Received."),
    "legacy-insurance-lines": ("Insurance on FIN bills without payroll lines", "FIN records these costs on AP invoices. The NEW payroll chart sums invoice lines, and these bills have no matching invoice lines."),
    "legacy-tech-allowance": ("Tech allowance recorded in OLD", "The legacy chart includes these allowance lines. A qualifying NEW line was not matched."),
    "missing-invoice-date": ("Legacy lines with no Invoice Date", "The OLD All Time card includes these lines. A current-year Invoice Date filter excludes them."),
    "outside-new-year": ("Prior-year lines outside the NEW view", "The NEW view is filtered to the current invoice year. These legacy lines are included in the OLD All Time card."),
    "manual-discount-omitted": ("Manual credits and rebates omitted by OLD",
        "The migration audit verified these manual credits or rebates against the original AP records. FIN includes them in its linked discount lines. The contribution shown uses the original chart signs."),
    "fin-only-discount-payment": ("Discount paid only in FIN", "The OLD invoice exists. Payment was recorded in FIN, so the linked discount entered the NEW chart."),
    "discount-line-no-account": ("FIN discount line has no account", "The NEW chart requires the Purchase Discounts & Rebates account. The linked discount line has a blank account."),
    "discount-line-missing": ("No FIN discount line was found", "The OLD invoice shows a discount, but the FIN extract has no linked discount line."),
    "display-old-filter": ("OLD display filter returned no qualifying bills", "NEW uses the display PO and its status. The OLD combination of account, PO indicator and invoice status returned zero."),
    "discount-sign": ("Opposite signs on matched discounts", "OLD adds the discount on the invoice. NEW subtracts the linked discount lines. The difference includes any change in the discount amount."),
    "source-total": ("Records behind this chart", "These source records make up the single chart’s record total."),
}

def scoped(rows, period, limited_year):
    return [row for row in rows if not (period == "ytd" or limited_year) or (
        row["date"] and row["date"].startswith(year)
    )]

def grouped(rows):
    result = defaultdict(list)
    for row in rows:
        result[row["key"]].append(row)
    return result

def link_record(row, side, cents, is_comparison, reason, key):
    record = {**{field: row[field] for field in ("id", "label", "date", "kind", "table")},
              "side": side, "sourceCents": cents, "cents": -cents if side == "OLD" and is_comparison else cents}
    if reason in ("legacy-quote", "cogs-order-status"):
        source = "old-mta" if side == "NEW" else "new-mta"
        peers = mta_by_name[source][mta_name(data["new-mta" if side == "NEW" else "old-mta"][row["id"]])]
        if len(peers) == 1:
            record["counterpart"] = {"id": peers[0][0], "table": TABLES[source][0]}
    elif reason in ("freight-zero-in-new", "freight-po-filter"):
        record["counterpart"] = {"id": key, "table": TABLES["new-ap"][0]}
    elif reason == "fin-only-discount-payment":
        peers = legacy_invoices_by_fin[key]
        if len(peers) == 1:
            record["counterpart"] = {"id": peers[0][0], "table": TABLES["old-ap"][0]}
    elif reason == "discount-line-no-account":
        peers = fin_discount_lines[key]
        if len(peers) == 1:
            record["counterpart"] = {"id": peers[0][0], "table": TABLES["new-lines"][0]}
    references.attach(record)
    return record

legacy_invoices_by_fin = defaultdict(list)
for invoice_id, fields in data["old-ap"].items():
    legacy_invoices_by_fin[old_ap_key(invoice_id, fields)].append((invoice_id, fields))
fin_discount_lines = defaultdict(list)
for line_id, fields in data["new-lines"].items():
    if fields.get("Line Type") == "Discount" and (invoice := first(fields, "Linked Invoice")):
        fin_discount_lines[invoice].append((line_id, fields))

def breakdown(section_id, all_old, all_new, old, new, paired, old_card, new_card):
    old_cents = apportioned_cents(old, old_card)
    new_cents = apportioned_cents(new, new_card)
    if section_id == "cogs":
        # A negative return can share a tag name with the original sale.
        # Keep it separate from the standard cost that both charts include.
        old_groups = grouped([
            {**row, "key": ("excluded-return", row["id"])} if row["return"] and row["amount"] < 0 else row
            for row in old
        ])
    else:
        old_groups = grouped(old)
    new_groups = grouped(new)
    all_old_keys = {row["key"] for row in all_old}
    all_new_keys = {row["key"] for row in all_new}
    reasons = defaultdict(list)
    for key in dict.fromkeys((*old_groups, *new_groups)):
        old_members = old_groups.get(key, [])
        new_members = new_groups.get(key, [])
        old_sum = sum(old_cents[row["id"]] for row in old_members)
        new_sum = sum(new_cents[row["id"]] for row in new_members)
        if paired and new_sum == old_sum:
            continue
        verified_manual = manual_discounts.get(key) if section_id == "discounts" else None
        if not paired:
            reason = "source-total"
        elif verified_manual == ({row["id"] for row in new_members}, abs(new_sum)):
            reason = "manual-discount-omitted"
        elif old_members and new_members:
            old_exact = sum(row["amount"] for row in old_members)
            new_exact = sum(row["amount"] for row in new_members)
            if section_id == "discounts" and old_sum > 0 > new_sum:
                reason = "discount-sign"
            elif abs(old_exact - new_exact) < Decimal("0.005") and abs(old_sum - new_sum) <= 1:
                reason = "rounding"
            else:
                reason = "date-or-value"
        elif old_members and section_id == "cogs" and all(row["return"] and row["amount"] < 0 for row in old_members):
            reason = "legacy-returns"
        elif old_members and section_id == "cogs" and all(
            len(peers := mta_by_name["new-mta"][mta_name(data["old-mta"][row["id"]])]) == 1
            and not has(peers[0][1], "Order Status") for row in old_members
        ):
            reason = "cogs-order-status"
        elif new_members and section_id in ("sales", "freight-out") and all(
            len(peers := mta_by_name["old-mta"][mta_name(data["new-mta"][row["id"]])]) == 1
            and is_any(peers[0][1], "Status", "Quote") for row in new_members
        ):
            reason = "legacy-quote"
        elif old_members and section_id == "sales" and all(not row["date"] and row["amount"] < 0 for row in old_members):
            reason = "undated-return-sales"
        elif old_members and section_id == "coordination" and all(row["amount"] < 0 for row in old_members):
            reason = "legacy-negative-coordination"
        elif old_members and section_id == "freight-in" and key in data["new-ap"]:
            counterpart = data["new-ap"][key]
            if number(counterpart, "Freight") == 0:
                reason = "freight-zero-in-new"
            elif not is_any(counterpart, "PO Status", "Confirmed", "Fully Received"):
                reason = "freight-po-filter"
            else:
                reason = "date-scope" if key in all_new_keys else "old-only"
        elif old_members and section_id == "payroll" and all(row["account"] == "005.004" for row in old_members):
            reason = "legacy-insurance-lines"
        elif old_members and section_id == "payroll" and all(row["account"] == "005.102" for row in old_members):
            reason = "legacy-tech-allowance"
        elif section_id == "discounts" and new_members and key not in all_old_keys and (
            len(peers := legacy_invoices_by_fin[key]) == 1 and peers[0][1].get("PAID IN AX?") == "NOT PAID IN AX"
            and not has(peers[0][1], "Payment Date (from Payments - NEW)")
        ):
            reason = "fin-only-discount-payment"
        elif section_id == "discounts" and old_members and key not in all_new_keys and key in data["new-ap"]:
            peers = fin_discount_lines[key]
            if peers and all(not has(fields, "Chart of Accounts") for _, fields in peers):
                reason = "discount-line-no-account"
            else:
                reason = "old-only" if peers else "discount-line-missing"
        elif section_id == "display-library" and new_members and not all_old:
            reason = "display-old-filter"
        elif old_members and section_id == "workers-comp":
            reason = "missing-invoice-date" if all(not row["date"] for row in old_members) else "outside-new-year"
        elif (old_members and key in all_new_keys) or (new_members and key in all_old_keys):
            reason = "date-scope"
        else:
            reason = "old-only" if old_members else "new-only"
        remaining_old = defaultdict(list)
        for row in old_members:
            remaining_old[old_cents[row["id"]]].append(row)
        for row in new_members:
            cents = new_cents[row["id"]]
            if remaining_old[cents]:
                remaining_old[cents].pop()
            else:
                reasons[reason].append(link_record(row, "NEW", cents, paired, reason, key))
        reasons[reason].extend(
            link_record(row, "OLD", cents, paired, reason, key)
            for cents, remaining in remaining_old.items() for row in remaining
        )
    return reasons, sum(old_cents.values()), sum(new_cents.values())

def save(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")))

if __name__ == "__main__":
    snapshot = {"version": version, "asOf": as_of, "year": int(year), "periods": {}}
    for period, card_index in (("all", 0), ("ytd", 1)):
        summary = []
        for section_id, title, all_old, all_new, cards, note, limited_year in sections:
            old = scoped(all_old or [], period, limited_year)
            new = scoped(all_new or [], period, limited_year or section_id == "workers-comp")
            captured_old, captured_new = cards[card_index] if cards is not None else (None, None)
            paired = captured_old is not None and captured_new is not None
            reasons, old_total, new_total = breakdown(section_id, all_old or [], all_new or [], old, new, paired, captured_old, captured_new)
            display_old = captured_old if cards is not None else old_total if all_old is not None else None
            display_new = captured_new if captured_new is not None else new_total if all_new is not None else None
            difference = display_new - display_old if paired else None
            observed = difference if paired else display_new if display_new is not None else display_old
            reason_rows = []
            for reason_id, items in reasons.items():
                if not items or not sum(row["cents"] for row in items):
                    continue
                items.sort(key=lambda row: (-abs(row["cents"]), row["id"], row["side"]))
                label, explanation = REASONS[reason_id]
                reason_rows.append({"id": reason_id, "label": label, "description": explanation,
                                    "count": len(items), "cents": sum(row["cents"] for row in items)})
                for index in range(0, len(items), 50):
                    save(output_dir / version / period / section_id / reason_id / f"{index // 50 + 1}.json",
                         {"records": items[index:index + 50]})
            reason_rows.sort(key=lambda row: -abs(row["cents"]))
            source_delta = sum(row["cents"] for row in reason_rows)
            if observed is not None and source_delta != observed:
                reason_rows.append({
                    "id": "unverified", "label": "Remaining chart difference",
                    "description": "The source calculation differs from the Airtable card by this amount. No individual source record has been verified for it.",
                    "count": 0, "cents": observed - source_delta,
                })
            if paired:
                assert source_delta == new_total - old_total
                assert sum(row["cents"] for row in reason_rows) == difference
            entry = {"id": section_id, "title": title, "oldCents": display_old, "newCents": display_new,
                     "differenceCents": difference, "reasons": reason_rows}
            if section_id == "discounts" and paired:
                increase = (abs(display_new) - abs(display_old)) / 100
                note = f"Measured as positive amounts, NEW shows ${increase:,.2f} more in discounts for this period. " + note
            if paired and (old_total != display_old or new_total != display_new) and source_delta == difference:
                note += " The source record calculation reaches the chart difference. The individual chart totals differ from the source calculation."
            if section_id == "discounts":
                normalized = abs(display_new) - abs(display_old)
                if normalized > 0:
                    note += f" NEW shows ${normalized / 100:,.2f} more in discounts after comparing both cards as positive amounts."
                    verified_rows = reasons.get("manual-discount-omitted", [])
                    verified_impact = abs(sum(row["sourceCents"] for row in verified_rows if row["side"] == "NEW")) - abs(
                        sum(row["sourceCents"] for row in verified_rows if row["side"] == "OLD")
                    )
                    if verified_impact > 0:
                        note += f" Verified manual credits and rebates explain ${verified_impact / 100:,.2f} of that increase."
            if note:
                entry["note"] = note
            summary.append(entry)
            print(period, section_id, len(old), len(new), old_total, new_total, "vs", captured_old, captured_new,
                  "residual", None if observed is None else observed - source_delta)
        snapshot["periods"][period] = summary
    save(output_dir / "summary.json", snapshot)
