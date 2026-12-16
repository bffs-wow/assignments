/**
 * At-a-glance Google Sheet writer for raider improvement points (ADR-0002 / G3 #70 / Issue #82 T11).
 *
 * Reuses the existing `GoogleSheetsService` / `SheetsAdapter` seam (`src/services/google-sheets.ts`)
 * and follows the pre-T6 resilient clear+replace pattern:
 *   - Tab 1 (default `'Roster'`): one row per raider
 *       Name | Class/Spec | Attendance | Preparedness flags | ilvl-avg Parse vs 50% target | Deaths | Top fix
 *   - Tab 2 (default `'Fix list'`): one row per actionable improvement point
 *       Raider | Category | Issue | What to do | Hard/SOFT
 *   - Deterministic row ordering inherited from `ImprovementReport`; flat portable
 *     workbook with no permissioned views.
 *   - Supports `--dry-run` local JSON/CSV preview without touching Google Sheets.
 */
import {
  GoogleSheetsError,
  GoogleSheetsService,
  sheetsCredsPresent,
} from '../services/google-sheets.ts';
import type { SheetsAdapter } from '../services/google-sheets.ts';
import { ARTIFACTS, artifactPath, saveJson, saveText } from '../state.ts';
import type { ImprovementReport } from './scoring.ts';

export const DEFAULT_ROSTER_TAB = 'Roster';
export const DEFAULT_FIX_LIST_TAB = 'Fix list';

// ---------------------------------------------------------------------------
// Pure Renderers (shared by Google Sheets push & --dry-run CSV preview)
// ---------------------------------------------------------------------------

/** Quote an A1 tab title safely (mirrors pre-T6 sheets-writer convention). */
export function quoteSheetTab(tab: string): string {
  return `'${tab.replace(/'/g, "''")}'`;
}

export function renderRosterRows(report: ImprovementReport): string[][] {
  const header = [
    'Name',
    'Class/Spec',
    'Attendance',
    'Preparedness flags',
    `ilvl-avg Parse vs ${report.parseTargetPercentile}% target`,
    'Deaths',
    'Top fix',
  ];
  const rows: string[][] = [header];
  for (const r of report.raiders) {
    rows.push([
      r.raiderName,
      r.classSpec,
      r.attendanceDisplay,
      r.preparednessSummary,
      r.parseDisplay,
      String(r.deaths),
      r.topFix,
    ]);
  }
  return rows;
}

export function renderFixListRows(report: ImprovementReport): string[][] {
  const header = [
    'Raider',
    'Category',
    'Issue',
    'What to do',
    'Hard/SOFT',
  ];
  const rows: string[][] = [header];
  for (const pt of report.fixList) {
    rows.push([
      pt.raiderName,
      pt.category,
      pt.issue,
      pt.whatToDo,
      pt.severity,
    ]);
  }
  return rows;
}

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function formatRowsAsCsv(rows: readonly (readonly string[])[]): string {
  return rows.map(row => row.map(escapeCsvCell).join(',')).join('\n') + '\n';
}

export type DryRunFormat = 'json' | 'csv' | 'both';

export interface DryRunArtifacts {
  jsonPath?: string;
  rosterCsvPath?: string;
  fixListCsvPath?: string;
  rosterCsv: string;
  fixListCsv: string;
}

/** Write deterministic JSON and/or CSV preview artifacts to `stateDir`. */
export function writeDryRunArtifacts(
  stateDir: string,
  report: ImprovementReport,
  format: DryRunFormat = 'both',
): DryRunArtifacts {
  const rosterCsv = formatRowsAsCsv(renderRosterRows(report));
  const fixListCsv = formatRowsAsCsv(renderFixListRows(report));
  const out: DryRunArtifacts = { rosterCsv, fixListCsv };

  if (format === 'json' || format === 'both') {
    saveJson(stateDir, ARTIFACTS.improvementReport, report);
    out.jsonPath = artifactPath(stateDir, ARTIFACTS.improvementReport);
  }
  if (format === 'csv' || format === 'both') {
    saveText(stateDir, ARTIFACTS.rosterCsv, rosterCsv);
    saveText(stateDir, ARTIFACTS.fixListCsv, fixListCsv);
    out.rosterCsvPath = artifactPath(stateDir, ARTIFACTS.rosterCsv);
    out.fixListCsvPath = artifactPath(stateDir, ARTIFACTS.fixListCsv);
  }

  return out;
}

// ---------------------------------------------------------------------------
// Google Sheets Writer
// ---------------------------------------------------------------------------

export interface ReviewSheetWriterOptions {
  sheets?: GoogleSheetsService;
  adapter?: SheetsAdapter;
  env?: Record<string, string | undefined>;
  sheetId?: string;
  rosterTab?: string;
  fixListTab?: string;
  log?: (msg: string) => void;
  logError?: (msg: string) => void;
}

