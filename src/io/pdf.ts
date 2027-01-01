import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';

const PDF_MAGIC = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]); // %PDF-
const PDF_HEADER_SCAN_LIMIT = 1024;
export const DEFAULT_PDF_PAGE_WINDOW = 30;
export const MAX_PDF_PAGE_WINDOW = 500;
const SUSPECTED_SCAN_CHAR_THRESHOLD = 30;
const SUSPECTED_IMAGE_SCAN_CHAR_THRESHOLD = 150;
const WATERMARK_MIN_PAGES = 2;
const WATERMARK_RATIO_MIN_PAGES = 5;
const WATERMARK_MIN_LINE_LENGTH = 6;
const WATERMARK_DYNAMIC_MIN_LINE_LENGTH = 8;
const WATERMARK_PAGE_RATIO = 0.6;
const MAX_REPEATED_LINES = 12;
const GARBLED_CID_COUNT_THRESHOLD = 3;
const GARBLED_REPLACEMENT_RATIO_THRESHOLD = 0.01;

const IMAGE_PAINT_OPS = new Set<number>([
  pdfjsLib.OPS.paintImageXObject,
  pdfjsLib.OPS.paintInlineImageXObject,
  pdfjsLib.OPS.paintImageMaskXObject,
  pdfjsLib.OPS.paintImageXObjectRepeat,
  pdfjsLib.OPS.paintImageMaskXObjectRepeat,
]);

const SINGLE_PAGE_WATERMARK_LINE_RE =
  /\b(confidential|do not distribute|downloaded\s+(?:by|from|on)|watermark|trust\s+center|safebase|vanta|drata|page\s+\d+\s+of\s+\d+|for\s+internal\s+(?:use|review|evaluation)\s+only|proprietary|strictly\s+private|document\s+id)\b/i;

const PDFJS_PKG_DIR = path.dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json')));
const PDFJS_WORKER_URL = pathToFileURL(path.join(PDFJS_PKG_DIR, 'legacy', 'build', 'pdf.worker.mjs')).href;
// pdfjs-dist NodeBinaryDataFactory passes baseUrl + filename directly to fs.readFile as a string path.
const PDFJS_CMAP_URL = `${path.join(PDFJS_PKG_DIR, 'cmaps')}${path.sep}`;
const PDFJS_STANDARD_FONT_DATA_URL = `${path.join(PDFJS_PKG_DIR, 'standard_fonts')}${path.sep}`;

export class PdfExtractionError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'PdfExtractionError';
  }
}

export interface ExtractPdfOptions {
  documentId?: string;
  startPage?: number;
  endPage?: number;
  maxChars?: number;
  includeText?: boolean;
  password?: string;
  defaultWindow?: number;
  maxWindow?: number;
}

export interface ExtractedPdfPage {
  page: number;
  pageLabel: string | null;
  text: string;
  charCount: number;
  effectiveCharCount: number;
  suspectedScan: boolean;
  suspectedGarbled: boolean;
}

export interface ExtractPdfResult {
  documentId?: string;
  sha256: string;
  byteLength: number;
  totalPages: number;
  startPage: number;
  endPage: number;
  extractedPages: number;
  truncated: boolean;
  nextStartPage: number | null;
  hasPageLabels: boolean;
  pageLabelOffsetWarning: boolean;
  encrypted: boolean;
  copyPermitted: boolean | null;
  repeatedLinesDetected: string[];
  scannedPagesSuspected: number[];
  garbledPagesSuspected: number[];
  warnings: string[];
  pages: ExtractedPdfPage[];
}

function hasPdfMagicHeader(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.byteLength, PDF_HEADER_SCAN_LIMIT);
  if (limit < PDF_MAGIC.byteLength) {
    return false;
  }
  outer: for (let offset = 0; offset <= limit - PDF_MAGIC.byteLength; offset += 1) {
    for (let i = 0; i < PDF_MAGIC.byteLength; i += 1) {
      if (bytes[offset + i] !== PDF_MAGIC[i]) {
        continue outer;
      }
    }
    return true;
  }
  return false;
}

interface TextItemLike {
  str: string;
  hasEOL?: boolean;
  width?: number;
  height?: number;
  transform?: number[];
}

function isTextItemLike(item: unknown): item is TextItemLike {
  return Boolean(item && typeof item === 'object' && 'str' in item && typeof (item as TextItemLike).str === 'string');
}

function getFontSize(item: TextItemLike): number {
  const t = item.transform;
  const h = typeof item.height === 'number' && Number.isFinite(item.height) ? Math.abs(item.height) : 0;
  if (Array.isArray(t) && t.length >= 6) {
    const sx = Math.hypot(t[0] || 0, t[1] || 0);
    const sy = Math.hypot(t[2] || 0, t[3] || 0);
    return Math.max(h, sx, sy, 1);
  }
  return Math.max(h, 1);
}

