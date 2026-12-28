/**
 * Classes 69 and 79 of the Belgian chart say where the result went (reserves, dividends, carried over). They belong to the
 * result accounts, but they are not costs or revenue: the result of a year is what is there before them (BE58).
 */
export const isAppropriation = (code: string): boolean => /^[67]9/.test(code);
