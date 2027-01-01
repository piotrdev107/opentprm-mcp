import type { CanonicalFinding } from '../types.js';

export interface FreshnessPolicy {
  maxSoc2AgeMonths: number;
  isoExpiryWarningDays: number;
  maxBridgeLetterDays: number;
  nonMaterialMaxGapDays: number;
  requiredIsoEdition: string;
  maxDpaAgeMonths: number;
  maxSubprocessorAgeMonths: number;
  maxPentestAgeMonths: number;
  nonMaterialMaxPentestAgeMonths: number;
  lowRiskMaxPentestAgeMonths: number;
}

export const DEFAULT_FRESHNESS_POLICY: FreshnessPolicy = {
  maxSoc2AgeMonths: 12,
  isoExpiryWarningDays: 60,
  maxBridgeLetterDays: 90,
  nonMaterialMaxGapDays: 180,
  requiredIsoEdition: '2022',
  maxDpaAgeMonths: 12,
  maxSubprocessorAgeMonths: 12,
  maxPentestAgeMonths: 12,
  nonMaterialMaxPentestAgeMonths: 18,
  lowRiskMaxPentestAgeMonths: 24,
};

export interface ArtefactFreshnessInput {
  asOfDate: string;
  materialityTier?: 'material' | 'standard' | 'low';
  operatesFinancialControls?: boolean;
  iso27001?: {
    present: boolean;
    edition?: string;
    issueDate?: string;
    expiryDate?: string;
  };
  soc2?: {
    present: boolean;
    reportType?: 'type2' | 'type1' | 'soc3' | 'soc1' | 'other';
    periodStart?: string;
    periodEnd?: string;
    priorPeriodEnd?: string;
    issueDate?: string;
    opinion?: 'unmodified' | 'unqualified' | 'qualified' | 'adverse' | 'disclaimer' | 'unknown';
    bridgeLetter?: {
      coveredFrom?: string;
      coveredTo?: string;
      signedDate?: string;
      signedByManagement?: boolean;
    };
  };
  dpa?: {
    present: boolean;
    signed?: boolean;
    signedDate?: string;
    updatedDate?: string;
    subprocessorsListed?: string[];
  };
  subprocessors?: {
    present: boolean;
    dated?: string;
    entries?: string[];
  };
  pentest?: {
    present: boolean;
    methodology?: 'pentest' | 'vulnerability_scan' | 'unknown';
    testDate?: string;
    openCriticalCount?: number;
    openHighCount?: number;
    retestVerified?: boolean;
  };
  policy?: Partial<FreshnessPolicy>;
}

export interface FreshnessResult {
  asOfDate: string;
  policy: FreshnessPolicy;
  summary: { blockers: number; warnings: number; info: number };
  findings: CanonicalFinding[];
  unknowns: string[];
  decisionOwner: string;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MS_PER_DAY = 86_400_000;

export function parseIsoDateUtc(value: string): Date | null {
  if (!ISO_DATE_RE.test(value)) return null;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return dt;
}

function diffDays(later: Date, earlier: Date): number {
  return Math.round((later.getTime() - earlier.getTime()) / MS_PER_DAY);
}

function subtractMonths(date: Date, months: number): Date {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() - months;
  const day = date.getUTCDate();
  const targetFirst = new Date(Date.UTC(year, month, 1));
  const lastDayOfTargetMonth = new Date(
    Date.UTC(targetFirst.getUTCFullYear(), targetFirst.getUTCMonth() + 1, 0)
  ).getUTCDate();
  return new Date(
    Date.UTC(targetFirst.getUTCFullYear(), targetFirst.getUTCMonth(), Math.min(day, lastDayOfTargetMonth))
  );
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * MS_PER_DAY);
}

function normaliseName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

function makeFinding(
  partial: Omit<CanonicalFinding, 'owner' | 'due_date' | 'status'> & { owner?: string }
): CanonicalFinding {
  return {
    ...partial,
    owner: partial.owner ?? 'Third-Party Risk Lead',
    due_date: null,
    status: 'open',
  };
}

