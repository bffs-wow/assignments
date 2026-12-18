/**
 * At-a-glance Google Sheet writer for raider improvement points
 * (ADR-0002 / G3 #70 / Issue #82 T11 / Issue #97 T18).
 *
 * Reuses the existing `GoogleSheetsService` / `SheetsAdapter` seam (`src/services/google-sheets.ts`):
 *   - Tab 0 (default `'Summary'`): workbook overview, timestamps, standards/policy
 *       versions, raid nights, counts (raiders/HARD/SOFT/REVIEW), clickable WCL
 *       report links + bosses/splits covered, and severity legend.
 *   - Tab 1 (default `'Roster'`): one row per raider (Attendance dropped per T18)
 *       Name (WCL character link) | Class/Spec | Preparedness flags | ilvl-avg Parse vs 50% target | Deaths | Top fix
 *   - Tab 2 (default `'Fix list'`): one row per actionable improvement point
 *       Raider | Category | Issue | What to do | Hard/SOFT | Report (WCL link)
 *   - Auto-creates missing target tabs (`addSheet`), orders them Summary -> Roster -> Fix list,
 *     and deletes default `Sheet1` if present and empty.
 *   - Applies idempotent dark-mode styling via Sheets API `batchUpdate` (`repeatCell`,
 *     `updateSheetProperties`, `updateDimensionProperties`) — re-running `improve` updates
 *     values + formatting cleanly without duplicate banding/rules.
 *   - Supports `--dry-run` local JSON/CSV preview without touching Google Sheets.
 */
import {
  GoogleSheetsError,
  GoogleSheetsService,
  sheetsCredsPresent,
} from '../services/google-sheets.ts';
import type { SheetsAdapter, WorkbookTabInfo } from '../services/google-sheets.ts';
import { ARTIFACTS, artifactPath, saveJson, saveText } from '../state.ts';
import type { ImprovementReport } from './scoring.ts';

export const DEFAULT_SUMMARY_TAB = 'Summary';
export const DEFAULT_ROSTER_TAB = 'Roster';
export const DEFAULT_FIX_LIST_TAB = 'Fix list';

const WCL_FOREVER_BASE = 'https://forever.warcraftlogs.com';

// ---------------------------------------------------------------------------
// WCL Link & Formula Helpers
// ---------------------------------------------------------------------------

/** Build a WoW Forever WCL character URL (by ID when known; search fallback otherwise). */
export function wclCharacterUrl(characterId: number | null | undefined, raiderName: string): string {
  if (typeof characterId === 'number' && Number.isInteger(characterId) && characterId > 0) {
    return `${WCL_FOREVER_BASE}/character/id/${characterId}`;
  }
  return `${WCL_FOREVER_BASE}/search/?term=${encodeURIComponent(raiderName.trim())}`;
}

/** Build a WoW Forever WCL report URL. */
export function wclReportUrl(reportCode: string): string {
  return `${WCL_FOREVER_BASE}/reports/${encodeURIComponent(reportCode.trim())}`;
}

