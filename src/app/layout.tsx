import type { Metadata } from 'next';
import { Archivo } from 'next/font/google';
import { headers } from 'next/headers';
import { ThemeProvider } from '@/components/theme-provider';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { CATALOG_VERSION, currentLanguage } from '@/i18n/server';
import { cn } from '@/lib/utils';
import './globals.css';

// The width axis is used for headings and large amounts (condensed in globals.css).
const archivo = Archivo({ subsets: ['latin'], axes: ['wdth'], variable: '--font-archivo' });

// Every page is per user and per administration: never prerender at build time (no database there).
export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: { default: 'Daelder', template: '%s | Daelder' }, description: 'Boekhouding op je eigen computer' };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // The theme is set by an inline script, which the content security policy only allows with this nonce.
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  const language = currentLanguage();
  return (
    <html lang={language} suppressHydrationWarning className={cn('font-sans', archivo.variable)}>
      {language !== 'nl' && (
        <head>
          {/* Not async: the texts have to be there before the first component runs in the browser. */}
          {/* eslint-disable-next-line @next/next/no-sync-scripts */}
          <script data-i18n src={`/i18n/${language}.js?v=${CATALOG_VERSION}`} nonce={nonce} suppressHydrationWarning />
        </head>
      )}
      <body className="min-h-svh bg-background text-foreground antialiased">
        <ThemeProvider nonce={nonce} attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
          <TooltipProvider>{children}</TooltipProvider>
          <Toaster />
        </ThemeProvider>
      </body>
    </html>
  );
}
