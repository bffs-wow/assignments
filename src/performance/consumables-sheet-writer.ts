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

export const GUILD_EXPECTATION_HEADER = 'Guild Expectation';
export const GUILD_EXPECTATION_COLUMN_INDEX = 8; // Column I (0-based)

export const GUILD_EXPECTATION_VALUES = [
  'Required',
  'Nice to Have',
  'Low Priority',
  'Ignore',
] as const;

export type GuildExpectation = (typeof GUILD_EXPECTATION_VALUES)[number];

export const GUILD_EXPECTATION_LEGEND = [
  'Guild Expectation tiers (officer-editable dropdown; custom values allowed):',
  '• Required — mandatory baseline; missing flags as HARD (officer decision)',
  '• Nice to Have — recommended primary consumable (seeded from Wowhead Primary)',
  '• Low Priority — situational/budget alternative (seeded from Wowhead Alternative)',
  '• Ignore — excluded from guild review (officer decision)',
].join('\n');

export const CONSUMABLES_HEADER: readonly string[] = [
  'Class',
  'Spec',
  'Role',
  'Section',
  'Type/Effect',
  'Item',
  'Tier (Primary/Alternative)',
  'Notes (limit/cooldown)',
  GUILD_EXPECTATION_HEADER,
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
  /** Officer-editable Guild Expectation value (defaults seeded from tier when absent). */
  guildExpectation?: string;
}

/** Deterministic preservation key per T24 (#108): Class|Spec|Role|Section|Type/Effect|Item|Tier. */
export function consumableRowKey(
  row: Pick<FlatConsumableRow, 'className' | 'spec' | 'role' | 'section' | 'typeEffect' | 'item' | 'tier'>,
): string {
  return [
    row.className.trim(),
    row.spec.trim(),
    row.role.trim(),
    row.section.trim(),
    row.typeEffect.trim(),
    row.item.trim(),
    row.tier.trim(),
  ].join('|');
}

/** Default Guild Expectation seed from Wowhead tier (Required & Ignore are officer decisions). */
export function defaultGuildExpectation(tier: ConsumableTier): GuildExpectation {
  return tier === 'Primary' ? 'Nice to Have' : 'Low Priority';
}

export interface ExistingExpectationsState {
  hasExpectationColumn: boolean;
  populatedCount: number;
  expectationsByKey: Map<string, string>;
}

/**
 * Parse existing sheet values from the `Consumables` tab to capture officer-set
 * `Guild Expectation` values keyed by `Class|Spec|Role|Section|Type/Effect|Item|Tier`.
 */
export function extractExistingExpectations(sheetValues: readonly (readonly unknown[])[]): ExistingExpectationsState {
  const expectationsByKey = new Map<string, string>();
  if (!Array.isArray(sheetValues) || sheetValues.length === 0) {
    return { hasExpectationColumn: false, populatedCount: 0, expectationsByKey };
  }

  const headerRow: string[] = (sheetValues[0] ?? []).map((c: unknown) => String(c ?? '').trim());
  const findCol = (predicate: (h: string) => boolean, fallback: number): number => {
    const idx = headerRow.findIndex((h: string) => predicate(h.toLowerCase()));
    return idx >= 0 ? idx : fallback;
  };

  const expColIdx = headerRow.findIndex((h: string) => h.toLowerCase() === GUILD_EXPECTATION_HEADER.toLowerCase());
  if (expColIdx < 0) {
    return { hasExpectationColumn: false, populatedCount: 0, expectationsByKey };
  }

  const classIdx = findCol(h => h === 'class', 0);
  const specIdx = findCol(h => h === 'spec', 1);
  const roleIdx = findCol(h => h === 'role', 2);
  const sectionIdx = findCol(h => h === 'section', 3);
  const typeIdx = findCol(h => h.startsWith('type'), 4);
  const itemIdx = findCol(h => h === 'item', 5);
  const tierIdx = findCol(h => h.startsWith('tier'), 6);

  let populatedCount = 0;
  for (let i = 1; i < sheetValues.length; i++) {
    const row = sheetValues[i];
    if (!Array.isArray(row)) continue;
    const className = String(row[classIdx] ?? '').trim();
    const spec = String(row[specIdx] ?? '').trim();
    const role = String(row[roleIdx] ?? '').trim();
    const section = String(row[sectionIdx] ?? '').trim();
    const typeEffect = String(row[typeIdx] ?? '').trim();
    const item = String(row[itemIdx] ?? '').trim();
    const tier = String(row[tierIdx] ?? '').trim();
    if (!className || !spec || !item) continue;

    const key = [className, spec, role, section, typeEffect, item, tier].join('|');
    const val = String(row[expColIdx] ?? '').trim();
    if (val) populatedCount++;
    expectationsByKey.set(key, val);
  }

  return { hasExpectationColumn: true, populatedCount, expectationsByKey };
}

