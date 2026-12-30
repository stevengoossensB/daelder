/**
 * The number of pixels of the largest picture in a HEIC file, from its `ispe` boxes, without decoding anything. A file
 * of a few kilobytes can hold a picture that takes gigabytes. A size that is too small here does not help: the decoder
 * refuses a picture that differs from it. Null when the file gives no size.
 */
export function heicPixels(bytes: Uint8Array): number | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let largest: number | null = null;
  // Type, version and flags, width, height: 16 bytes.
  for (let i = bytes.indexOf(0x69); i !== -1 && i + 16 <= bytes.length; i = bytes.indexOf(0x69, i + 1)) {
    if (view.getUint32(i) !== 0x69737065 || view.getUint32(i + 4) !== 0) continue;
    largest = Math.max(largest ?? 0, view.getUint32(i + 8) * view.getUint32(i + 12));
  }
  return largest;
}
