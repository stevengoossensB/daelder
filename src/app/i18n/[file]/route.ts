import { CATALOG_VERSION, catalogOf } from '@/i18n/server';
import { isLanguage } from '@/i18n/languages';

/**
 * The translated texts for the browser: `fr.js` as a script that the page loads first, `fr.json` for when that was not
 * in time. Only texts of the app, so nobody has to be signed in.
 */
export async function GET(req: Request, { params }: { params: Promise<{ file: string }> }) {
  const [language, type] = (await params).file.split('.');
  if (!isLanguage(language) || language === 'nl' || (type !== 'js' && type !== 'json')) return new Response('Not found', { status: 404 });
  const json = JSON.stringify(catalogOf(language));
  // JSON is valid JavaScript.
  return new Response(type === 'json' ? json : `globalThis.__daelderCatalog={language:${JSON.stringify(language)},texts:${json}};`, {
    headers: {
      'content-type': type === 'json' ? 'application/json; charset=utf-8' : 'text/javascript; charset=utf-8',
      'cache-control': new URL(req.url).searchParams.get('v') === CATALOG_VERSION ? 'public, max-age=31536000, immutable' : 'no-cache',
    },
  });
}
