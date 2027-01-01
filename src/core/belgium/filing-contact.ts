import { isValidEnterpriseNumber, normalizeEnterpriseNumber } from './identifiers';
import { token, xbrlInstance } from './xbrl-instance';

/**
 * Who the tax administration and the National Bank can reach about a filing, often the accountant
 * (docs/beslissingen-belgie.md BE120). Goes as contact person beside the annual accounts, and as representative
 * in the files for Intervat when this office files them.
 */
export interface FilingContact {
  /** The accountancy office, or the company itself. */
  office: string;
  enterpriseNumber: string;
  firstName: string;
  lastName: string;
  position: string;
  street: string;
  number: string;
  postalCode: string;
  city: string;
  email: string;
  phone: string;
  /** The office files the returns in Intervat as representative. */
  filesVat: boolean;
}

/** What keeps a contact from being saved, in Dutch. */
export function contactProblems(c: FilingContact): string[] {
  const out: string[] = [];
  const empty = [
    !c.office.trim() && 'kantoor of onderneming', !c.firstName.trim() && 'voornaam', !c.lastName.trim() && 'naam', !c.position.trim() && 'functie', !c.street.trim() && 'straat',
    !c.number.trim() && 'huisnummer', !c.postalCode.trim() && 'postcode', !c.city.trim() && 'gemeente', !c.email.trim() && 'e-mailadres', !c.phone.trim() && 'telefoonnummer',
  ].filter(Boolean);
  if (empty.length > 0) out.push(`Vul nog in: ${empty.join(', ')}.`);
  if (c.postalCode.trim() && !/^\d{4}$/.test(c.postalCode.trim())) out.push('Vul een Belgische postcode van vier cijfers in.');
  if (c.email.trim() && !/^[^@\s]+@[^@.\s]+\.[^@\s]+$/.test(c.email.trim())) out.push('Dit is geen geldig e-mailadres.');
  if (c.phone.trim() && !/^\+?[0-9 -]{6,20}$/.test(c.phone.trim())) out.push('Een telefoonnummer heeft alleen cijfers, spaties en streepjes, met eventueel een + vooraan.');
  const number = normalizeEnterpriseNumber(c.enterpriseNumber);
  if (c.enterpriseNumber.trim() ? number === null || !isValidEnterpriseNumber(number) : c.filesVat) out.push('Vul een geldig Belgisch ondernemingsnummer van het kantoor in.');
  return out;
}

/** The contact person, as a file beside the annual accounts. */
export function contactXbrl(c: FilingContact, of: { enterpriseNumber: string; year: number; version: string }): string {
  const { fact, write } = xbrlInstance(of);
  const typed = { cpfn: c.firstName, cpnm: c.lastName };
  const who = 'part:m2 psn:m26';
  const at = `bas:m31 ${who}`;
  fact('dcc-enum:list1', `bas:m28 dcl:m41 ${who}`, 'dcc:mCA', typed); // the annual accounts, not the social balance sheet
  fact('met:str2', `bas:m28 dcl:m6 ${who}`, token(`${c.position}, ${c.office}`), typed);
  fact('atc-enum:list1', `${at} dcl:m7`, 'atc:m001', typed);
  fact('met:str2', `${at} ctc:m1`, token(c.street), typed);
  fact('met:str2', `${at} ctc:m2`, token(c.number), typed);
  fact('met:str2', `${at} ctc:m4`, token(c.postalCode), typed);
  fact('met:str2', `${at} ctc:m5`, token(c.city), typed);
  fact('cty-enum:list1', `${at} ctc:m6`, 'cty:mBE', typed);
  fact('met:str1', `bas:m34 ctc:m10 ${who}`, token(c.phone), typed); // not part of the address, as the e-mail address is
  fact('met:str1', `${at} ctc:m7`, token(c.email), typed);
  return write('m100/m100-r');
}

/** The program that made the annual accounts, as a file beside them. */
export function vendorXbrl(of: { enterpriseNumber: string; year: number; version: string }): string {
  const { fact, write } = xbrlInstance(of);
  fact('met:str2', 'bas:m28 part:m2 psn:m27', 'Daelder', { open: '1' });
  return write('m100/m101-r');
}
