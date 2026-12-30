/**
 * A small, strict XML reader for bank statements: elements, attributes, text, CDATA, comments,
 * processing instructions and the five predefined plus numeric entities. No DTDs, no external
 * entities (so no XXE), no namespaces beyond stripping the prefix: CAMT files are read by local name.
 */

export interface XmlElement {
  /** Local name, without namespace prefix. */
  name: string;
  attributes: Record<string, string>;
  children: XmlElement[];
  /** Concatenated text directly inside this element (not of its children), untrimmed. */
  text: string;
}

export class XmlError extends Error {}

/** Every element and attribute is an object in memory, many times larger than the few characters it can be in the file. */
export const MAX_XML_PARTS = 1_000_000;
/** No format that is read here goes past twenty. */
const MAX_DEPTH = 100;

const NAME = /[A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?/y;

function nameAt(input: string, at: number): string | null {
  NAME.lastIndex = at;
  return NAME.exec(input)?.[0] ?? null;
}

function decodeEntities(s: string, at: number): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][\w.-]*)?(;?)/g, (_m, body: string | undefined, semi: string) => {
    if (!body || !semi) throw new XmlError(`Ongeldige entiteit bij positie ${at}`);
    if (body === 'amp') return '&';
    if (body === 'lt') return '<';
    if (body === 'gt') return '>';
    if (body === 'quot') return '"';
    if (body === 'apos') return "'";
    if (body.startsWith('#')) {
      const code = body[1] === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code < 1 || code > 0x10ffff) throw new XmlError(`Ongeldige tekenreferentie bij positie ${at}`);
      return String.fromCodePoint(code);
    }
    throw new XmlError(`Onbekende entiteit &${body}; bij positie ${at}`);
  });
}

const localName = (qname: string) => qname.slice(qname.indexOf(':') + 1);

/** Parses a document and returns its root element. Throws XmlError on anything malformed, too large or too deep. */
export function parseXml(input: string, maxParts = MAX_XML_PARTS): XmlElement {
  let i = 0;
  let parts = 0;
  const count = () => {
    if (++parts > maxParts) throw new XmlError('Het bestand heeft te veel onderdelen');
  };
  const n = input.length;
  const stack: { qname: string; el: XmlElement }[] = [];
  let root: XmlElement | null = null;

  const skipWs = () => {
    while (i < n && /\s/.test(input[i]!)) i++;
  };

  while (i < n) {
    if (input[i] !== '<') {
      const end = input.indexOf('<', i);
      const raw = input.slice(i, end === -1 ? n : end);
      if (stack.length === 0) {
        if (raw.trim() !== '') throw new XmlError(`Tekst buiten het hoofdelement bij positie ${i}`);
      } else {
        stack.at(-1)!.el.text += decodeEntities(raw, i);
      }
      i = end === -1 ? n : end;
      continue;
    }
    if (input.startsWith('<?', i)) {
      const end = input.indexOf('?>', i);
      if (end === -1) throw new XmlError('Onafgesloten verwerkingsinstructie');
      i = end + 2;
      continue;
    }
    if (input.startsWith('<!--', i)) {
      const end = input.indexOf('-->', i);
      if (end === -1) throw new XmlError('Onafgesloten commentaar');
      i = end + 3;
      continue;
    }
    if (input.startsWith('<![CDATA[', i)) {
      const end = input.indexOf(']]>', i);
      if (end === -1 || stack.length === 0) throw new XmlError('Onafgesloten of losse CDATA');
      stack.at(-1)!.el.text += input.slice(i + 9, end);
      i = end + 3;
      continue;
    }
    if (input.startsWith('<!', i)) throw new XmlError('DOCTYPE en andere declaraties worden niet ondersteund');
    if (input.startsWith('</', i)) {
      i += 2;
      const close = nameAt(input, i);
      if (!close) throw new XmlError(`Ongeldige sluittag bij positie ${i}`);
      i += close.length;
      skipWs();
      if (input[i] !== '>') throw new XmlError(`Ongeldige sluittag bij positie ${i}`);
      i++;
      const open = stack.pop();
      if (!open || open.qname !== close) throw new XmlError(`Sluittag </${close}> past niet bij <${open?.qname ?? ''}>`);
      if (stack.length === 0) root = open.el;
      continue;
    }
    // Start tag.
    i++;
    const qname = nameAt(input, i);
    if (!qname) throw new XmlError(`Ongeldige tag bij positie ${i}`);
    i += qname.length;
    count();
    const el: XmlElement = { name: localName(qname), attributes: {}, children: [], text: '' };
    for (;;) {
      skipWs();
      if (i >= n) throw new XmlError('Onverwacht einde van het bestand in een tag');
      if (input[i] === '>' || input.startsWith('/>', i)) break;
      const attr = nameAt(input, i);
      if (!attr) throw new XmlError(`Ongeldig attribuut bij positie ${i}`);
      i += attr.length;
      count();
      skipWs();
      if (input[i] !== '=') throw new XmlError(`Attribuut zonder waarde bij positie ${i}`);
      i++;
      skipWs();
      const q = input[i];
      if (q !== '"' && q !== "'") throw new XmlError(`Attribuutwaarde zonder aanhalingstekens bij positie ${i}`);
      const end = input.indexOf(q, i + 1);
      if (end === -1) throw new XmlError('Onafgesloten attribuutwaarde');
      el.attributes[localName(attr)] = decodeEntities(input.slice(i + 1, end), i);
      i = end + 1;
    }
    if (stack.length === 0 && root) throw new XmlError('Meer dan één hoofdelement');
    if (stack.length > 0) stack.at(-1)!.el.children.push(el);
    if (input.startsWith('/>', i)) {
      i += 2;
      if (stack.length === 0) root = el;
    } else {
      i++;
      if (stack.length === MAX_DEPTH) throw new XmlError('Het bestand is te diep genest');
      stack.push({ qname, el });
    }
  }
  if (stack.length > 0) throw new XmlError(`Onverwacht einde van het bestand: <${stack.at(-1)!.qname}> is niet gesloten`);
  if (!root) throw new XmlError('Geen XML-element gevonden');
  return root;
}

/** The first child at a path of local names, e.g. child(el, 'Bal', 'Amt'). */
export function child(el: XmlElement | undefined, ...path: string[]): XmlElement | undefined {
  let cur = el;
  for (const p of path) {
    cur = cur?.children.find((c) => c.name === p);
    if (!cur) return undefined;
  }
  return cur;
}

/** All children with the given local name. */
export function children(el: XmlElement | undefined, name: string): XmlElement[] {
  return el ? el.children.filter((c) => c.name === name) : [];
}

/** Trimmed text at a path, or null when the element is missing or empty. */
export function textAt(el: XmlElement | undefined, ...path: string[]): string | null {
  const t = child(el, ...path)?.text.trim();
  return t ? t : null;
}

/** Every descendant with the given local name, depth first. */
export function descendants(el: XmlElement | undefined, name: string): XmlElement[] {
  const out: XmlElement[] = [];
  const walk = (e: XmlElement) => {
    for (const c of e.children) {
      if (c.name === name) out.push(c);
      walk(c);
    }
  };
  if (el) walk(el);
  return out;
}
