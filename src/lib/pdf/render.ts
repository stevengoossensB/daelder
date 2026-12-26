import { type Browser, chromium } from 'playwright';

/** HTML to PDF with headless Chromium (PLAN.md 3). One browser per process, a fresh page per document. */

const g = globalThis as unknown as { __daelderBrowser?: Promise<Browser> };

/** What Chromium needs from the environment, and not the passwords and keys of the server. */
function browserEnv(): Record<string, string> {
  const keep = ['PATH', 'HOME', 'LANG', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'LD_LIBRARY_PATH', 'FONTCONFIG_PATH', 'FONTCONFIG_FILE'];
  return Object.fromEntries(keep.flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : [])));
}

function browser(): Promise<Browser> {
  g.__daelderBrowser ??= chromium.launch({ headless: true, env: browserEnv() }).then((b) => {
    b.on('disconnected', () => {
      g.__daelderBrowser = undefined;
    });
    return b;
  });
  return g.__daelderBrowser.catch((e: unknown) => {
    g.__daelderBrowser = undefined;
    throw e;
  });
}

export async function renderPdf(html: string): Promise<Uint8Array> {
  const context = await (await browser()).newContext({ javaScriptEnabled: false });
  try {
    const page = await context.newPage();
    // No network: the HTML is self-contained (logo as data URI).
    await page.route('**/*', (route) => (route.request().url().startsWith('data:') ? route.continue() : route.abort()));
    await page.setContent(html, { waitUntil: 'load' });
    return new Uint8Array(await page.pdf({ format: 'A4', printBackground: true, preferCSSPageSize: true }));
  } finally {
    await context.close();
  }
}

export async function closePdfBrowser(): Promise<void> {
  const b = await g.__daelderBrowser?.catch(() => undefined);
  g.__daelderBrowser = undefined;
  await b?.close();
}
