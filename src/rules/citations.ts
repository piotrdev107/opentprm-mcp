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
  summary: {
    verified: number;
    wrongPage: number;
    notFound: number;
  };
  results: CitationResultItem[];
}

export function normaliseForMatch(input: string): string {
  return input
    .normalize('NFC')
    .replace(/\u00AD/g, '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

export function verifyCitations(
  documentId: string,
  pages: PageText[],
  citations: CitationItem[],
  matchMode: 'exact' | 'normalised' = 'exact'
): VerifyCitationsResult {
  const preparedPages = pages.map((p) => ({
    page: p.page,
    haystack: matchMode === 'normalised' ? normaliseForMatch(p.text) : p.text,
  }));

  const results: CitationResultItem[] = citations.map((c) => {
    const needle = matchMode === 'normalised' ? normaliseForMatch(c.quote) : c.quote;
    const citedPage = c.citedPage ?? null;
    if (!needle) {
      return { id: c.id, status: 'not_found', citedPage, actualPages: [], quote: c.quote };
    }
    const actualPages = preparedPages.filter((p) => p.haystack.includes(needle)).map((p) => p.page);
    if (actualPages.length === 0) {
      return { id: c.id, status: 'not_found', citedPage, actualPages: [], quote: c.quote };
    }
    if (citedPage === null || actualPages.includes(citedPage)) {
      return { id: c.id, status: 'verified', citedPage, actualPages, quote: c.quote };
    }
    return { id: c.id, status: 'wrong_page', citedPage, actualPages, quote: c.quote };
  });

  return {
    documentId,
    matchMode,
    summary: {
      verified: results.filter((r) => r.status === 'verified').length,
      wrongPage: results.filter((r) => r.status === 'wrong_page').length,
      notFound: results.filter((r) => r.status === 'not_found').length,
    },
    results,
  };
}
