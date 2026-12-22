// Current Payment T-Charts. Each source owns its journals and reversal; the shared writer only records final pairs.
import { combinedInvoiceBranches, operatingBranch, salesTaxBranch } from "./invoice-branch.ts";
import { CARD_LIABILITY_ACCOUNTS, CARD_REBATE_INCOME, paymentWorkerFields as fields, POSTING_FIELDS, LINKED_SETTLEMENT_FIELDS, LOAN_RECORDS, LOAN_SOURCE_FIELDS } from "../definitions.ts";
import { LOAN_PRINCIPAL_ACCOUNTS } from "../rules/payments.ts";
import { inSyncDateRange } from "../scope.ts";
import { allocateInvoicePaymentCents } from "./payment-allocation.ts";
import { productBillForSettlement, productDiscounts, productPayment } from "./product-branches.ts";

export function createCategories(client, customerBalance, loanOpening, readProductHistory, readCardStatementHistory) {
    const { TABLES: T, INVOICE_FIELDS: I, PAYMENT_FIELDS: P, LINE_FIELDS: L, ACCOUNT_FIELDS: A, PROJECT_FIELDS: J } = fields;

    async function verifiedCredit(credit, method) {
        if (!invoiceMatches(credit,"AR","AR - Refund/Credit") || credit.text(I.application)!==method)
            throw new Error("Use a linked AR credit with the matching Method of Application.");
        const origins=ids(credit,I.originalCreditPayment);
        if (origins.length!==1) throw new Error("Customer credit must identify one original receipt.");
        const direct = credit.text(I.branch).trim();
        if (direct) return { originId: origins[0], invoiceId: credit.id, branch: operatingBranch(direct) };
        const projectIds = ids(credit,I.project);
        const projects = projectIds.length ? await client.readRecords(T.projects,projectIds,[J.branch]) : [];
        const projectBranches = projects.map(project => project.text(J.branch).trim()).filter(Boolean);
        const candidates = projectBranches.length ? projectBranches : (credit.value(I.transactionBranch) ?? []).filter(Boolean);
        const branches = [...new Set(candidates.map(operatingBranch))];
        if (branches.length > 1) throw new Error("Customer credit has conflicting branches.");
        return { originId: origins[0], invoiceId: credit.id, branch: branches[0] };
    }
    async function confirmCredit(data, credit, cents) {
        if (!customerBalance) throw new Error("Customer credit balance reader is not configured.");
        if (cents<=0 || await customerBalance.credit(credit.originId,credit.invoiceId,data.record.id,data.entryDate?.slice(0,10))<cents)
            throw new Error("The application or refund exceeds the posted customer credit available.");
        return { originId:credit.originId, invoiceId:credit.invoiceId, cents };
    }
    async function handleClientCreditApplication(data,results) {
        const invoice=data.invoice;
        if (!invoiceMatches(invoice,"AR") || !nonzero(invoice,I.creditsApplied)) return;
        const linked=ids(invoice,I.sourceCredits);
        if (linked.length!==1 || linked[0]===invoice.id)
            throw new Error("Credit application needs one distinct source credit with a verified allocation.");
        const record=await client.readRecord(T.invoices,linked[0],Object.values(I));
        const credit=await verifiedCredit(record,"Credit to Another Order");
        const [recipientBranch]=combinedInvoiceBranches([invoice]);
        if (recipientBranch && credit.branch && recipientBranch!==credit.branch)
            throw new Error("Customer credit and recipient invoice branches must match.");
        const creditClients=ids(record,I.clients), invoiceClients=ids(invoice,I.clients);
        if (creditClients.length!==1 || invoiceClients.length!==1 || creditClients[0]!==invoiceClients[0])
            throw new Error("Customer credit and recipient invoice must belong to the same customer.");
        const cents=-money(invoice.value(I.creditsApplied),"Credits Applied");
        const creditBalance=await confirmCredit(data,credit,cents);
        const open=await customerBalance.receivable(invoice.id,invoice.id);
        if (open==null || cents>open) throw new Error("Credit application exceeds the recipient invoice's posted open AR.");
        data.customerSettlement={receivables:[{invoiceId:invoice.id,openCents:open}],credit:creditBalance};
        addResult(results,"Client Credit Applied","221.300","121.100",cents,{
            ...context(data,[invoice]),branch:recipientBranch && credit.branch ? [credit.branch] : [],sourceRecordId:credit.originId,
            debitInvoiceRecordId:credit.invoiceId,creditInvoiceRecordId:invoice.id,
        });
    }
    async function handleClientCashRefund(data,results) {
        if (!sent(data)) return;
        const invoices=data.invoices.filter(invoice=>invoiceMatches(invoice,"AR","AR - Refund/Credit") && invoice.text(I.application)==="Cash Refund");
        if (!invoices.length) return;
        if (invoices.length!==1 || ids(data.payment,P.invoices).length!==1)
            throw new Error("A customer refund needs one explicitly allocated credit invoice.");
        const credit=await verifiedCredit(invoices[0],"Cash Refund");
        if (credit.originId===data.payment.id) throw new Error("The original receipt cannot also be its refund.");
        const cents=-money(data.payment.value(P.amount),"Refund Payment Amount");
        data.customerSettlement={credit:await confirmCredit(data,credit,cents)};
        addResult(results,"Client Cash Refund","221.300",await selectedAccount(data.payment,P.accounts,"Payment"),cents,
            {...context(data,invoices),branch:credit.branch ? [credit.branch] : [],sourceRecordId:credit.originId});
    }
    async function handleVendorCardPayment(data,results) {
        if (!sent(data) || data.payment.text(P.method)!=="Credit Card") return;
        const invoices=data.invoices.filter(invoice=>invoiceMatches(invoice,"AP","AP - Product"));
        if (!invoices.length || data.payment.value(P.amount) === 0) return;
        const card=await selectedAccount(data.payment,P.accounts,"Payment");
        if (!CARD_LIABILITY_ACCOUNTS.includes(card)) return;
        const name="Pay a Vendor with the Company Credit Card", splits=[];
        for (const allocation of await productPayment(client,data.payment,data.invoices,invoices,readProductHistory))
            for (const share of allocation.shares)
                addResult(splits,name,"211.100",card,share.cents,{...context(data,[allocation.invoice]),branch:share.branch ? [share.branch] : []});
        if (splits.length) results.push({category:name,postings:splits.flatMap(split=>split.postings)});
    }
    async function handleCardStatementPayment(data,results) {
        if (!sent(data,"CC Batch Payment")) return;
        const miniIds=[...new Set(ids(data.payment,P.miniPayments))];
        const minis=await client.readRecords(T.payments,miniIds,[P.invoices,P.accounts,P.amount]);
        if (!minis.length || minis.length!==miniIds.length) throw new Error("Card statement must have all linked mini-payments available.");
        await client.readRecords(T.accounts,[...new Set(minis.flatMap(mini=>ids(mini,P.accounts)))],[A.number]);
        const cards=[...new Set(await Promise.all(minis.map(mini=>selectedAccount(mini,P.accounts,"Statement mini-payment"))))];
        if (cards.length!==1 || !CARD_LIABILITY_ACCOUNTS.includes(cards[0]))
            throw new Error("Card statement mini-payments must identify one Amex or Chase account.");
        const bank=await selectedAccount(data.payment,P.accounts,"Payment");
        if (CARD_LIABILITY_ACCOUNTS.includes(bank) || bank==="231.100") throw new Error("Card statement must use a separate bank account.");
        const invoices=await client.readRecords(T.invoices,[...new Set(minis.flatMap(mini=>ids(mini,P.invoices)))],Object.values(I));
        const total = money(data.payment.value(P.amount), "Payment Amount");
        const amounts = minis.map(mini => money(mini.value(P.amount), "Statement mini-payment amount"));
        if (amounts.reduce((sum, cents) => sum + cents, 0) !== total)
            throw new Error("Linked mini-payment amounts do not add up to the card statement payment.");
        if (!total) return;

        const history = await readCardStatementHistory?.(miniIds, cards[0]) ?? [];
        const byPayment = new Map();
        for (const row of history) {
            if (!byPayment.has(row.paymentId)) byPayment.set(row.paymentId, []);
            byPayment.get(row.paymentId).push(row);
        }
        const byBranch = new Map();
        for (const [index, mini] of minis.entries()) {
            const miniInvoiceIds = ids(mini, P.invoices);
            const miniInvoices = invoices.filter(invoice => miniInvoiceIds.includes(invoice.id));
            const branches = miniInvoices.length === miniInvoiceIds.length ? combinedInvoiceBranches(miniInvoices) : [];
            const saved = byPayment.get(mini.id);
            const cents = amounts[index];
            const shares = saved?.reduce((sum, row) => sum + row.cents, 0) === cents
                ? saved
                : [{ branch: !saved && branches.length === 1 ? branches[0] : null, cents }];
            for (const share of shares) {
                const branch = share.branch ?? "";
                byBranch.set(branch, (byBranch.get(branch) ?? 0) + share.cents);
            }
        }

        const category = "Pay the Credit-card Statement";
        const refs = context(data, invoices);
        const splits = [];
        for (const [branch, cents] of [...byBranch].sort(([a], [b]) => a.localeCompare(b))) {
            addResult(splits, category, cards[0], bank, cents, {...refs, branch: branch ? [branch] : []});
        }
        if (splits.length) results.push({category, postings: splits.flatMap(split => split.postings)});
    }
    async function handleEarlyPaymentDiscount(data,results) {
        if (data.record.text(L.type)!=="Discount" || data.record.text(L.discountStatus)==="Expired") return;
        const vendor=data.invoice?.text(I.vendorTypeAP);
        if (!["AP - Product","AP - Expenses (Sales Tax)"].includes(vendor) || !await paidInvoice(data,"AP",vendor)) return;
        if (vendor === "AP - Product") {
            if (data.record.text(L.discountStatus) !== "Applied" || !money(data.record.value(L.amount),"Line Amount")) return;
            const bill = await productBillForSettlement(client,data.invoice,await readProductHistory?.(data.invoice.id) ?? []);
            const line = (await productDiscounts(client,data.invoice,bill)).find(line => line.id === data.record.id);
            if (!line) throw new Error("Applied discount is missing from the product bill.");
            const name = "Early-payment Discount Taken", splits = [];
            for (const share of line.shares)
                addResult(splits,name,"211.100","004.011",share.cents,{...context(data,[data.invoice]),branch:share.branch ? [share.branch] : [],creditBranch:["Overhead"]});
            if (splits.length) results.push({category:name,postings:splits.flatMap(split=>split.postings)});
            return;
        }
        const refs = context(data,[data.invoice]);
        if (vendor === "AP - Expenses (Sales Tax)") {
            let branch = salesTaxBranch(data.invoice);
            const accountIds = ids(data.invoice,I.accounts);
            if (!branch && accountIds.length === 1) {
                const account = await client.readRecord(T.accounts,accountIds[0],[A.number]);
                branch = salesTaxBranch(data.invoice,account?.text(A.number));
            }
            refs.branch = branch ? [branch] : [];
        }
        addResult(results,"Early-payment Discount Taken","211.100","004.011",-money(data.record.value(L.amount),"Line Amount"),refs);
    }
    async function handleVendorCreditApplication(data,results) {
        if (!sent(data)) return;
        for (const invoice of data.invoices) {
            if (!invoiceMatches(invoice,"AP") || invoiceMatches(invoice,"AP","AP - Refund") || invoice.text(I.status)!=="Fully Paid" || !nonzero(invoice,I.creditsApplied)) continue;
            const sourceIds=ids(invoice,I.sourceCredits);
            if (!sourceIds.length) throw new Error("Bill has Credits Applied but no source credit invoice.");
            const credits=await client.readRecords(T.invoices,sourceIds,Object.values(I));
            const weights=credits.map(credit=>{
                if (credit.id===invoice.id || !invoiceMatches(credit,"AP","AP - Credit") || credit.text(I.application)!=="Credit to Another Order")
                    throw new Error("Bill source credit must be a distinct AP Credit invoice marked Credit to Another Order.");
                const available=money(credit.value(I.creditAvailable),"Source Credit Available Credits",4);
                if (available>=0) throw new Error("Source credit Available Credits must be negative.");
                return {id:credit.id,units:-available};
            });
            const amount=-money(invoice.value(I.creditsApplied),"Credits Applied");
            if (amount <= 0 || amount > Math.round(weights.reduce((sum,row)=>sum+row.units,0)/100))
                throw new Error("Credits Applied exceeds the available vendor credit or has the wrong sign.");
            const allocations=allocate(amount,weights);
            const refs=context(data,[invoice]);
            results.push({category:"Bill Paid Using Vendor Credits",entryKey:invoice.id,
                postings:credits.filter(credit=>allocations.get(credit.id)).map(credit=>({
                    debitAccount:{number:"211.100"},creditAccount:{number:"211.100"},amount:(allocations.get(credit.id)/100).toFixed(2),
                    ...refs,sourceRecordId:credit.id,debitInvoiceRecordId:invoice.id,creditInvoiceRecordId:credit.id}))});
        }
    }
    async function handleVendorReturn(data,results) {
        if (!sent(data,"Return Payment") || data.payment.text(P.type)!=="AP") return;
        const refs=context(data,data.invoices);
        addResult(results,"Vendor Payment Returned",await selectedAccount(data.payment,P.accounts,"Payment"),"211.100",-money(data.payment.value(P.amount),"Payment Amount"),refs);
    }
    async function handleVendorRepayment(data,results) {
        if (!sent(data,"Repayment") || data.payment.text(P.type)!=="AP") return;
        addResult(results,"Vendor Return Payment Repaid","211.100",await selectedAccount(data.payment,P.accounts,"Payment"),money(data.payment.value(P.amount),"Payment Amount"),context(data,data.invoices));
    }
    async function handleVendorRefund(data,results) {
        if (!sent(data)) return;
        const refunds=data.invoices.filter(invoice=>invoiceMatches(invoice,"AP","AP - Refund"));
        const credits=data.invoices.filter(invoice=>invoiceMatches(invoice,"AP","AP - Credit") && invoice.text(I.application)==="Cash Refund");
        if (!credits.length && !refunds.length) return;
        const used=new Set();
        const account=await selectedAccount(data.payment,P.accounts,"Payment");
        const postings=[];
        for (const row of [...credits,...refunds]) {
            const links=ids(row,I.sourceCredits);
            if (links.length>1) throw new Error("Verify the source split for this cash refund.");
            const credit=links.length ? await client.readRecord(T.invoices,links[0],Object.values(I)) : row;
            if (!credit || (links.length && !invoiceMatches(credit,"AP","AP - Credit")) || used.has(credit.id))
                throw new Error("Each cash refund needs a distinct source credit.");
            used.add(credit.id);
            const cents=-paymentShare(data,[row]);
            if (!cents) continue;
            const history=await readProductHistory?.(credit.id) ?? [];
            const available=history.filter(item=>item.account==="211.100" && item.source!==data.payment.id)
                .reduce((balance,item)=>balance+item.cents,0);
            if ((readProductHistory || links.length || credits.includes(row)) &&
                (cents<=0 || cents>available || !history.some(item=>["INV-08","EXP-32","EXP-37"].includes(item.rule))))
                throw new Error("Refund exceeds the remaining posted vendor credit or the credit is missing.");
            postings.push({debitAccount:{number:account},creditAccount:{number:"211.100"},amount:(cents/100).toFixed(2),...context(data,[credit])});
        }
        if (postings.length) results.push({category:"Vendor Refund Received",postings});
    }
    async function handleLoanFunding(data,results,setup) {
        const loan = data.record;
        if (!loan.value(LOAN_RECORDS.active) || loan.text(LOAN_RECORDS.setup) !== setup) return;
        const original = loan.value(LOAN_RECORDS.date);
        const date = loan.value(LOAN_RECORDS.overrideDate) ?? (Array.isArray(original) && original.length === 1 ? original[0] : original);
        if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}(?:$|T)/.test(date)) throw new Error("One effective Loan Start Date is required.");
        data.entryDate = date.slice(0,10);
        if (client.dateRange && !inSyncDateRange(data.entryDate, client.dateRange)) return;
        const cents = money(loan.value(LOAN_RECORDS.amount),"Loan Amount");
        if (cents <= 0) throw new Error("Loan Amount must be positive.");
        const credit = await selectedAccount(loan, LOAN_RECORDS.account,"Loan","Liability");
        const opening = await loanOpening?.(loan.id);
        if (opening?.length) {
            if (opening.length !== 1 || opening[0].account_code !== credit || opening[0].cents !== String(cents))
                throw new Error("Loan must match its posted opening balance. Review the liability account and amount.");
            return;
        }

        const cash = setup === LOAN_RECORDS.cashSetup;
        let debit = "112.100", invoices = [];
        if (cash) {
            const sourceIds = ids(loan,LOAN_RECORDS.sourceInvoice);
            if (sourceIds.length > 1) throw new Error("Loan must link at most one funding invoice.");
            invoices = await client.readRecords(T.invoices,sourceIds,Object.values(I));
            if (invoices.some(invoice=>invoice.value(I.cancelled) || ids(invoice,I.manualJournals).length)) return;
        } else {
            const assetIds = ids(loan,LOAN_RECORDS.asset);
            if (assetIds.length !== 1) throw new Error("Financed purchase must link exactly one asset.");
            const asset = await client.readRecord(LOAN_RECORDS.assetTable,assetIds[0],[LOAN_RECORDS.assetAccount]);
            if (!asset) throw new Error("Financed purchase asset is missing.");
            debit = await selectedAccount(asset,LOAN_RECORDS.assetAccount,"Financed asset","Asset");
        }
        addResult(results,cash ? "Loan Funding Recorded" : "Financed Purchase Recorded",debit,credit,cents,context(data,invoices));
    }
    async function handleLoanPayment(data,results) {
        const { invoice, record } = data;
        const loans = ids(invoice,I.monthlyLoan);
        if (invoice.value(I.cancelled) || invoice.text(I.status) !== "Fully Paid") return;
        if (!loans.length && !invoiceMatches(invoice,"AP","AP - Expenses (Non-Sales Tax)")) return;
        if (loans.length > 1) throw new Error("A monthly repayment invoice must link exactly one loan.");
        const cents = money(record.value(L.amount),"Line Amount");
        if (!cents) return;
        const debit = await selectedAccount(record,L.accounts,"Loan repayment line");
        if (!loans.length) {
            if (!LOAN_PRINCIPAL_ACCOUNTS.includes(debit)) return;
            if (ids(invoice,I.lines).length !== 1 || cents <= 0 || cents !== money(invoice.value(I.amount),"Principal invoice amount")
                || debit !== await selectedAccount(invoice,I.accounts,"Principal invoice")) return;
        } else if (debit !== "007.003") {
            const loan = await client.readRecord(LOAN_RECORDS.table,loans[0],[LOAN_RECORDS.account]);
            if (!loan) throw new Error("Monthly repayment loan is missing.");
            if (debit !== await selectedAccount(loan,LOAN_RECORDS.account,"Loan")) return;
        }
        const settlements = await linkedSettlements(invoice);
        if (settlements.length !== 1) throw new Error("A fully paid loan invoice must identify exactly one sent regular payment.");
        const payment = settlements[0];
        if (!payment.value(P.date)) throw new Error("Loan repayment Payment Date is missing.");
        if (!invoice.value(I.date)) throw new Error("Loan repayment Invoice Date is missing.");
        if (!loans.length) {
            const settlement = await client.readRecord(T.payments,payment.id,[P.amount,P.invoices]);
            const bills = ids(settlement,P.invoices);
            if (bills.length !== 2 || !bills.includes(invoice.id)) return;
            const interest = await client.readRecord(T.invoices,bills.find(id=>id!==invoice.id),Object.values(I));
            if (!invoiceMatches(interest,"AP","AP - Expenses (Non-Sales Tax)") || ids(interest,I.monthlyLoan).length
                || await selectedAccount(interest,I.accounts,"Interest invoice") !== "007.003") return;
            const interestCents = money(interest.value(I.amount),"Interest invoice amount");
            if (interestCents <= 0 || cents + interestCents !== money(settlement.value(P.amount),"Payment Amount"))
                throw new Error("Principal and interest must reconcile to the payment amount.");
        }
        data.entryDate = invoice.value(I.date);
        data.sourceDate = payment.value(P.date);
        addResult(results,"Monthly Loan Repayment",debit,await selectedAccount(payment,P.accounts,"Payment"),cents,context(data,[invoice]));
        results.at(-1).reconciliationPaymentId = payment.id;
    }
    async function handleOwnerDistribution(data,results) {
        await accountPayment(data,results,"Owner Distribution Paid","AP","AP - Expenses (Non-Sales Tax)","316.100",false);
    }
    async function handleOwnerContribution(data,results) {
        await accountPayment(data,results,"Owner Contribution Received","AR","AR - Non-Product","311.200",true);
    }
    async function handleInsuranceReceipt(data,results) {
        if (!sent(data)) return;
        const invoices=await accountInvoices(data,"AR","AR - Non-Product","004.004");
        addPayment(results,data,"Insurance Claim Payout Received",invoices,"112.100","004.004");
    }
    async function handleSecurityDepositInvoice(data,results) {
        if (!invoiceMatches(data.invoice,"AP","AP - Assets") || await selectedAccount(data.invoice,I.accounts,"Invoice")!=="143.200") return;
        addResult(results,"Security Deposit Invoice","143.200","211.100",money(data.invoice.value(I.amount),"Invoice Amount"),context(data,[data.invoice]));
    }
    async function handleSecurityDepositPayment(data,results) {
        await accountPayment(data,results,"Security Deposit Paid","AP","AP - Assets","143.200",false,"211.100");
    }
    async function handleCardRebate(data,results) {
        if (!sent(data)) return;
        const card=await selectedAccount(data.payment,P.accounts,"Payment");
        if (!CARD_LIABILITY_ACCOUNTS.includes(card)) return;
        const statementDiscounts=[], cashback=[];
        for (const invoice of data.invoices) {
            if (invoice.text(I.status)!=="Fully Paid" || !ids(invoice,I.accounts).length) continue;
            const isStatementDiscount=invoiceMatches(invoice,"AP","AP - Expenses (Non-Sales Tax)")
                && data.payment.text(P.method)==="Credit Card" && invoice.value(I.amount)<0;
            const isCashback=invoiceMatches(invoice,"AR","AR - Non-Product");
            if ((!isStatementDiscount && !isCashback) || await selectedAccount(invoice,I.accounts,"Invoice")!==CARD_REBATE_INCOME) continue;
            (isStatementDiscount ? statementDiscounts : cashback).push(invoice);
        }
        if (statementDiscounts.length) {
            const cents=-paymentShare(data,statementDiscounts);
            addResult(results,"Credit-card Rebate Earned",card,CARD_REBATE_INCOME,cents,context(data,statementDiscounts),cashback.length?"statement-discounts":undefined);
        }
        addPayment(results,data,"Credit-card Rebate Earned",cashback,card,CARD_REBATE_INCOME);
    }

    function ids(record,field) { return (record.value(field)||[]).map(link=>link.id); }
    function invoiceMatches(invoice,type,vendor) {
        return invoice && !invoice.value(I.cancelled) && invoice.text(I.type)===type && (!vendor || invoice.text(type==="AP"?I.vendorTypeAP:I.vendorTypeAR)===vendor);
    }
    function sent(data,recordType="Regular Payment") { return data.payment.value(P.sent) && !data.payment.value(P.cancelled) && data.payment.text(P.recordType)===recordType; }
    function nonzero(record,field) { return record.value(field)!=null && record.value(field)!==0; }
    function money(value,label,precision=2) {
        if (typeof value!=="number" || !Number.isFinite(value)) throw new Error(`${label} is missing or invalid.`);
        const [digits,exponent="0"]=String(Math.abs(value)).split("e");
        const cents=Math.sign(value)*Math.round(Number(`${digits}e${Number(exponent)+precision}`));
        if (!Number.isSafeInteger(cents)) throw new Error(`${label} exceeds safe cent precision.`);
        return cents===0?0:cents;
    }
    function allocate(cents,weights) {
        const total=weights.reduce((sum,weight)=>sum+BigInt(weight.units),0n);
        if (!total) throw new Error("Source credit total is zero.");
        const sign=Math.sign(cents),amount=BigInt(Math.abs(cents));
        const parts=weights.map(weight=>{
            const numerator=amount*BigInt(weight.units);
            return {id:weight.id,cents:Number(numerator/total)*sign,remainder:numerator%total};
        });
        let remaining=cents-parts.reduce((sum,part)=>sum+part.cents,0);
        for (const part of [...parts].sort((a,b)=>a.remainder===b.remainder?a.id.localeCompare(b.id):a.remainder>b.remainder?-1:1)) {
            if (!remaining) break;
            part.cents+=sign;remaining-=sign;
        }
        return new Map(parts.map(part=>[part.id,part.cents]));
    }
    async function selectedAccount(record,field,label,expectedType) {
        const links=ids(record,field);
        if (links.length!==1) throw new Error(`${label} must link exactly one account.`);
        const account=await client.readRecord(T.accounts,links[0],[...Object.values(A),...(expectedType ? [LOAN_RECORDS.accountType] : [])]);
        if (!account || !account.text(A.number)) throw new Error(`${label} account number is missing.`);
        if (expectedType && account.text(LOAN_RECORDS.accountType) !== expectedType) throw new Error(`${label} must link a ${expectedType.toLowerCase()} account.`);
        return account.text(A.number);
    }
    function context(data,invoices) {
        const invoiceIds=invoices.map(invoice=>invoice.id).sort();
        const refs={sourceRecordId:data.record.id,invoiceRecordIds:invoiceIds,branch:[]};
        if (invoiceIds.length===1) refs.invoiceRecordId=invoiceIds[0];
        for (const [name,field] of [["vendor",I.vendors],["client",I.clients],["staff",I.staff],["transaction",I.transactions],["po",I.purchaseOrders],["state",I.states]]) {
            refs[`${name}RecordIds`]=[...new Set(invoices.flatMap(invoice=>ids(invoice,field)))].sort();
        }
        refs.branch=combinedInvoiceBranches(invoices);
        return refs;
    }
    function addResult(results,category,debit,credit,cents,refs,entryKey) {
        if (!cents) return;
        results.push({category,...(entryKey?{entryKey}:{}),postings:[{debitAccount:{number:debit},creditAccount:{number:credit},amount:(cents/100).toFixed(2),...refs}]});
    }
    function paymentShare(data,invoices) {
        const amount=data.payment.value(P.amount);
        return allocateInvoicePaymentCents(amount,data.invoices,invoices,I.paymentProportion);
    }
    function addPayment(results,data,category,invoices,debit,credit) {
        if (invoices.length) addResult(results,category,debit,credit,paymentShare(data,invoices),context(data,invoices));
    }
    async function accountInvoices(data,type,vendor,code) {
        const invoices=[];
        for (const invoice of data.invoices) if (invoiceMatches(invoice,type,vendor) && ids(invoice,I.accounts).length && await selectedAccount(invoice,I.accounts,"Invoice")===code) invoices.push(invoice);
        return invoices;
    }
    async function accountPayment(data,results,category,type,vendor,code,incoming,settlementAccount=code) {
        if (!sent(data)) return;
        const invoices=await accountInvoices(data,type,vendor,code);
        if (!invoices.length) return;
        const bank=await selectedAccount(data.payment,P.accounts,"Payment");
        addPayment(results,data,category,invoices,incoming?bank:settlementAccount,incoming?settlementAccount:bank);
    }
    async function linkedSettlements(invoice) {
        const controls=POSTING_FIELDS[T.payments];
        const payments=await client.readRecords(T.payments,ids(invoice,I.payments),LINKED_SETTLEMENT_FIELDS);
        return payments.filter(payment=>sent({payment}) && !payment.value(controls.reverse) && !payment.value(controls.reverseDate));
    }
    async function paidInvoice(data,type,vendor) {
        if (!invoiceMatches(data.invoice,type,vendor) || data.invoice.text(I.status)!=="Fully Paid") return false;
        const eligible=(await linkedSettlements(data.invoice)).filter(payment=>data.replayEarlyDiscount ||
            inSyncDateRange(payment.text(P.date).slice(0,10),client.dateRange));
        eligible.sort((a,b)=>b.text(P.date).localeCompare(a.text(P.date)) || a.id.localeCompare(b.id));
        if (!eligible.length) return false;
        data.entryDate=eligible[0].value(P.date);
        return true;
    }
    async function loadData(tableId,recordId) {
        const group=tableId===T.invoices?I:tableId===T.payments?P:tableId===T.lines?L:tableId===LOAN_RECORDS.table?LOAN_SOURCE_FIELDS:null;
        if (!group) throw new Error("Unsupported Payment category source table.");
        const record=await client.readRecord(tableId,recordId,Object.values(group));
        if (!record) throw new Error(`Payment category source not found: ${recordId}`);
        const data={record,invoices:[],entryDate:null};
        if (tableId===T.invoices) {data.invoice=record;data.entryDate=record.value(I.date);}
        if (tableId===T.payments) {data.payment=record;data.entryDate=record.value(P.date);data.invoices=await client.readRecords(T.invoices,ids(record,P.invoices),Object.values(I));}
        if (tableId===T.lines) {
            const parents=ids(record,L.invoices);
            if (parents.length!==1) throw new Error("Invoice Line must link exactly one Invoice.");
            data.invoice=await client.readRecord(T.invoices,parents[0],Object.values(I));
            if (!data.invoice) throw new Error("Invoice Line parent is missing.");
        }
        return data;
    }
    const handlers={"PAY-28":handleClientCreditApplication,"PAY-29":handleClientCashRefund,
        "PAY-08":handleVendorCardPayment,"PAY-09":handleCardStatementPayment,"PAY-10":handleEarlyPaymentDiscount,
        "PAY-11":handleVendorCreditApplication,"PAY-12":handleVendorReturn,"PAY-30":handleVendorRepayment,
        "PAY-13":handleVendorRefund,"PAY-31":(data,results)=>handleLoanFunding(data,results,LOAN_RECORDS.cashSetup),
        "PAY-33":(data,results)=>handleLoanFunding(data,results,LOAN_RECORDS.purchaseSetup),"PAY-16":handleLoanPayment,
        "PAY-20":handleOwnerDistribution,"PAY-21":handleOwnerContribution,"PAY-23":handleInsuranceReceipt,
        "PAY-32":handleSecurityDepositInvoice,"PAY-24":handleSecurityDepositPayment,"PAY-27":handleCardRebate};
    return {fields,async evaluate(rule,recordId,tableId=T.payments,replay=false) {
        const handler=handlers[rule];
        if (!handler) throw new Error(`Unknown Payment category ${rule}.`);
        const data=await loadData(tableId,recordId),results=[];
        if (rule==="PAY-10" && replay) data.replayEarlyDiscount=true;
        await handler(data,results);
        return {data,results};
    }};
}
