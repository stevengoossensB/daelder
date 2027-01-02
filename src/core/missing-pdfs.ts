import { formatDateNl } from './sales-invoice';

/** What the export of documents tells about final sales invoices whose PDF is not in the zip. */

/** How long one export makes PDFs that are not there yet; the texts below say "een halve minuut". */
export const MAKE_PDFS_MS = 30_000;

export const MISSING_PDFS_FILE = 'niet-in-de-export.txt';

export interface MissingPdf {
  number: string;
  kind: 'invoice' | 'credit_note';
  invoiceDate: string;
  customer: string;
  /** Making it went wrong; the time of this export was up; or it comes from the previous package, so there is none by design (B200). */
  reason: 'failed' | 'left' | 'imported';
}

const NAMED = 5;

const numbers = (list: readonly MissingPdf[]) => {
  const names = list.slice(0, NAMED).map((m) => m.number).join(', ');
  return list.length > NAMED ? `${names} en nog ${list.length - NAMED}` : names;
};

const withReason = (list: readonly MissingPdf[], reason: MissingPdf['reason']) => list.filter((m) => m.reason === reason);

/** For the screen and MCP: one sentence or more per reason. Empty when every invoice has its PDF. */
export function missingPdfNotices(missing: readonly MissingPdf[]): string[] {
  if (missing.length === 0) return [];
  const [failed, left, imported] = [withReason(missing, 'failed'), withReason(missing, 'left'), withReason(missing, 'imported')];
  const count = (list: readonly MissingPdf[]) => `${list.length} ${list.length === 1 ? 'verkoopfactuur' : 'verkoopfacturen'}`;
  const notInZip = (list: readonly MissingPdf[]) => (list.length === 1 ? 'dus die zit niet in de zip' : 'dus die zitten niet in de zip');
  return [
    ...(failed.length > 0 ? [`Van ${count(failed)} kon geen pdf worden gemaakt, ${notInZip(failed)}: ${numbers(failed)}. Maak de export later nog een keer.`] : []),
    ...(left.length > 0 ? [`De export maakt per keer hooguit een halve minuut lang pdf's die er nog niet zijn. Van ${count(left)} is er nog geen, ${notInZip(left)}. Maak de export nog een keer, dan gaat hij verder.`] : []),
    ...(imported.length > 0
      ? [
          imported.length === 1
            ? `${count(imported)} komt uit je vorige pakket en zit niet in de zip: ${numbers(imported)}. Daelder maakt daar geen pdf van. Het origineel staat in dat pakket.`
            : `${count(imported)} komen uit je vorige pakket en zitten niet in de zip: ${numbers(imported)}. Daelder maakt daar geen pdf van. De originelen staan in dat pakket.`,
        ]
      : []),
    `De hele lijst staat in ${MISSING_PDFS_FILE} in de zip.`,
  ];
}

/** The text file in the zip with every one of them; null when there is nothing to say. With a BOM, as the CSV next to it. */
export function missingPdfText(missing: readonly MissingPdf[]): string | null {
  if (missing.length === 0) return null;
  const section = (reason: MissingPdf['reason'], intro: string) => {
    const list = withReason(missing, reason);
    return list.length === 0 ? [] : ['', intro, ...list.map((m) => `- ${m.kind === 'credit_note' ? 'Creditfactuur' : 'Factuur'} ${m.number} van ${formatDateNl(m.invoiceDate)}, ${m.customer}`)];
  };
  return [
    '\ufeffVerkoopfacturen waarvan geen pdf in deze zip zit',
    ...section('failed', 'De pdf kon niet worden gemaakt. Maak de export later nog een keer.'),
    ...section('left', 'De pdf is nog niet gemaakt. De export doet dat per keer hooguit een halve minuut lang. Maak de export nog een keer, dan gaat hij verder.'),
    ...section('imported', 'De factuur komt uit je vorige pakket. Daelder maakt daar geen pdf van. Het origineel staat in dat pakket.'),
    '',
  ].join('\r\n');
}
