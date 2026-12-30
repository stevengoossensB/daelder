/**
 * Keeps src/i18n/catalog.json in step with the screens (BE86): `pnpm i18n` adds the Dutch texts without a translation
 * as `["", ""]` (French, English), takes out what no longer stands in the code and sorts the rest. Fill in what it
 * lists, and run it again.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import collector from '../src/i18n/collect.cjs';

const file = new URL('../src/i18n/catalog.json', import.meta.url);
const old = JSON.parse(readFileSync(file, 'utf8'));
const found = collector.collect();
const keys = [...found.keys()].sort((a, b) => (a < b ? -1 : 1));

writeFileSync(file, `{\n${keys.map((k) => `  ${JSON.stringify(k)}: [${(old[k] ?? ['', '']).map((t) => JSON.stringify(t)).join(', ')}]`).join(',\n')}\n}\n`);

const missing = keys.filter((k) => !old[k]?.[0] || !old[k]?.[1]);
const gone = Object.keys(old).filter((k) => !found.has(k));
for (const k of gone) console.log(`gone     ${JSON.stringify(k)}`);
for (const k of missing) console.log(`missing  ${found.get(k)}  ${JSON.stringify(k)}`);
console.log(`${keys.length} texts, ${missing.length} without a translation, ${gone.length} taken out`);
process.exitCode = missing.length ? 1 : 0;
