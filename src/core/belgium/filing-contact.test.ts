import { describe, expect, it } from 'vitest';
import { parseXml } from '../xml';
import { type FilingContact, contactProblems, contactXbrl, vendorXbrl } from './filing-contact';

const contact: FilingContact = {
  office: 'Voorbeeld & Co Accountants', enterpriseNumber: '0123456749', firstName: 'An', lastName: 'Voorbeeld', position: 'Accountant', street: 'Dorp', number: '2', postalCode: '9000', city: 'Gent',
  email: 'an@voorbeeld.example', phone: '+32 9 000 00 00', filesVat: true,
};
const of = { enterpriseNumber: '0999999922', year: 2025, version: '26.0' };

describe('the contact person (BE120)', () => {
  it('becomes a file with the name in every context', () => {
    const xml = contactXbrl(contact, of);
    const root = parseXml(xml);
    const contexts = root.children.filter((c) => c.name === 'context');
    expect(contexts).toHaveLength(10);
    expect(xml.match(/<open:str>An</g)).toHaveLength(10);
    expect(xml).toContain('fws/26.0/mod/m100/m100-r.xsd');
    expect(xml).toMatch(/<met:str2 [^>]*>Accountant, Voorbeeld &amp; Co Accountants</);
    expect(xml).toMatch(/<dcc-enum:list1 [^>]*>dcc:mCA</);
  });

  it('names the gaps, and wants a number only from who files in Intervat', () => {
    expect(contactProblems(contact)).toEqual([]);
    expect(contactProblems({ ...contact, enterpriseNumber: '', filesVat: false })).toEqual([]);
    expect(contactProblems({ ...contact, enterpriseNumber: '' }).join()).toContain('ondernemingsnummer');
    expect(contactProblems({ ...contact, enterpriseNumber: '0123456748', filesVat: false }).join()).toContain('ondernemingsnummer');
    expect(contactProblems({ ...contact, city: ' ', phone: 'bel maar', email: 'geen', postalCode: '90' })).toHaveLength(4);
  });
});

it('names the program that made the accounts', () => {
  const xml = vendorXbrl(of);
  expect(xml).toContain('mod/m100/m101-r.xsd');
  expect(xml).toMatch(/<met:str2 [^>]*>Daelder</);
});
