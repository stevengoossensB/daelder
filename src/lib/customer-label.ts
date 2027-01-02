/** How a list of customers to choose from names one: with the customer number when there is one. */
export const customerLabel = (c: { companyName: string; customerNumber: string | null }): string => (c.customerNumber ? `${c.companyName} (${c.customerNumber})` : c.companyName);
