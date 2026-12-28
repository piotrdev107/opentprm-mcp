#!/usr/bin/env node
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { readAllowedTextFile } from './io/safe-fs.js';
import { evaluateFreshness, type ArtefactFreshnessInput } from './rules/freshness.js';
import { validateRoiPackage, type TablePayload } from './rules/roi.js';
import { verifyCitations, type CitationItem } from './rules/citations.js';
import { formatValidationReport } from './rules/report.js';

function getFlag(args: string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx === -1) return undefined;
  return args[idx + 1];
}

function usage(): string {
  return [
    'OpenTPRM offline CLI (zero LLM, zero network)',
    '',
    'Commands:',
    '  validate-roi     --framework <dora-2024-2956|uk-mtp-ps26-2-ps7-26> --dir <csv-dir> [--format json|csv|markdown]',
    '  check-freshness  --input <freshness.json> [--format json|csv|markdown]',
    '  verify-citations --doc <file.txt|md> --citations <citations.json> [--mode exact|normalised]',
    '',
  ].join('\n');
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === '--help' || command === '-h') {
    process.stdout.write(usage());
    return;
  }

  if (command === 'validate-roi') {
    const framework = getFlag(rest, '--framework');
    const dir = getFlag(rest, '--dir');
    const format = (getFlag(rest, '--format') ?? 'json') as 'json' | 'csv' | 'markdown';
    if (!framework || (framework !== 'dora-2024-2956' && framework !== 'uk-mtp-ps26-2-ps7-26') || !dir) {
      throw new Error('Usage: validate-roi --framework <dora-2024-2956|uk-mtp-ps26-2-ps7-26> --dir <csv-dir>');
    }
    const entries = await readdir(dir, { withFileTypes: true });
    const tables: Record<string, TablePayload> = {};
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (ext !== '.csv' && ext !== '.json') continue;
      const tableName = path.basename(entry.name, ext);
      const content = await readAllowedTextFile(dir, entry.name);
      tables[tableName] = { format: ext === '.csv' ? 'csv' : 'json', content };
    }
    const result = validateRoiPackage({ framework, tables });
    if (format === 'json') {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      process.stdout.write(
        formatValidationReport({
          format,
          metadata: {
            checklistVersion: '0.2.0',
            rulesVersion: result.rulePackVersion,
            generatedAt: 'cli-local',
          },
          findings: result.findings,
          unknowns: result.unknowns,
        })
      );
    }
    return;
  }

  if (command === 'check-freshness') {
    const inputPath = getFlag(rest, '--input');
    const format = (getFlag(rest, '--format') ?? 'json') as 'json' | 'csv' | 'markdown';
    if (!inputPath) {
      throw new Error('Usage: check-freshness --input <freshness.json> [--format json|csv|markdown]');
    }
    const absPath = path.resolve(inputPath);
    const raw = await readAllowedTextFile(path.dirname(absPath), path.basename(absPath));
    const parsed = JSON.parse(raw) as ArtefactFreshnessInput;
    const result = evaluateFreshness(parsed);
    if (format === 'json') {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      process.stdout.write(
        formatValidationReport({
          format,
          metadata: {
            checklistVersion: '0.2.0',
            rulesVersion: 'freshness-0.2.0',
            generatedAt: parsed.asOfDate,
            decisionOwner: result.decisionOwner,
          },
          findings: result.findings,
          unknowns: result.unknowns,
        })
      );
    }
    return;
  }

  if (command === 'verify-citations') {
    const docPath = getFlag(rest, '--doc');
    const citationsPath = getFlag(rest, '--citations');
    const mode = (getFlag(rest, '--mode') ?? 'exact') as 'exact' | 'normalised';
    if (!docPath || !citationsPath) {
      throw new Error(
        'Usage: verify-citations --doc <file.txt|md> --citations <citations.json> [--mode exact|normalised]'
      );
    }
    const absDoc = path.resolve(docPath);
    const absCit = path.resolve(citationsPath);
    const text = await readAllowedTextFile(path.dirname(absDoc), path.basename(absDoc));
    const rawCitations = await readAllowedTextFile(path.dirname(absCit), path.basename(absCit));
    const citations = JSON.parse(rawCitations) as CitationItem[];
    const pages = text.split('\f').map((chunk, idx) => ({ page: idx + 1, text: chunk }));
    const result = verifyCitations(path.basename(absDoc), pages, citations, mode);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }

  throw new Error(`Unknown command "${command}".\n\n${usage()}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
