/**
 * Google Sheets writer for the `Top Consumables` tab in the WoW Forever
 * Raider Review workbook (Issue #107 / T23).
 *
 * Publishes a dark-mode description header block (title, method, column
 * definitions, per-spec N note) followed by the filterable empirical table:
 *   Class | Spec | Role | Category | Consumable | Usage % | Parses (n/N) | vs Wowhead Tier
 *
 * Uses the exact same `GoogleSheetsService` / `SheetsAdapter` seam and
 * `DARK_THEME` palette as T18 (`review-sheet-writer.ts`), with frozen table
 * header row, `BasicFilter` on the table range, clean column widths, and
 * strictly idempotent re-runs.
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

/** Build the 6-row description header block placed above the table header (rows 1–6). */
export function buildTopConsumablesDescriptionRows(
  dataset: TopConsumablesDataset,
  options: { minUsagePct?: number } = {},
): string[][] {
  const minUsagePct = options.minUsagePct ?? 4;
  const enc = dataset.encounters[0];
  const encLabel = enc?.name ?? 'Bandalar, Summit Guardian';
  const sampledCounts = dataset.specs.map(s => s.parsesSampled).filter(n => n > 0);
  const minN = sampledCounts.length > 0 ? Math.min(...sampledCounts) : 0;
  const maxN = sampledCounts.length > 0 ? Math.max(...sampledCounts) : 0;
  const nRange = minN === maxN ? `${minN}` : `${minN}–${maxN}`;

  const padRow = (text: string): string[] => [text, '', '', '', '', '', '', ''];

  return [
    padRow(`Top-100 Parser Consumable Usage — WoW: Forever Phase 1 (${encLabel})`),
    padRow(
      `Method: Sampled from Warcraft Logs top-100 parses per class/spec on ${encLabel} (20-man, Forever); ` +
      `N = top-100 parses sampled per spec (${nRange} of top 100 across ${dataset.totalSpecs} specs, ${dataset.totalParsesSampled} parses total). ` +
      `Consumables detected from CombatantInfo pre-pull auras, cast events (potions/runes/explosives), and weapon temporary enchants.`,
    ),
    padRow(
      `Columns — Usage %: share of sampled top-100 parses for that spec that used the consumable (= n/N).  |  ` +
      `Parses (n/N): n parses out of N sampled top-100 parses for that spec used it (e.g. "27/30" = 27 of 30 sampled parses, 90%).`,
    ),
    padRow(
      `Columns — Category / Consumable: consumable category (Flask, Elixir, Food, Weapon Buff, Potion, Rune, Explosive, Utility, Healthstone) then item name.  |  ` +
      `vs Wowhead Tier: match against Wowhead Forever guide (Primary / Alternative / Not on Wowhead).`,
    ),
    padRow(
      `Note: Percentages are per-spec (N varies by spec: ${nRange}); showing items with >= ${minUsagePct}% usage. ` +
      `Sorted by Class → Spec → Role → Category → Usage % desc.`,
    ),
    padRow(''),
  ];
}

/**
 * Flatten a `TopConsumablesDataset` into deterministic sorted rows for the
 * `Top Consumables` tab, prefixed by the description header block (rows 1–6)
 * with the table header on row 7 (0-indexed `tableHeaderRowIndex = 6`).
 */
