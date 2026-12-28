import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateFreshness } from '../src/rules/freshness.js';
import { isValidLeiMod97, validateRoiPackage } from '../src/rules/roi.js';
import { verifyCitations } from '../src/rules/citations.js';
import { formatValidationReport } from '../src/rules/report.js';

// Known valid ISO 17442 LEI (GLEIF test example: Apple Inc. / standard MOD 97-10 = 1)
const VALID_LEI_1 = 'HWUPKR0MPOU8FGXBT394';
const VALID_LEI_2 = '5493001KJTIIGC8Y1R12';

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
});

test('roi: LEI MOD 97-10 rejects dummy and bad checksum', () => {
  assert.equal(isValidLeiMod97(VALID_LEI_1), true);
  assert.equal(isValidLeiMod97(VALID_LEI_2), true);
  assert.equal(isValidLeiMod97('9999999DUMMY99999999'), false);
  assert.equal(isValidLeiMod97('HWUPKR0MPOU8FGXBT395'), false);
  assert.equal(isValidLeiMod97('SHORT'), false);
});

test('roi: DORA clean package passes with zero blockers', () => {
  const res = validateRoiPackage({
    framework: 'dora-2024-2956',
    tables: {
      'B_01.01': { format: 'csv', content: `B_01.01.0010\n${VALID_LEI_1}` },
      'B_02.01': {
        format: 'csv',
        content: 'B_02.01.0010,B_02.01.0020,B_02.01.0030,B_02.01.0040,B_02.01.0050\nCTR-001,Standalone,,EUR,120000',
      },
      'B_02.02': {
        format: 'csv',
        content: `B_02.02.0010,B_02.02.0020,B_02.02.0030,B_02.02.0040,B_02.02.0060,B_02.02.0070,B_02.02.0080\nCTR-001,${VALID_LEI_1},${VALID_LEI_2},LEI,S01,2026-01-01,2028-12-31`,
      },
      'B_05.01': {
        format: 'csv',
        content: `B_05.01.0010,B_05.01.0020,B_05.01.0030\n${VALID_LEI_2},LEI,\nSUB-001,EUID,`,
      },
      'B_05.02': {
        format: 'csv',
        content: `B_05.02.0010,B_05.02.0020,B_05.02.0030,B_05.02.0040,B_05.02.0050,B_05.02.0060,B_05.02.0070\nCTR-001,S01,${VALID_LEI_2},LEI,1,,\nCTR-001,S01,SUB-001,EUID,2,${VALID_LEI_2},LEI`,
      },
      'B_06.01': {
        format: 'csv',
        content: `B_06.01.0010,B_06.01.0020,B_06.01.0030,B_06.01.0040,B_06.01.0050,B_06.01.0060,B_06.01.0070,B_06.01.0080\nF1,Payment,Clearing,${VALID_LEI_1},yes,Core IBS,2026-06-01,2h`,
      },
      'B_07.01': {
        format: 'csv',
        content: `B_07.01.0010,B_07.01.0020,B_07.01.0030,B_07.01.0040,B_07.01.0050,B_07.01.0060,B_07.01.0070,B_07.01.0080,B_07.01.0090\nCTR-001,${VALID_LEI_2},LEI,S01,Low,Specialist,2026-09-01,Yes,Difficult`,
      },
    },
  });
  assert.equal(res.summary.blockers, 0);
});

test('roi: DORA catches 805 blank/placeholder, 807 broken FK, bad currency, bad FN ID, broken rank chain', () => {
  const res = validateRoiPackage({
    framework: 'dora-2024-2956',
    tables: {
      'B_01.01': { format: 'csv', content: 'B_01.01.0010\n9999999DUMMY99999999' },
      'B_02.01': {
        format: 'csv',
        content:
          'B_02.01.0010,B_02.01.0020,B_02.01.0030,B_02.01.0040,B_02.01.0050\nCTR-001,Standalone,,€,1000\nCTR-001,Standalone,,EUR,2000',
      },
      'B_02.02': {
        format: 'csv',
        content: `B_02.02.0010,B_02.02.0020,B_02.02.0030,B_02.02.0040,B_02.02.0060,B_02.02.0070,B_02.02.0080\nCTR-999,BADLEI,MISSING,LEI,n/a,2026-05-01,2026-01-01`,
      },
      'B_05.01': { format: 'csv', content: `B_05.01.0010,B_05.01.0020\n${VALID_LEI_2},LEI` },
      'B_05.02': {
        format: 'csv',
        content:
          'B_05.02.0010,B_05.02.0020,B_05.02.0030,B_05.02.0040,B_05.02.0050,B_05.02.0060,B_05.02.0070\nCTR-001,S01,SUB-001,EUID,2,MISSING,LEI',
      },
      'B_06.01': {
        format: 'csv',
        content: `B_06.01.0010,B_06.01.0020,B_06.01.0030,B_06.01.0040,B_06.01.0050,B_06.01.0060,B_06.01.0070\nBAD1,Pay,Clearing,${VALID_LEI_1},yes,Reason,2026-01-01`,
      },
    },
  });
  const ids = res.findings.map((f) => f.finding_id);
  assert.ok(ids.some((id) => id.startsWith('ROI-LEI-B0101')));
  assert.ok(ids.some((id) => id.startsWith('ROI-CUR-B0201')));
  assert.ok(ids.some((id) => id.startsWith('ROI-PK-DUP-B_02.01')));
  assert.ok(ids.some((id) => id.startsWith('ROI-807-B_02.02')));
  assert.ok(ids.some((id) => id.startsWith('ROI-LEI-B0202')));
  assert.ok(ids.some((id) => id.startsWith('ROI-805-B_02.02')));
  assert.ok(ids.some((id) => id.startsWith('ROI-DATE-B0202-ORDER')));
  assert.ok(ids.some((id) => id.startsWith('ROI-CHAIN-ROOT')));
  assert.ok(ids.some((id) => id.startsWith('ROI-FNID-B0601')));
});

test('roi: UK MTP logical baseline validates FRN and ISO country', () => {
  const res = validateRoiPackage({
    framework: 'uk-mtp-ps26-2-ps7-26',
    tables: {
      register: {
        format: 'json',
        content: JSON.stringify([
          {
            firm_frn: 'ABC99999',
            arrangement_id: 'MTP-1',
            provider_name: 'Cloud Co',
            provider_country: 'UK',
            service_category: 'Cloud',
            ibs_link: 'IBS-01',
            materiality_rationale: 'Core payment rail',
            start_date: '2026-01-01',
          },
        ]),
      },
    },
  });
  assert.ok(res.findings.some((f) => f.finding_id.startsWith('UK-MTP-FRN')));
  assert.ok(res.findings.some((f) => f.finding_id.startsWith('UK-MTP-COUNTRY')));
  assert.ok(res.limits.some((l) => l.includes('Appendix 6')));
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

  const norm = verifyCitations(
    'soc2-sample',
    pages,
    [{ id: 'c4', quote: "Auditor's Report. Period ended 30 September 2026.", citedPage: 1 }],
    'normalised'
  );
  assert.equal(norm.results[0].status, 'verified');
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
