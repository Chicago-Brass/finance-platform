import type { AirtableClient, AirtableRecord } from "../airtable.ts";
import { expenseWorkerFields as F, INVOICE_BRANCH_FIELDS, invoiceWorkerFields as IF } from "../definitions.ts";
import { invoiceBranches, operatingBranch } from "./invoice-branch.ts";

const { TABLES: T, INVOICE_FIELDS: I, PURCHASE_ORDER_FIELDS: PO } = F;
const { TABLES: IT, TRANSACTION_FIELDS: TX } = IF;
const linkedOrders = (invoice: AirtableRecord): string[] =>
    (invoice.value(I.purchaseOrders) ?? []).map((link: { id: string }) => link.id);
const unique = <T>(values: T[]) => [...new Set(values)];

export async function readProductPurchases(client: AirtableClient, invoices: AirtableRecord[]) {
    const poIds = unique(invoices.flatMap(linkedOrders));
    const orders = poIds.length
        ? await client.readRecords(T.purchaseOrders, poIds, [PO.type, PO.transactions], false)
        : [];
    const byId = new Map(orders.map(order => [order.id, order]));
    const kind = (invoice: AirtableRecord) => {
        const ids = linkedOrders(invoice);
        const displayCount = ids.filter(id => byId.get(id)?.text(PO.type) === "Display PO").length;
        return !displayCount ? "product" : displayCount === ids.length ? "display" : "mixed";
    };
    const needsPOBranch = (invoice: AirtableRecord) => kind(invoice) === "display" &&
        !invoiceBranches(invoice).length && !(invoice.value(INVOICE_BRANCH_FIELDS.transactionBranch) ?? []).length;
    const transactionNumbers = (invoice: AirtableRecord) => {
        const numbers = linkedOrders(invoice).map(id => byId.get(id)?.text(PO.transactions).split(",").map(n => n.trim()) ?? []);
        if (numbers.some(row => !row.length || !row.every(n => /^\d+$/.test(n)))) return [];
        return unique(numbers.flat().map(Number));
    };
    const numbers = unique(invoices.filter(needsPOBranch).flatMap(transactionNumbers));
    const transactions = new Map<number, string | null>();
    for (let i = 0; i < numbers.length; i += 40) {
        const batch = numbers.slice(i, i + 40);
        const formula = `OR(${batch.map(number => client.eq(IT.transactions, TX.number, number)).join(",")})`;
        const { records } = await client.queryRecords(IT.transactions, formula, [TX.number, TX.type, TX.branch]);
        for (const record of records) {
            const number = Number(record.value(TX.number));
            const branches = unique((record.value(TX.branch) ?? []).map((value: { name: string }) => operatingBranch(value.name))) as string[];
            const branch = record.text(TX.type) === "Display Transaction" && branches.length === 1 ? branches[0] : null;
            transactions.set(number, transactions.has(number) ? null : branch);
        }
    }
    const branch = (invoice: AirtableRecord) => {
        const original = invoiceBranches(invoice);
        if (!needsPOBranch(invoice)) return original;
        const candidates = unique(transactionNumbers(invoice).map(number => transactions.get(number)));
        return candidates.length === 1 && candidates[0] ? [candidates[0]] : [];
    };
    return { kind, branch };
}
