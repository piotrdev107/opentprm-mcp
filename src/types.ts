export type Severity = 'blocker' | 'warning' | 'info';

export interface CanonicalFinding {
  finding_id: string;
  severity: Severity;
  checklist_item: string;
  document: string;
  page: number | null;
  evidence: string | null;
  action: string;
  owner: string;
  due_date: string | null;
  status: string;
}
