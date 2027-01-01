import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateFreshness } from '../src/rules/freshness.js';
import { verifyCitations } from '../src/rules/citations.js';
import { formatValidationReport } from '../src/rules/report.js';

test('freshness: clean pack passes with zero blockers or warnings', () => {
  const res = evaluateFreshness({
    asOfDate: '2026-12-27',
    iso27001: { present: true, edition: '2022', expiryDate: '2028-01-15' },
    soc2: {
      present: true,
      reportType: 'type2',
      periodStart: '2025-10-01',
      periodEnd: '2026-09-30',
      issueDate: '2026-11-10',
      opinion: 'unmodified',
    },
    dpa: { present: true, signed: true, signedDate: '2026-05-01', subprocessorsListed: ['AWS', 'Cloudflare'] },
    subprocessors: { present: true, dated: '2026-09-01', entries: ['cloudflare', 'AWS'] },
  });
  assert.equal(res.summary.blockers, 0);
  assert.equal(res.summary.warnings, 0);
});

test('freshness: catches expired ISO, SOC 3 wrong type, bridge gap, and subprocessor mismatch', () => {
  const res = evaluateFreshness({
    asOfDate: '2026-12-27',
    materialityTier: 'material',
    iso27001: { present: true, edition: '2013', expiryDate: '2026-08-31' },
    soc2: {
      present: true,
      reportType: 'type2',
      periodEnd: '2026-08-01',
      issueDate: '2026-09-15',
      opinion: 'qualified',
      bridgeLetter: { coveredFrom: '2026-08-10', coveredTo: '2026-12-20', signedByManagement: false },
    },
    dpa: { present: true, signed: true, signedDate: '2026-01-01', subprocessorsListed: ['AWS'] },
    subprocessors: { present: true, dated: '2026-06-01', entries: ['AWS', 'PayRelay'] },
  });
  const ids = new Set(res.findings.map((f) => f.finding_id));
  assert.ok(ids.has('ISO27001-EDITION-01'));
  assert.ok(ids.has('ISO27001-EXPIRY-01'));
  assert.ok(ids.has('SOC2-OPINION-02'));
  assert.ok(ids.has('SOC2-BRIDGE-02'));
  assert.ok(ids.has('SOC2-BRIDGE-03'));
  assert.ok(ids.has('SOC2-BRIDGE-04'));
  assert.ok(ids.has('SUBPROC-DIFF-01'));
});

test('freshness: unknown missing dates recorded in unknowns', () => {
  const res = evaluateFreshness({
    asOfDate: '2026-12-27',
    soc2: { present: true, reportType: 'type2' },
    dpa: { present: true, signed: true },
  });
  assert.equal(res.unknowns.length, 2);
});

test('freshness: stops on SOC 3 / Type I', () => {
  const res = evaluateFreshness({
    asOfDate: '2026-12-27',
    soc2: { present: true, reportType: 'soc3' },
  });
  assert.equal(res.findings[0].finding_id, 'SOC2-TYPE-01');
  assert.equal(res.findings[0].severity, 'blocker');
});

test('freshness: tier parity (material 90d blocker, low 150d clean, continuity & short window)', () => {
  const material = evaluateFreshness({
    asOfDate: '2026-12-27',
    materialityTier: 'material',
    operatesFinancialControls: true,
    soc2: {
      present: true,
      reportType: 'type2',
      priorPeriodEnd: '2025-07-25',
      periodStart: '2026-03-01',
      periodEnd: '2026-09-01',
      opinion: 'unmodified',
    },
  });
  const matIds = new Map(material.findings.map((f) => [f.finding_id, f.severity]));
  assert.equal(matIds.get('SOC2-BRIDGE-01'), 'blocker');
  assert.equal(matIds.get('SOC2-WINDOW-01'), 'warning');
  assert.equal(matIds.get('SOC2-CONT-01'), 'warning');

  const low = evaluateFreshness({
    asOfDate: '2026-12-27',
    materialityTier: 'low',
    soc2: {
      present: true,
      reportType: 'type2',
      periodStart: '2026-02-01',
      periodEnd: '2026-07-30',
      opinion: 'unmodified',
    },
  });
  assert.equal(low.summary.blockers, 0);
  assert.equal(low.summary.warnings, 0);

  const nonMatOld = evaluateFreshness({
    asOfDate: '2026-12-27',
    materialityTier: 'standard',
    soc2: {
      present: true,
      reportType: 'type2',
      periodEnd: '2025-10-01',
      opinion: 'unmodified',
    },
  });
  assert.equal(nonMatOld.findings.find((f) => f.finding_id === 'SOC2-PERIOD-01')?.severity, 'warning');
});