function needsSpaceBetween(prev: TextItemLike, curr: TextItemLike): boolean {
  if (!prev.str || !curr.str) {
    return false;
  }
  if (/\s$/.test(prev.str) || /^\s/.test(curr.str)) {
    return false;
  }
  const pt = prev.transform;
  const ct = curr.transform;
  if (!Array.isArray(pt) || pt.length < 6 || !Array.isArray(ct) || ct.length < 6) {
    return false;
  }
  const prevTx = pt[4];
  const prevTy = pt[5];
  const currTx = ct[4];
  const currTy = ct[5];
  if (![prevTx, prevTy, currTx, currTy].every(Number.isFinite)) {
    return false;
  }

  const fontSize = getFontSize(prev);
  const dy = Math.abs(currTy - prevTy);
  if (dy <= fontSize * 0.6) {
    if (currTx < prevTx - fontSize * 0.25) {
      return true;
    }
    if (typeof prev.width === 'number' && Number.isFinite(prev.width) && prev.width > 0) {
      const gap = currTx - (prevTx + prev.width);
      if (gap > fontSize * 0.2) {
        return true;
      }
    }
    return false;
  }

  return dy > fontSize * 0.8;
}

function extractTextFromItems(items: unknown[]): string {
  const parts: string[] = [];
  let prevNonEmpty: TextItemLike | null = null;

  for (const rawItem of items) {
    if (!isTextItemLike(rawItem)) {
      continue;
    }
    if (rawItem.str.length > 0) {
      if (prevNonEmpty !== null && needsSpaceBetween(prevNonEmpty, rawItem)) {
        parts.push(' ');
      }
      parts.push(rawItem.str);
      prevNonEmpty = rawItem;
    }
    if (rawItem.hasEOL === true) {
      parts.push('\n');
      prevNonEmpty = null;
    }
  }
  return parts.join('').replace(/\r\n/g, '\n').trim();
}

function normaliseLineForRepeatCheck(line: string): string {
  return line.trim().replace(/\d+/g, '#');
}

interface RepeatedLineDetection {
  displayLines: string[];
  normalisedKeys: Set<string>;
}

function detectRepeatedLines(rawTexts: string[]): RepeatedLineDetection {
  if (rawTexts.length < WATERMARK_MIN_PAGES) {
    return { displayLines: [], normalisedKeys: new Set() };
  }

  const stats = new Map<string, { count: number; distinctRaw: Set<string>; sample: string }>();
  for (const text of rawTexts) {
    const seenOnPage = new Map<string, string>();
    for (const rawLine of text.split('\n')) {
      const trimmed = rawLine.trim();
      if (trimmed.length < WATERMARK_MIN_LINE_LENGTH) {
        continue;
      }
      const key = normaliseLineForRepeatCheck(trimmed);
      if (!seenOnPage.has(key)) {
        seenOnPage.set(key, trimmed);
      }
    }
    for (const [key, rawSample] of seenOnPage) {
      const existing = stats.get(key);
      if (existing) {
        existing.count += 1;
        existing.distinctRaw.add(rawSample);
      } else {
        stats.set(key, { count: 1, distinctRaw: new Set([rawSample]), sample: rawSample });
      }
    }
  }

  const threshold =
    rawTexts.length < WATERMARK_RATIO_MIN_PAGES ? rawTexts.length : Math.ceil(rawTexts.length * WATERMARK_PAGE_RATIO);

  const matched = [...stats.entries()]
    .filter(([key, entry]) => {
      if (entry.count < threshold) {
        return false;
      }
      // Require slightly longer lines when digit runs vary across pages to avoid short page counters like "Scan 1".
      if (entry.distinctRaw.size > 1 && key.length < WATERMARK_DYNAMIC_MIN_LINE_LENGTH) {
        return false;
      }
      return true;
    })
    .map(([key, entry]) => ({
      key,
      count: entry.count,
      display: entry.distinctRaw.size === 1 ? entry.sample : key,
    }))
    .sort((a, b) => b.count - a.count || b.display.length - a.display.length || a.display.localeCompare(b.display))
    .slice(0, MAX_REPEATED_LINES);

  return {
    displayLines: matched.map((m) => m.display),
    normalisedKeys: new Set(matched.map((m) => m.key)),
  };
}

function countEffectiveChars(rawText: string, repeatedNormalisedKeys: ReadonlySet<string>): number {
  if (repeatedNormalisedKeys.size === 0) {
    return rawText.trim().length;
  }
  return rawText
    .split('\n')
    .filter((line) => !repeatedNormalisedKeys.has(normaliseLineForRepeatCheck(line)))
    .join('\n')
    .trim().length;
}

