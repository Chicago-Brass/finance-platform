import { readProductPurchases } from "./product-purchase.ts";
// Current Expense chart. Each handler owns its filters; the shared writer records supplied account pairs.
import { combinedInvoiceBranches, invoiceBranches, salesTaxBranch, SALES_TAX_ACCOUNT_BRANCHES } from "./invoice-branch.ts";
import { CARD_LIABILITY_ACCOUNTS, expenseWorkerFields as fields, paymentSentFields } from "../definitions.ts";
import { OFFSHORE_PAYROLL_ACCOUNTS, OPERATING_EXPENSE_ACCOUNTS, OPERATING_EXPENSE_ACCOUNT_MAPPING, PAYCHEX_LINE_ACCOUNTS, PAYCHEX_VENDOR_ID } from "../rules/expense-accounts.ts";
import { allocateInvoicePaymentCents, allocateInvoicePaymentGroupsCents } from "./payment-allocation.ts";

export function createCategories(client) {
    const { TABLES: T, INVOICE_FIELDS: I, LINE_FIELDS: L, PAYMENT_FIELDS: P,
        PREPAY_FIELDS: U, DEPRECIATION_FIELDS: D, ACCOUNT_FIELDS: A } = fields;
    const W2_ACCOUNTS = ["005.001", "005.002", "005.003", "005.005", "005.006"];
    const W2_INSURANCE_ACCOUNT = "005.004";
    const TAX_ACCOUNTS = { "923100": "011.001", "923300": "011.002" };

    // ==================== CORE ====================

    async function handleOperatingInvoice(data, results) {
        const invoice = data.invoice;
        if (!invoiceMatches(invoice, "AP - Expenses (Non-Sales Tax)") || invoice.value(I.noVendorBill) || isPaychex(invoice)) return;
        const account = await invoiceAccount(invoice);
        if (!OPERATING_EXPENSE_ACCOUNTS.includes(account)) return;
        const expenseAccount = OPERATING_EXPENSE_ACCOUNT_MAPPING[account] ?? account;
        const branch = expenseAccount === "004.013" ? [freightOutBranch(invoice)] : undefined;
        await addInvoice(results, data, "Enter an operating expense invoice (ex: Utilities)", expenseAccount, "211.100", { branch });
    }

    async function handleOperatingPayment(data, results) {
        if (!sent(data)) return;
        const invoices = [];
        const freightBills = new Set();
        for (const invoice of data.invoices) {
            if (!invoiceMatches(invoice, "AP - Expenses (Non-Sales Tax)") || invoice.value(I.noVendorBill) || isPaychex(invoice)) continue;
            const account = await invoiceAccount(invoice);
            if (!OPERATING_EXPENSE_ACCOUNTS.includes(account)) continue;
            invoices.push(invoice);
            if ((OPERATING_EXPENSE_ACCOUNT_MAPPING[account] ?? account) === "004.013") freightBills.add(invoice.id);
        }
        const name = "When operating expenses are paid";
        if (!freightBills.size) return addPayment(results, data, name, invoices, "211.100");
        await addBranchAllocatedPayment(results, data, name, invoices,
            invoice => freightBills.has(invoice.id) ? freightOutBranch(invoice) : invoiceBranches(invoice)[0]);
    }

    function freightOutBranch(invoice) {
        return invoiceBranches(invoice)[0] ?? "Overhead";
    }

    async function handleProductInvoice(data, results) {
        if (!invoiceMatches(data.invoice, "AP - Product")) return;
        const grossUnits = moneyUnits(data.invoice.value(I.amount), 4, "Invoice Amount")
            - moneyUnits(data.invoice.value(I.discountTotal) ?? 0, 4, "Discount Lines Total");
        if (!Number.isSafeInteger(grossUnits)) throw new Error("Gross Invoice Amount exceeds safe money precision.");
        const grossCents = moneyUnits(grossUnits / 10000, 2, "Gross Invoice Amount");
        if (!grossCents) return;
        const purchases = await readProductPurchases(client, [data.invoice]);
        const kind = purchases.kind(data.invoice);
        if (kind === "mixed") throw new Error("Invoice must use separate bills for Display and other purchase orders.");
        if (kind === "display")
            return addResult(results, data, "Display vendor bill", "143.300", "211.100", grossCents, [data.invoice], { branch: purchases.branch(data.invoice) });
        const freightCents = await billedFreight(data.invoice, grossCents);
        if (freightCents && (Math.sign(freightCents) !== Math.sign(grossCents) || Math.abs(freightCents) > Math.abs(grossCents)))
            throw new Error("Billed freight must have the same sign as the invoice and fit within its gross amount.");
        await addResult(results, data, "Every time a product invoice is created", "004.010", "211.100",
            grossCents, [data.invoice], { freightCents });
    }

    async function paychexLines(invoice) {
        if (!invoiceMatches(invoice, "AP - Expenses (Non-Sales Tax)") || invoice.value(I.noVendorBill) || !isPaychex(invoice)) return [];
        const lines = await client.readRecords(T.lines, ids(invoice, I.lines), Object.values(L));
        const charges = [];
        for (const line of lines) {
            const account = await lineAccount(line);
            const amount = line.value(L.amount);
            const owners = ids(line, L.invoices);
            if (!PAYCHEX_LINE_ACCOUNTS.includes(account) || amount === null || owners.length !== 1 || owners[0] !== invoice.id) return [];
            const cents = moneyUnits(amount, 2, "Paychex invoice line amount");
            if (cents) charges.push({ line, account, cents });
        }
        if (charges.length && charges.reduce((sum, charge) => sum + charge.cents, 0) !== moneyUnits(invoice.value(I.amount), 2, "Paychex invoice amount"))
            throw new Error("Paychex invoice lines must equal the invoice amount.");
        return charges;
    }

    function paychexBranch(invoice) {
        return invoiceBranches(invoice)[0] ?? "Overhead";
    }

    async function handlePaychexInvoice(data, results) {
        for (const { line, account, cents } of await paychexLines(data.invoice)) {
            await addResult(results, data, "Paychex vendor bill", account, "211.100", cents, [data.invoice],
                { entryKey: line.id, lines: [line], branch: [paychexBranch(data.invoice)] });
        }
    }

    async function handlePaychexPayment(data, results) {
        if (!sent(data)) return;
        const invoices = [];
        for (const invoice of data.invoices) {
            if ((await paychexLines(invoice)).length) invoices.push(invoice);
        }
        await addBranchAllocatedPayment(results, data, "Paychex vendor payment", invoices, paychexBranch);
    }

    async function addBranchAllocatedPayment(results, data, name, invoices, resolveBranch) {
        if (!invoices.length) return;
        const groups = Map.groupBy(invoices, resolveBranch);
        if (groups.size === 1) {
            const [branch] = groups.keys();
            return addPayment(results, data, name, invoices, "211.100", undefined, { branch: branch ? [branch] : [] });
        }
        const allocations = [...groups].map(([branch, group]) => ({
            branch, group, cents: allocateInvoicePaymentCents(data.payment.value(P.amount), data.invoices, group, I.paymentProportion),
        }));
        // Keep opposing shares in one bank movement until reconciliation can group both directions.
        if (allocations.some(({ cents }) => cents < 0) && allocations.some(({ cents }) => cents > 0))
            return addPayment(results, data, name, invoices, "211.100", undefined, { branch: [] });
        const bank = await paymentAccount(data.payment);
        const splits = [];
        for (const { branch, group, cents } of allocations)
            await addResult(splits, data, name, "211.100", bank, cents, group, { branch: branch ? [branch] : [] });
        if (splits.length) results.push({ category: name, postings: splits.flatMap(split => split.postings) });
    }

    async function billedFreight(invoice, grossCents) {
        const lineFreight = moneyUnits(invoice.value(I.lineFreight) ?? 0, 2, "Freight from Lines");
        if (lineFreight) return lineFreight;
        const poFreight = moneyUnits(invoice.value(I.poFreight) ?? 0, 2, "Purchase Order Freight");
        const purchaseOrders = ids(invoice, I.purchaseOrders);
        if (!poFreight || purchaseOrders.length !== 1 ||
            moneyUnits(invoice.value(I.poTotal) ?? 0, 2, "Purchase Order Total") !== grossCents) return 0;
        const field = fields.PURCHASE_ORDER_FIELDS.invoices;
        const purchaseOrder = await client.readRecord(T.purchaseOrders, purchaseOrders[0], [field]);
        // A PO rollup repeats its full freight on each bill. Use it only for a confirmed one-to-one bill.
        const invoices = purchaseOrder ? ids(purchaseOrder, field) : [];
        return invoices.length === 1 && invoices[0] === invoice.id ? poFreight : 0;
    }

    async function handleProductPayment(data, results) {
        if (!sent(data)) return;
        const invoices = data.invoices.filter(invoice => invoiceMatches(invoice, "AP - Product"));
        if (!invoices.length) return;
        const bank = await paymentAccount(data.payment);
        if (CARD_LIABILITY_ACCOUNTS.includes(bank)) return;
        const purchases = await readProductPurchases(client, invoices);
        const displayPayment = invoices.length === data.invoices.length && invoices.every(invoice => purchases.kind(invoice) === "display");
        const name = displayPayment ? "Display vendor bank payment" : "Every time a product invoice is paid";
        const byBranch = new Map();
        for (const invoice of invoices) {
            const branch = purchases.branch(invoice)[0] ?? null;
            if (!byBranch.has(branch)) byBranch.set(branch, []);
            byBranch.get(branch).push(invoice);
        }
        if (byBranch.size === 1) {
            const [branch] = byBranch.keys();
            return addPayment(results, data, name, invoices, "211.100", bank, { branch: branch ? [branch] : [] });
        }
        const groups = [...byBranch.values()];
        const cents = allocateInvoicePaymentGroupsCents(data.payment.value(P.amount), data.invoices, groups, I.paymentProportion);
        // shortcut: opposing shares stay aggregated until bank reconciliation can group both directions.
        if (cents.some(amount => amount < 0) && cents.some(amount => amount > 0))
            return addPayment(results, data, name, invoices, "211.100", bank);
        const splits = [];
        for (const [index, group] of groups.entries())
            await addResult(splits, data, name, "211.100", bank, cents[index], group, { branch: purchases.branch(group[0]) });
        if (splits.length) results.push({ category: name, postings: splits.flatMap(split => split.postings) });
    }

    async function handleRefundInvoice(data, results) {
        if (!invoiceMatches(data.invoice, "AP - Refund")) return;
        const cents = moneyUnits(data.invoice.value(I.amount), 2, "Invoice Amount");
        if (cents < 0) await addResult(results, data, "AP Refund Invoice", "211.100", "004.010", -cents, [data.invoice]);
    }

    async function salesTaxAccount(invoice) {
        const account = singleAccount(await accountNumbers(ids(invoice, I.accounts)), "Sales-tax invoice account");
        if (!SALES_TAX_ACCOUNT_BRANCHES.has(account))
            throw new Error("Sales-tax invoice must link an Illinois, Wisconsin or Minnesota Sales Tax Payable account.");
        return account;
    }

    async function vendorRebateCents(invoice) {
        if (!invoiceMatches(invoice, "AP - Expenses (Non-Sales Tax)") || !(invoice.value(I.amount) < 0)) return null;
        const accounts = ids(invoice, I.accounts);
        if (accounts.length !== 1 || (await accountNumbers(accounts))[0] !== "004.011") return null;
        return -moneyUnits(invoice.value(I.amount), 2, "Vendor rebate invoice amount");
    }

    async function handleVendorRebateInvoice(data, results) {
        const cents = await vendorRebateCents(data.invoice);
        if (cents) await addResult(results, data, "Vendor purchase rebate invoice", "211.100", "004.011", cents, [data.invoice]);
    }

    async function handleVendorRebateReceipt(data, results) {
        if (!sent(data) || !(data.payment.value(P.amount) < 0)) return;
        for (const invoice of data.invoices) {
            const cents = await vendorRebateCents(invoice);
            if (!cents) continue;
            if (data.invoices.length !== 1 || cents !== -moneyUnits(data.payment.value(P.amount), 2, "Vendor rebate payment amount"))
                throw new Error("A vendor rebate receipt must match one linked rebate invoice in full.");
            const bank = await paymentAccount(data.payment);
            if (![...paymentSentFields.BANK_ACCOUNT_NUMBERS, "112.300"].includes(bank))
                throw new Error("A vendor rebate receipt must link a supported bank account.");
            await addResult(results, data, "Vendor purchase rebate receipt", bank, "211.100", cents, [invoice]);
        }
    }

    async function handleSalesTaxInvoice(data, results) {
        if (!invoiceMatches(data.invoice, "AP - Expenses (Sales Tax)")) return;
        const invoice = data.invoice;
        // The discount posts separately, so the tax-side invoice records the gross obligation.
        const grossUnits = moneyUnits(invoice.value(I.amount), 4, "Invoice Amount")
            - moneyUnits(invoice.value(I.discountTotal) ?? 0, 4, "Discount Lines Total");
        const grossCents = moneyUnits(grossUnits / 10000, 2, "Gross Sales Tax Invoice Amount");
        const account = await salesTaxAccount(invoice);
        await addResult(results, data, "AP Sales Tax Invoice", account, "211.100", grossCents, [invoice],
            { branch: [salesTaxBranch(invoice, account)] });
    }

    async function handleSalesTaxPayment(data, results) {
        if (!sent(data)) return;
        const invoices = data.invoices.filter(invoice => invoiceMatches(invoice, "AP - Expenses (Sales Tax)"));
        const accounts = await Promise.all(invoices.map(salesTaxAccount));
        const branches = [...new Set(invoices.map((invoice, i) => salesTaxBranch(invoice, accounts[i])))];
        await addPayment(results, data, "AP Sales Tax Payment", invoices, "211.100", undefined, { branch: branches });
    }

    async function handleCardPurchase(data, results) {
        if (!sent(data)) return;
        const invoices = [], accounts = [];
        for (const invoice of data.invoices) {
            if (!invoiceMatches(invoice, "AP - Expenses (Non-Sales Tax)") || !invoice.value(I.noVendorBill)) continue;
            const account = await invoiceAccount(invoice);
            if (account) { invoices.push(invoice); accounts.push(account); }
        }
        if (!invoices.length || data.payment.text(P.method) !== "Credit Card") return;
        const card = await paymentAccount(data.payment);
        if (!CARD_LIABILITY_ACCOUNTS.includes(card)) return;
        const debit = singleAccount(accounts, "Card purchase expense");
        await addPayment(results, data, "Company credit-card purchase with NO vendor bill", invoices, debit, card);
    }

    async function handlePrepaidInvoice(data, results) {
        if (!invoiceMatches(data.invoice, "AP - Assets") || !data.invoice.value(I.prepaid) || !await invoiceAccount(data.invoice)) return;
        await addInvoice(results, data, "Prepaid expense bill - Invoice, not paid", "135.000", "211.100");
    }

    async function handlePrepaidPayment(data, results) {
        if (!sent(data)) return;
        const invoices = [];
        for (const invoice of data.invoices) {
            if (invoiceMatches(invoice, "AP - Assets") && invoice.value(I.prepaid) && invoice.text(I.status) === "Fully Paid" && await invoiceAccount(invoice)) invoices.push(invoice);
        }
        await addPayment(results, data, "Prepaid Expense BILL (actually paid)", invoices, "211.100");
    }

    async function handlePrepaidUse(data, results) {
        if (data.record.value(U.cancelled)) return;
        const invoices = [], accounts = [];
        for (const invoice of data.invoices) {
            if (!invoiceMatches(invoice, "AP - Assets") || !invoice.value(I.prepaid)) continue;
            const account = await invoiceAccount(invoice);
            if (account) { invoices.push(invoice); accounts.push(account); }
        }
        if (!invoices.length) return;
        const debit = singleAccount(accounts, "Prepaid use-up expense");
        await addResult(results, data, "Prepaid expense - monthly use-up", debit, "135.000",
            moneyUnits(data.record.value(U.amount), 2, "Amount Deducted"), invoices, { notes: data.record.text(U.name) || undefined });
    }

    async function handleTechAllowance(data, results) {
        if (!invoiceMatches(data.invoice, "AP - Staff") || await lineAccount(data.record) !== "005.102") return;
        await addLine(results, data, "Employee Tech Allowance - Not Paid", "005.102");
    }

    async function handleTechAllowancePayment(data, results) {
        if (!sent(data)) return;
        await addLinePayments(results, data, "Employee Tech Allowance - Paid", "AP - Staff", ["005.102"], "211.100");
    }

    async function handleW2Payroll(data, results) {
        if (!invoiceMatches(data.invoice, "AP - Staff")) return;
        const account = await lineAccount(data.record);
        if (account === W2_INSURANCE_ACCOUNT) {
            const amount = moneyUnits(data.record.value(L.amount), 2, "Insurance line amount");
            if (amount < 0) {
                await addResult(results, data, "Payroll - W2 payroll register, Owner", "211.100", W2_INSURANCE_ACCOUNT, -amount, [data.invoice]);
            }
        } else if (W2_ACCOUNTS.includes(account)) {
            await addLine(results, data, "Payroll - W2 payroll register, Owner", account);
        }
    }

    async function handleW2Payment(data, results) {
        if (!sent(data)) return;
        await addLinePayments(results, data, "Payroll - W2 payroll register (Paid)", "AP - Staff", W2_ACCOUNTS, "211.100", { withholdingAccount: W2_INSURANCE_ACCOUNT });
    }

    async function handleOffshorePayroll(data, results) {
        if (!invoiceMatches(data.invoice, "AP - Staff")) return;
        const account = await lineAccount(data.record);
        if (!OFFSHORE_PAYROLL_ACCOUNTS.includes(account)) return;
        await addLine(results, data, "Payroll - offshore - unpaid", account);
    }

    async function handleOffshorePayment(data, results) {
        if (!sent(data)) return;
        await addLinePayments(results, data, "Payroll - offshore - paid", "AP - Staff", OFFSHORE_PAYROLL_ACCOUNTS, "211.100");
    }

    async function handleBonusInvoice(data, results) {
        if (!invoiceMatches(data.invoice, "AP - Staff") || await lineAccount(data.record) !== "005.201") return;
        await addLine(results, data, "Payroll - Bonuses (Unpaid)", "005.201");
    }

    async function handleBonusPayment(data, results) {
        if (!sent(data)) return;
        await addLinePayments(results, data, "Payroll - Bonuses (Paid)", "AP - Staff", ["005.201"], "211.100");
    }

    async function handleThirteenthPayment(data, results) {
        if (!sent(data)) return;
        await addLinePayments(results, data, "Payroll - offshore - Month-end accrual Bonus (Paid)", "AP - Staff", ["005.103"], "241.300");
    }

    async function handleDepreciation(data, results) {
        const amount = moneyUnits(data.record.value(D.amount), 2, "Amount Depreciated");
        if (!amount) return;
        const accountId = singleAccount(ids(data.record, D.reportingAccount), "Depreciation Account (For Reporting)");
        const [credit] = await accountNumbers([accountId]);
        if (!/^161\.[1-9]\d{2}$/.test(credit)) throw new Error("Depreciation Account (For Reporting) must be an accumulated depreciation account for an asset class.");
        await client.loadLinkNames([data.record], [D.assets]);
        const assets = data.record.value(D.assets) || [];
        await addResult(results, data, "Monthly depreciation of equipment, vehicles, fixtures", "009.101", credit, amount, [], {
                branch: ["Overhead"],
                creditRecordId: accountId,
                notes: assets.length ? "Associated asset: " + assets.map(asset => `${asset.name} (${asset.id})`).join("; ") : undefined,
            });
    }

    async function handleBankFeeInvoice(data, results) {
        if (!invoiceMatches(data.invoice, "AP - Expenses (Non-Sales Tax)") || data.invoice.value(I.noVendorBill) || await invoiceAccount(data.invoice) !== "007.002") return;
        await addInvoice(results, data, "Bank fees and charges (Unpaid)", "007.002", "211.100");
    }

    async function handleBankFeePayment(data, results) {
        if (!sent(data)) return;
        const invoices = [];
        for (const invoice of data.invoices) {
            if (invoiceMatches(invoice, "AP - Expenses (Non-Sales Tax)") && !invoice.value(I.noVendorBill) && await invoiceAccount(invoice) === "007.002") invoices.push(invoice);
        }
        await addPayment(results, data, "Bank fees and charges (Paid)", invoices, "211.100");
    }

    async function handleTaxInvoice(data, results) {
        if (!invoiceMatches(data.invoice, "AP - Expenses (Non-Sales Tax)")) return;
        const account = await lineAccount(data.record);
        if (!TAX_ACCOUNTS[account]) return;
        await addLine(results, data, "Income tax accrual (quarterly)", TAX_ACCOUNTS[account]);
    }

    async function handleTaxPayment(data, results) {
        if (!sent(data)) return;
        await addLinePayments(results, data, "Income tax accrual (Paid)", "AP - Expenses (Non-Sales Tax)", Object.keys(TAX_ACCOUNTS), "211.100");
    }

    async function handleThirteenthAccrual() {
        // Not implemented: the red 13th-month accrual is deferred.
        throw new Error("Not yet implemented: 13th-month bonus accrual is deferred.");
    }
    async function handleBadDebtReserve() {
        // Not implemented: the red bad-debt reserve is deferred.
        throw new Error("Not yet implemented: bad-debt reserve is deferred.");
    }
    async function handleBadDebtWriteOff() {
        // Not implemented: the red bad-debt write-off is deferred.
        throw new Error("Not yet implemented: bad-debt write-off is deferred.");
    }
    async function handleBadDebtRecovery() {
        // Not implemented: the red bad-debt recovery is deferred.
        throw new Error("Not yet implemented: bad-debt recovery is deferred.");
    }

    // ==================== UTILS ====================

    const ids = (record, field) => [...new Set((record.value(field) || []).map(link => link.id))];
    const isPaychex = invoice => ids(invoice, I.vendors).includes(PAYCHEX_VENDOR_ID);
    const invoiceMatches = (invoice, vendorType) => invoice.text(I.type) === "AP" && invoice.text(I.vendorType) === vendorType && !invoice.value(I.cancelled) && !ids(invoice,I.monthlyLoan).length;
    const sent = data => Boolean(data.payment.value(P.sent)) && !data.payment.value(P.cancelled) && data.payment.text(P.recordType) === "Regular Payment";

    async function accountNumbers(accountIds) {
        const records = await client.readRecords(T.accounts, accountIds, Object.values(A));
        return records.map(record => record.text(A.number));
    }
    async function invoiceAccount(invoice) {
        return (await accountNumbers(ids(invoice, I.accounts)))[0];
    }
    function singleAccount(accounts, label) {
        const unique = [...new Set(accounts)];
        if (unique.length !== 1) throw new Error(`${label} must identify one account; no amount split is defined.`);
        return unique[0];
    }
    async function paymentAccount(payment) {
        return singleAccount(await accountNumbers(ids(payment, P.accounts)), "Payment account");
    }
    async function lineAccount(line) {
        const accounts = await accountNumbers(ids(line, L.accounts));
        if (!accounts.length) return null;
        return singleAccount(accounts, `Invoice Line ${line.id}`);
    }
    function moneyUnits(value, precision, label) {
        if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${label} is missing or not a finite number.`);
        const [digits, exponent = "0"] = String(Math.abs(value)).split("e");
        const units = Math.sign(value) * Math.round(Number(`${digits}e${Number(exponent) + precision}`));
        if (!Number.isSafeInteger(units)) throw new Error(`${label} exceeds safe money precision.`);
        return units === 0 ? 0 : units;
    }
    function context(data, invoices, sourceLines = []) {
        const invoiceIds = invoices.map(invoice => invoice.id);
        const posting = { sourceRecordId: data.record.id, invoiceRecordIds: invoiceIds, branch: [] };
        if (invoiceIds.length === 1) posting.invoiceRecordId = invoiceIds[0];
        if (sourceLines.length) posting.sourceRecordIds = sourceLines.map(line => line.id).sort();
        for (const [name, field] of [["vendor", I.vendors], ["client", I.clients], ["staff", I.staff], ["transaction", I.transactions], ["po", I.purchaseOrders]]) {
            posting[`${name}RecordIds`] = [...new Set(invoices.flatMap(invoice => ids(invoice, field)))].sort();
        }
        posting.stateRecordIds = [...new Set(invoices.flatMap(invoice => ids(invoice, I.states)))].sort();
        posting.branch = combinedInvoiceBranches(invoices);
        return posting;
    }
    async function addResult(results, data, category, debit, credit, cents, invoices, options = {}) {
        if (!cents) return;
        const freight = options.freightCents ?? 0;
        const debits = [[debit, cents - freight], ["922.000", freight]];
        const postingContext = { ...context(data, invoices, options.lines), ...(options.branch ? { branch: options.branch } : {}) };
        results.push({ category, ...(options.entryKey ? { entryKey: options.entryKey } : {}),
            ...(options.notes ? { notes: options.notes } : {}),
            postings: debits.filter(([, amount]) => amount).map(([account, amount]) => ({
                debitAccount: { number: OPERATING_EXPENSE_ACCOUNT_MAPPING[account] ?? account },
                creditAccount: options.creditRecordId ? { recordId: options.creditRecordId } : { number: OPERATING_EXPENSE_ACCOUNT_MAPPING[credit] ?? credit },
                amount: (amount / 100).toFixed(2), ...postingContext,
            })) });
    }
    async function addInvoice(results, data, name, debit, credit, options) {
        await addResult(results, data, name, debit, credit, moneyUnits(data.invoice.value(I.amount), 2, "Invoice Amount"), [data.invoice], options);
    }
    async function addLine(results, data, name, debit) {
        await addResult(results, data, name, debit, "211.100", moneyUnits(data.record.value(L.amount), 2, "Line Amount"), [data.invoice]);
    }
    async function addPayment(results, data, name, invoices, debit, credit, options) {
        if (!invoices.length) return;
        await addResult(results, data, name, debit, credit || await paymentAccount(data.payment),
            allocateInvoicePaymentCents(data.payment.value(P.amount), data.invoices, invoices, I.paymentProportion), invoices, options);
    }
    async function addLinePayments(results, data, name, vendorType, accounts, debit, { withholdingAccount } = {}) {
        // shortcut: these invoices receive one full payment; revisit selection if partial payments are introduced.
        const invoices = data.invoices.filter(invoice => invoiceMatches(invoice, vendorType) && invoice.text(I.status) === "Fully Paid");
        if (!invoices.length) return;
        let paymentTotal = 0, hasWithholding = false;
        for (const invoice of invoices) {
            const lines = await client.readRecords(T.lines, ids(invoice, I.lines), Object.values(L));
            const groups = new Map(), deductions = [];
            let withheld = 0;
            for (const line of lines) {
                const account = await lineAccount(line);
                const rawAmount = line.value(L.amount);
                const deduction = withholdingAccount === account && rawAmount < 0;
                if (!(deduction || accounts.includes(account)) || rawAmount === null) continue;
                const owners = ids(line, L.invoices);
                if (owners.length !== 1 || owners[0] !== invoice.id) throw new Error(`Invoice Line ${line.id} must belong to one matching invoice.`);
                const lineCents = moneyUnits(rawAmount, 2, "Line Amount");
                if (deduction) {
                    if (lineCents) deductions.push(line);
                    withheld += lineCents;
                    continue;
                }
                if (!groups.has(account)) groups.set(account, { cents: 0, lines: [] });
                const group = groups.get(account);
                group.cents += lineCents;
                if (!Number.isSafeInteger(group.cents)) throw new Error("Account line total exceeds safe money precision.");
                group.lines.push(line);
            }
            if (!groups.size && !deductions.length) continue;
            const credit = await paymentAccount(data.payment);
            const payroll = [...groups.values()];
            const net = payroll.reduce((sum, group) => sum + group.cents, withheld);
            paymentTotal += net;
            if (!Number.isSafeInteger(net) || !Number.isSafeInteger(paymentTotal)) throw new Error("Payroll payment total exceeds safe money precision.");
            if (deductions.length) {
                if (!groups.size || net < 0) throw new Error("Insurance withholding must be covered by the matching payroll lines.");
                hasWithholding = true;
                // The insurance deduction reduces payroll AP on the invoice line. Only net payroll moves cash.
                await addResult(results, data, name, debit, credit, net, [invoice], { entryKey: invoice.id + ":net-payroll", lines: [...payroll.flatMap(group => group.lines), ...deductions] });
            } else {
                for (const [account, group] of groups) {
                    await addResult(results, data, name, debit, credit, group.cents, [invoice], { entryKey: invoice.id + ":" + account, lines: group.lines });
                }
            }
        }
        if (hasWithholding && paymentTotal !== moneyUnits(data.payment.value(P.amount), 2, "Payment Amount")) {
            throw new Error("Net payroll after insurance withholding does not match the sent payment amount.");
        }
    }

    async function loadData(tableId, recordId) {
        const sourceFields = tableId === T.invoices ? I : tableId === T.lines ? L : tableId === T.payments ? P : tableId === T.prepay ? U : tableId === T.depreciation ? D : null;
        if (!sourceFields) throw new Error("Unsupported Expense source table.");
        const record = await client.readRecord(tableId, recordId, Object.values(sourceFields));
        if (!record) throw new Error(`Expense source record not found: ${recordId}`);
        const data = { record, invoices: [], entryDate: null };
        if (tableId === T.invoices) {
            data.invoice = record; data.entryDate = record.value(I.date);
        } else if (tableId === T.lines) {
            const invoiceIds = ids(record, L.invoices);
            if (invoiceIds.length !== 1) throw new Error(`Invoice Line ${recordId} must belong to one invoice.`);
            data.invoice = await client.readRecord(T.invoices, invoiceIds[0], Object.values(I));
            if (!data.invoice) throw new Error(`Linked invoice not found: ${invoiceIds[0]}`);
            data.entryDate = data.invoice.value(I.date);
        } else if (tableId === T.payments) {
            data.payment = record; data.entryDate = record.value(P.date);
            data.invoices = await client.readRecords(T.invoices, ids(record, P.invoices), Object.values(I));
        } else if (tableId === T.prepay) {
            data.invoices = await client.readRecords(T.invoices, ids(record, U.invoices), Object.values(I));
            data.entryDate = record.value(U.date);
        } else data.entryDate = record.value(D.date);
        return data;
    }

    const handlers = {
        "EXP-01": handleOperatingInvoice, "EXP-02": handleCardPurchase, "EXP-03": handlePrepaidInvoice,
        "EXP-04": handlePrepaidUse, "EXP-05": handleTechAllowance, "EXP-06": handleW2Payroll,
        "EXP-07": handleOffshorePayroll, "EXP-09": handleBonusInvoice,
        "EXP-10": handleDepreciation, "EXP-11": handleBankFeeInvoice, "EXP-12": handleBadDebtReserve,
        "EXP-13": handleTaxInvoice, "EXP-14": handleOperatingPayment, "EXP-15": handleProductInvoice,
        "EXP-16": handleProductPayment, "EXP-17": handlePrepaidPayment, "EXP-18": handleTechAllowancePayment,
        "EXP-19": handleW2Payment, "EXP-20": handleOffshorePayment, "EXP-21": handleBonusPayment,
        "EXP-22": handleThirteenthAccrual, "EXP-23": handleThirteenthPayment, "EXP-24": handleBadDebtWriteOff,
        "EXP-25": handleBadDebtRecovery, "EXP-26": handleTaxPayment, "EXP-27": handleBankFeePayment,
        "EXP-32": handleRefundInvoice, "EXP-33": handleSalesTaxInvoice, "EXP-34": handleSalesTaxPayment,
        "EXP-35": handlePaychexInvoice, "EXP-36": handlePaychexPayment,
        "EXP-37": handleVendorRebateInvoice, "EXP-38": handleVendorRebateReceipt,
    };
    return { fields, async evaluate(rule, recordId, tableId) {
        const handler = handlers[rule];
        if (!handler) throw new Error(`Unknown Expense category ${rule}.`);
        if (["EXP-12", "EXP-22", "EXP-24", "EXP-25"].includes(rule)) await handler();
        const data = await loadData(tableId, recordId), results = [];
        await handler(data, results);
        return { data, results };
    } };
}
