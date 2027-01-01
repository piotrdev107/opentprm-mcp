import { createHash } from 'node:crypto';

export interface PdfPageSpec {
  lines: string[];
  /** Emit raw hex string text using a font whose ToUnicode CMap maps <01> to U+FFFD. */
  replacementCharCount?: number;
  /** Embed a minimal 1x1 grayscale Image XObject and paint it with Do on this page. */
  includeImage?: boolean;
  /** Optional raw PDF content-stream operators appended to the page stream. */
  rawOps?: string[];
}

export interface PdfEncryptSpec {
  userPassword: string;
  ownerPassword?: string;
  /** Standard PDF /P signed 32-bit permissions mask (defaults to -532: COPY and COPY_FOR_ACCESSIBILITY disallowed). */
  permissions?: number;
}

export interface MakePdfOptions {
  pages: PdfPageSpec[];
  pageLabelsNums?: string;
  encrypt?: PdfEncryptSpec;
  /** Optional leading bytes prepended before %PDF-1.4\n (up to 1024 bytes per PDF spec). */
  preambleBytes?: Uint8Array | Buffer;
}

const PDF_PADDING = Buffer.from([
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08, 0x2e, 0x2e, 0x00,
  0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
]);

function md5(chunks: Buffer[]): Buffer {
  const hash = createHash('md5');
  for (const chunk of chunks) {
    hash.update(chunk);
  }
  return hash.digest();
}

function rc4(key: Buffer, data: Buffer): Buffer {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) {
    s[i] = i;
  }
  let j = 0;
  for (let i = 0; i < 256; i += 1) {
    j = (j + s[i] + key[i % key.length]) & 0xff;
    const tmp = s[i];
    s[i] = s[j];
    s[j] = tmp;
  }
  const out = Buffer.allocUnsafe(data.length);
  let i = 0;
  j = 0;
  for (let k = 0; k < data.length; k += 1) {
    i = (i + 1) & 0xff;
    j = (j + s[i]) & 0xff;
    const tmp = s[i];
    s[i] = s[j];
    s[j] = tmp;
    out[k] = data[k] ^ s[(s[i] + s[j]) & 0xff];
  }
  return out;
}

function padPassword(password: string): Buffer {
  const raw = Buffer.from(password, 'latin1').subarray(0, 32);
  return Buffer.concat([raw, PDF_PADDING]).subarray(0, 32);
}

function deriveRc4Encryption(spec: PdfEncryptSpec): {
  fileId: Buffer;
  oValue: Buffer;
  uValue: Buffer;
  permissions: number;
  fileKey: Buffer;
} {
  const fileId = Buffer.from('0123456789abcdef0123456789abcdef', 'hex');
  // -532 (0xFFFFFDEC) clears bits 1-2, bit 5 (COPY=16), and bit 10 (COPY_FOR_ACCESSIBILITY=512).
  const permissions = spec.permissions ?? -532;
  const pBuf = Buffer.alloc(4);
  pBuf.writeInt32LE(permissions, 0);

  const paddedUser = padPassword(spec.userPassword);
  const paddedOwner = padPassword(spec.ownerPassword ?? spec.userPassword);
  const ownerKey = md5([paddedOwner]).subarray(0, 5);
  const oValue = rc4(ownerKey, paddedUser);

  const fileKey = md5([paddedUser, oValue, pBuf, fileId]).subarray(0, 5);
  const uValue = rc4(fileKey, PDF_PADDING);

  return { fileId, oValue, uValue, permissions, fileKey };
}

function encryptObjectStream(fileKey: Buffer, objectNumber: number, data: Buffer): Buffer {
  const suffix = Buffer.from([objectNumber & 0xff, (objectNumber >> 8) & 0xff, (objectNumber >> 16) & 0xff, 0, 0]);
  const objKey = md5([fileKey, suffix]).subarray(0, 10);
  return rc4(objKey, data);
}

