export const FREIGHT_IN_AIRTABLE_ACCOUNT = "recTt7QryOOrXejhg";

export function ownsFreightLine(invoiceId: string, owners: readonly string[]): boolean {
  return owners.length === 1 && owners[0] === invoiceId;
}
