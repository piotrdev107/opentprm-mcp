import type { CanonicalFinding, Severity } from '../types.js';

const FORMULA_PREFIX = /^[=+\-@\t\r]/;

function serializeCsvCell(value: string | number | null | undefined, formulaGuard = true): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (formulaGuard && FORMULA_PREFIX.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

const SEVERITY_RANK: Record<Severity, number> = {
  blocker: 0,
  warning: 1,
  info: 2,
};

const CSV_HEADERS = [
  'finding_id',
  'severity',
  'checklist_item',
  'document',
  'page',
  'evidence',
  'action',
  'owner',
  'due_date',
  'status',
] as const;

export interface FormatReportInput {
  format: 'csv' | 'json' | 'markdown';
  metadata: {
    supplier?: string;
    checklistVersion: string;
    rulesVersion: string;
    generatedAt: string;
    decisionOwner?: string;
  };
  findings: CanonicalFinding[];
  unknowns?: string[];
  inventory?: Array<{ document: string; type: string; date?: string | null; period?: string | null; status: string }>;
  csvFormulaGuard?: boolean;
}

export function sortFindings(findings: CanonicalFinding[]): CanonicalFinding[] {
  return [...findings].sort((a, b) => {
    const sev = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sev !== 0) return sev;
    const id = a.finding_id.localeCompare(b.finding_id);
    if (id !== 0) return id;
    const doc = a.document.localeCompare(b.document);
    if (doc !== 0) return doc;
    return (a.page ?? -1) - (b.page ?? -1);
  });
}

export function formatValidationReport(input: FormatReportInput): string {
  const sorted = sortFindings(input.findings);
  const formulaGuard = input.csvFormulaGuard ?? true;

  if (input.format === 'csv') {
    const lines = [CSV_HEADERS.join(',')];
    for (const f of sorted) {
      lines.push(CSV_HEADERS.map((key) => serializeCsvCell(f[key], formulaGuard)).join(','));
    }
    return `${lines.join('\n')}\n`;
  }

  if (input.format === 'json') {
    const payload = {
      metadata: {
        supplier: input.metadata.supplier ?? null,
        checklistVersion: input.metadata.checklistVersion,
        rulesVersion: input.metadata.rulesVersion,
        generatedAt: input.metadata.generatedAt,
        decisionOwner: input.metadata.decisionOwner ?? null,
      },
      summary: {
        blockers: sorted.filter((f) => f.severity === 'blocker').length,
        warnings: sorted.filter((f) => f.severity === 'warning').length,
        info: sorted.filter((f) => f.severity === 'info').length,
      },
      findings: sorted,
      unknowns: input.unknowns ?? [],
    };
    return `${JSON.stringify(payload, null, 2)}\n`;
  }

  const blockers = sorted.filter((f) => f.severity === 'blocker').length;
  const warnings = sorted.filter((f) => f.severity === 'warning').length;
  const lines: string[] = [
    `# Third-party review: ${input.metadata.supplier ?? 'Unnamed supplier'}`,
    '',
    '## Summary',
    '',
    `- Decision requested: ${input.metadata.decisionOwner ?? 'Pending named reviewer'}`,
    `- Blockers: ${blockers}`,
    `- Warnings: ${warnings}`,
    '',
    '## Findings',
    '',
  ];

  if (sorted.length === 0) {
    lines.push('No findings recorded.', '');
  } else {
    for (const f of sorted) {
      lines.push(
        `### ${f.finding_id}. ${f.checklist_item}`,
        '',
        `- Severity: ${f.severity}`,
        `- What was checked: ${f.checklist_item}`,
        `- Evidence: ${f.evidence ? `"${f.evidence}" (${f.document}${f.page !== null ? `, p.${f.page}` : ''})` : 'None supplied'}`,
        `- Action: ${f.action}`,
        `- Owner: ${f.owner}`,
        ''
      );
    }
  }

  if (input.inventory && input.inventory.length > 0) {
    lines.push('## Inventory', '', '| Document | Type | Date | Period | Status |', '| --- | --- | --- | --- | --- |');
    const escapeCell = (value: string) => value.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|');
    for (const item of input.inventory) {
      lines.push(
        `| ${escapeCell(item.document)} | ${escapeCell(item.type)} | ${escapeCell(item.date ?? '—')} | ${escapeCell(item.period ?? '—')} | ${escapeCell(item.status)} |`
      );
    }
    lines.push('');
  }
  lines.push(
    '## Appendix',
    '',
    `- Workflow / checklist version: ${input.metadata.checklistVersion}`,
    `- Rules version: ${input.metadata.rulesVersion}`,
    `- Generated at: ${input.metadata.generatedAt}`,
    ''
  );
  if (input.unknowns && input.unknowns.length > 0) {
    lines.push('### Unknowns', '');
    for (const u of input.unknowns) {
      lines.push(`- ${u}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}
