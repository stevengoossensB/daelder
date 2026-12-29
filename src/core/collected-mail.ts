import PostalMime from 'postal-mime';
import { type UploadType, detectUploadType } from './file-type';

/**
 * What the app takes from a mail with a purchase invoice (docs/beslissingen-belgie.md BE72). Only the bytes of a file say
 * what it is; its name and type in the mail are written by the sender.
 */

export interface MailPart {
  filename: string;
  bytes: Uint8Array<ArrayBuffer>;
  /** Shown in the text of the mail, such as a logo in a signature. */
  inline: boolean;
}

export interface CollectedMail {
  messageId: string | null;
  from: string | null;
  subject: string | null;
  /** As the sender wrote it; null when it is no date. */
  sentAt: Date | null;
  /** The plain text. HTML only comes here as text without tags. */
  text: string;
  parts: MailPart[];
}

/** A mail that was forwarded as an attachment has its own attachments. Not deeper than this. */
const MAX_DEPTH = 3;
const MAX_TEXT = 100_000;

const oneLine = (s: string | undefined, max: number): string | null => s?.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim().slice(0, max) || null;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', euro: '€', eacute: 'é', egrave: 'è', ecirc: 'ê', agrave: 'à', acirc: 'â', ccedil: 'ç', euml: 'ë', iuml: 'ï', ouml: 'ö', uuml: 'ü', ocirc: 'ô', ugrave: 'ù', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', ndash: '–', mdash: '—', hellip: '…', copy: '©', reg: '®', bull: '•', middot: '·' };

function entity(whole: string, name: string): string {
  if (!name.startsWith('#')) return ENTITIES[name] ?? ENTITIES[name.toLowerCase()] ?? whole;
  const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
  return code > 31 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : ' ';
}

/** The words of an HTML mail, a line for every block. Only to read and to print as text, never to show as HTML. */
function textOfHtml(html: string): string {
  return html
    .slice(0, 2_000_000)
    .replace(/<!--[\s\S]*?(?:-->|$)|<(style|script|head|title)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
    .replace(/\s+/g, ' ')
    .replace(/<(?:br|\/p|\/div|\/tr|\/li|\/h[1-6]|\/table)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*(?:>|$)/g, ' ')
    .replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, entity)
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n[ \n]*/g, '\n')
    .trim();
}

export async function readMail(raw: Uint8Array, depth = 1): Promise<CollectedMail> {
  const mail = await PostalMime.parse(raw, { attachmentEncoding: 'arraybuffer', forceRfc822Attachments: true, maxNestingDepth: 50 });
  const parts: MailPart[] = [];
  const texts = [mail.text ?? textOfHtml(mail.html ?? '')];
  for (const [i, a] of mail.attachments.entries()) {
    const bytes = new Uint8Array(a.content as ArrayBuffer);
    if (a.mimeType === 'message/rfc822') {
      if (depth >= MAX_DEPTH) continue;
      const inner = await readMail(bytes, depth + 1);
      parts.push(...inner.parts);
      texts.push(inner.text);
      continue;
    }
    parts.push({ filename: oneLine(a.filename ?? undefined, 200) ?? `bijlage-${i + 1}`, bytes, inline: a.related === true || (a.disposition === 'inline' && !!a.contentId) });
  }
  const sentAt = mail.date ? new Date(mail.date) : null;
  const from = mail.from ? [mail.from.name, mail.from.address && `<${mail.from.address}>`].filter(Boolean).join(' ') : undefined;
  return {
    messageId: oneLine(mail.messageId, 500),
    from: oneLine(from, 300),
    subject: oneLine(mail.subject, 300),
    sentAt: sentAt && !Number.isNaN(sentAt.getTime()) && sentAt.getUTCFullYear() >= 1990 && sentAt.getUTCFullYear() < 2200 ? sentAt : null,
    text: texts.join('\n\n').trim().slice(0, MAX_TEXT),
    parts,
  };
}

export interface MailFile {
  filename: string;
  bytes: Uint8Array<ArrayBuffer>;
  type: UploadType;
}

export interface MailFiles {
  /** To store, in this order. */
  files: MailFile[];
  /** The same invoices as the e-invoices in `files`, for when none of those can be read. */
  instead: MailFile[];
  /** The names of attachments that are not taken. */
  left: string[];
}

/** A photo of a receipt is bigger; what is smaller is an icon or a logo. */
const MIN_PHOTO_BYTES = 15_000;
const MAX_FILES = 20;

const stem = (name: string) => name.replace(/\.[^.]*$/, '').toLowerCase();
const isXml = (f: MailFile) => f.type === 'application/xml';

/**
 * Which attachments become a draft. An e-invoice goes before a pdf of the same invoice, and a photo only counts in a mail
 * without either. A pdf that is not clearly the same invoice as an e-invoice is a draft of its own, because a double draft is seen and a missing one is not.
 */
export function mailFiles(parts: readonly MailPart[]): MailFiles {
  const known: MailFile[] = [];
  const left: string[] = [];
  for (const p of parts) {
    const type = detectUploadType(p.bytes);
    const photo = type?.startsWith('image/');
    if (photo && (p.inline || p.bytes.length < MIN_PHOTO_BYTES)) continue;
    if (type) known.push({ filename: p.filename, bytes: p.bytes, type });
    else if (!p.inline) left.push(p.filename);
  }
  const xml = known.filter(isXml);
  const pdfs = known.filter((f) => f.type === 'application/pdf');
  const photos = known.filter((f) => f.type.startsWith('image/'));
  const names = new Set(xml.map((f) => stem(f.filename)));
  const same = xml.length === 1 && pdfs.length === 1 ? pdfs : pdfs.filter((f) => names.has(stem(f.filename)));
  const documents = [...xml, ...pdfs.filter((f) => !same.includes(f))];
  const files = documents.length > 0 ? documents : photos;
  if (documents.length > 0) left.push(...photos.map((f) => f.filename));
  return { files: files.slice(0, MAX_FILES), instead: same, left: [...left, ...files.slice(MAX_FILES).map((f) => f.filename)] };
}

const INVOICE_WORD = /(?<!\p{L})(e-?factu(?:ur|re)|(?:verkoop|aankoop|inkoop|credit|maand|jaar|eind|slot|termijn|voorschot|afrekenings?)?factu(?:ur|ren|re|res)|(?:e-?)?invoice|receipt|re[çc]u|rechnung|quittung|kasticket|kwitantie|betaalbewijs|aankoopbewijs|ontvangstbewijs)(?!\p{L})/iu;
const AMOUNT = /(?:€|\bEUR\b)\s*-?\d|\d[.,]\d{2}\s*(?:€|EUR\b)/i;

export const namesInvoice = (text: string): boolean => INVOICE_WORD.test(text);

/** Without attachment: the mail itself is the invoice when it says so and has an amount. */
export const textIsInvoice = (mail: Pick<CollectedMail, 'subject' | 'text'>): boolean => namesInvoice(`${mail.subject ?? ''}\n${mail.text}`) && AMOUNT.test(mail.text);