test('freshness: ISO 27001:2013 past 2025-10-31 is blocker, and pentest rules catch scan, age, and unverified criticals', () => {
  const res = evaluateFreshness({
    asOfDate: '2026-12-28',
    materialityTier: 'material',
    iso27001: { present: true, edition: '2013', expiryDate: '2027-06-01' },
    pentest: {
      present: true,
      methodology: 'vulnerability_scan',
      testDate: '2025-09-01',
      openCriticalCount: 1,
      openHighCount: 2,
      retestVerified: false,
    },
  });
  const byId = new Map(res.findings.map((f) => [f.finding_id, f.severity]));
  assert.equal(byId.get('ISO27001-EDITION-01'), 'blocker');
  assert.equal(byId.get('PENTEST-TYPE-01'), 'blocker');
  assert.equal(byId.get('PENTEST-AGE-01'), 'blocker');
  assert.equal(byId.get('PENTEST-OPEN-01'), 'blocker');

  const clean = evaluateFreshness({
    asOfDate: '2026-12-28',
    materialityTier: 'standard',
    pentest: {
      present: true,
      methodology: 'pentest',
      testDate: '2026-01-15',
      openCriticalCount: 0,
      openHighCount: 1,
      retestVerified: true,
    },
  });
  assert.equal(clean.summary.blockers, 0);
  assert.equal(clean.summary.warnings, 0);

  const stdUnverifiedHigh = evaluateFreshness({
    asOfDate: '2026-12-28',
    materialityTier: 'standard',
    pentest: {
      present: true,
      methodology: 'pentest',
      testDate: '2026-06-01',
      openCriticalCount: 0,
      openHighCount: 1,
      retestVerified: false,
    },
  });
  assert.equal(stdUnverifiedHigh.findings.find((f) => f.finding_id === 'PENTEST-OPEN-01')?.severity, 'blocker');

  const low20Months = evaluateFreshness({
    asOfDate: '2026-12-28',
    materialityTier: 'low',
    pentest: {
      present: true,
      methodology: 'pentest',
      testDate: '2025-04-28',
    },
  });
  assert.equal(low20Months.summary.blockers, 0);
  assert.equal(low20Months.summary.warnings, 0);

  const low25Months = evaluateFreshness({
    asOfDate: '2026-12-28',
    materialityTier: 'low',
    pentest: {
      present: true,
      methodology: 'pentest',
      testDate: '2024-11-28',
    },
  });
  assert.equal(low25Months.findings.find((f) => f.finding_id === 'PENTEST-AGE-01')?.severity, 'warning');
});

test('freshness: validates iso27001.issueDate, bridgeLetter.signedDate, and bridge letter inside gap ceiling', () => {
  const res = evaluateFreshness({
    asOfDate: '2026-12-27',
    materialityTier: 'standard',
    iso27001: {
      present: true,
      edition: '2022',
      issueDate: '2027-01-10',
      expiryDate: '2026-12-31',
    },
    soc2: {
      present: true,
      reportType: 'type2',
      periodEnd: '2026-10-01', // 87 days before asOfDate (<= 180d ceiling)
      opinion: 'unmodified',
      bridgeLetter: {
        coveredFrom: '2026-10-02',
        coveredTo: '2026-12-27',
        signedDate: '2026-09-30',
        signedByManagement: false,
      },
    },
  });
  const byId = new Map(res.findings.map((f) => [f.finding_id, f.severity]));
  assert.equal(byId.get('ISO27001-ISSUE-02'), 'blocker');
  assert.equal(byId.get('ISO27001-ISSUE-03'), 'blocker');
  assert.equal(byId.get('SOC2-BRIDGE-04'), 'warning');
  assert.equal(byId.get('SOC2-BRIDGE-07'), 'blocker');

  const earlySign = evaluateFreshness({
    asOfDate: '2026-12-27',
    materialityTier: 'standard',
    soc2: {
      present: true,
      reportType: 'type2',
      periodEnd: '2026-10-01',
      opinion: 'unmodified',
      bridgeLetter: {
        coveredFrom: '2026-10-02',
        coveredTo: '2026-12-27',
        signedDate: '2026-12-20',
        signedByManagement: true,
      },
    },
  });
  assert.equal(earlySign.findings.find((f) => f.finding_id === 'SOC2-BRIDGE-08')?.severity, 'info');

  const invalidAndFuture = evaluateFreshness({
    asOfDate: '2026-12-27',
    iso27001: { present: true, edition: '2022', issueDate: '2026-13-01', expiryDate: '2028-01-01' },
    soc2: {
      present: true,
      reportType: 'type2',
      periodEnd: '2026-10-01',
      opinion: 'unmodified',
      bridgeLetter: {
        coveredFrom: '2026-10-02',
        coveredTo: '2026-12-27',
        signedDate: '2027-01-05',
      },
    },
  });
  const invMap = new Map(invalidAndFuture.findings.map((f) => [f.finding_id, f.severity]));
  assert.equal(invMap.get('ISO27001-ISSUE-01'), 'warning');
  assert.equal(invMap.get('SOC2-BRIDGE-06'), 'blocker');
});

