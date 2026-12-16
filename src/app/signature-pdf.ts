export type SignaturePdfInput = {
  /** JPEG bytes of the signature (opaque, white background). */
  jpeg: Uint8Array;
  /** Pixel size of the JPEG. */
  width: number;
  height: number;
  signedAt: Date;
  signerName?: string;
};

const PAGE_WIDTH = 595;
const PAGE_HEIGHT = 842;
const MARGIN = 50;
const IMAGE_MAX_WIDTH = PAGE_WIDTH - 2 * MARGIN;
const IMAGE_MAX_HEIGHT = 200;
const IMAGE_TOP = 700;

/** Encodes text as Latin-1 bytes; characters the standard Helvetica font cannot show become "?". */
function latin1(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    bytes[index] = code > 255 ? 0x3f : code;
  }
  return bytes;
}

/** Escapes a PDF literal string and replaces control and non-Latin-1 characters. */
export function escapePdfText(text: string): string {
  let escaped = '';
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0x3f;
    if (code < 32 || code === 127 || code > 255) escaped += '?';
    else if (character === '\\' || character === '(' || character === ')') escaped += `\\${character}`;
    else escaped += character;
  }
  return escaped;
}

function formatNumber(value: number): string {
  return String(Math.round(value * 100) / 100);
}

/**
 * Builds a one-page A4 PDF 1.4 holding the signature image, the signing date and an optional name.
 * No dependency: only the JPEG is embedded as-is (DCTDecode) and the standard Helvetica font is referenced.
 */
export function buildSignaturePdf(input: SignaturePdfInput): Blob {
  const scale = Math.min(IMAGE_MAX_WIDTH / input.width, IMAGE_MAX_HEIGHT / input.height);
  const imageWidth = input.width * scale;
  const imageHeight = input.height * scale;
  const imageBottom = IMAGE_TOP - imageHeight;
  const name = input.signerName?.trim();

  const content = [
    'BT /F1 18 Tf 50 780 Td (Signature) Tj ET',
    `BT /F1 11 Tf 50 758 Td (Signed on: ${escapePdfText(input.signedAt.toISOString())}) Tj ET`,
    name ? `BT /F1 11 Tf 50 742 Td (Name: ${escapePdfText(name)}) Tj ET` : '',
    `q ${formatNumber(imageWidth)} 0 0 ${formatNumber(imageHeight)} ${MARGIN} ${formatNumber(imageBottom)} cm /Im1 Do Q`,
    `0.5 w ${MARGIN} ${formatNumber(imageBottom - 4)} m ${PAGE_WIDTH - MARGIN} ${formatNumber(imageBottom - 4)} l S`,
  ].filter(Boolean).join('\n');

  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (data: Uint8Array | string): void => {
    const bytes = typeof data === 'string' ? latin1(data) : data;
    chunks.push(bytes);
    length += bytes.length;
  };
  const object = (number: number, body: string, stream?: Uint8Array): void => {
    offsets[number] = length;
    push(`${number} 0 obj\n${body}`);
    if (stream) {
      push('\nstream\n');
      push(stream);
      push('\nendstream');
    }
    push('\nendobj\n');
  };

  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  object(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << /F1 5 0 R >> /XObject << /Im1 6 0 R >> >> /Contents 4 0 R >>`);
  const contentBytes = latin1(content);
  object(4, `<< /Length ${contentBytes.length} >>`, contentBytes);
  object(5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  object(6, `<< /Type /XObject /Subtype /Image /Width ${input.width} /Height ${input.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${input.jpeg.length} >>`, input.jpeg);

  const xrefOffset = length;
  const objectCount = 7;
  let xref = `xref\n0 ${objectCount}\n0000000000 65535 f \n`;
  for (let number = 1; number < objectCount; number += 1) {
    xref += `${String(offsets[number]).padStart(10, '0')} 00000 n \n`;
  }
  push(xref);
  push(`trailer\n<< /Size ${objectCount} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  return new Blob(chunks as BlobPart[], { type: 'application/pdf' });
}