export function buildTopConsumablesRowData(
  dataset: TopConsumablesDataset,
  options: { minUsagePct?: number } = {},
): {
  descriptionRows: string[][];
  tableHeaderRowIndex: number;
  header: string[];
  rows: string[][];
  meta: TopConsumablesRowMeta[];
} {
  const minUsagePct = options.minUsagePct ?? 4;
  const descriptionRows = buildTopConsumablesDescriptionRows(dataset, { minUsagePct });
  const tableHeaderRowIndex = descriptionRows.length;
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
  const rows: string[][] = [...descriptionRows, header];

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

  return { descriptionRows, tableHeaderRowIndex, header, rows, meta };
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
  tableHeaderRowIndex?: number;
}): Array<Record<string, unknown>> {
  const { tab, meta, tableHeaderRowIndex = 6 } = input;
  const cols = 8;
  const totalRows = tableHeaderRowIndex + 1 + meta.length;
  const reqs: Array<Record<string, unknown>> = [];
  const baseFont = { fontFamily: 'Roboto', fontSize: 10, foregroundColor: DARK_THEME.textPrimary, bold: false };
  const subtleBorder = {
    bottom: { style: 'SOLID', width: 1, color: DARK_THEME.borderSubtle },
  };
  const headerBorder = {
    bottom: { style: 'SOLID_MEDIUM', width: 2, color: DARK_THEME.borderHeader },
  };

  // Clear any prior merges in the header/description block before re-applying (strictly idempotent)
  if (tableHeaderRowIndex > 0) {
    reqs.push({
      unmergeCells: {
        range: gridRange(tab.sheetId, 0, tableHeaderRowIndex + 1, 0, cols),
      },
    });
  }

  // Resize grid + freeze down through the table header row (not frozenColumnCount so merged A:H banner rows are valid)
  reqs.push({
    updateSheetProperties: {
      properties: {
        sheetId: tab.sheetId,
        tabColorStyle: { rgbColor: DARK_THEME.tabSummary },
        gridProperties: {
          frozenRowCount: tableHeaderRowIndex + 1,
          frozenColumnCount: 0,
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

  // Description header block styling (rows 0..tableHeaderRowIndex-1)
  if (tableHeaderRowIndex > 0) {
    // Merge each non-spacer description row across A:H so full text reads cleanly without clipping
    const descContentRows = Math.max(0, tableHeaderRowIndex - 1);
    for (let r = 0; r < descContentRows; r++) {
      reqs.push({
        mergeCells: {
          range: gridRange(tab.sheetId, r, r + 1, 0, cols),
          mergeType: 'MERGE_ALL',
        },
      });
    }

    // Row 0: Title banner
    reqs.push(
      repeatCellReq(
        gridRange(tab.sheetId, 0, 1, 0, cols),
        {
          backgroundColor: DARK_THEME.bgHeader,
          textFormat: { ...baseFont, fontSize: 12, bold: true },
          wrapStrategy: 'WRAP',
          borders: headerBorder,
        },
        'userEnteredFormat(backgroundColor,textFormat,wrapStrategy,borders)',
      ),
      {
        updateDimensionProperties: {
          range: { sheetId: tab.sheetId, dimension: 'ROWS', startIndex: 0, endIndex: 1 },
          properties: { pixelSize: 32 },
          fields: 'pixelSize',
        },
      },
    );

    // Rows 1..descContentRows-2: Method & column definitions
    if (descContentRows > 2) {
      reqs.push(
        repeatCellReq(
          gridRange(tab.sheetId, 1, descContentRows - 1, 0, cols),
          {
            backgroundColor: DARK_THEME.bgSection,
            textFormat: { ...baseFont, fontSize: 10, foregroundColor: DARK_THEME.textPrimary },
            wrapStrategy: 'WRAP',
            borders: subtleBorder,
          },
          'userEnteredFormat(backgroundColor,textFormat,wrapStrategy,borders)',
        ),
        {
          updateDimensionProperties: {
            range: { sheetId: tab.sheetId, dimension: 'ROWS', startIndex: 1, endIndex: descContentRows - 1 },
            properties: { pixelSize: 34 },
            fields: 'pixelSize',
          },
        },
      );
    }

    // Last content row: muted italic per-spec N / sorting note
    if (descContentRows >= 2) {
      const noteRow = descContentRows - 1;
      reqs.push(
        repeatCellReq(
          gridRange(tab.sheetId, noteRow, noteRow + 1, 0, cols),
          {
            backgroundColor: DARK_THEME.bgSection,
            textFormat: { ...baseFont, fontSize: 9, italic: true, foregroundColor: DARK_THEME.textMuted },
            wrapStrategy: 'WRAP',
            borders: subtleBorder,
          },
          'userEnteredFormat(backgroundColor,textFormat,wrapStrategy,borders)',
        ),
        {
          updateDimensionProperties: {
            range: { sheetId: tab.sheetId, dimension: 'ROWS', startIndex: noteRow, endIndex: noteRow + 1 },
            properties: { pixelSize: 24 },
            fields: 'pixelSize',
          },
        },
      );
    }

    // Spacer row directly above table header
    reqs.push({
      updateDimensionProperties: {
        range: { sheetId: tab.sheetId, dimension: 'ROWS', startIndex: tableHeaderRowIndex - 1, endIndex: tableHeaderRowIndex },
        properties: { pixelSize: 10 },
        fields: 'pixelSize',
      },
    });
  }

  // Table header row styling (shifted below description block)
  reqs.push(
    repeatCellReq(
      gridRange(tab.sheetId, tableHeaderRowIndex, tableHeaderRowIndex + 1, 0, cols),
      {
        backgroundColor: DARK_THEME.bgHeader,
        textFormat: { ...baseFont, bold: true },
        borders: headerBorder,
      },
      'userEnteredFormat(backgroundColor,textFormat,borders)',
    ),
    {
      updateDimensionProperties: {
        range: { sheetId: tab.sheetId, dimension: 'ROWS', startIndex: tableHeaderRowIndex, endIndex: tableHeaderRowIndex + 1 },
        properties: { pixelSize: 34 },
        fields: 'pixelSize',
      },
    },
  );

  // Zebra striping + usage % / tier highlights for data rows
  for (let i = 0; i < meta.length; i++) {
    const rowIdx = tableHeaderRowIndex + 1 + i;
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

  // Basic filter strictly on the table range (header row through last data row, excluding description block)
  reqs.push({
    setBasicFilter: {
      filter: {
        range: gridRange(tab.sheetId, tableHeaderRowIndex, totalRows, 0, cols),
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

      const { rows, meta, tableHeaderRowIndex } = buildTopConsumablesRowData(dataset, { minUsagePct: this.minUsagePct });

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
        const formatReqs = buildTopConsumablesFormatRequests({ tab, meta, tableHeaderRowIndex });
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
