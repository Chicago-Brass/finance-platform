import type { AirtableRecord } from "../airtable.ts";
import { INVOICE_BRANCH_FIELDS, invoiceWorkerFields } from "../definitions.ts";

const OPERATING_BRANCHES = new Set(["Chicago", "Milwaukee", "Minneapolis"]);
const { type, vendorTypeAR, vendorTypeAP } = invoiceWorkerFields.INVOICE_FIELDS;
const INVOICE_ONLY_AP_TYPES = new Set(["", "AP - Assets", "AP - Expenses (Non-Sales Tax)", "AP - Expenses (Sales Tax)"]);

export function operatingBranch(name: string): string {
    return OPERATING_BRANCHES.has(name) ? name : "Overhead";
}

export const SALES_TAX_ACCOUNT_BRANCHES = new Map([
    ["212.100", "Chicago"],
    ["212.200", "Milwaukee"],
    ["212.300", "Minneapolis"],
]);

export function salesTaxBranch(invoice: AirtableRecord, account?: string): string | undefined {
    const direct = invoice.text(INVOICE_BRANCH_FIELDS.branch).trim();
    return direct ? operatingBranch(direct) : SALES_TAX_ACCOUNT_BRANCHES.get(account ?? "");
}

export function invoiceBranches(invoice: AirtableRecord): string[] {
    const arType = invoice.text(type) === "AR" ? invoice.text(vendorTypeAR) : "";
    if (arType === "AR - Product") {
        const branches = new Set<string>();
        for (const item of invoice.value(INVOICE_BRANCH_FIELDS.securingBranch) ?? []) {
            const name = (item?.name ?? item)?.trim();
            if (name) branches.add(operatingBranch(name));
        }
        return branches.size === 1 ? [...branches] : [];
    }
    let branch = invoice.text(INVOICE_BRANCH_FIELDS.branch).trim();
    if (invoice.text(type) === "AP") {
        const apType = invoice.text(vendorTypeAP);
        if (apType === "AP - Staff") {
            if (branch) return [operatingBranch(branch)];
            const names = (invoice.value(INVOICE_BRANCH_FIELDS.employeeBranch) ?? [])
                .map((name: string) => name.trim()).filter(Boolean);
            return [...new Set<string>(names.map(operatingBranch))];
        }
        if (INVOICE_ONLY_AP_TYPES.has(apType)) return branch ? [operatingBranch(branch)] : [];
    }
    if (!branch) {
        const lookup = [...new Set<string>(invoice.value(INVOICE_BRANCH_FIELDS.transactionBranch) ?? [])];
        branch = lookup.length === 1 ? lookup[0] : "";
    }
    if (!branch) return [];
    return [arType === "AR - Non-Product" ? operatingBranch(branch) : branch];
}

export function combinedInvoiceBranches(invoices: AirtableRecord[]): string[] {
    const branches = invoices.map(invoiceBranches);
    return branches.some(values => !values.length) ? [] : [...new Set(branches.flat())];
}