function escapePdfLiteral(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

/**
 * Build a minimal, deterministic PDF 1.4 document with exact xref byte offsets.
 * Supports optional /PageLabels, optional /ToUnicode U+FFFD glyph emission,
 * optional 1x1 Image XObjects, optional raw stream operators, leading preamble bytes,
 * and optional RC4-40 encryption.
 */
export function buildTestPdf(options: MakePdfOptions): Uint8Array {
  const enc = options.encrypt ? deriveRc4Encryption(options.encrypt) : null;
  const objects: Buffer[] = [];
  const addObject = (body: string | Buffer): number => {
    objects.push(typeof body === 'string' ? Buffer.from(body, 'latin1') : body);
    return objects.length;
  };

  // Reserve 1: Catalog, 2: Pages, 3: Helvetica Font
  const catalogId = addObject('');
  const pagesId = addObject('');
  const fontId = addObject('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');

  const needsFffdFont = options.pages.some((p) => (p.replacementCharCount ?? 0) > 0);
  let fffdFontId: number | null = null;
  if (needsFffdFont) {
    const cmapText = [
      '/CIDInit /ProcSet findresource begin',
      '12 dict begin',
      'begincmap',
      '/CIDSystemInfo << /Registry (Test) /Ordering (FFFD) /Supplement 0 >> def',
      '/CMapName /TestFFFD def',
      '/CMapType 2 def',
      '1 begincodespacerange',
      '<01> <01>',
      'endcodespacerange',
      '1 beginbfchar',
      '<01> <FFFD>',
      'endbfchar',
      'endcmap',
      'CMapName currentdict /CMap defineresource pop',
      'end',
      'end',
    ].join('\n');
    const rawCmap = Buffer.from(cmapText, 'ascii');
    const cmapObjNum = objects.length + 1;
    const cmapStream = enc ? encryptObjectStream(enc.fileKey, cmapObjNum, rawCmap) : rawCmap;
    const cmapId = addObject(
      Buffer.concat([
        Buffer.from(`<< /Length ${cmapStream.length} >>\nstream\n`, 'ascii'),
        cmapStream,
        Buffer.from('\nendstream', 'ascii'),
      ])
    );
    fffdFontId = addObject(
      `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /FirstChar 1 /LastChar 1 /Widths [500] /ToUnicode ${cmapId} 0 R >>`
    );
  }

  const needsImage = options.pages.some((p) => p.includeImage === true);
  let imageId: number | null = null;
  if (needsImage) {
    const rawPixel = Buffer.from([0x80]);
    const imageObjNum = objects.length + 1;
    const imgStream = enc ? encryptObjectStream(enc.fileKey, imageObjNum, rawPixel) : rawPixel;
    imageId = addObject(
      Buffer.concat([
        Buffer.from(
          `<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length ${imgStream.length} >>\nstream\n`,
          'ascii'
        ),
        imgStream,
        Buffer.from('\nendstream', 'ascii'),
      ])
    );
  }

  const pageIds: number[] = [];
  for (const spec of options.pages) {
    const ops: string[] = [];
    if (spec.includeImage && imageId !== null) {
      ops.push('q', '500 0 0 700 50 50 cm', '/Im1 Do', 'Q');
    }
    if (spec.lines.length > 0 || (spec.replacementCharCount ?? 0) > 0) {
      ops.push('BT');
      ops.push('/F1 11 Tf');
      ops.push('14 TL');
      ops.push('50 750 Td');
      spec.lines.forEach((line, index) => {
        if (index > 0) {
          ops.push('T*');
        }
        ops.push(`(${escapePdfLiteral(line)}) Tj`);
      });
      if ((spec.replacementCharCount ?? 0) > 0 && fffdFontId !== null) {
        if (spec.lines.length > 0) {
          ops.push('T*');
        }
        ops.push('/F2 11 Tf');
        ops.push(`<${'01'.repeat(spec.replacementCharCount!)}> Tj`);
      }
      ops.push('ET');
    }
    if (spec.rawOps && spec.rawOps.length > 0) {
      ops.push(...spec.rawOps);
    }
    const rawStream = Buffer.from(ops.join('\n'), 'latin1');
    const contentObjNum = objects.length + 1;
    const finalStream = enc ? encryptObjectStream(enc.fileKey, contentObjNum, rawStream) : rawStream;
    const contentId = addObject(
      Buffer.concat([
        Buffer.from(`<< /Length ${finalStream.length} >>\nstream\n`, 'ascii'),
        finalStream,
        Buffer.from('\nendstream', 'ascii'),
      ])
    );
    const fontDict = fffdFontId !== null ? `/F1 ${fontId} 0 R /F2 ${fffdFontId} 0 R` : `/F1 ${fontId} 0 R`;
    const xObjectDict = spec.includeImage && imageId !== null ? ` /XObject << /Im1 ${imageId} 0 R >>` : '';
    const pageId = addObject(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << ${fontDict} >>${xObjectDict} >> /Contents ${contentId} 0 R >>`
    );
    pageIds.push(pageId);
  }

  let encryptId: number | null = null;
  if (enc) {
    encryptId = addObject(
      `<< /Filter /Standard /V 1 /R 2 /P ${enc.permissions} /O <${enc.oValue.toString('hex')}> /U <${enc.uValue.toString('hex')}> >>`
    );
  }

  const catalogExtra = options.pageLabelsNums ? ` /PageLabels << /Nums [ ${options.pageLabelsNums} ] >>` : '';
  objects[catalogId - 1] = Buffer.from(`<< /Type /Catalog /Pages ${pagesId} 0 R${catalogExtra} >>`, 'ascii');
  objects[pagesId - 1] = Buffer.from(
    `<< /Type /Pages /Kids [ ${pageIds.map((id) => `${id} 0 R`).join(' ')} ] /Count ${pageIds.length} >>`,
    'ascii'
  );

  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n', 'ascii')];
  const offsets: number[] = [0];
  let byteOffset = chunks[0].length;

  objects.forEach((body, index) => {
    offsets.push(byteOffset);
    const serialized = Buffer.concat([
      Buffer.from(`${index + 1} 0 obj\n`, 'ascii'),
      body,
      Buffer.from('\nendobj\n', 'ascii'),
    ]);
    chunks.push(serialized);
    byteOffset += serialized.length;
  });

  const xrefStart = byteOffset;
  const xrefLines = [`xref\n0 ${objects.length + 1}\n`, '0000000000 65535 f \n'];
  for (let i = 1; i <= objects.length; i += 1) {
    xrefLines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  const trailerExtra =
    enc && encryptId !== null
      ? ` /Encrypt ${encryptId} 0 R /ID [<${enc.fileId.toString('hex')}> <${enc.fileId.toString('hex')}>]`
      : '';
  xrefLines.push(
    `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R${trailerExtra} >>\nstartxref\n${xrefStart}\n%%EOF\n`
  );
  chunks.push(Buffer.from(xrefLines.join(''), 'ascii'));

  const pdfBody = Buffer.concat(chunks);
  if (options.preambleBytes && options.preambleBytes.length > 0) {
    return new Uint8Array(Buffer.concat([Buffer.from(options.preambleBytes), pdfBody]));
  }
  return new Uint8Array(pdfBody);
}