export interface ReviewSheetPushResult {
  ok: boolean;
  skipped?: boolean;
  workbookTitle?: string;
  rosterTab: string;
  fixListTab: string;
  rosterRowsWritten: number;
  fixListRowsWritten: number;
  error?: string;
  errorCode?: string;
}

export class ReviewSheetWriter {
  readonly rosterTab: string;
  readonly fixListTab: string;
  private readonly sheets: GoogleSheetsService;
  private readonly env: Record<string, string | undefined>;
  private readonly log: (msg: string) => void;
  private readonly logError: (msg: string) => void;

  constructor(options: ReviewSheetWriterOptions = {}) {
    this.env = options.env ?? process.env;
    this.rosterTab = options.rosterTab?.trim() || DEFAULT_ROSTER_TAB;
    this.fixListTab = options.fixListTab?.trim() || DEFAULT_FIX_LIST_TAB;
    this.sheets = options.sheets ?? new GoogleSheetsService({
      adapter: options.adapter,
      env: this.env,
      sheetId: options.sheetId,
      tabTitle: this.rosterTab,
    });
    this.log = options.log ?? ((msg) => console.log(msg));
    this.logError = options.logError ?? ((msg) => console.error(msg));
  }

  /**
   * Clear and rewrite both `'Roster'` and `'Fix list'` tabs in the configured
   * Google Sheet workbook. Never throws on missing credentials or API errors —
   * logs loudly and returns `{ ok: false, ... }` so the caller can fall back to
   * local JSON/CSV artifacts.
   */
  async push(report: ImprovementReport): Promise<ReviewSheetPushResult> {
    const base: ReviewSheetPushResult = {
      ok: false,
      rosterTab: this.rosterTab,
      fixListTab: this.fixListTab,
      rosterRowsWritten: 0,
      fixListRowsWritten: 0,
    };

    if (!this.sheets.hasCustomAdapter && !sheetsCredsPresent(this.env)) {
      const msg = 'Google Sheets credentials not configured (set GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_REFRESH_TOKEN / GOOGLE_SHEET_ID in .env) — skipping sheet push.';
      this.logError(`[review-sheet] ${msg}`);
      return { ...base, skipped: true, error: msg };
    }

    const sheetId = this.sheets.sheetId;
    if (!sheetId || /your_/.test(sheetId)) {
      const msg = 'no Google Sheet ID configured — set GOOGLE_SHEET_ID in .env';
      this.logError(`[review-sheet] ${msg}`);
      return { ...base, skipped: true, error: msg, errorCode: 'MISSING_SHEET' };
    }

    const rosterRows = renderRosterRows(report);
    const fixListRows = renderFixListRows(report);

    try {
      // Verify both target tabs exist before mutating either tab.
      const rosterMeta = await this.sheets.getTab(this.rosterTab);
      const fixListMeta = await this.sheets.getTab(this.fixListTab);

      await this._clearAndWriteTab(sheetId, rosterMeta.title, rosterRows);
      await this._clearAndWriteTab(sheetId, fixListMeta.title, fixListRows);

      const rosterDataRows = Math.max(0, rosterRows.length - 1);
      const fixListDataRows = Math.max(0, fixListRows.length - 1);
      this.log(
        `[review-sheet] wrote ${rosterDataRows} raider(s) to "${rosterMeta.title}" and ` +
        `${fixListDataRows} point(s) to "${fixListMeta.title}" in "${rosterMeta.workbookTitle}"`,
      );

      return {
        ok: true,
        workbookTitle: rosterMeta.workbookTitle,
        rosterTab: rosterMeta.title,
        fixListTab: fixListMeta.title,
        rosterRowsWritten: rosterDataRows,
        fixListRowsWritten: fixListDataRows,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const code = err instanceof GoogleSheetsError ? err.code : 'UNKNOWN';
      const hint = err instanceof GoogleSheetsError && err.hint ? ` (${err.hint})` : '';
      this.logError(`[review-sheet] push failed [${code}]: ${message}${hint}`);
      return { ...base, error: message, errorCode: code };
    }
  }

  private async _clearAndWriteTab(sheetId: string, tabTitle: string, rows: string[][]): Promise<void> {
    const encodedId = encodeURIComponent(sheetId);
    const clearRange = encodeURIComponent(`${quoteSheetTab(tabTitle)}!A:Z`);
    await this.sheets.clearValues(`/v4/spreadsheets/${encodedId}/values/${clearRange}:clear`);

    const writeRange = encodeURIComponent(`${quoteSheetTab(tabTitle)}!A1`);
    await this.sheets.updateValues(
      `/v4/spreadsheets/${encodedId}/values/${writeRange}?valueInputOption=USER_ENTERED`,
      {
        range: `${quoteSheetTab(tabTitle)}!A1`,
        majorDimension: 'ROWS',
        values: rows,
      },
    );
  }
}
