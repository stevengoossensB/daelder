import { randomUUID } from 'node:crypto';

/** A whole mail as a provider gives it. Invented people. */
export function rawMail(o: { subject?: string; text?: string; html?: string; files?: { name: string; bytes: Uint8Array }[]; id?: string; from?: string } = {}): string {
  const lines = [
    `From: ${o.from ?? 'Drukkerij Voorbeeld <facturen@drukkerij.example.test>'}`,
    'To: inkoop@example.test',
    `Subject: ${o.subject ?? 'Factuur 12'}`,
    `Message-ID: <${o.id ?? randomUUID()}@example.test>`,
    'Date: Mon, 28 Dec 2026 09:30:00 +0100',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="grens"',
    '',
    '--grens',
    `Content-Type: ${o.html ? 'text/html' : 'text/plain'}; charset=utf-8`,
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(o.html ?? o.text ?? 'Goedendag, in de bijlage onze factuur.').toString('base64'),
    ...(o.files ?? []).flatMap((f) => ['--grens', `Content-Type: application/octet-stream; name="${f.name}"`, `Content-Disposition: attachment; filename="${f.name}"`, 'Content-Transfer-Encoding: base64', '', Buffer.from(f.bytes).toString('base64').replace(/(.{76})/g, '$1\r\n')]),
    '--grens--',
    '',
  ];
  return lines.join('\r\n');
}
