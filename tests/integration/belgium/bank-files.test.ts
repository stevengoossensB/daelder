import '../../helpers/storage';
import { describe, expect, it } from 'vitest';
import { bookBankTransaction, getBankTransaction, importBankAccounts, importBankFile, listBankAccounts, listBankTransactions } from '../../../src/services/bank';
import { readDocument } from '../../../src/services/documents';
import { CARD_LINES, KBC_IBAN, OTHER_IBAN, argentaXlsx, belfiusCsv, codaFile, kbcCsv, pdfOf } from '../../helpers/belgian-bank';
import { belgianCustomer, completeBelgianSeller, createBelgianTenant } from '../../helpers/belgium';
import { BUNQ_FIXTURE } from '../../helpers/bank';
import { asOwner } from '../../helpers/db';
import { finalInvoice } from '../../helpers/sales';

// Files of Belgian banks go straight to the database (docs/beslissingen-belgie.md BE19-BE22).

const txs = [
  { date: '2026-01-05', amountCents: 12_100, name: 'KLANT ALFA', iban: OTHER_IBAN, statement: '1' },
  { date: '2026-01-06', amountCents: -4_010, name: 'LEVERANCIER', statement: '2' },
  { date: '2026-01-06', amountCents: -4_010, name: 'LEVERANCIER', statement: '2' },
];
const coda1 = { number: 1, date: '2026-01-05', previousDate: '2026-01-02', openingCents: 100_000, transactions: txs.slice(0, 1) };
const coda2 = { number: 2, date: '2026-01-06', previousDate: '2026-01-05', openingCents: 112_100, transactions: txs.slice(1) };
const count = async (table: string, id: string) => (await asOwner<{ n: number }>(`select count(*)::int as n from ${table} where administration_id = $1`, [id])).rows[0]!.n;

