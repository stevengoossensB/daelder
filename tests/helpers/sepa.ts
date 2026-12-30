import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { memoryPages, validateXML } from 'xmllint-wasm';

const FOLDER = path.resolve(import.meta.dirname, '../fixtures/sepa');
const XSD = readFileSync(path.join(FOLDER, 'pain.001.001.09.xsd'));

/** Whether the schema is still the one that SOURCES.md describes. */
export const schemaIsUnchanged = () => readFileSync(path.join(FOLDER, 'SOURCES.md'), 'utf8').includes(createHash('sha256').update(XSD).digest('hex'));

/** What xmllint says is wrong according to the ISO 20022 schema; empty when the file is valid. */
export async function painErrors(xml: string): Promise<string[]> {
  const r = await validateXML({ xml: [{ fileName: 'pain.xml', contents: xml }], schema: [XSD.toString('utf8')], maxMemoryPages: memoryPages.GiB });
  return r.valid ? [] : r.errors.map((e) => e.rawMessage);
}
