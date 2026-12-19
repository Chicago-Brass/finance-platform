"""Find display references from the source records linked to an audit row."""
import re
from urllib.parse import urlparse


def reference_values(fields, key):
    value = fields.get(key)
    return value if isinstance(value, list) else [value] if value is not None else []


def reference_text(value):
    if not isinstance(value, (str, int)):
        return None
    label = str(value).strip()
    return label if label and label.casefold() not in {"-", "n/a", "none", "0", "inv."} else None


def fin_invoice_number(fields):
    if number := reference_text(fields.get("Invoice ID (Short)")):
        return number
    # The FIN primary field embeds the invoice identifier between these delimiters.
    label = fields.get("Invoice ID") or ""
    match = re.match(r"^INV - ([A-Za-z0-9./#_-]+) - Invoice\b", label)
    return f"INV.{match[1]}" if match and re.search(r"\d", match[1]) else None


class DiscrepancyReferences:
    def __init__(self, data, ledger_lines=()):
        self.records = {
            record_id: (source, fields)
            for source, records in data.items()
            for record_id, fields in records.items()
        }
        self.ledger_lines = {str(line["id"]): line for line in ledger_lines}

    def attach(self, record):
        ids = [record["id"]]
        if counterpart := record.get("counterpart"):
            ids.append(counterpart["id"])
        if source_url := record.get("sourceUrl"):
            url = urlparse(source_url)
            if url.scheme == "https" and url.hostname == "airtable.com":
                ids.extend(segment for segment in url.path.split("/") if re.fullmatch(r"rec[A-Za-z0-9]{14}", segment))
        if record.get("side") == "Ledger" and (line := self.ledger_lines.get(record["id"])):
            ids.extend([line.get("airtable_record_id"), line["entry"].get("source_record_id")])
            for field in ("airtable_record_ids", "invoice_ref", "order_ref"):
                ids.extend(line.get(field) or [])

        transactions, invoices, seen = set(), set(), set()
        while ids:
            record_id = ids.pop()
            if not record_id or record_id in seen or record_id not in self.records:
                continue
            seen.add(record_id)
            source, fields = self.records[record_id]
            if source in {"new-tx", "old-tx"}:
                if number := reference_text(fields.get("Transaction ID")):
                    transactions.add(number)
            elif source in {"new-ap", "old-ar", "old-ap"}:
                if source == "new-ap":
                    number = fin_invoice_number(fields)
                elif source == "old-ar":
                    number = reference_text(fields.get("Invoice No."))
                else:
                    number = reference_text(fields.get("Invoice Number"))
                    ids.extend(reference_values(fields, "link to new Invoices migrated"))
                if number:
                    invoices.add(number)
                for field in ("Linked Transaction", "Transaction", "Transactions"):
                    ids.extend(reference_values(fields, field))
            elif source in {"new-mta", "old-mta", "po-lines"}:
                for field in ("Transaction", "Transactions", "Linked Transaction"):
                    ids.extend(reference_values(fields, field))
            elif source in {"new-lines", "old-payroll"}:
                for field in ("Linked Invoice", "Linked Salary Invoice"):
                    ids.extend(reference_values(fields, field))

        if transactions:
            record["transactionNumbers"] = sorted(transactions)
        if invoices:
            record["invoiceNumbers"] = sorted(invoices)
