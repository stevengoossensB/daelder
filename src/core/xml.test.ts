import { describe, expect, it } from 'vitest';
import { BankFileError } from './bank-statement';
import { camt053Statements } from './camt053';
import { UblError, readUbl } from './ubl';
import { XafError, parseXaf } from './xaf';
import { MAX_XML_PARTS, XmlError, parseXml } from './xml';

// A few characters in a file become an object of 180 bytes in memory: 20 MB of empty elements took 930 MB.

const NOBODY = { names: [], vatId: null, kvkNumber: null, iban: null, postalCode: null };
const empty = (n: number, around = 'a') => `<${around}>${'<b/>'.repeat(n)}</${around}>`;

describe('the size of an xml file', () => {
  it('counts elements and attributes', () => {
    expect(parseXml('<a x="1" y="2"><b/><c z="3"/></a>', 6).children).toHaveLength(2);
    expect(() => parseXml('<a x="1" y="2"><b/><c z="3"/></a>', 5)).toThrow(new XmlError('Het bestand heeft te veel onderdelen'));
    expect(() => parseXml(empty(MAX_XML_PARTS))).toThrow(XmlError);
  });

  it('refuses a file that is nested very deep', () => {
    const nested = (n: number) => '<a>'.repeat(n) + '</a>'.repeat(n);
    expect(parseXml(nested(100)).name).toBe('a');
    expect(() => parseXml(nested(101))).toThrow(new XmlError('Het bestand is te diep genest'));
  });

  it('refuses it in every kind of file, with an error for the user', () => {
    expect(() => parseXaf(empty(MAX_XML_PARTS, 'auditfile'))).toThrow(XafError);
    expect(() => camt053Statements(empty(MAX_XML_PARTS, 'Document'))).toThrow(BankFileError);
    // An invoice is far smaller than an auditfile.
    expect(() => readUbl(new TextEncoder().encode(empty(250_000, 'Invoice')), NOBODY)).toThrow(new UblError('Het xml-bestand is niet te lezen'));
  });
});
