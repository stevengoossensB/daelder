import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ADMINISTRATION_HEADER, withShownAdministration } from '../../src/lib/shown-administration';

// All tabs share the active administration of the session. A server action must refuse when its tab shows another one.

const files = readdirSync('src/app', { recursive: true, encoding: 'utf8' })
  .filter((f) => /\.tsx?$/.test(f))
  .map((f) => ({ file: f, text: readFileSync(join('src/app', f), 'utf8') }))
  .filter((f) => /^\s*'use server'/m.test(f.text));

/** These change something of the user, not of an administration, or choose one. */
const WITHOUT = ['(app)/toegang/actions.ts', 'administratie-kiezen/actions.ts', 'herstellen/actions.ts', 'herstellen/open.tsx', 'registreren/open.tsx', 'uitnodiging/actions.ts', 'uitnodiging/open.tsx'];

describe('server actions', () => {
  it('all check which administration the page shows', () => {
    expect(files.length).toBeGreaterThan(10);
    expect(files.filter((f) => f.text.includes('requireSessionCtx')).map((f) => f.file)).toEqual([]);
    expect(files.filter((f) => !f.text.includes('requireActionCtx')).map((f) => f.file).sort()).toEqual(WITHOUT);
    for (const { file, text } of files.filter((f) => !WITHOUT.includes(f.file))) {
      const actions = text.split(/^export async function /m).slice(1);
      expect(actions.length, file).toBeGreaterThan(0);
      for (const a of actions) expect(a, `${file}: ${a.slice(0, 40)}`).toMatch(/requireActionCtx\((String\(administrationId\))?\)|requireSession\(\)/);
    }
  });

  it('the browser says so for actions and pages only', () => {
    const sent = (init: RequestInit | undefined, shown?: string) => new Headers(withShownAdministration(init, shown)?.headers).get(ADMINISTRATION_HEADER);
    expect(sent({ method: 'POST', headers: { 'Next-Action': 'x' } }, 'a1')).toBe('a1');
    expect(sent({ method: 'POST', headers: { 'Next-Action': 'x' } })).toBeNull();
    expect(sent({ headers: { rsc: '1' } }, 'a1')).toBe('a1');
    expect(sent({ headers: { accept: 'application/json' } }, 'a1')).toBeNull();
    expect(sent(undefined, 'a1')).toBeNull();
  });
});
