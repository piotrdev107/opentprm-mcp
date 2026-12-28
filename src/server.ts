import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { readAllowedTextFile } from './io/safe-fs.js';
import { evaluateFreshness } from './rules/freshness.js';
import { validateRoiPackage } from './rules/roi.js';
import { verifyCitations, type PageText } from './rules/citations.js';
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

export function buildServer(config: ServerConfig): McpServer {
  const server = new McpServer({
    name: 'opentprm-mcp',
    version: '0.2.0',
  });

  server.registerTool(
    'check_artefact_freshness',
    {
      title: 'Check Artefact Freshness',
      description:
        'Deterministically validate ISO 27001, SOC 2 Type II, bridge letter, penetration test, DPA, and subprocessor dates against an explicit as-of date.',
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
            scope: z.string().optional(),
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
            scope: z.string().optional(),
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
    'validate_roi_package',
    {
      title: 'Validate Register of Information Package',
      description:
        'Offline schema and cross-table referential integrity checks for EU DORA (EU) 2024/2956 and UK FCA PS26/2 / PRA PS7/26 logical baseline Registers of information.',
      inputSchema: {
        framework: z.enum(['dora-2024-2956', 'uk-mtp-ps26-2-ps7-26']),
        tables: z.record(
          z.string(),
          z.object({
            format: z.enum(['csv', 'json']),
            content: z.string().optional(),
            path: z.string().optional(),
          })
        ),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (input) => {
      try {
        const resolvedTables: Record<string, { format: 'csv' | 'json'; content: string }> = {};
        for (const [name, payload] of Object.entries(input.tables)) {
          if (payload.content !== undefined && payload.path !== undefined) {
            throw new Error(`Table "${name}" must specify either "content" or "path", not both.`);
          }
          if (payload.content !== undefined) {
            resolvedTables[name] = { format: payload.format, content: payload.content };
          } else if (payload.path !== undefined) {
            const fileText = await readAllowedTextFile(config.allowedRoot, payload.path);
            resolvedTables[name] = { format: payload.format, content: fileText };
          } else {
            throw new Error(`Table "${name}" must provide either "content" or "path".`);
          }
        }
        const result = validateRoiPackage({ framework: input.framework, tables: resolvedTables });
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
        'Check quoted passages and cited page numbers offline against local UTF-8 text, Markdown, or pre-extracted page text.',
      inputSchema: {
        documentId: z.string(),
        matchMode: z.enum(['exact', 'normalised']).default('exact'),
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
        let pages: PageText[];
        if (input.source.mode === 'pages') {
          pages = input.source.pages;
        } else if (input.source.mode === 'inline_text') {
          if (input.source.pageDelimiter === 'form_feed') {
            pages = input.source.text.split('\f').map((text, idx) => ({ page: idx + 1, text }));
          } else {
            pages = [{ page: 1, text: input.source.text }];
          }
        } else {
          const text = await readAllowedTextFile(config.allowedRoot, input.source.path);
          pages = text.split('\f').map((chunk, idx) => ({ page: idx + 1, text: chunk }));
        }
        const result = verifyCitations(input.documentId, pages, input.citations, input.matchMode);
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
      description: 'Deterministically format canonical findings into CSV (with formula guard), Markdown, or JSON.',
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
