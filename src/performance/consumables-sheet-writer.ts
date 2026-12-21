/**
 * Wowhead Forever Consumables Reference loader, deterministic flattener, and
 * dark-mode Google Sheet publisher (Issue #104 / T21).
 *
 * Reads `src/data/forever-consumables-reference.json` (CONSUMABLES ONLY — no enchants)
 * and writes an organized, filterable `'Consumables'` tab into the Raider Review
 * workbook using the existing `GoogleSheetsService` / `SheetsAdapter` seam and
 * matching the T18 dark-mode palette (`DARK_THEME`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  GoogleSheetsError,
  GoogleSheetsService,
  sheetsCredsPresent,
} from '../services/google-sheets.ts';
import type { SheetsAdapter, WorkbookTabInfo } from '../services/google-sheets.ts';
import { DARK_THEME, quoteSheetTab } from './review-sheet-writer.ts';

export const DEFAULT_CONSUMABLES_TAB = 'Consumables';

export const CONSUMABLES_HEADER: readonly string[] = [
  'Class',
  'Spec',
  'Role',
  'Section',
  'Type/Effect',
  'Item',
  'Tier (Primary/Alternative)',
  'Notes (limit/cooldown)',
];

/** Canonical section display & sort order per T21 (#104). */
export const CANONICAL_SECTION_ORDER: readonly string[] = [
  'Flasks',
  'Elixirs / Juju',
  'Weapon Buffs',
  'Food',
  'Blasted Lands',
  'Potions',
  'Resource Recovery',
  'Target Dummy',
  'Explosives',
  'Special',
  'Scrolls',
  'Ammo',
  'Engineering Utility',
];

export type ConsumableTier = 'Primary' | 'Alternative';

export interface ConsumableTypeEntry {
  type: string;
  primary: string[];
  alternatives: string[];
  note?: string;
}

export interface ConsumableSectionEntry {
  section: string;
  limitNote: string;
  types: ConsumableTypeEntry[];
}

export interface SpecConsumablesEntry {
  class: string;
  spec: string;
  role: string;
  sourceUrl: string;
  pageTitle?: string;
  fetchedAt: string;
  templateFormat?: string;
  sections: ConsumableSectionEntry[];
}

export interface ConsumablesReferenceData {
  schemaVersion: string;
  source: string;
  generatedAt: string;
  specCount: number;
  missingSpecs: Array<{
    class: string;
    spec: string;
    role: string;
    url: string;
    status: number;
  }>;
  specs: SpecConsumablesEntry[];
}

export interface FlatConsumableRow {
  className: string;
  spec: string;
  role: string;
  section: string;
  typeEffect: string;
  item: string;
  tier: ConsumableTier;
  notes: string;
}

// ---------------------------------------------------------------------------
// Loader
// ---------------------------------------------------------------------------

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_CONSUMABLES_REFERENCE_PATH = path.resolve(
  __dirname,
  '../data/forever-consumables-reference.json',
);

export function loadConsumablesReference(
  filePath: string = DEFAULT_CONSUMABLES_REFERENCE_PATH,
): ConsumablesReferenceData {
  const raw = fs.readFileSync(filePath, 'utf-8');
  const parsed = JSON.parse(raw) as ConsumablesReferenceData;
  if (!parsed || !Array.isArray(parsed.specs)) {
    throw new Error(`Invalid consumables reference JSON at ${filePath}: missing specs array`);
  }
  return parsed;
}

// ---------------------------------------------------------------------------
// Deterministic Flattening & Rendering
// ---------------------------------------------------------------------------

function sectionSortIndex(section: string): number {
  const idx = CANONICAL_SECTION_ORDER.indexOf(section);
  return idx >= 0 ? idx : CANONICAL_SECTION_ORDER.length;
}

function combineNotes(limitNote: string, typeNote?: string): string {
  const a = limitNote.trim();
  const b = (typeNote ?? '').trim();
  if (a && b) return `${a} — ${b}`;
  return a || b;
}

/**
 * Flatten the structured JSON into deterministically sorted item rows:
 *   Class -> Spec -> Role -> Section (canonical order) -> Type/Effect -> Tier (Primary first) -> Item.
 */
