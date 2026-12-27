import 'dotenv/config';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { DEFAULT_LEGAL_FORM, legalFormProfile } from '../src/core/legal-form-profiles';
import { detectUploadType } from '../src/core/file-type';
import { type ParsedExtraction, parseExtraction, parseReading, proposePurchase } from '../src/core/purchase';
import { readPurchaseText, textLines } from '../src/core/purchase-text';
import { STANDARD_VAT_CODES } from '../src/core/seed-data';
import { vatCodeMap } from '../src/core/vat';
import { type Buyer, readUbl } from '../src/core/ubl';
import { getExtractor } from '../src/lib/extraction';
import { heicToJpeg, prepareForExtraction } from '../src/lib/images';
import { pdfTextItems } from '../src/lib/pdf-text';

/**
 * Runs the extraction on the real receipts in fixtures/bonnen and compares it with the known
 * amounts (PLAN.md fase 4). Writes nothing: no database, no files in the repository. Output shows
 * amounts and codes only, never names or numbers from the documents (CLAUDE.md).
 *
 * Expected values (optional) in fixtures/bonnen/verwacht.json, which git ignores:
 *   { "<bestandsnaam>": { "totalCents": 12100, "amountDueCents": null, "vatLines": [{ "rateBps": 2100, "baseCents": 10000, "vatCents": 2100 }], "vatCodes": ["I21"], "warnings": [] } }
 *
 * Usage: pnpm eval:extractie [map]   (needs ANTHROPIC_API_KEY; model from ANTHROPIC_MODEL)
 * Without a key, or with EXTRACTION_PROVIDER=local: what the app reads by itself, without contacts, and with own details only from EVAL_BUYER.
 */

interface Expected {
  totalCents: number;
  amountDueCents?: number | null;
  vatLines?: { rateBps: number; baseCents: number; vatCents: number }[];
  vatCodes?: string[];
  warnings?: string[];
}

const dir = path.resolve(process.argv[2] ?? 'fixtures/bonnen');
const expectedFile = path.join(dir, 'verwacht.json');
const expected: Record<string, Expected> = existsSync(expectedFile) ? JSON.parse(readFileSync(expectedFile, 'utf8')) : {};
const codes = vatCodeMap(STANDARD_VAT_CODES);
const extractor = getExtractor(legalFormProfile(DEFAULT_LEGAL_FORM).words.buyer);
console.log(`Model: ${extractor?.model ?? 'Daelder zelf'}, prompt: ${extractor?.promptVersion ?? '-'}, map: ${path.relative(process.cwd(), dir)}\n`);

/** The buyer on the documents, as in the settings of the app: EVAL_BUYER='{"vatId":"NL...","postalCode":"..."}'. */
const BUYER: Buyer = { names: [], vatId: null, kvkNumber: null, iban: null, postalCode: null, ...(JSON.parse(process.env.EVAL_BUYER || '{}') as Partial<Buyer>) };
async function readHere(bytes: Uint8Array, type: string) {
  if (type === 'application/xml') return readUbl(bytes, BUYER).answer;
  return type === 'application/pdf' ? readPurchaseText(textLines(await pdfTextItems(bytes)), BUYER, []) : null;
}

const files = readdirSync(dir).filter((f) => !f.startsWith('.') && f !== 'verwacht.json').sort();
let failures = 0;
let index = 0;
for (const file of files) {
  index += 1;
  const bytes = new Uint8Array(readFileSync(path.join(dir, file)));
  const label = `stuk ${index} (${createHash('sha256').update(bytes).digest('hex').slice(0, 8)})`;
  const type = detectUploadType(bytes);
  if (!type) {
    console.log(`${label}: overgeslagen, geen pdf, foto of xml`);
    continue;
  }
  const started = Date.now();
  try {
    const local = !extractor || type === 'application/xml';
    const reading = local ? await readHere(bytes, type) : null;
    if (local && !reading) {
      console.log(`${label}: niet te lezen zonder AI`);
      continue;
    }
    const source = type === 'image/heic' ? { bytes: await heicToJpeg(bytes), mimeType: 'image/jpeg' } : { bytes, mimeType: type };
    const out = local ? { raw: reading, inputTokens: null, outputTokens: null } : await extractor.extract(await prepareForExtraction(source.bytes, source.mimeType));
    const parsed = local ? parseReading(out.raw) : parseExtraction(out.raw);
    if (!parsed.ok) {
      failures += 1;
      console.log(`${label}: FOUT, antwoord voldoet niet aan het schema: ${parsed.error}`);
      continue;
    }
    const e: ParsedExtraction = parsed.value;
    const proposal = proposePurchase({ extraction: e, remembered: null, codes, accounts: { fallbackExpense: 'KOSTEN', prepayment: 'VOORUIT' } });
    const got = {
      totalCents: e.totalCents,
      amountDueCents: e.amountDueCents,
      vatLines: e.vatLines,
      vatCodes: proposal.lines.map((l) => l.vatCode),
      warnings: proposal.warnings.map((w): string => w.code),
    };
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    console.log(
      `${label}: schema ok in ${seconds}s, ${out.inputTokens ?? '?'}/${out.outputTokens ?? '?'} tokens; ${e.documentType}, ${e.currency}, totaal ${got.totalCents}` +
        `${got.amountDueCents !== null ? `, te betalen ${got.amountDueCents}` : ''}, behandeling ${e.vatTreatment}/${e.supplyType}, ` +
        `btw ${JSON.stringify(got.vatLines.map((l) => [l.rateBps, l.baseCents, l.vatCents]))}, codes ${got.vatCodes.join('+')}, ` +
        `leverancier ${e.supplier.name ? 'gevonden' : 'ontbreekt'}${e.supplier.vatId ? ' met btw-id' : ''}, datum ${e.invoiceDate ? 'gevonden' : 'ontbreekt'}` +
        `${got.warnings.length ? `, waarschuwingen ${got.warnings.join(', ')}` : ''}`,
    );
    const want = expected[file];
    if (!want) continue;
    const problems: string[] = [];
    if (want.totalCents !== got.totalCents) problems.push(`totaal ${got.totalCents}, verwacht ${want.totalCents}`);
    if (want.amountDueCents !== undefined && want.amountDueCents !== got.amountDueCents) problems.push(`te betalen ${got.amountDueCents}, verwacht ${want.amountDueCents}`);
    if (want.vatLines && JSON.stringify(want.vatLines) !== JSON.stringify(got.vatLines)) problems.push(`btw-regels ${JSON.stringify(got.vatLines)}, verwacht ${JSON.stringify(want.vatLines)}`);
    if (want.vatCodes && want.vatCodes.join('+') !== got.vatCodes.join('+')) problems.push(`codes ${got.vatCodes.join('+')}, verwacht ${want.vatCodes.join('+')}`);
    for (const w of want.warnings ?? []) if (!got.warnings.includes(w)) problems.push(`waarschuwing ${w} ontbreekt`);
    if (problems.length) {
      failures += 1;
      console.log(`  AFWIJKING: ${problems.join('; ')}`);
    } else {
      console.log('  klopt met de bekende bedragen');
    }
  } catch (err) {
    failures += 1;
    console.log(`${label}: FOUT ${err instanceof Error ? err.message : String(err)}`);
  }
}
console.log(`\n${files.length} bestanden, ${failures} met een fout of afwijking.`);
process.exitCode = failures > 0 ? 1 : 0;