describe('import of Belgian bank files', () => {
  it('daily CODA files connect without warnings, in any order; the file is kept', async () => {
    const T = await createBelgianTenant('CODA per dag');
    const second = await importBankFile(T.ctx, { filename: 'dag2.cod', bytes: codaFile(coda2) });
    expect(second).toMatchObject({ format: 'coda', bankAccountCreated: true, insertedCount: 2, warnings: [] });
    expect(await importBankFile(T.ctx, { filename: 'dag1.cod', bytes: codaFile(coda1) })).toMatchObject({ insertedCount: 1, warnings: [] });
    expect(Buffer.from((await readDocument(T.ctx, second.documentId)).bytes)).toEqual(Buffer.from(codaFile(coda2)));
  });

  it('CODA and the KBC csv of the same period do not store anything twice, whichever comes first', async () => {
    const [a, b] = [await createBelgianTenant('CODA dan csv'), await createBelgianTenant('Csv dan CODA')];
    const coda = { filename: 'a.cod', bytes: codaFile(coda1, coda2) };
    const csv = { filename: 'a.csv', bytes: kbcCsv([{ openingCents: 100_000, transactions: txs }]) };
    for (const [T, first, next] of [[a, coda, csv], [b, csv, coda]] as const) {
      expect(await importBankFile(T.ctx, first)).toMatchObject({ insertedCount: 3, warnings: [] });
      expect(await importBankFile(T.ctx, next)).toMatchObject({ insertedCount: 0, duplicateCount: 3, warnings: [] });
      expect(await count('bank_transactions', T.administrationId)).toBe(3);
    }
  });

  it('a file with two accounts imports each on its own (BE85)', async () => {
    const T = await createBelgianTenant('CODA twee rekeningen');
    const two = { filename: 'twee.cod', bytes: codaFile(coda1, { ...coda2, iban: OTHER_IBAN }) };
    expect((await importBankAccounts(T.ctx, two)).map((r) => [r.iban, r.result?.insertedCount, r.result?.bankAccountCreated, r.error])).toEqual([[KBC_IBAN, 1, true, null], [OTHER_IBAN, 2, true, null]]);
    expect((await listBankAccounts(T.ctx)).items.map((x) => [x.iban, x.ledgerAccountCode, x.transactionCount])).toEqual([[KBC_IBAN, '550000', 1], [OTHER_IBAN, '550100', 2]]);
    const U = await createBelgianTenant('CODA twee via MCP');
    await importBankFile(U.ctx, { filename: 'een.cod', bytes: codaFile(coda1) });
    const both = { filename: 'twee.cod', bytes: codaFile({ ...coda2, openingCents: 112_100 }, { ...coda2, iban: OTHER_IBAN }) };
    await expect(importBankFile({ ...U.ctx, source: 'mcp' }, both)).rejects.toThrow(/2 rekeningen/);
    expect(await count('bank_transactions', U.administrationId)).toBe(1);
    const [known] = (await listBankAccounts(U.ctx)).items;
    expect(await importBankFile({ ...U.ctx, source: 'mcp' }, { ...both, bankAccountId: known!.id })).toMatchObject({ insertedCount: 2 });
  });

  it('the CSV of bunq, next to a CODA file (BE115)', async () => {
    const T = await createBelgianTenant('bunq in België');
    await importBankFile(T.ctx, { filename: 'a.cod', bytes: codaFile(coda1) });
    const bunq = { filename: 'bunq.csv', bytes: BUNQ_FIXTURE };
    expect(await importBankFile(T.ctx, bunq)).toMatchObject({ format: 'bunq_csv', bankAccountCreated: true, insertedCount: 6 });
    expect(await importBankFile(T.ctx, bunq)).toMatchObject({ insertedCount: 0, duplicateCount: 6 });
    expect((await asOwner<{ format: string }>('select distinct format from bank_imports where administration_id = $1 order by format', [T.administrationId])).rows.map((r) => r.format)).toEqual(['bunq_csv', 'coda']);
  });

  it('Belfius csv and Argenta Excel; Argenta says that it has no balance', async () => {
    const T = await createBelgianTenant('Belfius en Argenta');
    expect(await importBankFile(T.ctx, { filename: 'belfius.csv', bytes: belfiusCsv({ transactions: txs }) })).toMatchObject({ format: 'belfius_csv', insertedCount: 3, warnings: [] });
    const argenta = await importBankFile(T.ctx, { filename: 'argenta.xlsx', bytes: argentaXlsx(txs) });
    expect(argenta).toMatchObject({ format: 'argenta_xlsx', insertedCount: 3 });
    expect(argenta.warnings.map((w) => w.code)).toEqual(['no_balance']);
  });

  it('a credit card PDF becomes an account of its own; the settlement is booked as a transfer', async () => {
    const T = await createBelgianTenant('Kredietkaart');
    const bytes = pdfOf(CARD_LINES);
    const r = await importBankFile(T.ctx, { filename: 'kaart.pdf', bytes });
    expect(r).toMatchObject({ format: 'belfius_card_pdf', insertedCount: 3 });
    expect((await listBankAccounts(T.ctx)).items).toEqual([expect.objectContaining({ iban: 'BELFIUSKAART1234567890', name: 'Kredietkaart Belfius 1234' })]);
    expect((await importBankFile(T.ctx, { filename: 'kaart.pdf', bytes })).insertedCount).toBe(0);
    const settlement = (await listBankTransactions(T.ctx, {})).items[0]!;
    expect(settlement).toMatchObject({ bookingDate: '2026-02-05', amountCents: 102_920 });
    expect((await bookBankTransaction(T.ctx, { id: settlement.id, booking: { type: 'transfer' } })).status).toBe('processed');
  });

  it('refuses another PDF and an unreadable workbook, and stores nothing', async () => {
    const T = await createBelgianTenant('Onleesbaar');
    const zip = argentaXlsx(txs);
    for (const bytes of [pdfOf(['Een gewone factuur']), zip.slice(0, 200)]) {
      await expect(importBankFile(T.ctx, { filename: 'x', bytes })).rejects.toMatchObject({ code: 'validation' });
    }
    for (const table of ['bank_accounts', 'bank_imports', 'documents']) expect(await count(table, T.administrationId), table).toBe(0);
  });

  it('the structured communication in a CODA file finds the invoice', async () => {
    const T = await createBelgianTenant('CODA mededeling');
    await completeBelgianSeller(T.ctx);
    const inv = await finalInvoice(T.ctx, (await belgianCustomer(T.ctx)).id);
    const digits = inv.number!.replace(/\D/g, '').padStart(10, '0');
    const ogm = digits + String(Number(BigInt(digits) % 97n) || 97).padStart(2, '0');
    await importBankFile(T.ctx, { filename: 'a.cod', bytes: codaFile({ ...coda1, transactions: [{ date: '2026-01-05', amountCents: 100, name: 'ONBEKEND', ogm }] }) });
    const [t] = (await listBankTransactions(T.ctx, {})).items;
    expect((await getBankTransaction(T.ctx, t!.id)).suggestions[0]).toMatchObject({ items: [{ id: inv.id }], reasons: expect.arrayContaining(['number']) });
  });
});
