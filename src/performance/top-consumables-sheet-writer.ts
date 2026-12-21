/**
 * Google Sheets writer for the `Top Consumables` tab in the WoW Forever
 * Raider Review workbook (Issue #107 / T23).
 *
 * Publishes empirical top-parser consumable usage per class/spec/role alongside
 * Wowhead T21 tier cross-references:
 *   Class | Spec | Role | Category | Consumable | Usage % | Parses (n/N) | vs Wowhead Tier
 *
 * Uses the exact same `GoogleSheetsService` / `SheetsAdapter` seam and
 * `DARK_THEME` palette as T18 (`review-sheet-writer.ts`), with frozen header
 * row, `BasicFilter`, clean column widths, and strictly idempotent re-runs.
 */
import {
  GoogleSheetsError,
  GoogleSheetsService,
  sheetsCredsPresent,
} from '../services/google-sheets.ts';
import type { SheetsAdapter, WorkbookTabInfo } from '../services/google-sheets.ts';
import {
  DARK_THEME,
  quoteSheetTab,
} from './review-sheet-writer.ts';
import type { RgbColor } from './review-sheet-writer.ts';
import { CATEGORY_ORDER } from './top-consumables.ts';
import type {
  TopConsumablesDataset,
  TopConsumableCategory,
  WowheadTierMatch,
} from './top-consumables.ts';

export const DEFAULT_TOP_CONSUMABLES_TAB = 'Top Consumables';

export interface TopConsumablesRowMeta {
  className: string;
  specName: string;
  role: string;
  category: TopConsumableCategory;
  consumable: string;
  usagePct: number;
  count: number;
  sampled: number;
  vsWowheadTier: WowheadTierMatch;
}

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Flatten a `TopConsumablesDataset` into deterministic sorted rows for the
 * `Top Consumables` tab (default minUsagePct = 4% to keep the sheet scannable
 * while retaining every meaningful consumable used by >=1–2 top parsers).
 */
export function buildTopConsumablesRowData(
  dataset: TopConsumablesDataset,
  options: { minUsagePct?: number } = {},
): { header: string[]; rows: string[][]; meta: TopConsumablesRowMeta[] } {
  const minUsagePct = options.minUsagePct ?? 4;
  const header = [
    'Class',
    'Spec',
    'Role',
    'Category',
    'Consumable',
    'Usage %',
    'Parses (n/N)',
    'vs Wowhead Tier',
  ];

  const sortedSpecs = [...dataset.specs].sort((a, b) =>
    compareAscii(a.className, b.className) ||
    compareAscii(a.specName, b.specName) ||
    compareAscii(a.role, b.role),
  );

  const meta: TopConsumablesRowMeta[] = [];
  const rows: string[][] = [header];

  for (const spec of sortedSpecs) {
    for (const cat of CATEGORY_ORDER) {
      const items = spec.itemsByCategory[cat] ?? [];
      for (const item of items) {
        if (item.pct < minUsagePct) continue;
        meta.push({
          className: spec.className,
          specName: spec.specName,
          role: spec.role,
          category: cat,
          consumable: item.name,
          usagePct: item.pct,
          count: item.count,
          sampled: spec.parsesSampled,
          vsWowheadTier: item.vsWowheadTier,
        });
        rows.push([
          spec.className,
          spec.specName,
          spec.role,
          cat,
          item.name,
          `${item.pct}%`,
          `${item.count}/${spec.parsesSampled}`,
          item.vsWowheadTier,
        ]);
      }
    }
  }

  return { header, rows, meta };
}

export function renderTopConsumablesRows(
  dataset: TopConsumablesDataset,
  options: { minUsagePct?: number } = {},
): string[][] {
  return buildTopConsumablesRowData(dataset, options).rows;
}

// ---------------------------------------------------------------------------
// Dark-Mode BatchUpdate Requests (matching T18 DARK_THEME)
// ---------------------------------------------------------------------------