export function flattenConsumablesReference(data: ConsumablesReferenceData): FlatConsumableRow[] {
  const flat: FlatConsumableRow[] = [];

  for (const spec of data.specs) {
    for (const sec of spec.sections) {
      for (const t of sec.types) {
        const notes = combineNotes(sec.limitNote, t.note);
        for (const item of t.primary) {
          flat.push({
            className: spec.class,
            spec: spec.spec,
            role: spec.role,
            section: sec.section,
            typeEffect: t.type,
            item,
            tier: 'Primary',
            notes,
          });
        }
        for (const item of t.alternatives) {
          flat.push({
            className: spec.class,
            spec: spec.spec,
            role: spec.role,
            section: sec.section,
            typeEffect: t.type,
            item,
            tier: 'Alternative',
            notes,
          });
        }
      }
    }
  }

  flat.sort((a, b) => {
    const cmpClass = a.className.localeCompare(b.className);
    if (cmpClass !== 0) return cmpClass;
    const cmpSpec = a.spec.localeCompare(b.spec);
    if (cmpSpec !== 0) return cmpSpec;
    const cmpRole = a.role.localeCompare(b.role);
    if (cmpRole !== 0) return cmpRole;

    const secA = sectionSortIndex(a.section);
    const secB = sectionSortIndex(b.section);
    if (secA !== secB) return secA - secB;
    const cmpSec = a.section.localeCompare(b.section);
    if (cmpSec !== 0) return cmpSec;

    const cmpType = a.typeEffect.localeCompare(b.typeEffect);
    if (cmpType !== 0) return cmpType;

    if (a.tier !== b.tier) return a.tier === 'Primary' ? -1 : 1;
    return a.item.localeCompare(b.item);
  });

  return flat;
}

/** Render row 1 header + all sorted data rows for Google Sheets values.update. */
export function renderConsumablesSheetRows(data: ConsumablesReferenceData): {
  flat: FlatConsumableRow[];
  rows: string[][];
} {
  const flat = flattenConsumablesReference(data);
  const rows: string[][] = [
    [...CONSUMABLES_HEADER],
    ...flat.map(r => [
      r.className,
      r.spec,
      r.role,
      r.section,
      r.typeEffect,
      r.item,
      r.tier,
      r.notes,
    ]),
  ];
  return { flat, rows };
}

// ---------------------------------------------------------------------------
// Idempotent Dark-Mode Formatting (matches T18 DARK_THEME)
// ---------------------------------------------------------------------------

const TAB_COLOR_CONSUMABLES = { red: 0.6314, green: 0.2588, blue: 0.9569 }; // #a142f4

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

/**
 * Build 100% idempotent Sheets API `batchUpdate` requests styling the
 * `'Consumables'` tab in dark mode (matching `DARK_THEME`), with frozen
 * row 1 header, spec-grouped alternating shading, Primary/Alternative tier
 * accents, explicit column widths, and an active BasicFilter on row 1.
 */
