import { createHash } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  ALLOWED_TEXT_EXTENSIONS,
  DEFAULT_BINARY_EXTENSIONS,
  listAllowedFiles,
  readAllowedBinaryFile,
} from './io/safe-fs.js';
import { extractPdfPages, MAX_PDF_PAGE_WINDOW } from './io/pdf.js';
import { evaluateFreshness } from './rules/freshness.js';
import { verifyCitations, type PageText, type VerifiedFileMeta } from './rules/citations.js';
import { formatValidationReport } from './rules/report.js';

export interface ServerConfig {
  allowedRoot: string | null;
}

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const FindingSchema = z.object({
  finding_id: z.string(),
  severity: z.enum(['blocker', 'warning', 'info']),
  checklist_item: z.string(),
  document: z.string(),
  page: z.number().nullable(),
  evidence: z.string().nullable(),
  action: z.string(),
  owner: z.string(),
  due_date: z.string().nullable(),
  status: z.string(),
});

const PageTextArraySchema = z.array(
  z.object({
    page: z.number().int().positive(),
    text: z.string(),
  })
);

export function buildServer(config: ServerConfig): McpServer {
  const server = new McpServer({
    name: 'opentprm-mcp',
    version: '0.3.1',
  });

  server.registerTool(
    'list_allowed_files',
    {
      title: 'List Allowed Files',
      description:
        'List readable supplier pack files (.pdf, .txt, .md, .csv, .json) inside the configured --allowed-root folder as sorted relative paths with extensions and byte sizes. Skips hidden files and symlinks.',
      inputSchema: {},
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async () => {
      try {
        const result = await listAllowedFiles(config.allowedRoot);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
        };
      }
    }
  );

  server.registerTool(
    'extract_pdf_pages',
    {
      title: 'Extract PDF Pages',
      description:
        'Extract bounded page text, SHA-256 fingerprint, and triage metadata (page labels, encryption/copy permissions, repeated watermarks/headers, suspected scans, and garbled encoding) offline from a local text PDF inside --allowed-root. No OCR is performed.',
      inputSchema: {
        path: z.string().describe('Relative path to a .pdf file inside --allowed-root.'),
        documentId: z.string().optional(),
        startPage: z.number().int().positive().optional().describe('1-indexed start page (default: 1).'),
        endPage: z
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            '1-indexed inclusive end page (default: startPage + 29 when includeText is true, or up to 500 pages when includeText is false).'
          ),
        maxChars: z
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            'Optional character budget across extracted pages; stops cleanly after at least 1 page. Ignored when includeText is false.'
          ),
        includeText: z
          .boolean()
          .default(true)
          .describe(
            'When false, run scan/garbled/label/watermark triage across up to 500 pages while omitting extracted page text.'
          ),
        password: z
          .string()
          .optional()
          .describe(
            'Optional PDF password; never logged or returned by this server. Warning: passing a password in chat exposes it to your AI host context/history.'
          ),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (input) => {
      try {
        const bytes = await readAllowedBinaryFile(config.allowedRoot, input.path, DEFAULT_BINARY_EXTENSIONS, false);
        const result = await extractPdfPages(bytes, {
          documentId: input.documentId ?? input.path,
          startPage: input.startPage,
          endPage: input.endPage,
          maxChars: input.maxChars,
          includeText: input.includeText,
          password: input.password,
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
        };
      }
    }
  );

  server.registerTool(
    'check_artefact_freshness',
    {
      title: 'Check Artefact Freshness',
      description:
        'Deterministically validate ISO 27001, SOC 2 Type II, bridge letter, penetration test, DPA, and sub-processor dates against an explicit as-of date.',
      inputSchema: {
        asOfDate: z.string().describe('Explicit reference date in ISO YYYY-MM-DD format.'),
        materialityTier: z.enum(['material', 'standard', 'low']).optional(),
        operatesFinancialControls: z.boolean().optional(),
        iso27001: z
          .object({
            present: z.boolean(),
            edition: z.string().optional(),
            issueDate: z.string().optional(),
            expiryDate: z.string().optional(),
          })
          .optional(),
        soc2: z
          .object({
            present: z.boolean(),
            reportType: z.enum(['type2', 'type1', 'soc3', 'soc1', 'other']).optional(),
            periodStart: z.string().optional(),
            periodEnd: z.string().optional(),
            priorPeriodEnd: z.string().optional(),
            issueDate: z.string().optional(),
            opinion: z.enum(['unmodified', 'unqualified', 'qualified', 'adverse', 'disclaimer', 'unknown']).optional(),
            bridgeLetter: z
              .object({
                coveredFrom: z.string().optional(),
                coveredTo: z.string().optional(),
                signedDate: z.string().optional(),
                signedByManagement: z.boolean().optional(),
              })
              .optional(),
          })
          .optional(),
        dpa: z
          .object({
            present: z.boolean(),
            signed: z.boolean().optional(),
            signedDate: z.string().optional(),
            updatedDate: z.string().optional(),
            subprocessorsListed: z.array(z.string()).optional(),
          })
          .optional(),
        subprocessors: z
          .object({
            present: z.boolean(),
            dated: z.string().optional(),
            entries: z.array(z.string()).optional(),
          })
          .optional(),
        pentest: z
          .object({
            present: z.boolean(),
            methodology: z.enum(['pentest', 'vulnerability_scan', 'unknown']).optional(),
            testDate: z.string().optional(),
            openCriticalCount: z.number().int().nonnegative().optional(),
            openHighCount: z.number().int().nonnegative().optional(),
            retestVerified: z.boolean().optional(),
          })
          .optional(),
        policy: z
          .object({
            maxSoc2AgeMonths: z.number().int().positive().optional(),
            isoExpiryWarningDays: z.number().int().nonnegative().optional(),
            maxBridgeLetterDays: z.number().int().positive().optional(),
            nonMaterialMaxGapDays: z.number().int().positive().optional(),
            requiredIsoEdition: z.string().optional(),
            maxDpaAgeMonths: z.number().int().positive().optional(),
            maxSubprocessorAgeMonths: z.number().int().positive().optional(),
            maxPentestAgeMonths: z.number().int().positive().optional(),
            nonMaterialMaxPentestAgeMonths: z.number().int().positive().optional(),
            lowRiskMaxPentestAgeMonths: z.number().int().positive().optional(),
          })
          .optional(),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (input) => {
      try {
        const result = evaluateFreshness(input);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
        };
      }
    }
  );

  server.registerTool(
    'verify_citations',
    {
      title: 'Verify Verbatim Citations',
      description:
        'Check quoted passages and cited page numbers offline against local PDFs, UTF-8 text, Markdown, CSV, or page-indexed JSON ([{ page, text }]). Defaults to normalised matching for .pdf files and exact matching otherwise.',
      inputSchema: {
        documentId: z.string(),
        matchMode: z
          .enum(['exact', 'normalised'])
          .optional()
          .describe(
            'Defaults to "normalised" for local .pdf files and "exact" for inline text, pages, and text files.'
          ),
        source: z.discriminatedUnion('mode', [
          z.object({
            mode: z.literal('pages'),
            pages: z.array(z.object({ page: z.number().int().positive(), text: z.string() })),
          }),
          z.object({
            mode: z.literal('inline_text'),
            text: z.string(),
            pageDelimiter: z.enum(['form_feed', 'none']).default('form_feed'),
          }),
          z.object({
            mode: z.literal('file'),
            path: z.string(),
            password: z
              .string()
              .optional()
              .describe(
                'Optional PDF password for .pdf files; never logged or returned by this server. Warning: passing a password in chat exposes it to your AI host context/history.'
              ),
            startPage: z
              .number()
              .int()
              .positive()
              .optional()
              .describe('Optional 1-indexed start page for .pdf files (default: 1).'),
            endPage: z
              .number()
              .int()
              .positive()
              .optional()
              .describe('Optional 1-indexed inclusive end page for .pdf files (max 500 pages per call).'),
          }),
        ]),
        citations: z.array(
          z.object({
            id: z.string(),
            quote: z.string(),
            citedPage: z.number().int().positive().nullable().optional(),
          })
        ),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (input) => {
      try {
        const isPdfFile = input.source.mode === 'file' && input.source.path.toLowerCase().endsWith('.pdf');
        const matchMode = input.matchMode ?? (isPdfFile ? 'normalised' : 'exact');
        let pages: PageText[];
        let warnings: string[] | undefined;
        let fileMeta: VerifiedFileMeta | undefined;

        if (input.source.mode === 'pages') {
          pages = input.source.pages;
        } else if (input.source.mode === 'inline_text') {
          if (input.source.pageDelimiter === 'form_feed') {
            pages = input.source.text.split('\f').map((text, idx) => ({ page: idx + 1, text }));
          } else {
            pages = [{ page: 1, text: input.source.text }];
          }
        } else if (isPdfFile) {
          const bytes = await readAllowedBinaryFile(
            config.allowedRoot,
            input.source.path,
            DEFAULT_BINARY_EXTENSIONS,
            true
          );
          const extracted = await extractPdfPages(bytes, {
            documentId: input.documentId,
            startPage: input.source.startPage ?? 1,
            endPage: input.source.endPage,
            defaultWindow: MAX_PDF_PAGE_WINDOW,
            maxWindow: MAX_PDF_PAGE_WINDOW,
            includeText: true,
            password: input.source.password,
          });
          fileMeta = { sha256: extracted.sha256, byteLength: extracted.byteLength };
          pages = extracted.pages.map((p) => ({ page: p.page, text: p.text }));
          const pdfWarnings = extracted.warnings.map((w) =>
            extracted.truncated && w.includes('Continue from nextStartPage=')
              ? `PDF has ${extracted.totalPages} pages; verify_citations checked pages ${extracted.startPage}-${extracted.endPage}. Re-run verify_citations with startPage=${extracted.nextStartPage} (or extract remaining pages with extract_pdf_pages) to check pages beyond ${extracted.endPage}.`
              : w
          );

          const outOfRange = input.citations.filter(
            (c) =>
              c.citedPage !== null &&
              c.citedPage !== undefined &&
              (c.citedPage < extracted.startPage || c.citedPage > extracted.endPage)
          );
          if (outOfRange.length > 0) {
            const labels = outOfRange.map((c) => `${c.id} (page ${c.citedPage})`).join(', ');
            pdfWarnings.push(
              `Citation(s) reference page(s) outside the extracted PDF range (${extracted.startPage}-${extracted.endPage}): ${labels}. Re-run verify_citations with startPage/endPage covering those pages before treating them as not_found.`
            );
          }

          if (pdfWarnings.length > 0) {
            warnings = pdfWarnings;
          }
        } else {
          const rawBytes = await readAllowedBinaryFile(
            config.allowedRoot,
            input.source.path,
            ALLOWED_TEXT_EXTENSIONS,
            true
          );
          fileMeta = {
            sha256: createHash('sha256').update(rawBytes).digest('hex'),
            byteLength: rawBytes.byteLength,
          };
          const text = Buffer.from(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength).toString('utf8');
          if (input.source.startPage !== undefined || input.source.endPage !== undefined) {
            warnings = [`startPage/endPage apply only to .pdf files and were ignored for "${input.source.path}".`];
          }
          if (input.source.path.toLowerCase().endsWith('.json')) {
            let parsed: unknown;
            try {
              parsed = JSON.parse(text);
            } catch (parseErr) {
              throw new Error(
                `Invalid JSON in "${input.source.path}": ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`,
                { cause: parseErr }
              );
            }
            const checked = PageTextArraySchema.safeParse(parsed);
            if (!checked.success) {
              throw new Error(
                `Invalid page-indexed JSON in "${input.source.path}": expected an array of { page: positive integer, text: string }.`
              );
            }
            pages = checked.data;
          } else {
            pages = text.split('\f').map((chunk, idx) => ({ page: idx + 1, text: chunk }));
          }
        }

        const result = verifyCitations(input.documentId, pages, input.citations, matchMode, warnings, fileMeta);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
        };
      }
    }
  );

  server.registerTool(
    'format_validation_report',
    {
      title: 'Format Validation Report',
      description:
        'Deterministically format canonical findings (finding_id, severity, checklist_item, document, page, evidence, action, owner, due_date, status) into CSV (with formula guard), Markdown, or JSON. Map native skill outputs (see README.md) before calling.',
      inputSchema: {
        format: z.enum(['csv', 'json', 'markdown']),
        metadata: z.object({
          supplier: z.string().optional(),
          checklistVersion: z.string(),
          rulesVersion: z.string(),
          generatedAt: z.string(),
          decisionOwner: z.string().optional(),
        }),
        findings: z.array(FindingSchema),
        unknowns: z.array(z.string()).optional(),
        inventory: z
          .array(
            z.object({
              document: z.string(),
              type: z.string(),
              date: z.string().nullable().optional(),
              period: z.string().nullable().optional(),
              status: z.string(),
            })
          )
          .optional(),
        csvFormulaGuard: z.boolean().default(true),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (input) => {
      try {
        const rendered = formatValidationReport(input);
        return {
          content: [{ type: 'text', text: rendered }],
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
        };
      }
    }
  );

  return server;
}