function gridRange(
  sheetId: number,
  startRowIndex: number,
  endRowIndex: number,
  startColumnIndex: number,
  endColumnIndex: number,
) {
  return { sheetId, startRowIndex, endRowIndex, startColumnIndex, endColumnIndex };
}

function repeatCellReq(
  range: ReturnType<typeof gridRange>,
  userEnteredFormat: Record<string, unknown>,
  fields: string,
) {
  return {
    repeatCell: {
      range,
      cell: { userEnteredFormat },
      fields,
    },
  };
}

function tierBadgeStyle(tier: WowheadTierMatch): { bg: RgbColor; fg: RgbColor } {
  if (tier === 'Primary' || tier === 'Standards: Minimum') {
    return { bg: { red: 0.12, green: 0.25, blue: 0.18 }, fg: DARK_THEME.okText };
  }
  if (tier === 'Alternative' || tier === 'Standards: Good' || tier === 'Standards: Luxury') {
    return { bg: DARK_THEME.softBg, fg: DARK_THEME.softText };
  }
  return { bg: DARK_THEME.reviewBg, fg: DARK_THEME.reviewText };
}

export function buildTopConsumablesFormatRequests(input: {
  tab: WorkbookTabInfo;
  meta: TopConsumablesRowMeta[];
}): Array<Record<string, unknown>> {
  const { tab, meta } = input;
  const cols = 8;
  const totalRows = meta.length + 1;
  const reqs: Array<Record<string, unknown>> = [];
  const baseFont = { fontFamily: 'Roboto', fontSize: 10, foregroundColor: DARK_THEME.textPrimary, bold: false };
  const subtleBorder = {
    bottom: { style: 'SOLID', width: 1, color: DARK_THEME.borderSubtle },
  };
  const headerBorder = {
    bottom: { style: 'SOLID_MEDIUM', width: 2, color: DARK_THEME.borderHeader },
  };

  // Resize grid if needed + freeze header row + tab color
  reqs.push({
    updateSheetProperties: {
      properties: {
        sheetId: tab.sheetId,
        tabColorStyle: { rgbColor: DARK_THEME.tabSummary },
        gridProperties: {
          frozenRowCount: 1,
          frozenColumnCount: 2,
          rowCount: Math.max(totalRows + 10, 50),
          columnCount: Math.max(cols, 10),
        },
      },
      fields: 'tabColorStyle,gridProperties(frozenRowCount,frozenColumnCount,rowCount,columnCount)',
    },
  });

  // Base dark background for populated region
  reqs.push(
    repeatCellReq(
      gridRange(tab.sheetId, 0, Math.max(totalRows, 2), 0, cols),
      {
        backgroundColor: DARK_THEME.bgBase,
        textFormat: baseFont,
        verticalAlignment: 'MIDDLE',
        wrapStrategy: 'CLIP',
      },
      'userEnteredFormat(backgroundColor,textFormat,verticalAlignment,wrapStrategy)',
    ),
  );

  // Header row styling
  reqs.push(
    repeatCellReq(
      gridRange(tab.sheetId, 0, 1, 0, cols),
      {
        backgroundColor: DARK_THEME.bgHeader,
        textFormat: { ...baseFont, bold: true },
        borders: headerBorder,
      },
      'userEnteredFormat(backgroundColor,textFormat,borders)',
    ),
    {
      updateDimensionProperties: {
        range: { sheetId: tab.sheetId, dimension: 'ROWS', startIndex: 0, endIndex: 1 },
        properties: { pixelSize: 34 },
        fields: 'pixelSize',
      },
    },
  );

  // Zebra striping + usage % / tier highlights (grouped per row for clean dark readability)
  for (let i = 0; i < meta.length; i++) {
    const rowIdx = i + 1;
    const m = meta[i];
    const rowBg = i % 2 === 1 ? DARK_THEME.bgAltRow : DARK_THEME.bgBase;
    const badge = tierBadgeStyle(m.vsWowheadTier);
    const usageColor = m.usagePct >= 75
      ? DARK_THEME.okText
      : m.usagePct >= 30
        ? DARK_THEME.softText
        : DARK_THEME.textMuted;

    reqs.push(
      repeatCellReq(
        gridRange(tab.sheetId, rowIdx, rowIdx + 1, 0, cols),
        { backgroundColor: rowBg, borders: subtleBorder },
        'userEnteredFormat(backgroundColor,borders)',
      ),
      repeatCellReq(
        gridRange(tab.sheetId, rowIdx, rowIdx + 1, 5, 6),
        {
          horizontalAlignment: 'RIGHT',
          textFormat: { ...baseFont, bold: m.usagePct >= 50, foregroundColor: usageColor },
        },
        'userEnteredFormat(horizontalAlignment,textFormat)',
      ),
      repeatCellReq(
        gridRange(tab.sheetId, rowIdx, rowIdx + 1, 6, 7),
        {
          horizontalAlignment: 'CENTER',
          textFormat: { ...baseFont, foregroundColor: DARK_THEME.textMuted },
        },
        'userEnteredFormat(horizontalAlignment,textFormat)',
      ),
      repeatCellReq(
        gridRange(tab.sheetId, rowIdx, rowIdx + 1, 7, 8),
        {
          backgroundColor: badge.bg,
          horizontalAlignment: 'CENTER',
          textFormat: { ...baseFont, bold: true, foregroundColor: badge.fg },
        },
        'userEnteredFormat(backgroundColor,horizontalAlignment,textFormat)',
      ),
    );
  }

  // Column widths
  const widths = [100, 130, 80, 120, 260, 90, 105, 145];
  widths.forEach((pixelSize, colIdx) => {
    reqs.push({
      updateDimensionProperties: {
        range: { sheetId: tab.sheetId, dimension: 'COLUMNS', startIndex: colIdx, endIndex: colIdx + 1 },
        properties: { pixelSize },
        fields: 'pixelSize',
      },
    });
  });

  // Basic filter over populated range (idempotent)
  reqs.push({
    setBasicFilter: {
      filter: {
        range: gridRange(tab.sheetId, 0, totalRows, 0, cols),
      },
    },
  });

  return reqs;
}