export interface ApplyExpectationsResult {
  flat: Array<FlatConsumableRow & { guildExpectation: string }>;
  expectationCounts: Record<string, number>;
  preservedEdits: number;
  seededDefaults: number;
  droppedExistingRows: number;
}

/**
 * Merge preserved officer expectations (if the Expectation column already exists
 * and has populated values) with tier-based seed defaults (`Primary` -> `Nice to Have`,
 * `Alternative` -> `Low Priority`) for newly added or unseeded rows.
 */
export function resolveRowExpectations(
  flat: readonly FlatConsumableRow[],
  existing?: ExistingExpectationsState,
): ApplyExpectationsResult {
  const canPreserve = Boolean(existing?.hasExpectationColumn && existing.populatedCount > 0);
  const seenKeys = new Set<string>();
  const expectationCounts: Record<string, number> = {};
  let preservedEdits = 0;
  let seededDefaults = 0;

  const resolved = flat.map(row => {
    const key = consumableRowKey(row);
    seenKeys.add(key);

    let expectation: string;
    if (canPreserve && existing!.expectationsByKey.has(key)) {
      expectation = existing!.expectationsByKey.get(key)!;
      preservedEdits++;
    } else if (row.guildExpectation !== undefined) {
      expectation = row.guildExpectation;
      preservedEdits++;
    } else {
      expectation = defaultGuildExpectation(row.tier);
      seededDefaults++;
    }

    const bucket = expectation || '(blank)';
    expectationCounts[bucket] = (expectationCounts[bucket] ?? 0) + 1;
    return { ...row, guildExpectation: expectation };
  });

  let droppedExistingRows = 0;
  if (canPreserve && existing) {
    for (const key of existing.expectationsByKey.keys()) {
      if (!seenKeys.has(key)) droppedExistingRows++;
    }
  }

  return {
    flat: resolved,
    expectationCounts,
    preservedEdits,
    seededDefaults,
    droppedExistingRows,
  };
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

/** Render row 1 header + all sorted data rows (including Guild Expectation column I) for Google Sheets values.update. */
export function renderConsumablesSheetRows(
  data: ConsumablesReferenceData,
  existing?: ExistingExpectationsState,
): {
  flat: Array<FlatConsumableRow & { guildExpectation: string }>;
  rows: string[][];
  expectationCounts: Record<string, number>;
  preservedEdits: number;
  seededDefaults: number;
  droppedExistingRows: number;
} {
  const baseFlat = flattenConsumablesReference(data);
  const {
    flat,
    expectationCounts,
    preservedEdits,
    seededDefaults,
    droppedExistingRows,
  } = resolveRowExpectations(baseFlat, existing);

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
      r.guildExpectation,
    ]),
  ];
  return {
    flat,
    rows,
    expectationCounts,
    preservedEdits,
    seededDefaults,
    droppedExistingRows,
  };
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

