import { readFileSync } from 'node:fs';
import path from 'node:path';
import { type Ctx } from '../../src/services/context';
import { type AccountTarget, type LedgerImportPreview, confirmLedgerImport, uploadLedgerFile } from '../../src/services/ledger-import';

/** The anonymised auditfiles (made by scripts/anonymize-xaf.ts). Never fixtures/. */
const DIR = path.resolve(import.meta.dirname, '../fixtures/xaf');
export const XAF_40 = readFileSync(path.join(DIR, 'auditfile-4.0.xaf'));
export const XAF_32 = readFileSync(path.join(DIR, 'auditfile-3.2.xaf'));

export interface Verwacht {
  kolommenbalans: { rekeningen: { code: string; beginbalansCents: number; debetCents: number; creditCents: number; saldoCents: number }[]; totaalDebetCents: number; totaalCreditCents: number };
  balans: {
    bladeren: { code: string; saldoCents: number }[];
    resultaatOpenstaandeBoekjaren: { getoondCents: number; perJaar: { eerder: number; '2025': number } };
  };
  winstEnVerlies: {
    rekeningen: { code: string; soort: string; perMaandGetoondCents: number[]; jaarSaldoCents: number }[];
    totaalOmzetCents: number;
    totaalKostenCents: number;
    nettoresultaatCents: number;
    nettoresultaatPerMaandCents: number[];
  };
  btwOverzicht: { sectie: string; naam: string; rubrieken: string[]; grondslagCents: number; btwCents: number }[];
  /** Moneybird's creditor aging report at year end: per open document date and open amount. */
  openstaandeCrediteuren: { documentenInBoekjaar: { datum: string; openCents: number }[]; vanVoorBoekjaarCents: number; totaalCents: number };
}
export const VERWACHT = JSON.parse(readFileSync(path.join(DIR, 'verwacht.json'), 'utf8')) as Verwacht;

/** The mapping the preview suggests, as confirm input, with the tick for a file without an opening balance (B248). */
export function suggestedMapping(preview: LedgerImportPreview) {
  const accountMapping: Record<string, AccountTarget> = {};
  for (const a of preview.accounts) {
    if (!a.suggestion) continue;
    accountMapping[a.xafId] = a.suggestion.kind === 'existing' ? { kind: 'existing', ledgerAccountId: a.suggestion.ledgerAccountId } : { kind: 'new', code: a.suggestion.code, name: a.suggestion.name, type: a.suggestion.type };
  }
  const vatCodeMapping: Record<string, string> = {};
  for (const v of preview.vatCodes) if (v.used && v.suggestedVatCodeId) vatCodeMapping[v.xafId] = v.suggestedVatCodeId;
  return { accountMapping, vatCodeMapping, ...(preview.missingOpeningBalance ? { startsAtZero: true } : {}) };
}

/** Uploads an auditfile and confirms it with the suggested mapping. */
export async function importAuditfile(ctx: Ctx, bytes: Uint8Array = XAF_40, filename = 'auditfile.xaf') {
  const preview = await uploadLedgerFile(ctx, { filename, bytes });
  const mapping = suggestedMapping(preview);
  const result = await confirmLedgerImport(ctx, { documentId: preview.documentId, ...mapping });
  return { preview, mapping, result };
}