test('citations: verified, wrong_page, not_found, and normalised soft-hyphen/smart-quote match', () => {
  const pages = [
    { page: 1, text: 'Independent Service Auditor\u2019s Report. Period ended 30 Sep\u00ADtember 2026.' },
    { page: 2, text: 'Two terminated engineers retained production access for 31 days.' },
  ];
  const exact = verifyCitations(
    'soc2-sample',
    pages,
    [
      { id: 'c1', quote: 'retained production access', citedPage: 2 },
      { id: 'c2', quote: 'retained production access', citedPage: 1 },
      { id: 'c3', quote: 'zero exceptions noted', citedPage: 2 },
    ],
    'exact'
  );
  assert.equal(exact.results[0].status, 'verified');
  assert.equal(exact.results[1].status, 'wrong_page');
  assert.deepEqual(exact.results[1].actualPages, [2]);
  assert.equal(exact.results[2].status, 'not_found');
  assert.equal('sha256' in exact, false);
  assert.equal('byteLength' in exact, false);

  const norm = verifyCitations(
    'soc2-sample',
    pages,
    [{ id: 'c4', quote: "Auditor's Report. Period ended 30 September 2026.", citedPage: 1 }],
    'normalised'
  );
  assert.equal(norm.results[0].status, 'verified');
  assert.equal('warnings' in norm, false);
});

test('citations: normalised mode folds ligatures, Unicode hyphens, digit line breaks, mixed hyphen wraps, and dynamic PUA sentinel', () => {
  const pages = [
    {
      page: 1,
      text:
        '\uE000 The of\uFB01ce \uFB02ow relies on sub\u2010\nprocessor\u200B monitoring, sub\u2011processor audits, ' +
        'ISO/IEC 27001-\n2022 certifi-\ncate scope, and CC6-\n1 re-\n\u00E9valuation.',
    },
  ];
  const exact = verifyCitations(
    'pdf-norm',
    pages,
    [{ id: 'c1', quote: 'office flow relies on subprocessor monitoring', citedPage: 1 }],
    'exact'
  );
  assert.equal(exact.results[0].status, 'not_found');

  const norm = verifyCitations(
    'pdf-norm',
    pages,
    [
      { id: 'c1', quote: 'office flow relies on subprocessor monitoring', citedPage: 1 },
      { id: 'c2', quote: 'relies on sub-processor monitoring, sub-processor audits', citedPage: 1 },
      { id: 'c3', quote: 'ISO/IEC 27001-2022 certificate scope, and CC6-1 re-évaluation.', citedPage: 1 },
      { id: 'c4', quote: 'sub-processor audits, ISO/IEC 27001-2022 certificate scope', citedPage: 1 },
      { id: 'c5', quote: 'CC6-1 reévaluation.', citedPage: 1 },
    ],
    'normalised',
    ['Sample warning'],
    { sha256: 'a'.repeat(64), byteLength: 1234 }
  );
  assert.equal(norm.summary.verified, 5);
  assert.deepEqual(norm.warnings, ['Sample warning']);
  assert.equal(norm.sha256, 'a'.repeat(64));
  assert.equal(norm.byteLength, 1234);
});

test('report: deterministic sorting and CSV formula guard', () => {
  const csv = formatValidationReport({
    format: 'csv',
    metadata: {
      supplier: 'Test Co',
      checklistVersion: '0.1.0',
      rulesVersion: '0.1.0',
      generatedAt: '2026-12-27T00:00:00Z',
    },
    findings: [
      {
        finding_id: 'W-1',
        severity: 'warning',
        checklist_item: 'Check',
        document: 'SOC 2',
        page: 2,
        evidence: '=SUM(A1:A2)',
        action: 'Review',
        owner: 'TPRM',
        due_date: null,
        status: 'open',
      },
      {
        finding_id: 'B-1',
        severity: 'blocker',
        checklist_item: 'Missing',
        document: 'DPA',
        page: null,
        evidence: null,
        action: 'Request',
        owner: 'Legal',
        due_date: null,
        status: 'open',
      },
    ],
  });
  const lines = csv.trim().split('\n');
  assert.equal(lines[0], 'finding_id,severity,checklist_item,document,page,evidence,action,owner,due_date,status');
  assert.ok(lines[1].startsWith('B-1,blocker'));
  assert.ok(lines[2].includes("'=SUM(A1:A2)"));
});

test('report: markdown omits empty Inventory table and labels Workflow / checklist version', () => {
  const mdWithoutInventory = formatValidationReport({
    format: 'markdown',
    metadata: {
      supplier: 'Acme Ltd',
      checklistVersion: '0.2.0',
      rulesVersion: '0.2.0',
      generatedAt: '2026-12-28T00:00:00Z',
    },
    findings: [],
  });
  assert.equal(mdWithoutInventory.includes('## Inventory'), false);
  assert.ok(mdWithoutInventory.includes('- Workflow / checklist version: 0.2.0'));

  const mdWithInventory = formatValidationReport({
    format: 'markdown',
    metadata: {
      supplier: 'Acme Ltd',
      checklistVersion: '0.2.0',
      rulesVersion: '0.2.0',
      generatedAt: '2026-12-28T00:00:00Z',
    },
    findings: [],
    inventory: [{ document: 'soc2.pdf', type: 'SOC 2 Type II', date: '2026-11-01', status: 'reviewed' }],
  });
  assert.ok(mdWithInventory.includes('## Inventory'));
  assert.ok(mdWithInventory.includes('| soc2.pdf | SOC 2 Type II | 2026-11-01 | — | reviewed |'));
});