export function buildConsumablesFormatRequests(
  tab: WorkbookTabInfo,
  flat: readonly FlatConsumableRow[],
): Array<Record<string, unknown>> {
  const colCount = CONSUMABLES_HEADER.length;
  const totalRows = flat.length + 1;
  const targetGridRows = Math.max(tab.rowCount, totalRows + 50);
  const targetGridCols = Math.max(tab.columnCount, colCount);

  const baseFont = {
    fontFamily: 'Roboto',
    fontSize: 10,
    foregroundColor: DARK_THEME.textPrimary,
    bold: false,
  };
  const headerBorder = {
    bottom: { style: 'SOLID', width: 2, color: DARK_THEME.borderHeader },
  };
  const subtleRowBorder = {
    bottom: { style: 'SOLID', width: 1, color: DARK_THEME.borderSubtle },
  };

  const reqs: Array<Record<string, unknown>> = [];

  // 1. Tab properties: purple accent tab, frozen row 1 header, sufficient grid dimensions
  reqs.push({
    updateSheetProperties: {
      properties: {
        sheetId: tab.sheetId,
        tabColor: TAB_COLOR_CONSUMABLES,
        gridProperties: {
          rowCount: targetGridRows,
          columnCount: targetGridCols,
          frozenRowCount: 1,
          frozenColumnCount: 0,
        },
      },
      fields: 'tabColor,gridProperties(rowCount,columnCount,frozenRowCount,frozenColumnCount)',
    },
  });

  // 2. Full-sheet dark canvas
  reqs.push(
    repeatCellReq(
      { sheetId: tab.sheetId },
      {
        backgroundColor: DARK_THEME.bgBase,
        textFormat: baseFont,
        verticalAlignment: 'MIDDLE',
        wrapStrategy: 'WRAP',
      },
      'userEnteredFormat(backgroundColor,textFormat,verticalAlignment,wrapStrategy)',
    ),
  );

  // 3. Header row (row 0)
  reqs.push(
    repeatCellReq(
      gridRange(tab.sheetId, 0, 1, 0, colCount),
      {
        backgroundColor: DARK_THEME.bgHeader,
        textFormat: { ...baseFont, bold: true },
        borders: headerBorder,
      },
      'userEnteredFormat(backgroundColor,textFormat,borders)',
    ),
    {
      updateDimensionProperties: {
        range: {
          sheetId: tab.sheetId,
          dimension: 'ROWS',
          startIndex: 0,
          endIndex: 1,
        },
        properties: { pixelSize: 34 },
        fields: 'pixelSize',
      },
    },
  );

  if (flat.length > 0) {
    // 4. Subtle row dividers across all data rows
    reqs.push(
      repeatCellReq(
        gridRange(tab.sheetId, 1, totalRows, 0, colCount),
        { borders: subtleRowBorder },
        'userEnteredFormat.borders',
      ),
    );

    // 5. Spec-grouped alternating dark shading (#1b1d21 / #22252b) for clean scanning
    let specGroupIndex = 0;
    let runStart = 0;
    while (runStart < flat.length) {
      const key = `${flat[runStart].className}|${flat[runStart].spec}|${flat[runStart].role}`;
      let runEnd = runStart + 1;
      while (
        runEnd < flat.length &&
        `${flat[runEnd].className}|${flat[runEnd].spec}|${flat[runEnd].role}` === key
      ) {
        runEnd++;
      }
      if (specGroupIndex % 2 === 1) {
        reqs.push(
          repeatCellReq(
            gridRange(tab.sheetId, runStart + 1, runEnd + 1, 0, colCount),
            { backgroundColor: DARK_THEME.bgAltRow },
            'userEnteredFormat.backgroundColor',
          ),
        );
      }
      specGroupIndex++;
      runStart = runEnd;
    }

    // 6. Column-level typography accents:
    //    Col A (Class) bold, Col C (Role) centered, Col F (Item) bold, Col H (Notes) muted
    reqs.push(
      repeatCellReq(
        gridRange(tab.sheetId, 1, totalRows, 0, 1),
        { textFormat: { ...baseFont, bold: true } },
        'userEnteredFormat.textFormat.bold',
      ),
      repeatCellReq(
        gridRange(tab.sheetId, 1, totalRows, 2, 3),
        { horizontalAlignment: 'CENTER' },
        'userEnteredFormat.horizontalAlignment',
      ),
      repeatCellReq(
        gridRange(tab.sheetId, 1, totalRows, 5, 6),
        { textFormat: { ...baseFont, bold: true } },
        'userEnteredFormat.textFormat.bold',
      ),
      repeatCellReq(
        gridRange(tab.sheetId, 1, totalRows, 7, 8),
        { textFormat: { ...baseFont, foregroundColor: DARK_THEME.textMuted } },
        'userEnteredFormat.textFormat.foregroundColor',
      ),
    );

    // 7. Tier column (Col G, index 6): grouped contiguous runs (Primary green bold, Alternative amber)
    let tierStart = 0;
    while (tierStart < flat.length) {
      const tier = flat[tierStart].tier;
      let tierEnd = tierStart + 1;
      while (tierEnd < flat.length && flat[tierEnd].tier === tier) {
        tierEnd++;
      }
      const isPrimary = tier === 'Primary';
      reqs.push(
        repeatCellReq(
          gridRange(tab.sheetId, tierStart + 1, tierEnd + 1, 6, 7),
          {
            horizontalAlignment: 'CENTER',
            textFormat: {
              ...baseFont,
              bold: isPrimary,
              foregroundColor: isPrimary ? DARK_THEME.okText : DARK_THEME.softText,
            },
          },
          'userEnteredFormat(horizontalAlignment,textFormat)',
        ),
      );
      tierStart = tierEnd;
    }
  }

  // 8. Active BasicFilter covering header + all data rows (idempotent replacement)
  reqs.push({
    setBasicFilter: {
      filter: {
        range: gridRange(tab.sheetId, 0, totalRows, 0, colCount),
      },
    },
  });

  // 9. Readable explicit column widths:
  //    Class | Spec | Role | Section | Type/Effect | Item | Tier | Notes
  const widthsPx = [95, 130, 75, 155, 225, 260, 125, 320];
  for (let idx = 0; idx < widthsPx.length; idx++) {
    reqs.push({
      updateDimensionProperties: {
        range: {
          sheetId: tab.sheetId,
          dimension: 'COLUMNS',
          startIndex: idx,
          endIndex: idx + 1,
        },
        properties: { pixelSize: widthsPx[idx] },
        fields: 'pixelSize',
      },
    });
  }

  return reqs;
}

