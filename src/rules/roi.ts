import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCsvObjects } from '../io/csv.js';
import type { CanonicalFinding } from '../types.js';
import { parseIsoDateUtc } from './freshness.js';

const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');

const ISO_COUNTRIES = new Set<string>(JSON.parse(readFileSync(path.join(DATA_DIR, 'iso-3166-1-alpha2.json'), 'utf8')));
const ISO_CURRENCIES = new Set<string>(JSON.parse(readFileSync(path.join(DATA_DIR, 'iso-4217.json'), 'utf8')));

interface ForeignKeyRule {
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
  optional?: boolean;
}

interface DoraRulePack {
  framework: string;
  rulePackVersion: string;
  templates: string[];
  mandatoryColumns: Record<string, string[]>;
  primaryKeys: Record<string, string[]>;
  foreignKeys: ForeignKeyRule[];
  limits: string[];
}

interface UkMtpRulePack {
  framework: string;
  rulePackVersion: string;
  effectiveDate: string;
  mandatoryFields: string[];
  limits: string[];
}

const DORA_PACK: DoraRulePack = JSON.parse(readFileSync(path.join(DATA_DIR, 'dora-2024-2956.json'), 'utf8'));
const UK_MTP_PACK: UkMtpRulePack = JSON.parse(readFileSync(path.join(DATA_DIR, 'uk-mtp-ps26-2-ps7-26.json'), 'utf8'));

const LEI_RE = /^[A-Z0-9]{18}[0-9]{2}$/;
const FUNCTION_ID_RE = /^F[1-9][0-9]*$/;
const UK_FRN_RE = /^\d{1,7}$/;
const PLACEHOLDERS = new Set(['n/a', 'na', 'not applicable', 'unknown', 'tbd', 'none', '-']);

export function isValidLeiMod97(lei: string): boolean {
  if (!LEI_RE.test(lei)) return false;
  if (/DUMMY/i.test(lei)) return false;
  if (/^([A-Z0-9])\1{19}$/.test(lei)) return false;
  let numeric = '';
  for (const ch of lei) {
    const code = ch.charCodeAt(0);
    if (code >= 48 && code <= 57) {
      numeric += ch;
    } else if (code >= 65 && code <= 90) {
      numeric += String(code - 55);
    } else {
      return false;
    }
  }
  let remainder = 0;
  for (let i = 0; i < numeric.length; i += 1) {
    remainder = (remainder * 10 + Number(numeric[i])) % 97;
  }
  return remainder === 1;
}

function isPlaceholder(value: string): boolean {
  return PLACEHOLDERS.has(value.trim().toLowerCase());
}

export interface TablePayload {
  format: 'csv' | 'json';
  content: string;
}

export interface ValidateRoiInput {
  framework: 'dora-2024-2956' | 'uk-mtp-ps26-2-ps7-26';
  tables: Record<string, TablePayload>;
}

export interface ValidateRoiResult {
  framework: string;
  rulePackVersion: string;
  summary: {
    tablesChecked: number;
    rowsChecked: number;
    blockers: number;
    warnings: number;
    info: number;
  };
  findings: CanonicalFinding[];
  unknowns: string[];
  limits: string[];
}

function parseTable(
  name: string,
  payload: TablePayload
): { headers: string[]; rows: Array<{ rowNumber: number; record: Record<string, string> }> } {
  if (payload.format === 'csv') {
    return parseCsvObjects(payload.content);
  }
  const parsed = JSON.parse(payload.content);
  if (!Array.isArray(parsed)) {
    throw new Error(`Table "${name}" JSON payload must be an array of row objects.`);
  }
  const headerSet = new Set<string>();
  const rows = parsed.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`Table "${name}" row ${idx + 1} must be an object.`);
    }
    const record: Record<string, string> = {};
    for (const [k, v] of Object.entries(item)) {
      headerSet.add(k);
      record[k] = v === null || v === undefined ? '' : String(v).trim();
    }
    return { rowNumber: idx + 1, record };
  });
  return { headers: [...headerSet], rows };
}

function makeFinding(
  id: string,
  severity: CanonicalFinding['severity'],
  item: string,
  doc: string,
  page: number | null,
  evidence: string | null,
  action: string
): CanonicalFinding {
  return {
    finding_id: id,
    severity,
    checklist_item: item,
    document: doc,
    page,
    evidence,
    action,
    owner: 'Third-Party Risk Lead',
    due_date: null,
    status: 'open',
  };
}