/** Escape a string into a Google Sheets `=HYPERLINK("url","label")` formula. */
export function sheetsHyperlinkFormula(url: string, label: string): string {
  const esc = (s: string) => s.replace(/"/g, '""');
  return `=HYPERLINK("${esc(url)}","${esc(label)}")`;
}

/** Quote an A1 tab title safely (mirrors pre-T6 sheets-writer convention). */
export function quoteSheetTab(tab: string): string {
  return `'${tab.replace(/'/g, "''")}'`;
}

// ---------------------------------------------------------------------------
// Dark-Mode Theme Palette (Google Sheets RGB 0..1)
// ---------------------------------------------------------------------------

export interface RgbColor {
  red: number;
  green: number;
  blue: number;
}

function hexToRgb(hex: string): RgbColor {
  const clean = hex.replace(/^#/, '');
  const n = parseInt(clean, 16);
  return {
    red: Number((((n >> 16) & 0xff) / 255).toFixed(4)),
    green: Number((((n >> 8) & 0xff) / 255).toFixed(4)),
    blue: Number(((n & 0xff) / 255).toFixed(4)),
  };
}

export const DARK_THEME = {
  bgBase: hexToRgb('#1b1d21'),
  bgAltRow: hexToRgb('#22252b'),
  bgHeader: hexToRgb('#2a2f3a'),
  bgSection: hexToRgb('#252a34'),
  borderSubtle: hexToRgb('#343942'),
  borderHeader: hexToRgb('#4a5261'),
  textPrimary: hexToRgb('#e8eaed'),
  textMuted: hexToRgb('#9aa0a6'),
  textLink: hexToRgb('#8ab4f8'),
  hardText: hexToRgb('#ff6b6b'),
  hardBg: hexToRgb('#3b1d22'),
  softText: hexToRgb('#fbbc04'),
  softBg: hexToRgb('#382e18'),
  reviewText: hexToRgb('#bdc1c6'),
  reviewBg: hexToRgb('#2b2f36'),
  okText: hexToRgb('#81c995'),
  tabSummary: hexToRgb('#4c8bf5'),
  tabRoster: hexToRgb('#34a853'),
  tabFixList: hexToRgb('#ea4335'),
} as const;

// ---------------------------------------------------------------------------
// Pure Renderers (shared by Google Sheets push & --dry-run CSV preview)
// ---------------------------------------------------------------------------

export interface RenderRowsOptions {
  /** Emit Google Sheets `=HYPERLINK(...)` formulas (true for Sheets push; false for plain CSV). */
  hyperlinks?: boolean;
}

export interface RenderSummaryOptions extends RenderRowsOptions {
  workbookTitle?: string;
  generatedAt?: string;
}

export interface SummaryLayout {
  rows: string[][];
  sectionHeaderRows: number[];
  subHeaderRows: number[];
  linkCells: Array<{ row: number; col: number }>;
  severityCells: Array<{ row: number; col: number; severity: 'HARD' | 'SOFT' | 'REVIEW' }>;
}

/**
 * Render the `Summary` tab rows and record row indices for dark-mode formatting.
 */
export function buildSummaryLayout(
  report: ImprovementReport,
  options: RenderSummaryOptions = {},
): SummaryLayout {
  const {
    hyperlinks = false,
    workbookTitle = 'WoW Forever — Raider Review',
    generatedAt = new Date().toISOString(),
  } = options;

  const hardCount = report.fixList.filter(p => p.severity === 'HARD').length;
  const softCount = report.fixList.filter(p => p.severity === 'SOFT').length;
  const reviewCount = report.fixList.filter(p => p.severity === 'REVIEW').length;

  const rows: string[][] = [];
  const sectionHeaderRows: number[] = [];
  const subHeaderRows: number[] = [];
  const linkCells: Array<{ row: number; col: number }> = [];
  const severityCells: Array<{ row: number; col: number; severity: 'HARD' | 'SOFT' | 'REVIEW' }> = [];

  // Title banner
  rows.push([workbookTitle, '', '', '', '', '']);
  rows.push(['Generated', generatedAt, '', '', '', '']);
  rows.push([
    'Standards / Policy',
    `standards v${report.standardsVersion} · policy v${report.policyVersion} (${report.policyContext})`,
    '',
    '',
    '',
    '',
  ]);
  rows.push(['Raid Night(s)', report.raidNights.length > 0 ? report.raidNights.join(', ') : '—', '', '', '', '']);
  rows.push(['Parse Target', `${report.parseTargetPercentile}th percentile (ilvl-bracket)`, '', '', '', '']);
  if (report.warnings.length > 0) {
    rows.push(['Warnings', report.warnings.join(' | '), '', '', '', '']);
  }

  // Blank spacer + Counts section
  rows.push(['', '', '', '', '', '']);
  sectionHeaderRows.push(rows.length);
  rows.push(['Overview Counts', 'Count', 'Notes', '', '', '']);
  rows.push(['Raiders scored', String(report.raiders.length), `${report.snapshotCount} snapshot(s) evaluated`, '', '', '']);

  const hardRow = rows.length;
  rows.push(['HARD flags', String(hardCount), 'Required preparedness fixes before next raid', '', '', '']);
  if (hardCount > 0) severityCells.push({ row: hardRow, col: 1, severity: 'HARD' });

  const softRow = rows.length;
  rows.push(['SOFT points', String(softCount), 'Performance & mechanics improvement points', '', '', '']);
  if (softCount > 0) severityCells.push({ row: softRow, col: 1, severity: 'SOFT' });

  const reviewRow = rows.length;
  rows.push(['REVIEW items', String(reviewCount), 'Governance / unrecognized spec checks (0 penalty)', '', '', '']);
  severityCells.push({ row: reviewRow, col: 1, severity: 'REVIEW' });

  if (report.excludedPugs.length > 0) {
    rows.push(['Excluded pugs', String(report.excludedPugs.length), 'Non-guild personal-log participants filtered out', '', '', '']);
  }

  // Reports Covered section
  rows.push(['', '', '', '', '', '']);
  sectionHeaderRows.push(rows.length);
  rows.push(['Reports Covered', '', '', '', '', '']);
  subHeaderRows.push(rows.length);
  rows.push(['Report', 'Raid Night(s)', 'Zone / Title', 'Bosses', 'Kills / Wipes', 'Raiders']);

  const reportEntries = report.reports && report.reports.length > 0
    ? report.reports
    : report.reportCodes.map(code => ({
        reportCode: code,
        raidNights: report.raidNights,
        title: null,
        zoneName: null,
        encounters: [] as string[],
        kills: 0,
        wipes: 0,
        raiderCount: report.raiders.length,
      }));

  for (const rep of reportEntries) {
    const rIdx = rows.length;
    const url = wclReportUrl(rep.reportCode);
    const reportCell = hyperlinks ? sheetsHyperlinkFormula(url, rep.reportCode) : `${rep.reportCode} (${url})`;
    const titleParts = [rep.zoneName, rep.title].filter((x): x is string => Boolean(x && x.trim()));
    rows.push([
      reportCell,
      rep.raidNights.join(', ') || '—',
      titleParts.length > 0 ? titleParts.join(' — ') : '—',
      rep.encounters.length > 0 ? rep.encounters.join(', ') : '—',
      `${rep.kills}k / ${rep.wipes}w`,
      String(rep.raiderCount),
    ]);
    linkCells.push({ row: rIdx, col: 0 });
  }

  // Bosses & Splits Covered section
  if (report.bosses && report.bosses.length > 0) {
    rows.push(['', '', '', '', '', '']);
    sectionHeaderRows.push(rows.length);
    rows.push(['Bosses & Splits Covered', '', '', '', '', '']);
    subHeaderRows.push(rows.length);
    rows.push(['Raid Night', 'Boss', 'Splits', 'Kills', 'Primary Report', 'All Reports']);

    for (const boss of report.bosses) {
      const rIdx = rows.length;
      const primary = boss.reportCodes[0];
      const primaryCell = primary
        ? (hyperlinks ? sheetsHyperlinkFormula(wclReportUrl(primary), primary) : wclReportUrl(primary))
        : '—';
      rows.push([
        boss.raidNight,
        boss.encounterName,
        String(boss.splits),
        String(boss.kills),
        primaryCell,
        boss.reportCodes.join(', ') || '—',
      ]);
      if (primary) linkCells.push({ row: rIdx, col: 4 });
    }
  }

  // Severity Legend section
  rows.push(['', '', '', '', '', '']);
  sectionHeaderRows.push(rows.length);
  rows.push(['Severity Legend', 'Meaning', '', '', '', '']);

  const hardBelow = report.preparednessCoverageThresholds?.hardBelowPct ?? 50;
  const legHard = rows.length;
  rows.push(['HARD', `Objective preparedness violation (< ${hardBelow}% pull coverage: enchants, tank flask, or minimum consumables). Fix before next raid.`, '', '', '', '']);
  severityCells.push({ row: legHard, col: 0, severity: 'HARD' });

  const legSoft = rows.length;
  rows.push(['SOFT', `Actionable improvement point (partial preparedness ${hardBelow}–99%, ilvl-bracket parse below target, deaths, or avoidable mechanics). Focus area for progression.`, '', '', '', '']);
  severityCells.push({ row: legSoft, col: 0, severity: 'SOFT' });

  const legRev = rows.length;
  rows.push(['REVIEW', 'Needs officer/raider verification (unrecognized spec, stale standards, or unknown item). Zero penalty.', '', '', '', '']);
  severityCells.push({ row: legRev, col: 0, severity: 'REVIEW' });

  return { rows, sectionHeaderRows, subHeaderRows, linkCells, severityCells };
}

export function renderSummaryRows(
  report: ImprovementReport,
  options: RenderSummaryOptions = {},
): string[][] {
  return buildSummaryLayout(report, options).rows;
}

/**
 * Render the `Roster` tab rows (6 columns — `Attendance` dropped per T18).
 * When `hyperlinks: true`, Name cells use `=HYPERLINK(...)` pointing to WCL character pages.
 */
export function renderRosterRows(
  report: ImprovementReport,
  options: RenderRowsOptions = {},
): string[][] {
  const { hyperlinks = false } = options;
  const header = [
    'Name',
    'Class/Spec',
    'Preparedness flags',
    `ilvl-avg Parse vs ${report.parseTargetPercentile}% target`,
    'Deaths',
    'Top fix',
  ];
  const rows: string[][] = [header];
  for (const r of report.raiders) {
    const nameCell = hyperlinks
      ? sheetsHyperlinkFormula(wclCharacterUrl(r.characterId, r.raiderName), r.raiderName)
      : r.raiderName;
    rows.push([
      nameCell,
      r.classSpec,
      r.preparednessSummary,
      r.parseDisplay,
      String(r.deaths),
      r.topFix,
    ]);
  }
  return rows;
}

/**
 * Render the `Fix list` tab rows (6 columns — includes `Report` link column per T18).
 */
export function renderFixListRows(
  report: ImprovementReport,
  options: RenderRowsOptions = {},
): string[][] {
  const { hyperlinks = false } = options;
  const header = [
    'Raider',
    'Category',
    'Issue',
    'What to do',
    'Hard/SOFT',
    'Report',
  ];
  const rows: string[][] = [header];
  for (const pt of report.fixList) {
    const code = pt.reportCode ?? pt.reportCodes?.[0];
    const extraCount = pt.reportCodes && pt.reportCodes.length > 1 ? pt.reportCodes.length - 1 : 0;
    const reportCell = code
      ? (hyperlinks
          ? sheetsHyperlinkFormula(wclReportUrl(code), extraCount > 0 ? `${code} (+${extraCount})` : code)
          : wclReportUrl(code))
      : '—';
    rows.push([
      pt.raiderName,
      pt.category,
      pt.issue,
      pt.whatToDo,
      pt.severity,
      reportCell,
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
  summaryCsv: string;
  rosterCsv: string;
  fixListCsv: string;
}

/** Write deterministic JSON and/or CSV preview artifacts to `stateDir`. */
export function writeDryRunArtifacts(
  stateDir: string,
  report: ImprovementReport,
  format: DryRunFormat = 'both',
): DryRunArtifacts {
  const summaryCsv = formatRowsAsCsv(renderSummaryRows(report, { hyperlinks: false, generatedAt: 'dry-run' }));
  const rosterCsv = formatRowsAsCsv(renderRosterRows(report, { hyperlinks: false }));
  const fixListCsv = formatRowsAsCsv(renderFixListRows(report, { hyperlinks: false }));
  const out: DryRunArtifacts = { summaryCsv, rosterCsv, fixListCsv };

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
// Idempotent Dark-Mode Formatting Builder (Sheets API batchUpdate requests)
// ---------------------------------------------------------------------------

function gridRange(
  sheetId: number,
  startRowIndex: number,
  endRowIndex: number,
  startColumnIndex: number,
  endColumnIndex: number,
): Record<string, number> {
  return { sheetId, startRowIndex, endRowIndex, startColumnIndex, endColumnIndex };
}

function repeatCellReq(
  range: Record<string, number>,
  userEnteredFormat: Record<string, unknown>,
  fields: string,
): Record<string, unknown> {
  return {
    repeatCell: {
      range,
      cell: { userEnteredFormat },
      fields,
    },
  };
}

function colWidthsReqs(sheetId: number, widthsPx: number[]): Array<Record<string, unknown>> {
  return widthsPx.map((pixelSize, idx) => ({
    updateDimensionProperties: {
      range: {
        sheetId,
        dimension: 'COLUMNS',
        startIndex: idx,
        endIndex: idx + 1,
      },
      properties: { pixelSize },
      fields: 'pixelSize',
    },
  }));
}

function rowHeightReq(sheetId: number, rowIndex: number, pixelSize: number): Record<string, unknown> {
  return {
    updateDimensionProperties: {
      range: {
        sheetId,
        dimension: 'ROWS',
        startIndex: rowIndex,
        endIndex: rowIndex + 1,
      },
      properties: { pixelSize },
      fields: 'pixelSize',
    },
  };
}

function severityStyle(severity: 'HARD' | 'SOFT' | 'REVIEW'): { fg: RgbColor; bg: RgbColor } {
  if (severity === 'HARD') return { fg: DARK_THEME.hardText, bg: DARK_THEME.hardBg };
  if (severity === 'SOFT') return { fg: DARK_THEME.softText, bg: DARK_THEME.softBg };
  return { fg: DARK_THEME.reviewText, bg: DARK_THEME.reviewBg };
}

export interface DarkModeBatchInput {
  report: ImprovementReport;
  summaryTab: WorkbookTabInfo;
  rosterTab: WorkbookTabInfo;
  fixListTab: WorkbookTabInfo;
  summaryLayout: SummaryLayout;
  rosterRowCount: number;
  fixListRowCount: number;
  deleteSheetId?: number | null;
}

/**
 * Build a 100% idempotent list of Google Sheets `batchUpdate` requests applying:
 *   - Tab order (`Summary` -> `Roster` -> `Fix list`), dark tab colors, frozen row/col
 *   - Full-sheet dark background (`#1b1d21`) & light text (`#e8eaed`)
 *   - Styled bold header rows & subtle alternating dark zebra rows (`#22252b`)
 *   - Semantic severity accents (HARD coral/red, SOFT amber, REVIEW grey, OK green)
 *   - Bold Top fix / critical cells & readable blue hyperlinks (`#8ab4f8`)
 *   - Readable column widths & header row height
 *   - Optional `deleteSheet` for empty default `Sheet1`
 */
export function buildDarkModeFormatRequests(input: DarkModeBatchInput): Array<Record<string, unknown>> {
  const {
    report,
    summaryTab,
    rosterTab,
    fixListTab,
    summaryLayout,
    rosterRowCount,
    fixListRowCount,
    deleteSheetId,
  } = input;

  const reqs: Array<Record<string, unknown>> = [];
  const baseFont = { fontFamily: 'Roboto', fontSize: 10, foregroundColor: DARK_THEME.textPrimary, bold: false };
  const headerBorder = {
    bottom: { style: 'SOLID', width: 2, color: DARK_THEME.borderHeader },
  };
  const subtleRowBorder = {
    bottom: { style: 'SOLID', width: 1, color: DARK_THEME.borderSubtle },
  };

  // 1. Tab properties: deterministic ordering (Summary=0, Roster=1, Fix list=2),
  //    frozen header + first column, dark accent tab colors.
  const tabConfigs: Array<{ tab: WorkbookTabInfo; index: number; tabColor: RgbColor; freezeCols: number }> = [
    { tab: summaryTab, index: 0, tabColor: DARK_THEME.tabSummary, freezeCols: 1 },
    { tab: rosterTab, index: 1, tabColor: DARK_THEME.tabRoster, freezeCols: 1 },
    { tab: fixListTab, index: 2, tabColor: DARK_THEME.tabFixList, freezeCols: 1 },
  ];

  for (const cfg of tabConfigs) {
    reqs.push({
      updateSheetProperties: {
        properties: {
          sheetId: cfg.tab.sheetId,
          index: cfg.index,
          tabColor: cfg.tabColor,
          gridProperties: {
            frozenRowCount: 1,
            frozenColumnCount: cfg.freezeCols,
          },
        },
        fields: 'index,tabColor,gridProperties.frozenRowCount,gridProperties.frozenColumnCount',
      },
    });

    // Full-sheet dark canvas (unbounded GridRange `{ sheetId }` covers the entire
    // tab regardless of current grid size and overwrites any stale light cells on re-run)
    reqs.push(
      repeatCellReq(
        { sheetId: cfg.tab.sheetId },
        {
          backgroundColor: DARK_THEME.bgBase,
          textFormat: baseFont,
          verticalAlignment: 'MIDDLE',
          wrapStrategy: 'WRAP',
        },
        'userEnteredFormat(backgroundColor,textFormat,verticalAlignment,wrapStrategy)',
      ),
    );
  }

  // 2. Summary tab styling
  const sumCols = 6;
  // Row 0 title banner
  reqs.push(
    repeatCellReq(
      gridRange(summaryTab.sheetId, 0, 1, 0, sumCols),
      {
        backgroundColor: DARK_THEME.bgHeader,
        textFormat: { ...baseFont, fontSize: 13, bold: true },
        borders: headerBorder,
      },
      'userEnteredFormat(backgroundColor,textFormat,borders)',
    ),
    rowHeightReq(summaryTab.sheetId, 0, 38),
  );
  // Bold label column A on metadata/count rows
  reqs.push(
    repeatCellReq(
      gridRange(summaryTab.sheetId, 1, summaryLayout.rows.length, 0, 1),
      { textFormat: { ...baseFont, bold: true } },
      'userEnteredFormat.textFormat.bold',
    ),
  );
  // Section headers
  for (const rowIdx of summaryLayout.sectionHeaderRows) {
    reqs.push(
      repeatCellReq(
        gridRange(summaryTab.sheetId, rowIdx, rowIdx + 1, 0, sumCols),
        {
          backgroundColor: DARK_THEME.bgHeader,
          textFormat: { ...baseFont, fontSize: 11, bold: true },
          borders: headerBorder,
        },
        'userEnteredFormat(backgroundColor,textFormat,borders)',
      ),
      rowHeightReq(summaryTab.sheetId, rowIdx, 30),
    );
  }
  // Sub-table column headers
  for (const rowIdx of summaryLayout.subHeaderRows) {
    reqs.push(
      repeatCellReq(
        gridRange(summaryTab.sheetId, rowIdx, rowIdx + 1, 0, sumCols),
        {
          backgroundColor: DARK_THEME.bgSection,
          textFormat: { ...baseFont, bold: true, foregroundColor: DARK_THEME.textMuted },
          borders: subtleRowBorder,
        },
        'userEnteredFormat(backgroundColor,textFormat,borders)',
      ),
    );
  }
  // Summary hyperlinks
  for (const cell of summaryLayout.linkCells) {
    reqs.push(
      repeatCellReq(
        gridRange(summaryTab.sheetId, cell.row, cell.row + 1, cell.col, cell.col + 1),
        { textFormat: { ...baseFont, bold: true, foregroundColor: DARK_THEME.textLink } },
        'userEnteredFormat.textFormat',
      ),
    );
  }
  // Summary severity badges (counts & legend)
  for (const cell of summaryLayout.severityCells) {
    const st = severityStyle(cell.severity);
    reqs.push(
      repeatCellReq(
        gridRange(summaryTab.sheetId, cell.row, cell.row + 1, cell.col, cell.col + 1),
        {
          backgroundColor: st.bg,
          textFormat: { ...baseFont, bold: true, foregroundColor: st.fg },
        },
        'userEnteredFormat(backgroundColor,textFormat)',
      ),
    );
  }
  reqs.push(...colWidthsReqs(summaryTab.sheetId, [190, 150, 270, 270, 140, 160]));

  // 3. Roster tab styling (6 cols: A Name, B Class/Spec, C Preparedness, D Parse, E Deaths, F Top fix)
  const rosterCols = 6;
  reqs.push(
    repeatCellReq(
      gridRange(rosterTab.sheetId, 0, 1, 0, rosterCols),
      {
        backgroundColor: DARK_THEME.bgHeader,
        textFormat: { ...baseFont, fontSize: 10, bold: true },
        borders: headerBorder,
      },
      'userEnteredFormat(backgroundColor,textFormat,borders)',
    ),
    rowHeightReq(rosterTab.sheetId, 0, 34),
  );

  for (let i = 0; i < report.raiders.length; i++) {
    const rowIdx = i + 1;
    const raider = report.raiders[i];
    const rowBg = i % 2 === 1 ? DARK_THEME.bgAltRow : DARK_THEME.bgBase;

    // Subtle zebra striping + bottom divider
    reqs.push(
      repeatCellReq(
        gridRange(rosterTab.sheetId, rowIdx, rowIdx + 1, 0, rosterCols),
        { backgroundColor: rowBg, borders: subtleRowBorder },
        'userEnteredFormat(backgroundColor,borders)',
      ),
    );

    // Col A: clickable character name hyperlink in readable light blue
    reqs.push(
      repeatCellReq(
        gridRange(rosterTab.sheetId, rowIdx, rowIdx + 1, 0, 1),
        { textFormat: { ...baseFont, bold: true, foregroundColor: DARK_THEME.textLink } },
        'userEnteredFormat.textFormat',
      ),
    );

    // Col C: Preparedness flags (HARD coral, partial SOFT amber, clean OK green)
    const hasSoftPrep = raider.softPoints.some(p => p.category === 'Preparedness');
    if (raider.hardFlags.length > 0) {
      reqs.push(
        repeatCellReq(
          gridRange(rosterTab.sheetId, rowIdx, rowIdx + 1, 2, 3),
          {
            backgroundColor: DARK_THEME.hardBg,
            textFormat: { ...baseFont, bold: true, foregroundColor: DARK_THEME.hardText },
          },
          'userEnteredFormat(backgroundColor,textFormat)',
        ),
      );
    } else if (hasSoftPrep) {
      reqs.push(
        repeatCellReq(
          gridRange(rosterTab.sheetId, rowIdx, rowIdx + 1, 2, 3),
          {
            backgroundColor: DARK_THEME.softBg,
            textFormat: { ...baseFont, bold: true, foregroundColor: DARK_THEME.softText },
          },
          'userEnteredFormat(backgroundColor,textFormat)',
        ),
      );
    } else {
      reqs.push(
        repeatCellReq(
          gridRange(rosterTab.sheetId, rowIdx, rowIdx + 1, 2, 3),
          { textFormat: { ...baseFont, bold: true, foregroundColor: DARK_THEME.okText } },
          'userEnteredFormat.textFormat',
        ),
      );
    }

    // Col D: ilvl-avg Parse (below target amber, at/above green, missing muted)
    if (raider.ilvlAvgParse !== null) {
      const below = raider.ilvlAvgParse < report.parseTargetPercentile;
      reqs.push(
        repeatCellReq(
          gridRange(rosterTab.sheetId, rowIdx, rowIdx + 1, 3, 4),
          {
            textFormat: {
              ...baseFont,
              bold: below,
              foregroundColor: below ? DARK_THEME.softText : DARK_THEME.okText,
            },
          },
          'userEnteredFormat.textFormat',
        ),
      );
    } else {
      reqs.push(
        repeatCellReq(
          gridRange(rosterTab.sheetId, rowIdx, rowIdx + 1, 3, 4),
          { textFormat: { ...baseFont, foregroundColor: DARK_THEME.textMuted } },
          'userEnteredFormat.textFormat',
        ),
      );
    }

    // Col E: Deaths (centered; amber bold if > 0)
    reqs.push(
      repeatCellReq(
        gridRange(rosterTab.sheetId, rowIdx, rowIdx + 1, 4, 5),
        {
          horizontalAlignment: 'CENTER',
          textFormat: {
            ...baseFont,
            bold: raider.deaths > 0,
            foregroundColor: raider.deaths > 0 ? DARK_THEME.softText : DARK_THEME.textMuted,
          },
        },
        'userEnteredFormat(horizontalAlignment,textFormat)',
      ),
    );

    // Col F: Top fix — bold with severity accent
    const topFixColor = raider.topFix.startsWith('[HARD]')
      ? DARK_THEME.hardText
      : raider.topFix.startsWith('[SOFT]')
        ? DARK_THEME.softText
        : raider.topFix.startsWith('[REVIEW]')
          ? DARK_THEME.reviewText
          : DARK_THEME.textMuted;
    reqs.push(
      repeatCellReq(
        gridRange(rosterTab.sheetId, rowIdx, rowIdx + 1, 5, 6),
        {
          textFormat: {
            ...baseFont,
            bold: raider.topFix !== '—',
            foregroundColor: topFixColor,
          },
        },
        'userEnteredFormat.textFormat',
      ),
    );
  }
  if (rosterRowCount > 0) {
    reqs.push(...colWidthsReqs(rosterTab.sheetId, [170, 175, 290, 200, 75, 430]));
  }

  // 4. Fix list tab styling (6 cols: A Raider, B Category, C Issue, D What to do, E Hard/SOFT, F Report)
  const fixCols = 6;
  reqs.push(
    repeatCellReq(
      gridRange(fixListTab.sheetId, 0, 1, 0, fixCols),
      {
        backgroundColor: DARK_THEME.bgHeader,
        textFormat: { ...baseFont, fontSize: 10, bold: true },
        borders: headerBorder,
      },
      'userEnteredFormat(backgroundColor,textFormat,borders)',
    ),
    rowHeightReq(fixListTab.sheetId, 0, 34),
  );

  for (let i = 0; i < report.fixList.length; i++) {
    const rowIdx = i + 1;
    const pt = report.fixList[i];
    const rowBg = i % 2 === 1 ? DARK_THEME.bgAltRow : DARK_THEME.bgBase;
    const st = severityStyle(pt.severity);

    reqs.push(
      repeatCellReq(
        gridRange(fixListTab.sheetId, rowIdx, rowIdx + 1, 0, fixCols),
        { backgroundColor: rowBg, borders: subtleRowBorder },
        'userEnteredFormat(backgroundColor,borders)',
      ),
      // Col A: Raider name bold
      repeatCellReq(
        gridRange(fixListTab.sheetId, rowIdx, rowIdx + 1, 0, 1),
        { textFormat: { ...baseFont, bold: true } },
        'userEnteredFormat.textFormat.bold',
      ),
      // Col C: Issue bold
      repeatCellReq(
        gridRange(fixListTab.sheetId, rowIdx, rowIdx + 1, 2, 3),
        { textFormat: { ...baseFont, bold: true } },
        'userEnteredFormat.textFormat.bold',
      ),
      // Col E: Severity badge (HARD coral / SOFT amber / REVIEW grey)
      repeatCellReq(
        gridRange(fixListTab.sheetId, rowIdx, rowIdx + 1, 4, 5),
        {
          backgroundColor: st.bg,
          horizontalAlignment: 'CENTER',
          textFormat: { ...baseFont, bold: true, foregroundColor: st.fg },
        },
        'userEnteredFormat(backgroundColor,horizontalAlignment,textFormat)',
      ),
      // Col F: Report hyperlink
      repeatCellReq(
        gridRange(fixListTab.sheetId, rowIdx, rowIdx + 1, 5, 6),
        { textFormat: { ...baseFont, foregroundColor: DARK_THEME.textLink } },
        'userEnteredFormat.textFormat',
      ),
    );
  }
  if (fixListRowCount > 0) {
    reqs.push(...colWidthsReqs(fixListTab.sheetId, [160, 120, 240, 420, 95, 175]));
  }

  // 5. Optional cleanup: delete empty default Sheet1
  if (typeof deleteSheetId === 'number') {
    reqs.push({
      deleteSheet: { sheetId: deleteSheetId },
    });
  }

  return reqs;
}

// ---------------------------------------------------------------------------
// Google Sheets Writer
// ---------------------------------------------------------------------------

export interface ReviewSheetWriterOptions {
  sheets?: GoogleSheetsService;
  adapter?: SheetsAdapter;
  env?: Record<string, string | undefined>;
  sheetId?: string;
  summaryTab?: string;
  rosterTab?: string;
  fixListTab?: string;
  /** Override generated timestamp shown on Summary tab (ISO-8601; useful in deterministic tests). */
  now?: () => string;
  log?: (msg: string) => void;
  logError?: (msg: string) => void;
}

export interface ReviewSheetPushResult {
  ok: boolean;
  skipped?: boolean;
  workbookTitle?: string;
  summaryTab: string;
  rosterTab: string;
  fixListTab: string;
  summaryRowsWritten: number;
  rosterRowsWritten: number;
  fixListRowsWritten: number;
  createdTabs?: string[];
  deletedDefaultSheet1?: boolean;
  formatted?: boolean;
  error?: string;
  errorCode?: string;
}

export class ReviewSheetWriter {
  readonly summaryTab: string;
  readonly rosterTab: string;
  readonly fixListTab: string;
  private readonly sheets: GoogleSheetsService;
  private readonly env: Record<string, string | undefined>;
  private readonly now: () => string;
  private readonly log: (msg: string) => void;
  private readonly logError: (msg: string) => void;

  constructor(options: ReviewSheetWriterOptions = {}) {
    this.env = options.env ?? process.env;
    this.summaryTab = options.summaryTab?.trim() || DEFAULT_SUMMARY_TAB;
    this.rosterTab = options.rosterTab?.trim() || DEFAULT_ROSTER_TAB;
    this.fixListTab = options.fixListTab?.trim() || DEFAULT_FIX_LIST_TAB;
    this.sheets = options.sheets ?? new GoogleSheetsService({
      adapter: options.adapter,
      env: this.env,
      sheetId: options.sheetId,
      tabTitle: this.rosterTab,
    });
    this.now = options.now ?? (() => new Date().toISOString());
    this.log = options.log ?? ((msg) => console.log(msg));
    this.logError = options.logError ?? ((msg) => console.error(msg));
  }

  /**
   * Ensure `Summary`, `Roster`, and `Fix list` tabs exist (auto-creating missing
   * tabs via `batchUpdate`), clear + write all three tabs with clickable WCL
   * hyperlinks, apply idempotent dark-mode formatting, and delete empty `Sheet1`
   * if present. Never throws on missing credentials or API errors — logs loudly
   * and returns `{ ok: false, ... }`.
   */
  async push(report: ImprovementReport): Promise<ReviewSheetPushResult> {
    const base: ReviewSheetPushResult = {
      ok: false,
      summaryTab: this.summaryTab,
      rosterTab: this.rosterTab,
      fixListTab: this.fixListTab,
      summaryRowsWritten: 0,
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

    try {
      // 1. Discover existing tabs; auto-create any missing target tabs when batchUpdate is available.
      let workbook = await this.sheets.getWorkbookTabs();
      const findTab = (title: string): WorkbookTabInfo | undefined =>
        workbook.tabs.find(t => t.title.toLowerCase() === title.toLowerCase());

      const desiredTabs = [this.summaryTab, this.rosterTab, this.fixListTab];
      const missingTabs = desiredTabs.filter(title => !findTab(title));
      const createdTabs: string[] = [];

      if (missingTabs.length > 0) {
        if (!this.sheets.hasBatchUpdate) {
          throw new GoogleSheetsError(
            'MISSING_SHEET',
            `missing tab(s) ${missingTabs.map(t => `"${t}"`).join(', ')} in workbook "${workbook.workbookTitle}" (batchUpdate unavailable to auto-create)`,
            'create the tabs manually or supply batchUpdate on the SheetsAdapter',
          );
        }

        const addRequests = missingTabs.map(title => ({
          addSheet: {
            properties: {
              title,
              gridProperties: { rowCount: 200, columnCount: 26 },
            },
          },
        }));
        const addResp = await this.sheets.batchUpdate(
          `/v4/spreadsheets/${encodeURIComponent(sheetId)}:batchUpdate`,
          { requests: addRequests },
        ) as {
          replies?: Array<{
            addSheet?: {
              properties?: {
                sheetId?: number;
                title?: string;
                index?: number;
                gridProperties?: { rowCount?: number; columnCount?: number };
              };
            };
          }>;
        };

        // Fold newly created tab sheetIds into our local view (or re-fetch if adapter omitted replies).
        const replies = Array.isArray(addResp?.replies) ? addResp.replies : [];
        let resolvedFromReplies = 0;
        for (const r of replies) {
          const p = r?.addSheet?.properties;
          if (p && typeof p.sheetId === 'number' && typeof p.title === 'string') {
            workbook.tabs.push({
              sheetId: p.sheetId,
              title: p.title,
              index: typeof p.index === 'number' ? p.index : workbook.tabs.length,
              rowCount: p.gridProperties?.rowCount ?? 200,
              columnCount: p.gridProperties?.columnCount ?? 26,
            });
            resolvedFromReplies++;
          }
        }
        if (resolvedFromReplies < missingTabs.length) {
          workbook = await this.sheets.getWorkbookTabs();
        }
        createdTabs.push(...missingTabs);
      }

      const summaryMeta = findTab(this.summaryTab);
      const rosterMeta = findTab(this.rosterTab);
      const fixListMeta = findTab(this.fixListTab);
      if (!summaryMeta || !rosterMeta || !fixListMeta) {
        throw new GoogleSheetsError(
          'MISSING_SHEET',
          `failed to resolve target tabs in workbook "${workbook.workbookTitle}"`,
        );
      }

      // 2. Render rows with clickable WCL hyperlinks (USER_ENTERED)
      const summaryLayout = buildSummaryLayout(report, {
        hyperlinks: true,
        workbookTitle: workbook.workbookTitle || 'WoW Forever — Raider Review',
        generatedAt: this.now(),
      });
      const rosterRows = renderRosterRows(report, { hyperlinks: true });
      const fixListRows = renderFixListRows(report, { hyperlinks: true });

      // 3. Clear + write all 3 tabs
      await this._clearAndWriteTab(sheetId, summaryMeta.title, summaryLayout.rows);
      await this._clearAndWriteTab(sheetId, rosterMeta.title, rosterRows);
      await this._clearAndWriteTab(sheetId, fixListMeta.title, fixListRows);

      // 4. Check whether default Sheet1 exists, is NOT one of our target tabs, and is empty.
      let deleteSheet1Id: number | null = null;
      const targetTitlesLower = new Set(desiredTabs.map(t => t.toLowerCase()));
      const sheet1 = workbook.tabs.find(
        t => t.title.toLowerCase() === 'sheet1' && !targetTitlesLower.has('sheet1'),
      );
      if (sheet1 && this.sheets.hasBatchUpdate) {
        const empty = await this.sheets.isTabEmpty(sheet1.title);
        if (empty) {
          deleteSheet1Id = sheet1.sheetId;
        }
      }

      // 5. Apply idempotent dark-mode styling + tab order + optional Sheet1 deletion
      let formatted = false;
      if (this.sheets.hasBatchUpdate) {
        const formatRequests = buildDarkModeFormatRequests({
          report,
          summaryTab: summaryMeta,
          rosterTab: rosterMeta,
          fixListTab: fixListMeta,
          summaryLayout,
          rosterRowCount: rosterRows.length,
          fixListRowCount: fixListRows.length,
          deleteSheetId: deleteSheet1Id,
        });
        await this.sheets.batchUpdate(
          `/v4/spreadsheets/${encodeURIComponent(sheetId)}:batchUpdate`,
          { requests: formatRequests },
        );
        formatted = true;
      }

      const rosterDataRows = Math.max(0, rosterRows.length - 1);
      const fixListDataRows = Math.max(0, fixListRows.length - 1);
      this.log(
        `[review-sheet] wrote "${summaryMeta.title}" (${summaryLayout.rows.length} rows), ` +
        `"${rosterMeta.title}" (${rosterDataRows} raider(s)), and ` +
        `"${fixListMeta.title}" (${fixListDataRows} point(s)) in "${workbook.workbookTitle}"` +
        `${createdTabs.length > 0 ? ` [created: ${createdTabs.join(', ')}]` : ''}` +
        `${deleteSheet1Id !== null ? ' [deleted empty Sheet1]' : ''}`,
      );

      return {
        ok: true,
        workbookTitle: workbook.workbookTitle,
        summaryTab: summaryMeta.title,
        rosterTab: rosterMeta.title,
        fixListTab: fixListMeta.title,
        summaryRowsWritten: summaryLayout.rows.length,
        rosterRowsWritten: rosterDataRows,
        fixListRowsWritten: fixListDataRows,
        createdTabs,
        deletedDefaultSheet1: deleteSheet1Id !== null,
        formatted,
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