export function evaluateFreshness(input: ArtefactFreshnessInput): FreshnessResult {
  const policy: FreshnessPolicy = { ...DEFAULT_FRESHNESS_POLICY, ...(input.policy ?? {}) };
  const findings: CanonicalFinding[] = [];
  const unknowns: string[] = [];

  const asOf = parseIsoDateUtc(input.asOfDate);
  if (!asOf) {
    throw new Error(`Invalid asOfDate "${input.asOfDate}". Expected ISO YYYY-MM-DD.`);
  }

  // ISO 27001 checks
  if (input.iso27001) {
    const iso = input.iso27001;
    if (!iso.present) {
      findings.push(
        makeFinding({
          finding_id: 'ISO27001-MISSING-01',
          severity: 'blocker',
          checklist_item: 'ISO/IEC 27001 certificate present',
          document: 'ISO 27001',
          page: null,
          evidence: null,
          action: 'Request current ISO/IEC 27001:2022 certificate.',
        })
      );
    } else {
      if (iso.edition && iso.edition !== policy.requiredIsoEdition) {
        const iso2013Cutoff = parseIsoDateUtc('2025-10-31');
        const pastCutoff = Boolean(iso2013Cutoff && asOf.getTime() > iso2013Cutoff.getTime());
        findings.push(
          makeFinding({
            finding_id: 'ISO27001-EDITION-01',
            severity: pastCutoff ? 'blocker' : 'warning',
            checklist_item: 'ISO/IEC 27001 edition current',
            document: 'ISO 27001',
            page: 1,
            evidence: `Edition ${iso.edition}`,
            action: pastCutoff
              ? `ISO/IEC 27001:2013 transition closed on 2025-10-31 (IAF MD 26). Request a valid ISO/IEC 27001:${policy.requiredIsoEdition} certificate.`
              : `Confirm transition plan to ISO/IEC 27001:${policy.requiredIsoEdition}.`,
          })
        );
      }
      const isoExpiry = iso.expiryDate ? parseIsoDateUtc(iso.expiryDate) : null;
      if (iso.issueDate) {
        const issue = parseIsoDateUtc(iso.issueDate);
        if (!issue) {
          findings.push(
            makeFinding({
              finding_id: 'ISO27001-ISSUE-01',
              severity: 'warning',
              checklist_item: 'ISO/IEC 27001 issue date format',
              document: 'ISO 27001',
              page: 1,
              evidence: iso.issueDate,
              action: 'Provide valid ISO YYYY-MM-DD issue date.',
            })
          );
        } else {
          if (issue.getTime() > asOf.getTime()) {
            findings.push(
              makeFinding({
                finding_id: 'ISO27001-ISSUE-02',
                severity: 'blocker',
                checklist_item: 'ISO/IEC 27001 issueDate <= asOfDate',
                document: 'ISO 27001',
                page: 1,
                evidence: `issueDate ${iso.issueDate} is after asOfDate ${input.asOfDate}`,
                action: 'Verify certificate issue date against the signed certificate and accredited CB registry.',
              })
            );
          }
          if (isoExpiry && issue.getTime() > isoExpiry.getTime()) {
            findings.push(
              makeFinding({
                finding_id: 'ISO27001-ISSUE-03',
                severity: 'blocker',
                checklist_item: 'ISO/IEC 27001 issueDate <= expiryDate',
                document: 'ISO 27001',
                page: 1,
                evidence: `issueDate ${iso.issueDate} is after expiryDate ${iso.expiryDate}`,
                action: 'Verify certificate issue and expiry dates against the original certificate.',
              })
            );
          }
        }
      }
      if (!iso.expiryDate) {
        unknowns.push('ISO 27001 expiryDate not provided.');
        findings.push(
          makeFinding({
            finding_id: 'ISO27001-DATE-01',
            severity: 'warning',
            checklist_item: 'ISO/IEC 27001 expiry date readable',
            document: 'ISO 27001',
            page: 1,
            evidence: null,
            action: 'Extract certificate expiry date in ISO YYYY-MM-DD format.',
          })
        );
      } else {
        if (!isoExpiry) {
          findings.push(
            makeFinding({
              finding_id: 'ISO27001-DATE-02',
              severity: 'warning',
              checklist_item: 'ISO/IEC 27001 expiry date format',
              document: 'ISO 27001',
              page: 1,
              evidence: iso.expiryDate,
              action: 'Provide valid ISO YYYY-MM-DD expiry date.',
            })
          );
        } else {
          const daysRemaining = diffDays(isoExpiry, asOf);
          if (daysRemaining < 0) {
            findings.push(
              makeFinding({
                finding_id: 'ISO27001-EXPIRY-01',
                severity: 'blocker',
                checklist_item: 'ISO/IEC 27001 certificate valid on review date',
                document: 'ISO 27001',
                page: 1,
                evidence: `Expired ${iso.expiryDate} (${Math.abs(daysRemaining)} days before ${input.asOfDate})`,
                action: 'Request renewed certificate and surveillance audit summary.',
              })
            );
          } else if (daysRemaining <= policy.isoExpiryWarningDays) {
            findings.push(
              makeFinding({
                finding_id: 'ISO27001-EXPIRY-02',
                severity: 'warning',
                checklist_item: 'ISO/IEC 27001 renewal window',
                document: 'ISO 27001',
                page: 1,
                evidence: `Expires ${iso.expiryDate} (${daysRemaining} days remaining)`,
                action: 'Request recertification schedule ahead of expiry.',
              })
            );
          }
        }
      }
    }
  }

  // SOC 2 checks
  if (input.soc2) {
    const s = input.soc2;
    if (!s.present) {
      findings.push(
        makeFinding({
          finding_id: 'SOC2-MISSING-01',
          severity: 'blocker',
          checklist_item: 'SOC 2 Type II report present',
          document: 'SOC 2',
          page: null,
          evidence: null,
          action: 'Request restricted-use SOC 2 Type II report under NDA.',
        })
      );
    } else {
      if (s.reportType && s.reportType !== 'type2') {
        findings.push(
          makeFinding({
            finding_id: 'SOC2-TYPE-01',
            severity: 'blocker',
            checklist_item: 'SOC 2 report type is Type II',
            document: 'SOC 2',
            page: 1,
            evidence: `Supplied reportType: ${s.reportType}`,
            action: 'Stop reliance on non-Type-II artefact and request a SOC 2 Type II report.',
          })
        );
      }

      if (s.opinion === 'adverse' || s.opinion === 'disclaimer') {
        findings.push(
          makeFinding({
            finding_id: 'SOC2-OPINION-01',
            severity: 'blocker',
            checklist_item: 'SOC 2 auditor opinion acceptable',
            document: 'SOC 2',
            page: 1,
            evidence: `Opinion: ${s.opinion}`,
            action: 'Halt reliance on the report and escalate to the named decision owner.',
          })
        );
      } else if (s.opinion === 'qualified') {
        findings.push(
          makeFinding({
            finding_id: 'SOC2-OPINION-02',
            severity: 'warning',
            checklist_item: 'SOC 2 auditor opinion unmodified',
            document: 'SOC 2',
            page: 1,
            evidence: 'Opinion: qualified',
            action: 'Read Basis for Qualified Opinion verbatim and confirm impact on contracted service.',
          })
        );
      }

      const periodStart = s.periodStart ? parseIsoDateUtc(s.periodStart) : null;
      const periodEnd = s.periodEnd ? parseIsoDateUtc(s.periodEnd) : null;
      const priorPeriodEnd = s.priorPeriodEnd ? parseIsoDateUtc(s.priorPeriodEnd) : null;
      const issueDate = s.issueDate ? parseIsoDateUtc(s.issueDate) : null;
      const materialityTier = input.materialityTier ?? 'standard';
      const strictTier = materialityTier === 'material' || Boolean(input.operatesFinancialControls);
      const effectiveGapCeiling = strictTier ? policy.maxBridgeLetterDays : policy.nonMaterialMaxGapDays;

      if (s.periodEnd && !periodEnd) {
        findings.push(
          makeFinding({
            finding_id: 'SOC2-DATE-01',
            severity: 'warning',
            checklist_item: 'SOC 2 periodEnd date valid',
            document: 'SOC 2',
            page: 1,
            evidence: s.periodEnd,
            action: 'Provide valid ISO YYYY-MM-DD periodEnd date.',
          })
        );
      }
      if (periodEnd && issueDate && periodEnd.getTime() > issueDate.getTime()) {
        findings.push(
          makeFinding({
            finding_id: 'SOC2-DATE-02',
            severity: 'blocker',
            checklist_item: 'SOC 2 periodEnd <= issueDate',
            document: 'SOC 2',
            page: 1,
            evidence: `periodEnd ${s.periodEnd} is after issueDate ${s.issueDate}`,
            action: 'Verify report dates against original signed auditor letter.',
          })
        );
      }
      if (periodStart && periodEnd) {
        const windowDays = diffDays(periodEnd, periodStart) + 1;
        if (strictTier && windowDays < 330) {
          findings.push(
            makeFinding({
              finding_id: 'SOC2-WINDOW-01',
              severity: 'warning',
              checklist_item: 'SOC 2 observation window covers ~12 months for material/financial-control supplier',
              document: 'SOC 2',
              page: 1,
              evidence: `Observation window is ${windowDays} days (${s.periodStart} to ${s.periodEnd})`,
              action: 'Check whether periodic controls (quarterly reviews, annual DR tests) ran inside this window.',
            })
          );
        } else if (!strictTier && materialityTier === 'standard' && windowDays < 165) {
          findings.push(
            makeFinding({
              finding_id: 'SOC2-WINDOW-01',
              severity: 'warning',
              checklist_item: 'SOC 2 observation window covers >= 6 months',
              document: 'SOC 2',
              page: 1,
              evidence: `Observation window is ${windowDays} days (${s.periodStart} to ${s.periodEnd})`,
              action: 'Confirm whether a short first-time window is acceptable for this supplier tier.',
            })
          );
        }
      }
      if (priorPeriodEnd && periodStart) {
        const continuityGap = diffDays(periodStart, priorPeriodEnd) - 1;
        if (continuityGap > 0) {
          findings.push(
            makeFinding({
              finding_id: 'SOC2-CONT-01',
              severity: 'warning',
              checklist_item: 'SOC 2 year-on-year rolling continuity',
              document: 'SOC 2',
              page: 1,
              evidence: `${continuityGap}-day unexamined gap between prior periodEnd ${s.priorPeriodEnd} and current periodStart ${s.periodStart}`,
              action:
                'Confirm no material incidents or changes occurred during the historical gap; a current bridge letter cannot retroactively test it.',
            })
          );
        }
      }

      if (!periodEnd) {
        unknowns.push('SOC 2 periodEnd date not provided.');
      } else {
        const ageCutoff = subtractMonths(asOf, policy.maxSoc2AgeMonths);
        const gapDays = diffDays(asOf, periodEnd);

        if (periodEnd.getTime() < ageCutoff.getTime()) {
          findings.push(
            makeFinding({
              finding_id: 'SOC2-PERIOD-01',
              severity: strictTier ? 'blocker' : 'warning',
              checklist_item: `SOC 2 period ended within ${policy.maxSoc2AgeMonths} months`,
              document: 'SOC 2',
              page: 1,
              evidence: `periodEnd ${s.periodEnd} (${gapDays} days before ${input.asOfDate}; tier=${materialityTier})`,
              action: 'Request current SOC 2 Type II report; bridge letters cannot cure a report older than 12 months.',
            })
          );
        } else if (gapDays > effectiveGapCeiling && !s.bridgeLetter) {
          findings.push(
            makeFinding({
              finding_id: 'SOC2-BRIDGE-01',
              severity: strictTier ? 'blocker' : 'warning',
              checklist_item: `SOC 2 gap <= ${effectiveGapCeiling} days or covered by bridge letter`,
              document: 'SOC 2',
              page: 1,
              evidence: `${gapDays} days since periodEnd ${s.periodEnd} with no bridge letter (tier=${materialityTier})`,
              action: 'Request a management-signed bridge letter covering the gap period.',
            })
          );
        }
      }

      if (s.bridgeLetter) {
        const bl = s.bridgeLetter;
        const from = bl.coveredFrom ? parseIsoDateUtc(bl.coveredFrom) : null;
        const to = bl.coveredTo ? parseIsoDateUtc(bl.coveredTo) : null;
        const spanDays = from && to ? diffDays(to, from) + 1 : null;

        if (periodEnd) {
          const expectedStart = addDays(periodEnd, 1);
          const contiguous = Boolean(
            from && to && from.getTime() <= expectedStart.getTime() && to.getTime() >= asOf.getTime()
          );
          if (!contiguous) {
            findings.push(
              makeFinding({
                finding_id: 'SOC2-BRIDGE-02',
                severity: 'warning',
                checklist_item: 'Bridge letter covers gap contiguously',
                document: 'Bridge Letter',
                page: 1,
                evidence: `Expected ${expectedStart.toISOString().slice(0, 10)}..${input.asOfDate}, got ${bl.coveredFrom ?? 'null'}..${bl.coveredTo ?? 'null'}`,
                action: 'Request updated bridge letter closing the uncovered date gap.',
              })
            );
          }
        }
        if (spanDays !== null && spanDays > policy.maxBridgeLetterDays) {
          findings.push(
            makeFinding({
              finding_id: 'SOC2-BRIDGE-03',
              severity: 'warning',
              checklist_item: `Bridge letter duration <= ${policy.maxBridgeLetterDays} days`,
              document: 'Bridge Letter',
              page: 1,
              evidence: `Bridge letter spans ${spanDays} days (zero independent audit assurance)`,
              action: 'Request updated SOC 2 Type II report rather than relying on an extended bridge letter.',
            })
          );
        }
        if (bl.signedByManagement === false) {
          findings.push(
            makeFinding({
              finding_id: 'SOC2-BRIDGE-04',
              severity: 'warning',
              checklist_item: 'Bridge letter signed by management',
              document: 'Bridge Letter',
              page: 1,
              evidence: 'signedByManagement is false',
              action: 'Confirm an authorised officer of the supplier signed the bridge letter.',
            })
          );
        }
        if (bl.signedDate) {
          const signed = parseIsoDateUtc(bl.signedDate);
          if (!signed) {
            findings.push(
              makeFinding({
                finding_id: 'SOC2-BRIDGE-05',
                severity: 'warning',
                checklist_item: 'Bridge letter signed date format',
                document: 'Bridge Letter',
                page: 1,
                evidence: bl.signedDate,
                action: 'Provide valid ISO YYYY-MM-DD signedDate.',
              })
            );
          } else {
            if (signed.getTime() > asOf.getTime()) {
              findings.push(
                makeFinding({
                  finding_id: 'SOC2-BRIDGE-06',
                  severity: 'blocker',
                  checklist_item: 'Bridge letter signedDate <= asOfDate',
                  document: 'Bridge Letter',
                  page: 1,
                  evidence: `signedDate ${bl.signedDate} is after asOfDate ${input.asOfDate}`,
                  action: 'Verify bridge letter signature date against the signed letter.',
                })
              );
            }
            if (from && signed.getTime() < from.getTime()) {
              findings.push(
                makeFinding({
                  finding_id: 'SOC2-BRIDGE-07',
                  severity: 'blocker',
                  checklist_item: 'Bridge letter signedDate >= coveredFrom',
                  document: 'Bridge Letter',
                  page: 1,
                  evidence: `signedDate ${bl.signedDate} is before coveredFrom ${bl.coveredFrom}`,
                  action: 'Request a valid bridge letter signed on or after the start of the covered gap period.',
                })
              );
            } else if (to && signed.getTime() < to.getTime()) {
              findings.push(
                makeFinding({
                  finding_id: 'SOC2-BRIDGE-08',
                  severity: 'info',
                  checklist_item: 'Bridge letter signed on or after coveredTo',
                  document: 'Bridge Letter',
                  page: 1,
                  evidence: `signedDate ${bl.signedDate} is before coveredTo ${bl.coveredTo}`,
                  action:
                    'Note that the letter was signed before the end of the stated bridge window; confirm no subsequent material changes.',
                })
              );
            }
          }
        }
      }
    }
  }

  // DPA checks
  if (input.dpa) {
    const d = input.dpa;
    if (!d.present) {
      findings.push(
        makeFinding({
          finding_id: 'DPA-MISSING-01',
          severity: 'blocker',
          checklist_item: 'Signed DPA present',
          document: 'DPA',
          page: null,
          evidence: null,
          action: 'Request executed Data Processing Agreement.',
          owner: 'Legal Counsel / DPO',
        })
      );
    } else {
      if (d.signed === false) {
        findings.push(
          makeFinding({
            finding_id: 'DPA-UNSIGNED-01',
            severity: 'blocker',
            checklist_item: 'DPA executed by both parties',
            document: 'DPA',
            page: null,
            evidence: 'signed is false',
            action: 'Obtain countersigned DPA before processing personal data.',
            owner: 'Legal Counsel / DPO',
          })
        );
      }
      const dpaDateStr = d.updatedDate ?? d.signedDate;
      if (dpaDateStr) {
        const dpaDate = parseIsoDateUtc(dpaDateStr);
        if (dpaDate && dpaDate.getTime() < subtractMonths(asOf, policy.maxDpaAgeMonths).getTime()) {
          findings.push(
            makeFinding({
              finding_id: 'DPA-AGE-01',
              severity: 'warning',
              checklist_item: `DPA reviewed within ${policy.maxDpaAgeMonths} months`,
              document: 'DPA',
              page: null,
              evidence: `Last signed/updated ${dpaDateStr}`,
              action: 'Confirm DPA remains aligned with current processing and DORA Art. 30 requirements.',
              owner: 'Legal Counsel / DPO',
            })
          );
        }
      } else {
        unknowns.push('DPA signedDate/updatedDate not provided.');
      }
    }
  }

  // Subprocessors checks
  if (input.subprocessors) {
    const sub = input.subprocessors;
    if (sub.present && sub.dated) {
      const subDate = parseIsoDateUtc(sub.dated);
      if (subDate && subDate.getTime() < subtractMonths(asOf, policy.maxSubprocessorAgeMonths).getTime()) {
        findings.push(
          makeFinding({
            finding_id: 'SUBPROC-AGE-01',
            severity: 'warning',
            checklist_item: `Sub-processor list dated within ${policy.maxSubprocessorAgeMonths} months`,
            document: 'Sub-processor list',
            page: null,
            evidence: `Dated ${sub.dated}`,
            action: 'Request current dated sub-processor list.',
          })
        );
      }
    }

    if (input.dpa?.subprocessorsListed && sub.entries) {
      const dpaSet = new Set(input.dpa.subprocessorsListed.map(normaliseName).filter(Boolean));
      const listSet = new Set(sub.entries.map(normaliseName).filter(Boolean));
      const onlyInDpa = input.dpa.subprocessorsListed.filter((n) => !listSet.has(normaliseName(n)));
      const onlyInList = sub.entries.filter((n) => !dpaSet.has(normaliseName(n)));

      if (onlyInDpa.length > 0 || onlyInList.length > 0) {
        findings.push(
          makeFinding({
            finding_id: 'SUBPROC-DIFF-01',
            severity: 'warning',
            checklist_item: 'DPA and sub-processor list match',
            document: 'DPA / Sub-processor list',
            page: null,
            evidence: `Only in DPA: [${onlyInDpa.join(', ')}]; Only in list: [${onlyInList.join(', ')}]`,
            action: 'Reconcile sub-processor discrepancies and confirm advance notice obligations.',
          })
        );
      }
    }
  }

  // Penetration test checks
  if (input.pentest) {
    const pt = input.pentest;
    const materialityTier = input.materialityTier ?? 'standard';
    const strictTier = materialityTier === 'material' || Boolean(input.operatesFinancialControls);
    const maxAgeMonths = strictTier
      ? policy.maxPentestAgeMonths
      : materialityTier === 'low'
        ? policy.lowRiskMaxPentestAgeMonths
        : policy.nonMaterialMaxPentestAgeMonths;

    if (!pt.present) {
      findings.push(
        makeFinding({
          finding_id: 'PENTEST-MISSING-01',
          severity: strictTier ? 'blocker' : 'warning',
          checklist_item: 'Independent penetration test summary present',
          document: 'Penetration Test',
          page: null,
          evidence: null,
          action: 'Request a recent independent penetration test executive summary.',
        })
      );
    } else {
      if (pt.methodology === 'vulnerability_scan') {
        findings.push(
          makeFinding({
            finding_id: 'PENTEST-TYPE-01',
            severity: 'blocker',
            checklist_item: 'Manual independent penetration test (not automated vulnerability scan)',
            document: 'Penetration Test',
            page: 1,
            evidence: 'methodology: vulnerability_scan',
            action:
              'Reject automated vulnerability scan output as a pen-test substitute and request an independent manual penetration test.',
          })
        );
      }

      if (!pt.testDate) {
        unknowns.push('Penetration test testDate not provided.');
      } else {
        const testDate = parseIsoDateUtc(pt.testDate);
        if (!testDate) {
          findings.push(
            makeFinding({
              finding_id: 'PENTEST-DATE-01',
              severity: 'warning',
              checklist_item: 'Penetration test date format valid',
              document: 'Penetration Test',
              page: 1,
              evidence: pt.testDate,
              action: 'Provide valid ISO YYYY-MM-DD testDate.',
            })
          );
        } else if (testDate.getTime() < subtractMonths(asOf, maxAgeMonths).getTime()) {
          findings.push(
            makeFinding({
              finding_id: 'PENTEST-AGE-01',
              severity: strictTier ? 'blocker' : 'warning',
              checklist_item: `Penetration test completed within ${maxAgeMonths} months`,
              document: 'Penetration Test',
              page: 1,
              evidence: `testDate ${pt.testDate} exceeds ${maxAgeMonths}-month window for ${materialityTier} tier`,
              action: 'Request a current independent penetration test report covering the contracted service.',
            })
          );
        }
      }

      const openCritical = pt.openCriticalCount ?? 0;
      const openHigh = pt.openHighCount ?? 0;
      if ((openCritical > 0 || openHigh > 0) && pt.retestVerified !== true) {
        findings.push(
          makeFinding({
            finding_id: 'PENTEST-OPEN-01',
            severity: openCritical > 0 || materialityTier !== 'low' || strictTier ? 'blocker' : 'warning',
            checklist_item: 'Critical and High pen-test findings remediated and independently retested',
            document: 'Penetration Test',
            page: null,
            evidence: `Open Critical: ${openCritical}, Open High: ${openHigh}, retestVerified: ${String(pt.retestVerified ?? false)}`,
            action:
              'Obtain independent retest confirmation letter or documented decision-owner risk acceptance before go-live.',
          })
        );
      }
    }
  }

  const summary = {
    blockers: findings.filter((f) => f.severity === 'blocker').length,
    warnings: findings.filter((f) => f.severity === 'warning').length,
    info: findings.filter((f) => f.severity === 'info').length,
  };

  return {
    asOfDate: input.asOfDate,
    policy,
    summary,
    findings,
    unknowns,
    decisionOwner: 'Third-Party Risk Lead',
  };
}
