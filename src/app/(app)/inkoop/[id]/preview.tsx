export function Preview({ src, mimeType, filename }: { src: string; mimeType: string; filename: string }) {
  return (
    <div className="flex h-[50vh] min-h-72 flex-col overflow-hidden border bg-muted @4xl/main:sticky @4xl/main:top-4 @4xl/main:h-[calc(100vh-6rem)]" data-testid="document-preview">
      {mimeType === 'application/pdf' ? (
        <iframe src={src} title={`Voorbeeld van ${filename}`} className="size-full" />
      ) : mimeType === 'application/xml' ? (
        <div className="flex flex-col gap-2 p-4 text-sm">
          <p>Deze e-factuur heeft geen pdf. De gegevens in het formulier komen rechtstreeks uit het bestand.</p>
          <a className="underline underline-offset-4" href={src} download={filename}>
            E-factuur downloaden
          </a>
        </div>
      ) : (
        // eslint-disable-next-line @next/next/no-img-element -- a private, signed-in only file; next/image cannot optimize it
        <img src={src} alt={`Voorbeeld van ${filename}`} className="size-full object-contain" />
      )}
    </div>
  );
}
