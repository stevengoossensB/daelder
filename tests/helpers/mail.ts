import { mkdtempSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { resetEnvForTests } from '../../src/env';
import { tokenInLink } from '../../src/lib/one-time-link';

export interface SentMail {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** Only of a mail about an invoice. */
  from?: { name: string; address: string };
  replyTo?: string;
  attachment?: { filename: string; size: number };
  eInvoice?: { filename: string; xml: string };
}

/** Turns mail on for this test file, into a folder of its own. Call it before the first use of the auth server. */
export function mailToFolder() {
  const dir = mkdtempSync(path.join(tmpdir(), 'daelder-mail-'));
  const on = () => {
    process.env.MAIL_DIR = dir;
    resetEnvForTests();
  };
  on();
  const all = async (): Promise<SentMail[]> => Promise.all((await readdir(dir)).sort().map(async (f) => JSON.parse(await readFile(path.join(dir, f), 'utf8')) as SentMail));
  const to = async (address: string, subject?: RegExp) => (await all()).filter((m) => m.to === address && (!subject || subject.test(m.subject)));
  return {
    dir,
    all,
    to,
    on,
    off: () => {
      process.env.MAIL_DIR = '';
      resetEnvForTests();
    },
    /** Waits for the `count`th mail to this address about this subject, and returns the newest. */
    async wait(address: string, subject: RegExp, count = 1): Promise<SentMail> {
      for (let n = 0; n < 100; n++) {
        const mails = await to(address, subject).catch(() => []);
        if (mails.length >= count) return mails.at(-1)!;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error(`No mail ${count} about ${subject}: ${(await to(address)).map((m) => m.subject).join(', ') || 'none at all'}`);
    },
  };
}

export const codeIn = (mail: SentMail) => /code is (\d{6})/.exec(mail.text)![1]!;
export const linkIn = (mail: SentMail) => new URL(/https?:\/\/\S+/.exec(mail.text)![0]);
export const tokenIn = (mail: SentMail) => tokenInLink(linkIn(mail).toString());
