/**
 * The Content-Disposition header for a file. A header holds only Latin characters, so a name with others
 * (an en dash, the narrow space in a macOS screenshot) also goes along encoded, as RFC 6266 describes.
 */
export function contentDisposition(type: 'inline' | 'attachment', filename: string): string {
  const ascii = filename.replace(/["\\]|[^\x20-\x7e]/g, '_');
  if (ascii === filename) return `${type}; filename="${ascii}"`;
  const encoded = encodeURIComponent(filename.replace(/\p{Surrogate}/gu, '_')).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
