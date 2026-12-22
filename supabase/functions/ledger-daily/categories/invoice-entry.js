// Invoice Entry categories. The source owns its journal links; the generic writer records final account pairs.
import { DEFERRED_SALES_TAX, salesTaxPayable } from "../../_shared/sales-tax-accounts.ts";
import { combinedInvoiceBranches, invoiceBranches } from "./invoice-branch.ts";
import { CARD_LIABILITY_ACCOUNTS, CARD_REBATE_INCOME, invoiceWorkerFields as fields } from "../definitions.ts";
import { OPERATING_EXPENSE_ACCOUNT_MAPPING } from "../rules/expense-accounts.ts";
import { allocateInvoicePaymentCents } from "./payment-allocation.ts";
const SMALL_OVERPAYMENT_CENTS = 100;
const FIXED_ASSET_ACCOUNTS = new Map([
    ["recFJ4VqOAF9ywdrJ", "143.100"], // Leasehold Improvements
    ["rec212rPWpVSmXh8X", "143.300"], // Display Fixtures & Equipment
    ["recMMetXo1rbkC23L", "151.100"], // Automobiles
]);

import { isReturnRecovery, recoveryOrders } from "./vendor-recovery.js";
export function createCategories(client, customerBalance, readProductHistory) {
    const { TABLES: T, INVOICE_FIELDS: I, PAYMENT_FIELDS: P, SHIPPING_FIELDS: S, MTA_FIELDS: M, ACCOUNT_FIELDS: A } = fields;

    const shipmentHistories = new Map();

    // ==================== CORE ====================

    async function handleDepositInvoice(data, results) {
        if (!isDeposit(data.invoice)) return;
        const invoice = data.invoice;
        const gross = moneyUnits(invoice.value(I.amount), 2, "Deposit Invoice Amount");
        if (!gross) return;
        const category = "Deposit Invoice Created";
        // Gross AR settles against the payment. Only the pre-tax deposit funds revenue.
        const { tax } = await invoiceCharges(invoice, gross);
        const context = invoiceContext(data, [invoice]);
        const pairs = [];
        addResult(pairs, category, "121.100", "221.100", gross - tax, context);
        addResult(pairs, category, "121.100", DEFERRED_SALES_TAX, tax, context);
        results.push({ category, postings: pairs.flatMap(pair => pair.postings) });
    }
    async function handleDepositPayment(data, results) {
        if (!sent(data)) return;
        const invoices = data.invoices.filter(isDeposit);
        await addPayment(results, data, "Deposit Invoice Paid", invoices, "121.100", true);
    }
    async function handleShipment(data, results) {
        if (!data.record.value(S.shipped) || !data.record.value(S.date)) return;
        const transactionIds = ids(data.record, S.transactions);
        const mtaIds = ids(data.record, S.mtas);
        if (!transactionIds.length || !mtaIds.length) return;
        if (transactionIds.length !== 1) throw new Error("Shipping Record must link exactly one Transaction; multiple transaction allocation is not defined.");
        const transaction = await client.readRecord(T.transactions, transactionIds[0], Object.values(fields.TRANSACTION_FIELDS));
        if (!transaction) throw new Error("Shipping Record transaction is missing.");
        const invoices = await client.readRecords(T.invoices, ids(transaction, fields.TRANSACTION_FIELDS.invoices), Object.values(I));
        const deposits = invoices.filter(isDeposit);
        if (!deposits.length) return;
        if (deposits.length !== 1) throw new Error("Transaction must identify exactly one deposit invoice; multiple deposit allocation is not defined.");
        const deposit = deposits[0];
        const gross = moneyUnits(deposit.value(I.amount), 2, "Deposit Invoice Amount");
        if (gross < 0) throw new Error("Deposit invoice amount must be nonnegative.");
        // Pre-2026 deposits already released against the historical opening balance.
        const legacy = deposit.text(I.date).slice(0, 10) < "2026-01-01";
        const owner = firstCustomerInvoice(invoices);
        const fees = owner?.id === deposit.id
            ? orderCharges(deposit, transaction, gross, legacy)
            : { freight: 0, coordination: 0, tax: 0 };
        const depositCents = gross - fees.tax;
        const history = await shipmentHistory(transaction);
        const index = history.findIndex(shipment => shipment.id === data.record.id);
        if (index < 0) throw new Error("Current shipment is missing from the linked transaction history.");
        const releases = history.slice(0, index + 1);
        const itemIds = releases.flatMap(shipment => shipment.mtaIds);
        if (new Set(itemIds).size !== itemIds.length) throw new Error("An item appears on multiple shipments of the same transaction.");
        const items = new Map((await client.readRecords(T.mtas, itemIds, Object.values(M))).map(item => [item.id, item]));
        function shipmentValue(shipment) {
            const mtas = shipment.mtaIds;
            if (!mtas.length) throw new Error("A shipped record in this transaction has no items.");
            return Math.round(mtas.reduce((total, id) => {
                const item = items.get(id);
                if (!ids(item, M.transactions).includes(transaction.id)) throw new Error("A shipped item links to a different transaction.");
                const units = moneyUnits(item.value(legacy ? M.legacyAmount : M.amount), 4,
                    legacy ? "MTAs.Extended Sell Price" : "MTAs.Extended Price");
                if (units < 0) throw new Error("Negative shipped item value requires review before deposit release.");
                return checkedTotal(total, units);
            }, 0) / 100);
        }
        const shippedBefore = releases.slice(0, -1).map(shipmentValue).reduce(checkedTotal, 0);
        const shippedCents = shipmentValue(history[index]);
        const shippedThrough = checkedTotal(shippedBefore, shippedCents);
        function earnedThrough(billedMerchandise) {
            if (legacy) return { freight: Math.min(fees.freight, billedMerchandise), coordination: 0, total: Math.min(depositCents, billedMerchandise) };
            const freight = billedMerchandise > 0 ? fees.freight : 0;
            const coordination = billedMerchandise > 0 ? fees.coordination : 0;
            const charges = checkedTotal(freight, coordination);
            const revenue = checkedTotal(Math.min(billedMerchandise, depositCents - charges), charges);
            return { freight, coordination, total: revenue };
        }
        const before = earnedThrough(shippedBefore);
        const through = earnedThrough(shippedThrough);
        const release = through.total - before.total;
        if (!release) return;
        const freightRelease = through.freight - before.freight;
        const coordinationRelease = through.coordination - before.coordination;
        const mtas = mtaIds.map(id => items.get(id));
        const context = { ...invoiceContext(data, deposits), sourceRecordIds: mtaIds.slice().sort(),
            transactionRecordIds: transactionIds,
            stateRecordIds: [...new Set(mtas.flatMap(mta => ids(mta, M.states)))].sort() };
        addRevenueSplit(results, "Shipment Against Customer Deposit", "221.100", release, {
            freight: freightRelease, coordination: coordinationRelease,
        }, context);
        results.at(-1).entryKey = JSON.stringify([deposit.id, checkedTotal(shippedCents, legacy ? 0 : checkedTotal(freightRelease, coordinationRelease)), "airtable-history"]);
    }
    async function shipmentHistory(transaction) {
        const cached = shipmentHistories.get(transaction.id);
        if (cached) return cached;
        // Airtable filters linked fields by their display value; confirm the actual link IDs below.
        const label = transaction.name;
        if (!/^\d+$/.test(label)) throw new Error("A transaction needs its numeric Transaction ID to find shipment history.");
        const link = client.field(T.shipping, S.transactions);
        const formula = `AND(${client.field(T.shipping, S.shipped)},${client.field(T.shipping, S.date)},FIND(${JSON.stringify("," + label + ",")},"," & ARRAYJOIN(${link},",") & ",")>0)`;
        const history = [];
        let offset = null;
        do {
            const page = await client.queryRecords(T.shipping, formula, Object.values(S), offset);
            for (const row of page.records) {
                const references = ids(row, S.transactions);
                if (!references.includes(transaction.id)) continue;
                if (references.length !== 1) throw new Error("A shipment in this history links multiple transactions.");
                const shipOutTime = Date.parse(row.text(S.date));
                if (!Number.isFinite(shipOutTime)) throw new Error("A shipment in this history has an invalid Ship Out Date.");
                // The runner evicts processed records from the Airtable client cache.
                history.push({ id: row.id, createdTime: row.createdTime, shipOutTime, mtaIds: ids(row, S.mtas) });
            }
            offset = page.offset;
        } while (offset);
        history.sort((a, b) => a.shipOutTime - b.shipOutTime || recordOrder(a, b));
        shipmentHistories.set(transaction.id, history);
        return history;
    }
    async function handleBalanceInvoice(data, results) {
        if (!isBalance(data.invoice)) return;
        const invoice = data.invoice;
        const category = "Full or Balance Invoice Created";
        const gross = moneyUnits(invoice.value(I.amount), 2, "Invoice Amount");
        // Transaction freight can be present even on an approved zero-dollar full invoice.
        if (gross === 0) return;
        const context = invoiceContext(data, [invoice]);
        const charges = invoice.text(I.kind) === "Full Invoice"
            ? await invoiceCharges(invoice, gross)
            : { freight: 0, coordination: 0, tax: 0 };
        addRevenueSplit(results, category, "121.100", gross, charges, context);
    }

    // These lookups repeat on every invoice. Only the owner can split them.
    async function invoiceCharges(invoice, gross) {
        const none = { freight: 0, coordination: 0, tax: 0 };
        if (!invoice.value(I.salesTax) && !invoice.value(I.freight) &&
            !invoice.value(I.coordination)?.some(value => value)) return none;
        const links = ids(invoice, I.transactions);
        if (links.length !== 1) throw new Error("Customer charges require exactly one transaction.");
        const transaction = await client.readRecord(T.transactions, links[0], Object.values(fields.TRANSACTION_FIELDS));
        if (!transaction) throw new Error("Customer transaction is missing.");
        const invoiceIds = ids(transaction, fields.TRANSACTION_FIELDS.invoices);
        if (!invoiceIds.includes(invoice.id)) throw new Error("Transaction does not link this invoice.");
        const invoices = await client.readRecords(T.invoices, invoiceIds, Object.values(I));
        if (invoices.filter(isDeposit).length > 1)
            throw new Error("Correct multiple deposit invoices in Airtable before posting.");
        if (firstCustomerInvoice(invoices)?.id !== invoice.id) return none;
        return orderCharges(invoice, transaction, gross);
    }

    function orderCharges(invoice, transaction, gross, legacy = false) {
        const amount = legacy ? 0 : moneyUnits(invoice.value(I.salesTax) ?? 0, 2, "Total Sales Tax");
        const code = transaction.text(fields.TRANSACTION_FIELDS.taxState);
        if (amount && !code.trim()) throw new Error("Taxable transaction is missing its sales tax state.");
        const tax = salesTaxPayable(code) ? amount : 0;
        if (tax && (Math.sign(tax) !== Math.sign(gross) || Math.abs(tax) > Math.abs(gross)))
            throw new Error("Sales tax must fit on the first customer invoice.");
        if (gross < 0 && !invoice.value(I.freight) && !invoice.value(I.coordination)?.some(value => value))
            return { freight: 0, coordination: 0, tax };
        return { ...revenueFees(invoice, gross - tax, !legacy), tax };
    }
    function recordOrder(a, b) {
        return (a.createdTime ?? "").localeCompare(b.createdTime ?? "") || a.id.localeCompare(b.id);
    }
    function firstCustomerInvoice(invoices) {
        return invoices.filter(invoice => (isDeposit(invoice) || (isBalance(invoice) && invoice.text(I.kind) === "Full Invoice"
            && moneyUnits(invoice.value(I.amount), 2, "Invoice Amount") !== 0))
            && /^\d{4}-\d{2}-\d{2}/.test(invoice.text(I.date)))
            .sort((a, b) => a.text(I.date).localeCompare(b.text(I.date)) || recordOrder(a, b))[0];
    }
    function revenueFees(invoice, cap, includeCoordination = true) {
        const freight = moneyUnits(invoice.value(I.freight) ?? 0, 2, "Total Freight (from Transaction)");
        if (freight < 0 || freight > cap) throw new Error("Client freight must be nonnegative and fit on the first customer invoice.");
        const lookup = includeCoordination ? invoice.value(I.coordination) ?? [] : [];
        if (!Array.isArray(lookup) || lookup.length > 1)
            throw new Error("First invoice coordination must identify one transaction amount.");
        // Only positive coordination fees are split. A negative amount stays in the invoice net.
        const coordination = Math.max(0, moneyUnits(lookup[0] ?? 0, 2, "Coordination (from Linked Transaction)"));
        if (checkedTotal(freight, coordination) > cap)
            throw new Error("Freight and coordination must both fit on the first customer invoice.");
        return { freight, coordination };
    }
    function addRevenueSplit(results, category, debit, total, { freight, coordination, tax = 0 }, context) {
        const pairs = [];
        if (freight) addResult(pairs, category, debit, "004.003", freight, context);
        if (coordination) addResult(pairs, category, debit, "004.002", coordination, context);
        if (tax) addResult(pairs, category, debit, DEFERRED_SALES_TAX, tax, context);
        addResult(pairs, category, debit, "004.001", total - freight - coordination - tax, context);
        if (pairs.length) results.push({ category, postings: pairs.flatMap(pair => pair.postings) });
    }
    async function handleBalancePayment(data, results, overpaymentOnly) {
        if (!sent(data)) return;
        const invoices = data.invoices.filter(isBalance).sort((a,b)=>a.id.localeCompare(b.id));
        if (!invoices.length) return;
        const numeric = data.payment.value(P.amount);
        const received = moneyUnits(numeric, 2, "Payment Amount");
        if (!received) return;
        if (received<0) {
            if (!overpaymentOnly) await addPayment(results,data,"Full or Balance Invoice Paid",invoices,"121.100",true);
            return;
        }
        if (!customerBalance) throw new Error("Customer AR balance reader is not configured.");
        const complete = ids(data.payment, P.invoices).length === invoices.length;
        const balances=[];
        for (const invoice of invoices) {
            const face = moneyUnits(invoice.value(I.amount),2,"Invoice Amount");
            if (face < 0) throw new Error("A full or balance invoice must have a nonnegative amount.");
            const day=data.payment.text(P.date).slice(0,10);
            const invoiceDay=invoice.text(I.date).slice(0,10);
            if (!/^\d{4}-\d{2}-\d{2}$/.test(invoiceDay)) throw new Error("Linked customer invoice accounting date is missing or invalid.");
            const linkedIds=ids(invoice,I.payments).filter(id=>id!==data.payment.id);
            const linked=await client.readRecords(T.payments,linkedIds,[P.date,P.recordType,P.sent,P.cancelled,P.amount]);
            const earlierIds=linked.filter(payment=>{
                const date=payment.text(P.date).slice(0,10);
                return sent({payment}) && payment.value(P.amount)>0 &&
                    (date<day || (date===day && payment.id<data.payment.id));
            }).map(payment=>payment.id);
            const order={day,earlierIds,faceCents:face};
            const open = await customerBalance.receivable(invoice.id,data.payment.id,order);
            if (open == null) throw new Error("Could not verify the linked customer invoice balance.");
            balances.push({ invoiceId:invoice.id, openCents:open ?? 0, order, cap:Math.min(face,open ?? 0) });
        }
        const totalOpen=balances.reduce((sum,balance)=>checkedTotal(sum,balance.cap),0);
        const wholeSettlement=complete && received>=totalOpen;
        const parts=balances.map(({ cap }, i)=>wholeSettlement ? cap : complete && invoices.length===1 ? received :
            allocateInvoicePaymentCents(numeric,data.invoices,[invoices[i]],I.paymentProportion));
        if (parts.some((part,i)=>part<0 || part>balances[i].cap))
            throw new Error("Receipt allocations exceed open invoice balances. Confirm the intended allocation.");
        const applied=parts.reduce(checkedTotal,0);
        const excess=complete ? received-applied : 0;
        if (excess<0 || (complete && !wholeSettlement && excess>0))
            throw new Error("Receipt allocation does not reconcile to the confirmed cash amount.");
        const discrepancy = excess > 0 && excess <= SMALL_OVERPAYMENT_CENTS ? excess : 0;
        const customerCredit = excess - discrepancy;
        if (overpaymentOnly && !customerCredit) return;
        if (excess && invoices.length>1) {
            const clients = invoices.map(invoice=>ids(invoice,I.clients));
            if (clients.some(linked=>linked.length!==1 || linked[0]!==clients[0][0]) || new Set(invoices.flatMap(invoiceBranches)).size>1)
                throw new Error("An excess across several invoices requires one verified customer and no conflicting known branches.");
        }
        const bank=await singleAccount(data.payment,P.accounts,"Receipt");
        const arPostings=[];
        for (let i=0;i<invoices.length;i++) {
            const leg=[];
            const extra = !discrepancy ? 0 : invoices.length === 1 ? discrepancy :
                allocateInvoicePaymentCents(discrepancy / 100, invoices, [invoices[i]], I.paymentProportion);
            if (extra < 0) throw new Error("Receipt discrepancy requires positive invoice allocations.");
            addResult(leg,"Full or Balance Invoice Paid",bank,"121.100",checkedTotal(parts[i],extra),invoiceContext(data,[invoices[i]]));
            if (leg.length) arPostings.push(leg[0].postings[0]);
        }
        if (arPostings.length) results.push({ruleCode:"INV-16",category:"Full or Balance Invoice Paid",postings:arPostings,
            ...(discrepancy ? { notes: `Overpayment discrepancy of ${(discrepancy / 100).toFixed(2)} remains in Accounts Receivable for manual adjustment.` } : {})});
        if (customerCredit) {
            addResult(results,"Client Overpayment Received",bank,"221.300",customerCredit,invoiceContext(data,invoices));
            results.at(-1).ruleCode="PAY-03";
        }
        data.customerSettlement={
            receivables:balances.map(({invoiceId,openCents,order})=>({invoiceId,openCents,order})),
            ...(excess ? {legacyCreditIds:ids(data.payment,P.generatedCredits)} : {}),
        };
    }
    async function handleAssetInvoice(data, results) {
        const account = assetAccount(data.invoice);
        if (!account) return;
        await addInvoice(results, data, "Fixed Asset Invoice Created", account, "211.100");
    }
    async function handleAssetPayment(data, results) {
        if (!sent(data)) return;
        const invoices = [];
        for (const invoice of data.invoices) if (assetAccount(invoice)) invoices.push(invoice);
        await addPayment(results, data, "Fixed Asset Invoice Paid", invoices, "211.100");
    }
    async function handleNonProductInvoice(data, results) {
        if (!isNonProduct(data.invoice)) return;
        const account = await singleAccount(data.invoice, I.accounts, "Non-product invoice");
        if (["004.011", "311.200", "004.004"].includes(account)) return;
        if (account===CARD_REBATE_INCOME) {
            const payments=await client.readRecords(T.payments,ids(data.invoice,I.payments),[P.accounts]);
            const accountIds=[...new Set(payments.flatMap(payment=>ids(payment,P.accounts)))];
            const accounts=await client.readRecords(T.accounts,accountIds,[A.number]);
            if (accounts.some(card=>CARD_LIABILITY_ACCOUNTS.includes(card.text(A.number)))) return;
        }
        await addInvoice(results, data, "Non-product Client Invoice Created", "121.100", account);
    }
    async function handleNonProductPayment(data, results) {
        if (!sent(data)) return;
        const invoices = [];
        for (const invoice of data.invoices) {
            if (!isNonProduct(invoice)) continue;
            const account=await singleAccount(invoice,I.accounts,"Non-product invoice");
            if (["004.011", "311.200", "004.004"].includes(account)) continue;
            if (account===CARD_REBATE_INCOME && CARD_LIABILITY_ACCOUNTS.includes(await singleAccount(data.payment,P.accounts,"Payment"))) continue;
            invoices.push(invoice);
        }
        await addPayment(results, data, "Non-product Client Invoice Paid", invoices, "121.100", true);
    }
    async function handleVendorReturn(data, results) {
        const invoice = data.invoice;
        if (invoice.text(I.type) !== "AP" || invoice.value(I.cancelled)) return;
        const signedProduct = invoice.text(I.vendorTypeAP) === "AP - Product" && invoice.value(I.amount) < 0;
        if (!signedProduct && invoice.text(I.vendorTypeAP) !== "AP - Credit") return;
        // Rebate classification takes precedence even when the credit links a Return PO.
        const linkedAccount = ids(invoice, I.accounts).length ? await singleAccount(invoice, I.accounts, "Vendor credit") : null;
        if (linkedAccount === "004.011") return;
        const amount = Math.abs(moneyUnits(invoice.value(I.amount), 2, "Invoice Amount"));
        if (!amount) return;
        const refs = invoiceContext(data, [invoice]);
        refs.poRecordIds = recoveryOrders(invoice);
        let account = "004.014";
        if (!await isReturnRecovery(client, invoice)) {
            if (signedProduct) return;
            if (linkedAccount !== "143.300") throw new Error("Verify the vendor credit classification before posting.");
            account = linkedAccount;
        }
        if (signedProduct && (await readProductHistory?.(invoice.id) ?? []).some(row => ["STK-04A","STK-04B","EXP-15"].includes(row.rule))) return;
        addResult(results, "Vendor Credit Memo", "211.100", account, amount, refs);
    }
    async function handleVendorPriceCredit() { throw new Error("Not yet implemented: vendor price credit is deferred."); }

    // ==================== UTILS ====================

    function sent(data) { return data.payment.value(P.sent) && !data.payment.value(P.cancelled) && data.payment.text(P.recordType) === "Regular Payment"; }
    function ids(record, field) { return (record.value(field) || []).map(link => link.id); }
    function isAR(invoice) { return invoice.text(I.type) === "AR" && !invoice.value(I.cancelled); }
    function isDeposit(invoice) { return isAR(invoice) && invoice.text(I.vendorTypeAR) === "AR - Product" && invoice.text(I.kind) === "Deposit Invoice"; }
    function isBalance(invoice) { return isAR(invoice) && invoice.text(I.vendorTypeAR) === "AR - Product" && ["Full Invoice", "Balance Invoice"].includes(invoice.text(I.kind)); }
    function isNonProduct(invoice) { return isAR(invoice) && invoice.text(I.vendorTypeAR) === "AR - Non-Product" && !ids(invoice,I.loan).length && !ids(invoice,I.monthlyLoan).length; }
    async function singleAccount(record, field, label) {
        const links = ids(record, field);
        if (links.length !== 1) throw new Error(`${label} must link exactly one account.`);
        const account = await client.readRecord(T.accounts, links[0], Object.values(A));
        if (!account || !account.text(A.number)) throw new Error(`${label} account number is missing.`);
        return account.text(A.number);
    }
    function assetAccount(invoice) {
        if (invoice.text(I.type) !== "AP" || invoice.text(I.vendorTypeAP) !== "AP - Assets" || invoice.value(I.prepaid) || invoice.value(I.cancelled) || ids(invoice,I.monthlyLoan).length) return null;
        const links = ids(invoice, I.accounts);
        if (!links.length) return null;
        if (links.length !== 1) throw new Error("Fixed asset invoice must link exactly one account.");
        const recordId = links[0], number = FIXED_ASSET_ACCOUNTS.get(recordId);
        return number ? { recordId, number } : null;
    }
    function moneyUnits(value, precision, label) {
        if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${label} is missing or is not a finite number.`);
        const [digits, exponent = "0"] = String(Math.abs(value)).split("e");
        const units = Math.sign(value) * Math.round(Number(`${digits}e${Number(exponent) + precision}`));
        if (!Number.isSafeInteger(units)) throw new Error(`${label} exceeds safe money precision.`);
        return units === 0 ? 0 : units;
    }
    function checkedTotal(a, b) {
        const sum = a + b;
        if (!Number.isSafeInteger(sum)) throw new Error("Amount total exceeds safe money precision.");
        return sum;
    }
    function invoiceContext(data, invoices) {
        const invoiceIds = invoices.map(invoice => invoice.id).sort();
        const context = { sourceRecordId: data.record.id, invoiceRecordIds: invoiceIds, branch: [] };
        if (invoiceIds.length === 1) context.invoiceRecordId = invoiceIds[0];
        for (const [name, field] of [["vendor", I.vendors], ["client", I.clients], ["staff", I.staff], ["transaction", I.transactions], ["po", I.purchaseOrders]]) {
            context[`${name}RecordIds`] = [...new Set(invoices.flatMap(invoice => ids(invoice, field)))].sort();
        }
        context.stateRecordIds = [...new Set(invoices.flatMap(invoice => ids(invoice, I.states)))].sort();
        context.branch = combinedInvoiceBranches(invoices);
        return context;
    }
    function addResult(results, category, debit, credit, cents, context) {
        if (!cents) return;
        results.push({ category, postings: [{ debitAccount: typeof debit === "string" ? { number: OPERATING_EXPENSE_ACCOUNT_MAPPING[debit] ?? debit } : debit, creditAccount: { number: OPERATING_EXPENSE_ACCOUNT_MAPPING[credit] ?? credit },
            amount: (cents / 100).toFixed(2), ...context }] });
    }
    async function addInvoice(results, data, category, debit, credit) {
        addResult(results, category, debit, credit, moneyUnits(data.invoice.value(I.amount), 2, "Invoice Amount"), invoiceContext(data, [data.invoice]));
    }
    async function addPayment(results, data, category, invoices, account, incoming = false) {
        if (!invoices.length) return;
        const bank = await singleAccount(data.payment, P.accounts, "Payment");
        const byBranch = new Map();
        for (const invoice of invoices) {
            const key = JSON.stringify(invoiceBranches(invoice));
            if (!byBranch.has(key)) byBranch.set(key, []);
            byBranch.get(key).push(invoice);
        }
        const groups = incoming && invoices.every(invoice => isDeposit(invoice) || isBalance(invoice))
            ? [...byBranch.values()] : [invoices];
        const parts = [];
        for (const group of groups) {
            addResult(parts, category, incoming ? bank : account, incoming ? account : bank,
                allocateInvoicePaymentCents(data.payment.value(P.amount), data.invoices, group, I.paymentProportion), invoiceContext(data, group));
        }
        if (parts.length) results.push({ category, postings: parts.flatMap(part => part.postings) });
    }
    async function loadData(tableId, recordId) {
        const sourceFields = tableId === T.invoices ? I : tableId === T.payments ? P : tableId === T.shipping ? S : null;
        if (!sourceFields) throw new Error("Unsupported Invoice Entry source table.");
        const record = await client.readRecord(tableId, recordId, Object.values(sourceFields));
        if (!record) throw new Error(`Invoice Entry source not found: ${recordId}`);
        const data = { record, invoices: [], entryDate: null };
        if (tableId === T.invoices) { data.invoice = record; data.entryDate = record.value(I.date); }
        if (tableId === T.payments) { data.payment = record; data.entryDate = record.value(P.date);
            data.invoices = await client.readRecords(T.invoices, ids(record, P.invoices), Object.values(I)); }
        if (tableId === T.shipping) data.entryDate = record.value(S.date);
        return data;
    }
    const handlers = { "INV-12": handleDepositInvoice, "INV-13": handleDepositPayment, "INV-14": handleShipment,
        "INV-15": handleBalanceInvoice, "INV-16": handleBalancePayment,
        "PAY-03": (data,results) => handleBalancePayment(data,results,true), "INV-07": handleAssetInvoice,
        "INV-17": handleAssetPayment, "INV-10": handleNonProductInvoice, "INV-18": handleNonProductPayment,
        "INV-08": handleVendorReturn, "INV-09": handleVendorPriceCredit };
    return { fields, async evaluate(rule, recordId, tableId = T.invoices) {
        const handler = handlers[rule];
        if (!handler) throw new Error(`Unknown Invoice Entry category ${rule}.`);
        if (rule === "INV-09") await handler();
        const data = await loadData(tableId, recordId), results = [];
        await handler(data, results);
        return { data, results };
    } };
}
