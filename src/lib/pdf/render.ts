import { type Browser, chromium } from 'playwright';

/** HTML to PDF with headless Chromium (PLAN.md 3). One browser per process, a fresh page per document. */

const g = globalThis as unknown as { __dossioBrowser?: Promise<Browser> };

function browser(): Promise<Browser> {
  g.__dossioBrowser ??= chromium.launch({ headless: true }).then((b) => {
    b.on('disconnected', () => {
      g.__dossioBrowser = undefined;
    });
    return b;
  });
  return g.__dossioBrowser.catch((e: unknown) => {
    g.__dossioBrowser = undefined;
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
  const b = await g.__dossioBrowser?.catch(() => undefined);
  g.__dossioBrowser = undefined;
  await b?.close();
}
