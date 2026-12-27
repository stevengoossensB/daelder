import { type PageWord, layoutLines } from '@/core/document-layout';
import { type ReaderContext, type StoredLocal, foundSomething, readDocument, readingScore } from '@/core/document-reader';
import { OcrError, ocrWords } from './ocr';
import { pdfWords } from './pdf-words';

const lines = (pages: PageWord[][]) => pages.flatMap(layoutLines);

/**
 * Reads a purchase document on this computer: first the text that is already in a PDF, and OCR for a scan, a photo
 * or a PDF whose text does not give the amounts. Throws when nothing can be read at all.
 */
export async function readLocally(bytes: Uint8Array, mimeType: string, ctx: ReaderContext): Promise<StoredLocal> {
  const pages = mimeType === 'application/pdf' ? await pdfWords(bytes) : [];
  const text = pages.some((p) => p.length > 0) ? readDocument(lines(pages), 'text', ctx) : null;
  if (text && text.totalCents !== null && (text.vatLines.length > 0 || text.vatTreatment !== 'charged')) return text;
  let ocr: StoredLocal | null = null;
  try {
    ocr = readDocument(lines(await ocrWords(bytes, mimeType)), 'ocr', ctx);
  } catch (e) {
    if (!text || !foundSomething(text)) throw e;
  }
  const best = ocr && (!text || readingScore(ocr) > readingScore(text)) ? ocr : text;
  if (!best || !foundSomething(best)) throw new OcrError('er is geen leesbare tekst van een factuur of bon gevonden');
  return best;
}