function isWatermarkBoilerplateOnly(rawText: string): boolean {
  const nonBoilerplate = rawText
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !SINGLE_PAGE_WATERMARK_LINE_RE.test(line))
    .join('\n')
    .trim();
  return nonBoilerplate.length < SUSPECTED_SCAN_CHAR_THRESHOLD;
}

function isGarbledText(rawText: string): boolean {
  if (!rawText) {
    return false;
  }
  const cidMatches = rawText.match(/\(cid:\d+\)/g);
  if (cidMatches && cidMatches.length >= GARBLED_CID_COUNT_THRESHOLD) {
    return true;
  }
  const replacementMatches = rawText.match(/\uFFFD/g);
  if (replacementMatches && replacementMatches.length / rawText.length > GARBLED_REPLACEMENT_RATIO_THRESHOLD) {
    return true;
  }
  return false;
}

function formatPageList(pages: number[]): string {
  if (pages.length <= 10) {
    return pages.join(', ');
  }
  return `${pages.slice(0, 10).join(', ')} (and ${pages.length - 10} more)`;
}

export async function extractPdfPages(bytes: Uint8Array, options: ExtractPdfOptions = {}): Promise<ExtractPdfResult> {
  if (!hasPdfMagicHeader(bytes)) {
    throw new PdfExtractionError('Input file is not a valid PDF (missing %PDF- header).');
  }

  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const byteLength = bytes.byteLength;

  const startPage = options.startPage ?? 1;
  if (!Number.isInteger(startPage) || startPage < 1) {
    throw new PdfExtractionError('startPage must be a positive integer.');
  }
  if (options.endPage !== undefined && (!Number.isInteger(options.endPage) || options.endPage < startPage)) {
    throw new PdfExtractionError('endPage must be an integer greater than or equal to startPage.');
  }
  if (options.maxChars !== undefined && (!Number.isInteger(options.maxChars) || options.maxChars < 1)) {
    throw new PdfExtractionError('maxChars must be a positive integer.');
  }

  const includeText = options.includeText ?? true;
  const effectiveDefaultWindow = options.defaultWindow ?? (includeText ? DEFAULT_PDF_PAGE_WINDOW : MAX_PDF_PAGE_WINDOW);
  const defaultWindow = Math.min(effectiveDefaultWindow, MAX_PDF_PAGE_WINDOW);
  const maxWindow = Math.min(options.maxWindow ?? MAX_PDF_PAGE_WINDOW, MAX_PDF_PAGE_WINDOW);

  pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;

  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(bytes),
    verbosity: pdfjsLib.VerbosityLevel.ERRORS,
    useWorkerFetch: false,
    disableFontFace: true,
    useSystemFonts: false,
    cMapUrl: PDFJS_CMAP_URL,
    cMapPacked: true,
    standardFontDataUrl: PDFJS_STANDARD_FONT_DATA_URL,
    ...(options.password !== undefined ? { password: options.password } : {}),
  });

  try {
    let doc: pdfjsLib.PDFDocumentProxy;
    try {
      doc = await loadingTask.promise;
    } catch (err) {
      if (err instanceof pdfjsLib.PasswordException) {
        if (err.code === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD) {
          throw new PdfExtractionError('Incorrect password supplied for encrypted PDF.', { cause: err });
        }
        throw new PdfExtractionError('PDF is password-protected; supply the password parameter to extract text.', {
          cause: err,
        });
      }
      throw new PdfExtractionError(`Failed to open PDF: ${err instanceof Error ? err.message : String(err)}`, {
        cause: err,
      });
    }

    const totalPages = doc.numPages;
    if (startPage > totalPages) {
      throw new PdfExtractionError(`startPage (${startPage}) exceeds total page count (${totalPages}).`);
    }

    const requestedEnd =
      options.endPage === undefined
        ? Math.min(totalPages, startPage + defaultWindow - 1)
        : Math.min(totalPages, options.endPage);
    const cappedEnd = Math.min(requestedEnd, startPage + maxWindow - 1);

    const warnings: string[] = [];
    const pageLabels = await doc.getPageLabels();
    const hasPageLabels = Array.isArray(pageLabels) && pageLabels.length > 0;

    const permissions = await doc.getPermissions();
    const copyPermitted =
      permissions === null
        ? null
        : permissions.has(pdfjsLib.PermissionFlag.COPY) ||
          permissions.has(pdfjsLib.PermissionFlag.COPY_FOR_ACCESSIBILITY);
    const encrypted = permissions !== null;

    if (copyPermitted === false) {
      warnings.push(
        'Note for reviewer: this PDF sets a flag to restrict text copying (common on vendor-portal SOC 2 and pen-test exports). Proceeding with local review; confirm your NDA or portal licence terms before redistributing quoted passages outside the review.'
      );
    }

    const rawPages: Array<{ page: number; pageLabel: string | null; rawText: string; hasImageOps: boolean }> = [];
    let totalChars = 0;
    let budgetTruncated = false;

    for (let pageNum = startPage; pageNum <= cappedEnd; pageNum += 1) {
      const page = await doc.getPage(pageNum);
      let rawText: string;
      let hasImageOps = false;
      try {
        const textContent = await page.getTextContent();
        rawText = extractTextFromItems(textContent.items);
        try {
          const opList = await page.getOperatorList();
          hasImageOps = opList.fnArray.some((op) => IMAGE_PAINT_OPS.has(op));
        } catch {
          hasImageOps = false;
        }
      } finally {
        page.cleanup();
      }

      if (
        includeText &&
        options.maxChars !== undefined &&
        rawPages.length >= 1 &&
        totalChars + rawText.length > options.maxChars
      ) {
        budgetTruncated = true;
        break;
      }

      totalChars += rawText.length;
      const pageLabel = hasPageLabels ? (pageLabels[pageNum - 1] ?? null) : null;
      rawPages.push({ page: pageNum, pageLabel, rawText, hasImageOps });
    }

    const lastExtractedPage = rawPages[rawPages.length - 1].page;
    const windowTruncated = lastExtractedPage < totalPages;
    const truncated = budgetTruncated || windowTruncated;
    const nextStartPage = truncated ? lastExtractedPage + 1 : null;

    if (budgetTruncated) {
      warnings.push(
        `Extraction stopped at page ${lastExtractedPage} to stay within maxChars (${options.maxChars}). Continue from nextStartPage=${nextStartPage}.`
      );
    } else if (windowTruncated) {
      warnings.push(
        `Extraction returned pages ${startPage}-${lastExtractedPage} of ${totalPages}. Continue from nextStartPage=${nextStartPage}.`
      );
    }

    const pageLabelOffsetWarning =
      hasPageLabels && rawPages.some((p) => p.pageLabel !== null && p.pageLabel !== String(p.page));
    if (pageLabelOffsetWarning) {
      warnings.push(
        'PDF page labels differ from 1-indexed physical PDF page numbers (for example Roman front-matter). Verify citations against physical page numbers.'
      );
    }

    const { displayLines: repeatedLinesDetected, normalisedKeys: repeatedNormalisedKeys } = detectRepeatedLines(
      rawPages.map((p) => p.rawText)
    );

    const scannedPagesSuspected: number[] = [];
    const garbledPagesSuspected: number[] = [];

    const pages: ExtractedPdfPage[] = rawPages.map((entry) => {
      const charCount = entry.rawText.length;
      const effectiveCharCount = countEffectiveChars(entry.rawText, repeatedNormalisedKeys);
      const suspectedScan =
        effectiveCharCount < SUSPECTED_SCAN_CHAR_THRESHOLD ||
        (entry.hasImageOps &&
          (effectiveCharCount < SUSPECTED_IMAGE_SCAN_CHAR_THRESHOLD ||
            (rawPages.length === 1 && isWatermarkBoilerplateOnly(entry.rawText))));
      const suspectedGarbled = isGarbledText(entry.rawText);

      if (suspectedScan) {
        scannedPagesSuspected.push(entry.page);
      }
      if (suspectedGarbled) {
        garbledPagesSuspected.push(entry.page);
      }

      return {
        page: entry.page,
        pageLabel: entry.pageLabel,
        text: includeText ? entry.rawText : '',
        charCount,
        effectiveCharCount,
        suspectedScan,
        suspectedGarbled,
      };
    });

    if (scannedPagesSuspected.length > 0) {
      warnings.push(
        `Pages with little or no extractable text (suspected scan, image-only, or sparse page): ${formatPageList(scannedPagesSuspected)}. This server does not perform OCR; review those pages visually or provide OCR-extracted text.`
      );
    }
    if (garbledPagesSuspected.length > 0) {
      warnings.push(
        `Pages with possible font-encoding corruption ((cid:N) or replacement characters): ${formatPageList(garbledPagesSuspected)}. Verify extracted wording visually before relying on citations.`
      );
    }

    return {
      ...(options.documentId !== undefined ? { documentId: options.documentId } : {}),
      sha256,
      byteLength,
      totalPages,
      startPage,
      endPage: lastExtractedPage,
      extractedPages: pages.length,
      truncated,
      nextStartPage,
      hasPageLabels,
      pageLabelOffsetWarning,
      encrypted,
      copyPermitted,
      repeatedLinesDetected,
      scannedPagesSuspected,
      garbledPagesSuspected,
      warnings,
      pages,
    };
  } finally {
    await loadingTask.destroy();
  }
}