function expectationCellFormat(
  expectation: string,
  baseFont: { fontFamily: string; fontSize: number; foregroundColor: unknown; bold: boolean },
): { format: Record<string, unknown>; fields: string } {
  const norm = expectation.trim().toLowerCase();
  if (norm === 'required') {
    return {
      format: {
        horizontalAlignment: 'CENTER',
        backgroundColor: DARK_THEME.hardBg,
        textFormat: { ...baseFont, bold: true, foregroundColor: DARK_THEME.hardText },
      },
      fields: 'userEnteredFormat(horizontalAlignment,backgroundColor,textFormat)',
    };
  }
  if (norm === 'nice to have') {
    return {
      format: {
        horizontalAlignment: 'CENTER',
        textFormat: { ...baseFont, bold: true, foregroundColor: DARK_THEME.okText },
      },
      fields: 'userEnteredFormat(horizontalAlignment,textFormat)',
    };
  }
  if (norm === 'low priority') {
    return {
      format: {
        horizontalAlignment: 'CENTER',
        textFormat: { ...baseFont, bold: false, foregroundColor: DARK_THEME.softText },
      },
      fields: 'userEnteredFormat(horizontalAlignment,textFormat)',
    };
  }
  if (norm === 'ignore') {
    return {
      format: {
        horizontalAlignment: 'CENTER',
        textFormat: { ...baseFont, bold: false, foregroundColor: DARK_THEME.textMuted },
      },
      fields: 'userEnteredFormat(horizontalAlignment,textFormat)',
    };
  }
  return {
    format: {
      horizontalAlignment: 'CENTER',
      textFormat: { ...baseFont, bold: false, foregroundColor: DARK_THEME.textPrimary },
    },
    fields: 'userEnteredFormat(horizontalAlignment,textFormat)',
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

    // 7b. Guild Expectation column (Col I, index 8):
    //     - Legend note on header I1 (keeps row 1 as filterable header)
    //     - Dropdown validation (ONE_OF_LIST, strict: false so custom values/blanks allowed)
    //     - Semantic dark-mode color accents grouped in contiguous runs
    reqs.push({
      repeatCell: {
        range: gridRange(tab.sheetId, 0, 1, GUILD_EXPECTATION_COLUMN_INDEX, GUILD_EXPECTATION_COLUMN_INDEX + 1),
        cell: { note: GUILD_EXPECTATION_LEGEND },
        fields: 'note',
      },
    });

    reqs.push({
      setDataValidation: {
        range: gridRange(tab.sheetId, 1, totalRows, GUILD_EXPECTATION_COLUMN_INDEX, GUILD_EXPECTATION_COLUMN_INDEX + 1),
        rule: {
          condition: {
            type: 'ONE_OF_LIST',
            values: GUILD_EXPECTATION_VALUES.map(v => ({ userEnteredValue: v })),
          },
          inputMessage: 'Select guild expectation: Required, Nice to Have, Low Priority, or Ignore (custom text allowed)',
          strict: false,
          showCustomUi: true,
        },
      },
    });

    let expStart = 0;
    while (expStart < flat.length) {
      const expVal = flat[expStart].guildExpectation ?? defaultGuildExpectation(flat[expStart].tier);
      let expEnd = expStart + 1;
      while (
        expEnd < flat.length &&
        (flat[expEnd].guildExpectation ?? defaultGuildExpectation(flat[expEnd].tier)) === expVal
      ) {
        expEnd++;
      }

      const style = expectationCellFormat(expVal, baseFont);
      reqs.push(
        repeatCellReq(
          gridRange(tab.sheetId, expStart + 1, expEnd + 1, GUILD_EXPECTATION_COLUMN_INDEX, GUILD_EXPECTATION_COLUMN_INDEX + 1),
          style.format,
          style.fields,
        ),
      );
      expStart = expEnd;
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
  //    Class | Spec | Role | Section | Type/Effect | Item | Tier | Notes | Guild Expectation
  const widthsPx = [95, 130, 75, 155, 225, 260, 125, 320, 150];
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
  expectationCounts?: Record<string, number>;
  preservedEdits?: number;
  seededDefaults?: number;
  droppedExistingRows?: number;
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
      const encodedId = encodeURIComponent(sheetId);

      // 1. Discover existing tabs; create target tab if missing
      let workbook = await this.sheets.getWorkbookTabs();
      const findTab = (): WorkbookTabInfo | undefined =>
        workbook.tabs.find(t => t.title.toLowerCase() === this.tabTitle.toLowerCase());

      let tabMeta = findTab();
      let createdTab = false;
      let existingExpectations: ExistingExpectationsState | undefined;

      if (!tabMeta) {
        if (!this.sheets.hasBatchUpdate) {
          throw new GoogleSheetsError(
            'MISSING_SHEET',
            `missing tab "${this.tabTitle}" in workbook "${workbook.workbookTitle}" (batchUpdate unavailable to auto-create)`,
          );
        }
        const initialRowCount = Math.max(1100, flattenConsumablesReference(data).length + 101);
        const addResp = await this.sheets.batchUpdate(
          `/v4/spreadsheets/${encodedId}:batchUpdate`,
          {
            requests: [
              {
                addSheet: {
                  properties: {
                    title: this.tabTitle,
                    gridProperties: {
                      rowCount: initialRowCount,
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
            rowCount: p.gridProperties?.rowCount ?? initialRowCount,
            columnCount: p.gridProperties?.columnCount ?? CONSUMABLES_HEADER.length,
          };
        } else {
          workbook = await this.sheets.getWorkbookTabs();
          tabMeta = findTab();
        }
        createdTab = true;
      } else {
        // Tab already exists: read current values BEFORE clearing so officer-set
        // Guild Expectation choices are preserved keyed by Class|Spec|Role|Section|Type|Item|Tier.
        const readRange = encodeURIComponent(`${quoteSheetTab(tabMeta.title)}!A:Z`);
        const existingRes = await this.sheets.request(
          `/v4/spreadsheets/${encodedId}/values/${readRange}`,
        ) as { values?: unknown[][] };
        if (Array.isArray(existingRes.values)) {
          existingExpectations = extractExistingExpectations(existingRes.values);
        }
      }

      if (!tabMeta) {
        throw new GoogleSheetsError(
          'MISSING_SHEET',
          `failed to resolve tab "${this.tabTitle}" in workbook "${workbook.workbookTitle}"`,
        );
      }

      const {
        flat,
        rows,
        expectationCounts,
        preservedEdits,
        seededDefaults,
        droppedExistingRows,
      } = renderConsumablesSheetRows(data, existingExpectations);

      // 2. Ensure grid has enough rows AND columns before writing values if tab pre-existed with smaller grid
      if (
        this.sheets.hasBatchUpdate &&
        (tabMeta.rowCount < rows.length || tabMeta.columnCount < CONSUMABLES_HEADER.length)
      ) {
        const grownRows = Math.max(tabMeta.rowCount, 1100, rows.length + 100);
        const grownCols = Math.max(tabMeta.columnCount, CONSUMABLES_HEADER.length);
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
                      columnCount: grownCols,
                    },
                  },
                  fields: 'gridProperties(rowCount,columnCount)',
                },
              },
            ],
          },
        );
        tabMeta = { ...tabMeta, rowCount: grownRows, columnCount: grownCols };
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

      // 4. Apply idempotent dark-mode formatting, frozen header, dropdown validation, column widths, and BasicFilter
      let formatted = false;
      if (this.sheets.hasBatchUpdate) {
        const formatRequests = buildConsumablesFormatRequests(tabMeta, flat);
        await this.sheets.batchUpdate(
          `/v4/spreadsheets/${encodedId}:batchUpdate`,
          { requests: formatRequests },
        );
        formatted = true;
      }

      const countsSummary = Object.entries(expectationCounts)
        .map(([k, v]) => `${k}: ${v}`)
        .join(', ');
      this.log(
        `[consumables-sheet] wrote "${tabMeta.title}" (${flat.length} item rows across ${data.specs.length} specs) in "${workbook.workbookTitle}"` +
        `${createdTab ? ' [created tab]' : ''}` +
        ` [preserved: ${preservedEdits}, seeded: ${seededDefaults}${droppedExistingRows > 0 ? `, dropped: ${droppedExistingRows}` : ''}; ${countsSummary}]`,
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
        expectationCounts,
        preservedEdits,
        seededDefaults,
        droppedExistingRows,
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

// ---------------------------------------------------------------------------
// Policy Read-Back / Export (enabler for future scoring integration)
// ---------------------------------------------------------------------------

export interface ConsumablesPolicyItemEntry {
  section: string;
  typeEffect: string;
  item: string;
  tier: string;
  expectation: string;
}

export interface ConsumablesPolicySpecEntry {
  class: string;
  spec: string;
  role: string;
  /** Item name -> highest-priority officer expectation for this spec. */
  items: Record<string, string>;
  /** Full per-row expectations preserving section/type/tier detail. */
  entries: ConsumablesPolicyItemEntry[];
}

export interface ConsumablesPolicyExport {
  schemaVersion: '1.0.0';
  exportedAt: string;
  workbookTitle?: string;
  tabTitle: string;
  specCount: number;
  rowCount: number;
  countsByExpectation: Record<string, number>;
  /** Keyed by `${Class}/${Spec}/${Role}` (e.g. "Druid/Feral/Tank", "Paladin/Protection/Tank"). */
  specs: Record<string, ConsumablesPolicySpecEntry>;
}

const EXPECTATION_PRIORITY: Record<string, number> = {
  required: 4,
  'nice to have': 3,
  'low priority': 2,
  ignore: 1,
};

function expectationRank(val: string): number {
  const norm = val.trim().toLowerCase();
  if (norm in EXPECTATION_PRIORITY) return EXPECTATION_PRIORITY[norm];
  return norm ? 2.5 : 0; // custom non-empty values beat Ignore/blank, lose to Required/Nice to Have
}

/**
 * Pure parser: converts raw Google Sheets `Consumables` tab rows into a
 * structured per-spec policy JSON object ready for future scoring integration.
 */
export function parseConsumablesPolicyFromRows(
  sheetValues: readonly (readonly unknown[])[],
  meta: { exportedAt?: string; workbookTitle?: string; tabTitle?: string } = {},
): ConsumablesPolicyExport {
  const tabTitle = meta.tabTitle ?? DEFAULT_CONSUMABLES_TAB;
  const exportedAt = meta.exportedAt ?? new Date().toISOString();

  if (!Array.isArray(sheetValues) || sheetValues.length === 0) {
    throw new Error(`Consumables tab "${tabTitle}" is empty — push the consumables sheet first`);
  }

  const headerRow: string[] = (sheetValues[0] ?? []).map((c: unknown) => String(c ?? '').trim());
  const findCol = (predicate: (h: string) => boolean, fallback: number): number => {
    const idx = headerRow.findIndex((h: string) => predicate(h.toLowerCase()));
    return idx >= 0 ? idx : fallback;
  };

  const expColIdx = headerRow.findIndex((h: string) => h.toLowerCase() === GUILD_EXPECTATION_HEADER.toLowerCase());
  if (expColIdx < 0) {
    throw new Error(`Consumables tab "${tabTitle}" is missing the "${GUILD_EXPECTATION_HEADER}" column`);
  }

  const classIdx = findCol(h => h === 'class', 0);
  const specIdx = findCol(h => h === 'spec', 1);
  const roleIdx = findCol(h => h === 'role', 2);
  const sectionIdx = findCol(h => h === 'section', 3);
  const typeIdx = findCol(h => h.startsWith('type'), 4);
  const itemIdx = findCol(h => h === 'item', 5);
  const tierIdx = findCol(h => h.startsWith('tier'), 6);

  const specsMap = new Map<string, ConsumablesPolicySpecEntry>();
  const countsByExpectation: Record<string, number> = {};
  let rowCount = 0;

  for (let i = 1; i < sheetValues.length; i++) {
    const row = sheetValues[i];
    if (!Array.isArray(row)) continue;

    const className = String(row[classIdx] ?? '').trim();
    const spec = String(row[specIdx] ?? '').trim();
    const role = String(row[roleIdx] ?? '').trim();
    const section = String(row[sectionIdx] ?? '').trim();
    const typeEffect = String(row[typeIdx] ?? '').trim();
    const item = String(row[itemIdx] ?? '').trim();
    const tier = String(row[tierIdx] ?? '').trim();
    const expectation = String(row[expColIdx] ?? '').trim();

    if (!className || !spec || !item) continue;

    rowCount++;
    const bucket = expectation || '(blank)';
    countsByExpectation[bucket] = (countsByExpectation[bucket] ?? 0) + 1;

    const specKey = role ? `${className}/${spec}/${role}` : `${className}/${spec}`;
    let specEntry = specsMap.get(specKey);
    if (!specEntry) {
      specEntry = { class: className, spec, role, items: {}, entries: [] };
      specsMap.set(specKey, specEntry);
    }

    specEntry.entries.push({ section, typeEffect, item, tier, expectation });

    if (expectation) {
      const prev = specEntry.items[item];
      if (!prev || expectationRank(expectation) > expectationRank(prev)) {
        specEntry.items[item] = expectation;
      }
    }
  }

  // Deterministic sorted keys for clean diffs
  const specs: Record<string, ConsumablesPolicySpecEntry> = {};
  for (const key of [...specsMap.keys()].sort((a, b) => a.localeCompare(b))) {
    const entry = specsMap.get(key)!;
    const sortedItems: Record<string, string> = {};
    for (const itemKey of Object.keys(entry.items).sort((a, b) => a.localeCompare(b))) {
      sortedItems[itemKey] = entry.items[itemKey];
    }
    specs[key] = { ...entry, items: sortedItems };
  }

  return {
    schemaVersion: '1.0.0',
    exportedAt,
    ...(meta.workbookTitle ? { workbookTitle: meta.workbookTitle } : {}),
    tabTitle,
    specCount: Object.keys(specs).length,
    rowCount,
    countsByExpectation,
    specs,
  };
}

export interface ExportConsumablesPolicyOptions {
  sheets?: GoogleSheetsService;
  adapter?: SheetsAdapter;
  env?: Record<string, string | undefined>;
  sheetId?: string;
  tabTitle?: string;
  /** Optional output file path to write formatted JSON. */
  outputPath?: string;
  exportedAt?: string;
}

export interface ExportConsumablesPolicyResult {
  ok: boolean;
  policy?: ConsumablesPolicyExport;
  outputPath?: string;
  error?: string;
  errorCode?: string;
}

/**
 * Read the live `Consumables` tab `Guild Expectation` column via Google Sheets API,
 * parse into `ConsumablesPolicyExport`, and optionally write to disk.
 */
export async function exportConsumablesPolicy(
  options: ExportConsumablesPolicyOptions = {},
): Promise<ExportConsumablesPolicyResult> {
  const env = options.env ?? process.env;
  const tabTitle = options.tabTitle?.trim() || DEFAULT_CONSUMABLES_TAB;
  const sheets = options.sheets ?? new GoogleSheetsService({
    adapter: options.adapter,
    env,
    sheetId: options.sheetId,
    tabTitle,
  });

  if (!sheets.hasCustomAdapter && !sheetsCredsPresent(env)) {
    return {
      ok: false,
      error: 'Google Sheets credentials not configured (set GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_REFRESH_TOKEN / GOOGLE_SHEET_ID in .env).',
      errorCode: 'NOT_AUTHENTICATED',
    };
  }

  const sheetId = sheets.sheetId;
  if (!sheetId || /your_/.test(sheetId)) {
    return {
      ok: false,
      error: 'no Google Sheet ID configured — set GOOGLE_SHEET_ID in .env',
      errorCode: 'MISSING_SHEET',
    };
  }

  try {
    const workbook = await sheets.getWorkbookTabs();
    const tab = workbook.tabs.find(t => t.title.toLowerCase() === tabTitle.toLowerCase());
    if (!tab) {
      throw new GoogleSheetsError(
        'MISSING_SHEET',
        `tab "${tabTitle}" not found in workbook "${workbook.workbookTitle}"`,
      );
    }

    const encodedId = encodeURIComponent(sheetId);
    const readRange = encodeURIComponent(`${quoteSheetTab(tab.title)}!A:Z`);
    const res = await sheets.request(
      `/v4/spreadsheets/${encodedId}/values/${readRange}`,
    ) as { values?: unknown[][] };

    const policy = parseConsumablesPolicyFromRows(res.values ?? [], {
      exportedAt: options.exportedAt,
      workbookTitle: workbook.workbookTitle,
      tabTitle: tab.title,
    });

    if (options.outputPath) {
      fs.mkdirSync(path.dirname(options.outputPath), { recursive: true });
      fs.writeFileSync(options.outputPath, `${JSON.stringify(policy, null, 2)}\n`, 'utf-8');
    }

    return {
      ok: true,
      policy,
      ...(options.outputPath ? { outputPath: options.outputPath } : {}),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const code = err instanceof GoogleSheetsError ? err.code : 'UNKNOWN';
    return { ok: false, error: message, errorCode: code };
  }
}