// ---------------------------------------------------------------------------
// Google Sheets Writer
// ---------------------------------------------------------------------------

export interface ConsumablesSheetWriterOptions {
  sheets?: GoogleSheetsService;
  adapter?: SheetsAdapter;
  env?: Record<string, string | undefined>;
  sheetId?: string;
  tabTitle?: string;
  log?: (msg: string) => void;
  logError?: (msg: string) => void;
}

export interface ConsumablesSheetPushResult {
  ok: boolean;
  skipped?: boolean;
  workbookTitle?: string;
  tabTitle: string;
  createdTab?: boolean;
  dataRowsWritten: number;
  totalRowsWritten: number;
  specCount: number;
  formatted?: boolean;
  error?: string;
  errorCode?: string;
}

export class ConsumablesSheetWriter {
  readonly tabTitle: string;
  private readonly sheets: GoogleSheetsService;
  private readonly env: Record<string, string | undefined>;
  private readonly log: (msg: string) => void;
  private readonly logError: (msg: string) => void;

  constructor(options: ConsumablesSheetWriterOptions = {}) {
    this.env = options.env ?? process.env;
    this.tabTitle = options.tabTitle?.trim() || DEFAULT_CONSUMABLES_TAB;
    this.sheets = options.sheets ?? new GoogleSheetsService({
      adapter: options.adapter,
      env: this.env,
      sheetId: options.sheetId,
      tabTitle: this.tabTitle,
    });
    this.log = options.log ?? ((msg) => console.log(msg));
    this.logError = options.logError ?? ((msg) => console.error(msg));
  }