export function validateRoiPackage(input: ValidateRoiInput): ValidateRoiResult {
  const findings: CanonicalFinding[] = [];
  const unknowns: string[] = [];
  const parsedTables = new Map<
    string,
    { headers: string[]; rows: Array<{ rowNumber: number; record: Record<string, string> }> }
  >();

  let totalRows = 0;
  for (const [name, payload] of Object.entries(input.tables)) {
    const parsed = parseTable(name, payload);
    parsedTables.set(name, parsed);
    totalRows += parsed.rows.length;
  }

  if (input.framework === 'dora-2024-2956') {
    // 1. Mandatory columns and non-blank / placeholder checks
    for (const [tableName, requiredCols] of Object.entries(DORA_PACK.mandatoryColumns)) {
      const table = parsedTables.get(tableName);
      if (!table) {
        unknowns.push(`Template ${tableName} not supplied in package.`);
        continue;
      }
      for (const col of requiredCols) {
        if (!table.headers.includes(col)) {
          findings.push(
            makeFinding(
              `ROI-COL-${tableName}-${col}`,
              'blocker',
              `Mandatory column ${col} present`,
              tableName,
              1,
              null,
              `Add mandatory column ${col} to ${tableName}.`
            )
          );
        }
      }
      for (const row of table.rows) {
        for (const col of requiredCols) {
          if (!table.headers.includes(col)) continue;
          const val = row.record[col] ?? '';
          if (!val || isPlaceholder(val)) {
            findings.push(
              makeFinding(
                `ROI-805-${tableName}-${row.rowNumber}-${col}`,
                'blocker',
                `Error 805: mandatory field ${col} populated`,
                tableName,
                row.rowNumber,
                val ? `Placeholder value "${val}"` : 'Blank value',
                `Populate a valid value for ${col} on row ${row.rowNumber}.`
              )
            );
          }
        }
      }
    }

    // 2. Duplicate primary keys (Error 805)
    for (const [tableName, pkCols] of Object.entries(DORA_PACK.primaryKeys)) {
      const table = parsedTables.get(tableName);
      if (!table) continue;
      const seen = new Map<string, number>();
      for (const row of table.rows) {
        const keyParts = pkCols.map((c) => row.record[c] ?? '');
        if (keyParts.some((p) => !p)) continue;
        const composite = keyParts.join('||');
        const firstRow = seen.get(composite);
        if (firstRow !== undefined) {
          findings.push(
            makeFinding(
              `ROI-PK-DUP-${tableName}-${row.rowNumber}`,
              'blocker',
              `Duplicate primary key (${pkCols.join(', ')})`,
              tableName,
              row.rowNumber,
              `Key "${composite}" duplicates row ${firstRow}`,
              `Deduplicate primary key in ${tableName}.`
            )
          );
        } else {
          seen.set(composite, row.rowNumber);
        }
      }
    }

    // 3. Cross-table foreign keys (Error 807)
    for (const fk of DORA_PACK.foreignKeys) {
      const fromTable = parsedTables.get(fk.fromTable);
      const toTable = parsedTables.get(fk.toTable);
      if (!fromTable || !toTable) continue;
      const targetValues = new Set(toTable.rows.map((r) => r.record[fk.toColumn]).filter(Boolean));
      for (const row of fromTable.rows) {
        const val = row.record[fk.fromColumn] ?? '';
        if (!val) continue;
        if (!targetValues.has(val)) {
          findings.push(
            makeFinding(
              `ROI-807-${fk.fromTable}-${row.rowNumber}-${fk.fromColumn}`,
              'blocker',
              `Error 807: foreign key ${fk.fromTable}.${fk.fromColumn} -> ${fk.toTable}.${fk.toColumn}`,
              fk.fromTable,
              row.rowNumber,
              `Value "${val}" not found in ${fk.toTable}.${fk.toColumn}`,
              `Add missing reference "${val}" to ${fk.toTable} or correct ${fk.fromTable}.${fk.fromColumn}.`
            )
          );
        }
      }
    }

    // 4. LEI checks (B_01.01.0010, B_02.02.0020, B_05.01.0010 when type is LEI)
    const b0101 = parsedTables.get('B_01.01');
    if (b0101) {
      for (const row of b0101.rows) {
        const lei = row.record['B_01.01.0010'] ?? '';
        if (lei && !isValidLeiMod97(lei)) {
          findings.push(
            makeFinding(
              `ROI-LEI-B0101-${row.rowNumber}`,
              'blocker',
              'ISO 17442 LEI format and MOD 97-10 checksum',
              'B_01.01',
              row.rowNumber,
              `Invalid LEI "${lei}"`,
              'Replace with a valid 20-character ISO 17442 LEI (no dummy codes).'
            )
          );
        }
      }
    }
    const b0202LeiCheck = parsedTables.get('B_02.02');
    if (b0202LeiCheck) {
      for (const row of b0202LeiCheck.rows) {
        const entityLei = row.record['B_02.02.0020'] ?? '';
        if (entityLei && !isValidLeiMod97(entityLei)) {
          findings.push(
            makeFinding(
              `ROI-LEI-B0202-${row.rowNumber}`,
              'blocker',
              'ISO 17442 LEI format and MOD 97-10 checksum',
              'B_02.02',
              row.rowNumber,
              `Invalid entity LEI "${entityLei}"`,
              'Replace with a valid 20-character ISO 17442 LEI (no dummy codes).'
            )
          );
        }
      }
    }
    const b0501 = parsedTables.get('B_05.01');
    if (b0501) {
      for (const row of b0501.rows) {
        const codeType = (row.record['B_05.01.0020'] ?? '').toUpperCase();
        const code = row.record['B_05.01.0010'] ?? '';
        if (code && codeType.includes('LEI') && !isValidLeiMod97(code)) {
          findings.push(
            makeFinding(
              `ROI-LEI-B0501-${row.rowNumber}`,
              'blocker',
              'ISO 17442 LEI format and MOD 97-10 checksum',
              'B_05.01',
              row.rowNumber,
              `Invalid provider LEI "${code}"`,
              'Replace with a valid 20-character ISO 17442 LEI.'
            )
          );
        }
      }
    }

    // 5. Currency & dates in B_02.01 / B_02.02
    const b0201 = parsedTables.get('B_02.01');
    if (b0201) {
      for (const row of b0201.rows) {
        const cur = row.record['B_02.01.0040'] ?? '';
        if (cur && !ISO_CURRENCIES.has(cur)) {
          findings.push(
            makeFinding(
              `ROI-CUR-B0201-${row.rowNumber}`,
              'blocker',
              'ISO 4217 currency code',
              'B_02.01',
              row.rowNumber,
              `Invalid currency "${cur}"`,
              'Use a 3-letter uppercase ISO 4217 code (for example EUR or GBP).'
            )
          );
        }
      }
    }
    const b0202 = parsedTables.get('B_02.02');
    if (b0202) {
      for (const row of b0202.rows) {
        const startStr = row.record['B_02.02.0070'] ?? '';
        const endStr = row.record['B_02.02.0080'] ?? '';
        const start = startStr ? parseIsoDateUtc(startStr) : null;
        const end = endStr ? parseIsoDateUtc(endStr) : null;
        if (startStr && !start) {
          findings.push(
            makeFinding(
              `ROI-DATE-B0202-START-${row.rowNumber}`,
              'blocker',
              'ISO 8601 start date',
              'B_02.02',
              row.rowNumber,
              `Invalid date "${startStr}"`,
              'Use ISO YYYY-MM-DD format.'
            )
          );
        }
        if (endStr && !end) {
          findings.push(
            makeFinding(
              `ROI-DATE-B0202-END-${row.rowNumber}`,
              'blocker',
              'ISO 8601 end date',
              'B_02.02',
              row.rowNumber,
              `Invalid date "${endStr}"`,
              'Use ISO YYYY-MM-DD format.'
            )
          );
        }
        if (start && end && end.getTime() < start.getTime()) {
          findings.push(
            makeFinding(
              `ROI-DATE-B0202-ORDER-${row.rowNumber}`,
              'blocker',
              'Contract end date >= start date',
              'B_02.02',
              row.rowNumber,
              `end_date ${endStr} precedes start_date ${startStr}`,
              'Correct contract dates.'
            )
          );
        }
      }
    }

    // 6. Function ID pattern in B_06.01
    const b0601 = parsedTables.get('B_06.01');
    if (b0601) {
      for (const row of b0601.rows) {
        const fnId = row.record['B_06.01.0010'] ?? '';
        if (fnId && !FUNCTION_ID_RE.test(fnId)) {
          findings.push(
            makeFinding(
              `ROI-FNID-B0601-${row.rowNumber}`,
              'blocker',
              'Function identifier matches ^F[1-9][0-9]*$',
              'B_06.01',
              row.rowNumber,
              `Invalid function ID "${fnId}"`,
              'Use capital F followed by a positive integer (for example F1, F2).'
            )
          );
        }
      }
    }

    // 7. Supply-chain rank contiguity in B_05.02
    const b0502 = parsedTables.get('B_05.02');
    if (b0502) {
      const byContract = new Map<
        string,
        Array<{ rowNumber: number; rank: number; provider: string; recipient: string }>
      >();
      for (const row of b0502.rows) {
        const contract = row.record['B_05.02.0010'] ?? '';
        const rankStr = row.record['B_05.02.0050'] ?? '';
        const rank = Number(rankStr);
        if (!Number.isInteger(rank) || rank < 1) {
          findings.push(
            makeFinding(
              `ROI-RANK-B0502-${row.rowNumber}`,
              'blocker',
              'Supply-chain rank is a positive integer',
              'B_05.02',
              row.rowNumber,
              `Invalid rank "${rankStr}"`,
              'Set B_05.02.0050 to 1 for direct providers, 2+ for downstream subcontractors.'
            )
          );
          continue;
        }
        const group = byContract.get(contract) ?? [];
        group.push({
          rowNumber: row.rowNumber,
          rank,
          provider: row.record['B_05.02.0030'] ?? '',
          recipient: row.record['B_05.02.0060'] ?? '',
        });
        byContract.set(contract, group);
      }

      for (const [contract, links] of byContract.entries()) {
        if (!links.some((l) => l.rank === 1)) {
          findings.push(
            makeFinding(
              `ROI-CHAIN-ROOT-${contract}`,
              'blocker',
              'Supply chain starts at rank 1',
              'B_05.02',
              links[0].rowNumber,
              `Contract "${contract}" has no rank 1 provider`,
              'Add the direct rank 1 ICT provider for this contract.'
            )
          );
        }
        const providersByRank = new Map<number, Set<string>>();
        for (const l of links) {
          const set = providersByRank.get(l.rank) ?? new Set<string>();
          set.add(l.provider);
          providersByRank.set(l.rank, set);
        }
        for (const l of links) {
          if (l.rank > 1) {
            const parentProviders = providersByRank.get(l.rank - 1);
            if (!l.recipient || !parentProviders || !parentProviders.has(l.recipient)) {
              findings.push(
                makeFinding(
                  `ROI-CHAIN-LINK-${contract}-${l.rowNumber}`,
                  'blocker',
                  'Subcontractor references a valid rank (n-1) recipient',
                  'B_05.02',
                  l.rowNumber,
                  `Rank ${l.rank} provider "${l.provider}" references missing rank ${l.rank - 1} recipient "${l.recipient}"`,
                  `Point B_05.02.0060 to a valid provider at rank ${l.rank - 1} under contract "${contract}".`
                )
              );
            }
          }
        }
      }
    }

    return {
      framework: input.framework,
      rulePackVersion: DORA_PACK.rulePackVersion,
      summary: {
        tablesChecked: parsedTables.size,
        rowsChecked: totalRows,
        blockers: findings.filter((f) => f.severity === 'blocker').length,
        warnings: findings.filter((f) => f.severity === 'warning').length,
        info: findings.filter((f) => f.severity === 'info').length,
      },
      findings,
      unknowns,
      limits: DORA_PACK.limits,
    };
  }

  // UK FCA PS26/2 & PRA PS7/26 logical baseline
  const register = parsedTables.get('register') ?? parsedTables.values().next().value;
  if (!register) {
    unknowns.push('No register table supplied.');
  } else {
    for (const field of UK_MTP_PACK.mandatoryFields) {
      if (!register.headers.includes(field)) {
        findings.push(
          makeFinding(
            `UK-MTP-COL-${field}`,
            'blocker',
            `Mandatory logical field "${field}" present`,
            'register',
            1,
            null,
            `Add "${field}" column to UK MTP register.`
          )
        );
      }
    }
    const seenIds = new Set<string>();
    for (const row of register.rows) {
      const frn = row.record.firm_frn ?? '';
      if (frn && !UK_FRN_RE.test(frn)) {
        findings.push(
          makeFinding(
            `UK-MTP-FRN-${row.rowNumber}`,
            'blocker',
            'UK FRN numeric (up to 7 digits)',
            'register',
            row.rowNumber,
            `Invalid FRN "${frn}"`,
            'Provide numeric FCA/PRA Firm Reference Number (1 to 7 digits).'
          )
        );
      }
      const country = row.record.provider_country ?? '';
      if (country && !ISO_COUNTRIES.has(country)) {
        findings.push(
          makeFinding(
            `UK-MTP-COUNTRY-${row.rowNumber}`,
            'blocker',
            'ISO 3166-1 alpha-2 country code',
            'register',
            row.rowNumber,
            `Invalid country code "${country}"`,
            'Use a 2-letter uppercase ISO 3166-1 alpha-2 code (for example GB, IE, DE).'
          )
        );
      }
      const lei = row.record.provider_lei ?? '';
      if (lei && !isValidLeiMod97(lei)) {
        findings.push(
          makeFinding(
            `UK-MTP-LEI-${row.rowNumber}`,
            'blocker',
            'ISO 17442 LEI format and MOD 97-10 checksum',
            'register',
            row.rowNumber,
            `Invalid LEI "${lei}"`,
            'Provide a valid 20-character ISO 17442 LEI.'
          )
        );
      }
      const cur = row.record.currency ?? '';
      if (cur && !ISO_CURRENCIES.has(cur)) {
        findings.push(
          makeFinding(
            `UK-MTP-CUR-${row.rowNumber}`,
            'warning',
            'ISO 4217 currency code',
            'register',
            row.rowNumber,
            `Invalid currency "${cur}"`,
            'Use a 3-letter uppercase ISO 4217 code (for example GBP).'
          )
        );
      }
      const arrId = row.record.arrangement_id ?? '';
      if (arrId) {
        if (seenIds.has(arrId)) {
          findings.push(
            makeFinding(
              `UK-MTP-DUP-${row.rowNumber}`,
              'blocker',
              'Unique arrangement_id',
              'register',
              row.rowNumber,
              `Duplicate arrangement_id "${arrId}"`,
              'Assign a unique arrangement identifier per contract.'
            )
          );
        }
        seenIds.add(arrId);
      }
      for (const field of UK_MTP_PACK.mandatoryFields) {
        if (!register.headers.includes(field)) continue;
        const val = row.record[field] ?? '';
        if (!val || isPlaceholder(val)) {
          findings.push(
            makeFinding(
              `UK-MTP-BLANK-${row.rowNumber}-${field}`,
              'blocker',
              `Mandatory field "${field}" populated`,
              'register',
              row.rowNumber,
              val ? `Placeholder value "${val}"` : 'Blank value',
              `Populate "${field}" on row ${row.rowNumber}.`
            )
          );
        }
      }
      const startStr = row.record.start_date ?? '';
      if (startStr && !parseIsoDateUtc(startStr)) {
        findings.push(
          makeFinding(
            `UK-MTP-DATE-${row.rowNumber}`,
            'blocker',
            'ISO 8601 start_date',
            'register',
            row.rowNumber,
            `Invalid date "${startStr}"`,
            'Use ISO YYYY-MM-DD format.'
          )
        );
      }
    }
  }

  return {
    framework: input.framework,
    rulePackVersion: UK_MTP_PACK.rulePackVersion,
    summary: {
      tablesChecked: parsedTables.size,
      rowsChecked: totalRows,
      blockers: findings.filter((f) => f.severity === 'blocker').length,
      warnings: findings.filter((f) => f.severity === 'warning').length,
      info: findings.filter((f) => f.severity === 'info').length,
    },
    findings,
    unknowns,
    limits: UK_MTP_PACK.limits,
  };
}
