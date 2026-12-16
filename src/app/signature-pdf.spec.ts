import { buildSignaturePdf, escapePdfText } from './signature-pdf';

const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 0xff, 0xd9]);

async function build(signerName?: string): Promise<{ blob: Blob; bytes: Uint8Array; text: string }> {
  const blob = buildSignaturePdf({ jpeg, width: 1200, height: 480, signedAt: new Date('2026-12-16T10:00:00.000Z'), signerName });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return { blob, bytes, text: new TextDecoder('latin1').decode(bytes) };
}

describe('buildSignaturePdf', () => {
  it('produces a PDF with the expected header, trailer and media type', async () => {
    const { blob, text } = await build();

    expect(blob.type).toBe('application/pdf');
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
    expect(text).toContain('/MediaBox [0 0 842 595]');
    expect(text).toContain('/Filter /DCTDecode');
  });

  it('writes a cross-reference table whose offsets point at the objects', async () => {
    const { text } = await build();
    const startxref = Number(/startxref\n(\d+)/.exec(text)![1]);

    expect(text.slice(startxref, startxref + 4)).toBe('xref');
    const entries = [...text.slice(startxref).matchAll(/(\d{10}) 00000 n /g)].map((match) => Number(match[1]));
    expect(entries).toHaveLength(6);
    entries.forEach((offset, index) => expect(text.slice(offset, offset + 7)).toBe(`${index + 1} 0 obj`));
  });

  it('embeds the JPEG untouched and declares its exact length', async () => {
    const { bytes, text } = await build();

    expect(text).toContain(`/Length ${jpeg.length} >>`);
    const start = bytes.findIndex((_, index) => jpeg.every((value, offset) => bytes[index + offset] === value));
    expect(start).toBeGreaterThan(0);
    expect(text.slice(start - 7, start)).toBe('stream\n');
  });

  it('contains only the signature: no title, date or rule', async () => {
    const { text } = await build();

    expect(text).not.toContain('Signature)');
    expect(text).not.toContain('Signed on');
    expect(text).not.toContain('2026-12-16');
    expect(text).not.toMatch(/ l S/);
    expect(text).not.toContain('BT ');
  });

  it('fills the page width within the margins, centred', async () => {
    const { text } = await build();

    expect(text).toMatch(/q 782 0 0 312\.8 30 /);
  });

  it('prints the signer name only when one is given', async () => {
    expect((await build()).text).not.toContain('Tj');
    expect((await build('  Jane (QA)  ')).text).toContain('(Jane \\(QA\\)) Tj');
  });
});

describe('escapePdfText', () => {
  it('escapes delimiters and replaces characters the standard font cannot show', () => {
    expect(escapePdfText('a(b)c\\d')).toBe('a\\(b\\)c\\\\d');
    expect(escapePdfText('日本\n')).toBe('???');
    expect(escapePdfText('Éric')).toBe('Éric');
  });
});