  async push(data: ConsumablesReferenceData): Promise<ConsumablesSheetPushResult> {
    const base: ConsumablesSheetPushResult = {
      ok: false,
      tabTitle: this.tabTitle,
      dataRowsWritten: 0,
      totalRowsWritten: 0,
      specCount: data.specs.length,
    };

    if (!this.sheets.hasCustomAdapter && !sheetsCredsPresent(this.env)) {
      const msg = 'Google Sheets credentials not configured (set GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_REFRESH_TOKEN / GOOGLE_SHEET_ID in .env).';
      this.logError(`[consumables-sheet] ${msg}`);
      return { ...base, skipped: true, error: msg };
    }

    const sheetId = this.sheets.sheetId;
    if (!sheetId || /your_/.test(sheetId)) {
      const msg = 'no Google Sheet ID configured — set GOOGLE_SHEET_ID in .env';
      this.logError(`[consumables-sheet] ${msg}`);
      return { ...base, skipped: true, error: msg, errorCode: 'MISSING_SHEET' };
    }

    try {
      const { flat, rows } = renderConsumablesSheetRows(data);
      const encodedId = encodeURIComponent(sheetId);

      // 1. Discover existing tabs; create target tab if missing
      let workbook = await this.sheets.getWorkbookTabs();
      const findTab = (): WorkbookTabInfo | undefined =>
        workbook.tabs.find(t => t.title.toLowerCase() === this.tabTitle.toLowerCase());

      let tabMeta = findTab();
      let createdTab = false;

      if (!tabMeta) {
        if (!this.sheets.hasBatchUpdate) {
          throw new GoogleSheetsError(
            'MISSING_SHEET',
            `missing tab "${this.tabTitle}" in workbook "${workbook.workbookTitle}" (batchUpdate unavailable to auto-create)`,
          );
        }
        const addResp = await this.sheets.batchUpdate(
          `/v4/spreadsheets/${encodedId}:batchUpdate`,
          {
            requests: [
              {
                addSheet: {
                  properties: {
                    title: this.tabTitle,
                    gridProperties: {
                      rowCount: Math.max(1100, rows.length + 100),
                      columnCount: CONSUMABLES_HEADER.length,
                    },
                  },
                },
              },
            ],
          },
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

        const p = addResp?.replies?.[0]?.addSheet?.properties;
        if (p && typeof p.sheetId === 'number') {
          tabMeta = {
            sheetId: p.sheetId,
            title: p.title ?? this.tabTitle,
            index: typeof p.index === 'number' ? p.index : workbook.tabs.length,
            rowCount: p.gridProperties?.rowCount ?? Math.max(1100, rows.length + 100),
            columnCount: p.gridProperties?.columnCount ?? CONSUMABLES_HEADER.length,
          };
        } else {
          workbook = await this.sheets.getWorkbookTabs();
          tabMeta = findTab();
        }
        createdTab = true;
      }

      if (!tabMeta) {
        throw new GoogleSheetsError(
          'MISSING_SHEET',
          `failed to resolve tab "${this.tabTitle}" in workbook "${workbook.workbookTitle}"`,
        );
      }

      // 2. Ensure grid has enough rows before writing values if tab pre-existed with small grid
      if (this.sheets.hasBatchUpdate && tabMeta.rowCount < rows.length) {
        const grownRows = Math.max(1100, rows.length + 100);
        await this.sheets.batchUpdate(
          `/v4/spreadsheets/${encodedId}:batchUpdate`,
          {
            requests: [
              {
                updateSheetProperties: {
                  properties: {
                    sheetId: tabMeta.sheetId,
                    gridProperties: {
                      rowCount: grownRows,
                      columnCount: Math.max(tabMeta.columnCount, CONSUMABLES_HEADER.length),
                    },
                  },
                  fields: 'gridProperties(rowCount,columnCount)',
                },
              },
            ],
          },
        );
        tabMeta = { ...tabMeta, rowCount: grownRows };
      }

      // 3. Clear existing cells and write header + sorted data rows (RAW)
      const clearRange = encodeURIComponent(`${quoteSheetTab(tabMeta.title)}!A:Z`);
      await this.sheets.clearValues(`/v4/spreadsheets/${encodedId}/values/${clearRange}:clear`);

      const writeRange = encodeURIComponent(`${quoteSheetTab(tabMeta.title)}!A1`);
      await this.sheets.updateValues(
        `/v4/spreadsheets/${encodedId}/values/${writeRange}?valueInputOption=RAW`,
        {
          range: `${quoteSheetTab(tabMeta.title)}!A1`,
          majorDimension: 'ROWS',
          values: rows,
        },
      );

      // 4. Apply idempotent dark-mode formatting, frozen header, column widths, and BasicFilter
      let formatted = false;
      if (this.sheets.hasBatchUpdate) {
        const formatRequests = buildConsumablesFormatRequests(tabMeta, flat);
        await this.sheets.batchUpdate(
          `/v4/spreadsheets/${encodedId}:batchUpdate`,
          { requests: formatRequests },
        );
        formatted = true;
      }

      this.log(
        `[consumables-sheet] wrote "${tabMeta.title}" (${flat.length} item rows across ${data.specs.length} specs) in "${workbook.workbookTitle}"${createdTab ? ' [created tab]' : ''}`,
      );

      return {
        ok: true,
        workbookTitle: workbook.workbookTitle,
        tabTitle: tabMeta.title,
        createdTab,
        dataRowsWritten: flat.length,
        totalRowsWritten: rows.length,
        specCount: data.specs.length,
        formatted,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const code = err instanceof GoogleSheetsError ? err.code : 'UNKNOWN';
      const hint = err instanceof GoogleSheetsError && err.hint ? ` (${err.hint})` : '';
      this.logError(`[consumables-sheet] push failed [${code}]: ${message}${hint}`);
      return { ...base, error: message, errorCode: code };
    }
  }
}