// ---------------------------------------------------------------------------
// Writer Class
// ---------------------------------------------------------------------------

export interface TopConsumablesSheetWriterOptions {
  sheets?: GoogleSheetsService;
  adapter?: SheetsAdapter;
  env?: Record<string, string | undefined>;
  sheetId?: string;
  tabName?: string;
  minUsagePct?: number;
  log?: (msg: string) => void;
  logError?: (msg: string) => void;
}

export interface TopConsumablesSheetPushResult {
  ok: boolean;
  skipped?: boolean;
  workbookTitle?: string;
  tabName: string;
  tabSheetId?: number;
  rowsWritten: number;
  createdTab?: boolean;
  formatted?: boolean;
  error?: string;
  errorCode?: string;
}

export class TopConsumablesSheetWriter {
  readonly tabName: string;
  readonly minUsagePct: number;
  private readonly sheets: GoogleSheetsService;
  private readonly env: Record<string, string | undefined>;
  private readonly log: (msg: string) => void;
  private readonly logError: (msg: string) => void;

  constructor(options: TopConsumablesSheetWriterOptions = {}) {
    this.env = options.env ?? process.env;
    this.tabName = options.tabName?.trim() || DEFAULT_TOP_CONSUMABLES_TAB;
    this.minUsagePct = options.minUsagePct ?? 4;
    this.sheets = options.sheets ?? new GoogleSheetsService({
      adapter: options.adapter,
      env: this.env,
      sheetId: options.sheetId,
      tabTitle: this.tabName,
    });
    this.log = options.log ?? ((m) => console.log(m));
    this.logError = options.logError ?? ((m) => console.error(m));
  }

