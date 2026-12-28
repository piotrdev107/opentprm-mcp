import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI_ENTRY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'cli.js');

test('cli: validate-roi and check-freshness run offline with zero LLM', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'opentprm-cli-test-'));
  const freshFile = path.join(os.tmpdir(), `opentprm-fresh-${Date.now()}.json`);
  try {
    await writeFile(path.join(dir, 'B_01.01.csv'), 'B_01.01.0010\nHWUPKR0MPOU8FGXBT394\n', 'utf8');
    await writeFile(
      freshFile,
      JSON.stringify({
        asOfDate: '2026-12-27',
        materialityTier: 'low',
        soc2: {
          present: true,
          reportType: 'type2',
          periodStart: '2026-02-01',
          periodEnd: '2026-07-30',
          opinion: 'unmodified',
        },
      }),
      'utf8'
    );

    const roiRaw = execFileSync(
      process.execPath,
      [CLI_ENTRY, 'validate-roi', '--framework', 'dora-2024-2956', '--dir', dir],
      {
        encoding: 'utf8',
      }
    );
    const roi = JSON.parse(roiRaw) as { summary: { blockers: number } };
    assert.equal(roi.summary.blockers, 0);

    const freshRaw = execFileSync(process.execPath, [CLI_ENTRY, 'check-freshness', '--input', freshFile], {
      encoding: 'utf8',
    });
    const fresh = JSON.parse(freshRaw) as { summary: { blockers: number; warnings: number } };
    assert.equal(fresh.summary.blockers, 0);
    assert.equal(fresh.summary.warnings, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(freshFile, { force: true });
  }
});
