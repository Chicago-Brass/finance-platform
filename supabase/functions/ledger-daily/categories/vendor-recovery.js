// A vendor credit records money recovered. It never closes a physical return.
import { expenseWorkerFields as F } from "../definitions.ts";
const { INVOICE_FIELDS: I, PURCHASE_ORDER_FIELDS: PO, TABLES: T } = F;
const links = (row, field) => (row.value(field) ?? []).map(link => link.id);
export const recoveryOrders = row => [...new Set([...links(row, I.purchaseOrders), ...links(row, I.creditOrders)])];

export async function isReturnRecovery(client, invoice) {
    const ids = recoveryOrders(invoice);
    if (!ids.length) {
        const types = invoice.value(I.transactionTypes) ?? [];
        return types.length > 0 && types.every(type => (type.name ?? type) === "Return Transaction");
    }
    const orders = await client.readRecords(T.purchaseOrders, ids, [PO.type], false);
    if (orders.length !== ids.length) throw new Error("Verify all linked purchase orders before recording a vendor recovery.");
    const returns = orders.filter(order => order.text(PO.type) === "Return PO");
    if (returns.length && returns.length !== ids.length) throw new Error("Separate return and ordinary PO credits before posting.");
    return returns.length > 0;
}