  async push(dataset: TopConsumablesDataset): Promise<TopConsumablesSheetPushResult> {
    const base: TopConsumablesSheetPushResult = {
      ok: false,
      tabName: this.tabName,
      rowsWritten: 0,
    };

    if (!this.sheets.hasCustomAdapter && !sheetsCredsPresent(this.env)) {
      const msg = 'Google Sheets credentials not configured — skipping Top Consumables push.';
      this.logError(`[top-consumables-sheet] ${msg}`);
      return { ...base, skipped: true, error: msg };
    }

    const sheetId = this.sheets.sheetId;
    if (!sheetId || /your_/.test(sheetId)) {
      const msg = 'no Google Sheet ID configured — set GOOGLE_SHEET_ID in .env';
      this.logError(`[top-consumables-sheet] ${msg}`);
      return { ...base, skipped: true, error: msg, errorCode: 'MISSING_SHEET' };
    }

    try {
      const workbook = await this.sheets.getWorkbookTabs();
      let tab = workbook.tabs.find(t => t.title.toLowerCase() === this.tabName.toLowerCase());
      let createdTab = false;

      const { rows, meta } = buildTopConsumablesRowData(dataset, { minUsagePct: this.minUsagePct });

      if (!tab) {
        if (!this.sheets.hasBatchUpdate) {
          throw new GoogleSheetsError(
            'MISSING_SHEET',
            `missing tab "${this.tabName}" in workbook "${workbook.workbookTitle}" (batchUpdate unavailable)`,
          );
        }
        const addResp = await this.sheets.batchUpdate(
          `/v4/spreadsheets/${encodeURIComponent(sheetId)}:batchUpdate`,
          {
            requests: [{
              addSheet: {
                properties: {
                  title: this.tabName,
                  gridProperties: { rowCount: Math.max(rows.length + 10, 50), columnCount: 10 },
                },
              },
            }],
          },
        ) as { replies?: Array<{ addSheet?: { properties?: { sheetId?: number; title?: string; index?: number; gridProperties?: { rowCount?: number; columnCount?: number } } } }> };
        const props = addResp?.replies?.[0]?.addSheet?.properties;
        tab = {
          sheetId: props?.sheetId ?? 0,
          title: props?.title ?? this.tabName,
          index: props?.index ?? workbook.tabs.length,
          rowCount: props?.gridProperties?.rowCount ?? Math.max(rows.length + 10, 50),
          columnCount: props?.gridProperties?.columnCount ?? 10,
        };
        createdTab = true;
      }

      const encodedTab = encodeURIComponent(`${quoteSheetTab(tab.title)}!A:H`);
      await this.sheets.clearValues(`/v4/spreadsheets/${encodeURIComponent(sheetId)}/values/${encodedTab}:clear`);

      const writeRange = encodeURIComponent(`${quoteSheetTab(tab.title)}!A1:H${rows.length}`);
      await this.sheets.updateValues(
        `/v4/spreadsheets/${encodeURIComponent(sheetId)}/values/${writeRange}?valueInputOption=USER_ENTERED`,
        { values: rows },
      );

      let formatted = false;
      if (this.sheets.hasBatchUpdate) {
        const formatReqs = buildTopConsumablesFormatRequests({ tab, meta });
        await this.sheets.batchUpdate(
          `/v4/spreadsheets/${encodeURIComponent(sheetId)}:batchUpdate`,
          { requests: formatReqs },
        );
        formatted = true;
      }

      this.log(
        `[top-consumables-sheet] pushed ${rows.length} row(s) (${meta.length} data rows) to "${tab.title}" ` +
        `(sheetId=${tab.sheetId}) in "${workbook.workbookTitle}"${createdTab ? ' [created tab]' : ''}.`,
      );
      return {
        ok: true,
        workbookTitle: workbook.workbookTitle,
        tabName: tab.title,
        tabSheetId: tab.sheetId,
        rowsWritten: rows.length,
        createdTab,
        formatted,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const code = err instanceof GoogleSheetsError ? err.code : undefined;
      this.logError(`[top-consumables-sheet] push failed: ${msg}`);
      return { ...base, error: msg, errorCode: code };
    }
  }
}
