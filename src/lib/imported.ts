/**
 * Imported documents (PLAN.md 5.4 is_imported) come from an auditfile or were typed with an opening balance. They have no
 * lines, no file and no PDF.
 */
export function isImportedInvoice(inv: { isImported: boolean }): boolean {
  return inv.isImported;
}

export function isImportedPurchase(doc: { isImported: boolean }): boolean {
  return doc.isImported;
}
