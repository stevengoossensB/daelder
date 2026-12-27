import sharp from 'sharp';

/** A photo of a page with these lines (invented text), as a scanner or phone gives it: only pixels. */
export async function scanJpeg(lines: readonly string[]): Promise<Uint8Array<ArrayBuffer>> {
  const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const text = lines.map((l, i) => `<text x="120" y="${160 + i * 70}" font-family="Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="36">${escape(l)}</text>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1654" height="2339"><rect width="100%" height="100%" fill="#fff"/>${text}</svg>`;
  return new Uint8Array(await sharp(Buffer.from(svg)).jpeg({ quality: 80 }).toBuffer());
}

const PAGE = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources';

/** The same page as a PDF without a text layer. */
export async function scanPdf(lines: readonly string[]): Promise<Uint8Array<ArrayBuffer>> {
  const image = Buffer.from(await scanJpeg(lines));
  return pdf(`${PAGE} << /XObject << /X 5 0 R >> >> >>`, 'q 595 0 0 842 0 0 cm /X Do Q', Buffer.concat([
    Buffer.from(`<< /Type /XObject /Subtype /Image /Width 1654 /Height 2339 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.length} >>\nstream\n`), image, Buffer.from('\nendstream'),
  ]));
}

/** A PDF with these lines as text (plain ASCII). */
export function textPdf(lines: readonly string[]): Uint8Array<ArrayBuffer> {
  const content = lines.map((l, i) => `BT /X 10 Tf 1 0 0 1 40 ${800 - i * 18} Tm (${l}) Tj ET`).join('\n');
  return pdf(`${PAGE} << /Font << /X 5 0 R >> >> >>`, content, Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'));
}

function pdf(page: string, content: string, resource: Buffer): Uint8Array<ArrayBuffer> {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', page, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`, resource];
  const parts = [Buffer.from('%PDF-1.4\n')];
  const offsets: number[] = [];
  let at = parts[0]!.length;
  for (const [i, o] of objects.entries()) {
    offsets.push(at);
    const part = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), Buffer.from(o as string), Buffer.from('\nendobj\n')]);
    parts.push(part);
    at += part.length;
  }
  parts.push(Buffer.from(`xref\n0 6\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer << /Size 6 /Root 1 0 R >>\nstartxref\n${at}\n%%EOF\n`));
  return new Uint8Array(Buffer.concat(parts));
}
