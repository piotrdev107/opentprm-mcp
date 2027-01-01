export interface CitationItem {
  id: string;
  quote: string;
  citedPage?: number | null;
}

export interface PageText {
  page: number;
  text: string;
}

export interface CitationResultItem {
  id: string;
  status: 'verified' | 'wrong_page' | 'not_found';
  citedPage: number | null;
  actualPages: number[];
  quote: string;
}

export interface VerifyCitationsResult {
  documentId: string;
  matchMode: 'exact' | 'normalised';
  sha256?: string;
  byteLength?: number;
  summary: {
    verified: number;
    wrongPage: number;
    notFound: number;
  };
  results: CitationResultItem[];
  warnings?: string[];
}

export interface VerifiedFileMeta {
  sha256: string;
  byteLength: number;
}

const LIGATURE_MAP: Record<string, string> = {
  '\uFB00': 'ff',
  '\uFB01': 'fi',
  '\uFB02': 'fl',
  '\uFB03': 'ffi',
  '\uFB04': 'ffl',
  '\uFB05': 'st',
  '\uFB06': 'st',
};

function findUnusedMarker(text: string): string | null {
  for (let code = 0xe000; code <= 0xf8ff; code += 1) {
    const candidate = String.fromCharCode(code);
    if (!text.includes(candidate)) {
      return candidate;
    }
  }
  return null;
}

function normaliseWithHyphenReplacement(input: string, letterHyphenReplacement: string): string {
  return input
    .normalize('NFC')
    .replace(/[\u00AD\u200B-\u200D\uFEFF]/g, '')
    .replace(/[\uFB00-\uFB06]/g, (ch) => LIGATURE_MAP[ch] ?? ch)
    .replace(/[\u2010-\u2014]/g, '-')
    .replace(/(\p{N})-\s*(?:\r\n|\r|\n)\s*(?=[\p{L}\p{N}])/gu, '$1-')
    .replace(/(\p{L})-\s*(?:\r\n|\r|\n)\s*(?=\p{N})/gu, '$1-')
    .replace(/(\p{L})-\s*(?:\r\n|\r|\n)\s*(?=\p{L})/gu, letterHyphenReplacement)
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normaliseForMatch(input: string, options?: { preserveLineBreakHyphen?: boolean }): string {
  return normaliseWithHyphenReplacement(input, options?.preserveLineBreakHyphen ? '$1-' : '$1');
}

function includesWithOptionalLineBreakHyphen(haystackMarked: string, needle: string, marker: string): boolean {
  if (!needle) {
    return false;
  }
  const first = needle[0];
  let start = haystackMarked.indexOf(first);
  while (start !== -1) {
    let hi = start;
    let ni = 0;
    while (ni < needle.length && hi < haystackMarked.length) {
      if (haystackMarked[hi] === marker) {
        if (needle[ni] === '-') {
          ni += 1;
        }
        hi += 1;
      } else if (haystackMarked[hi] === needle[ni]) {
        hi += 1;
        ni += 1;
      } else {
        break;
      }
    }
    if (ni === needle.length) {
      return true;
    }
    start = haystackMarked.indexOf(first, start + 1);
  }
  return false;
}

export function verifyCitations(
  documentId: string,
  pages: PageText[],
  citations: CitationItem[],
  matchMode: 'exact' | 'normalised' = 'exact',
  warnings?: string[],
  fileMeta?: VerifiedFileMeta
): VerifyCitationsResult {
  const preparedPages = pages.map((p) => {
    if (matchMode !== 'normalised') {
      return { page: p.page, haystack: p.text, haystackHyphenated: null, haystackMarked: null, marker: null };
    }
    const haystack = normaliseForMatch(p.text);
    const haystackHyphenated = normaliseForMatch(p.text, { preserveLineBreakHyphen: true });
    const marker = findUnusedMarker(p.text);
    const haystackMarked = marker === null ? null : normaliseWithHyphenReplacement(p.text, `$1${marker}`);
    return { page: p.page, haystack, haystackHyphenated, haystackMarked, marker };
  });

  const results: CitationResultItem[] = citations.map((c) => {
    const needle = matchMode === 'normalised' ? normaliseForMatch(c.quote) : c.quote;
    const needleHyphenated =
      matchMode === 'normalised' ? normaliseForMatch(c.quote, { preserveLineBreakHyphen: true }) : null;
    const citedPage = c.citedPage ?? null;
    if (!needle) {
      return { id: c.id, status: 'not_found', citedPage, actualPages: [], quote: c.quote };
    }
    const actualPages = preparedPages
      .filter((p) => {
        if (p.haystack.includes(needle)) {
          return true;
        }
        if (
          p.haystackHyphenated !== null &&
          needleHyphenated !== null &&
          p.haystackHyphenated.includes(needleHyphenated)
        ) {
          return true;
        }
        if (p.haystackMarked !== null && p.marker !== null && p.haystackMarked.includes(p.marker)) {
          return (
            includesWithOptionalLineBreakHyphen(p.haystackMarked, needle, p.marker) ||
            (needleHyphenated !== null &&
              includesWithOptionalLineBreakHyphen(p.haystackMarked, needleHyphenated, p.marker))
          );
        }
        return false;
      })
      .map((p) => p.page);
    if (actualPages.length === 0) {
      return { id: c.id, status: 'not_found', citedPage, actualPages: [], quote: c.quote };
    }
    if (citedPage === null || actualPages.includes(citedPage)) {
      return { id: c.id, status: 'verified', citedPage, actualPages, quote: c.quote };
    }
    return { id: c.id, status: 'wrong_page', citedPage, actualPages, quote: c.quote };
  });

  const result: VerifyCitationsResult = {
    documentId,
    matchMode,
    ...(fileMeta ? { sha256: fileMeta.sha256, byteLength: fileMeta.byteLength } : {}),
    summary: {
      verified: results.filter((r) => r.status === 'verified').length,
      wrongPage: results.filter((r) => r.status === 'wrong_page').length,
      notFound: results.filter((r) => r.status === 'not_found').length,
    },
    results,
  };

  if (warnings && warnings.length > 0) {
    result.warnings = warnings;
  }

  return result;
}
