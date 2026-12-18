/**
 * Unit tests for T11 improvement-points scoring (`src/performance/scoring.ts`),
 * at-a-glance Google Sheet writer (`src/performance/review-sheet-writer.ts`),
 * and the `improve` CLI command (`src/cli.ts` / `src/index.ts`).
 *
 * Fully offline: uses realistic T9 RaiderNightSnapshot fixtures + real T10
 * `forever-standards.json` / `forever-policy.json` + mocked `SheetsAdapter`.
 */
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  GEAR_SLOT_NAMES,
  SNAPSHOT_SCHEMA_VERSION,
} from '../../src/performance/types.ts';
import type {
  GearSlotFact,
  RaiderNightSnapshot,
} from '../../src/performance/types.ts';
import {
  appendSnapshots,
  computeSnapshotId,
} from '../../src/performance/snapshot-store.ts';
import {
  scoreSnapshots,
} from '../../src/performance/scoring.ts';
import {
  DARK_THEME,
  ReviewSheetWriter,
  buildSummaryLayout,
  formatRowsAsCsv,
  renderFixListRows,
  renderRosterRows,
  renderSummaryRows,
  sheetsHyperlinkFormula,
  wclCharacterUrl,
  wclReportUrl,
  writeDryRunArtifacts,
} from '../../src/performance/review-sheet-writer.ts';
import {
  GoogleSheetsError,
  GoogleSheetsService,
} from '../../src/services/google-sheets.ts';
import type { SheetsAdapter } from '../../src/services/google-sheets.ts';
import { createProgram } from '../../src/cli.ts';
import type { Handlers } from '../../src/cli.ts';
import { handlers as liveHandlers } from '../../src/index.ts';
import { ARTIFACTS, artifactPath } from '../../src/state.ts';

function makeTempDir(t: TestContext, prefix = 't11-score-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Build a complete 19-slot GearSlotFact array with sensible defaults; override individual slot indices. */
function makeGear(overrides: Record<number, Partial<GearSlotFact>> = {}): GearSlotFact[] {
  return GEAR_SLOT_NAMES.map((slotName, slotIndex) => {
    const cosmetic = slotIndex === 3 || slotIndex === 18;
    const base: GearSlotFact = {
      slotIndex,
      slotName,
      equipped: !cosmetic,
      itemId: cosmetic ? 0 : 20000 + slotIndex,
      itemLevel: cosmetic ? 0 : 62,
      // Default all enchantable core slots to a valid permanent enchant ID
      permanentEnchant: [1, 4, 6, 7, 8, 9, 14, 15, 16, 17].includes(slotIndex) ? 8492 : null,
      permanentEnchantName: [1, 4, 6, 7, 8, 9, 14, 15, 16, 17].includes(slotIndex) ? 'Spell Power +6 and Armor +40' : null,
      temporaryEnchant: slotIndex === 15 ? 25 : null,
      temporaryEnchantName: slotIndex === 15 ? 'Shadow Oil' : null,
      onUseEnchant: null,
      gems: [],
    };
    return { ...base, ...(overrides[slotIndex] ?? {}) };
  });
}

interface FixtureOpts {
  name: string;
  className: string;
  specName: string | null;
  characterId?: number | null;
  raidNight?: string;
  reportCode?: string;
  fightId?: number;
  encounterId?: number;
  encounterName?: string;
  kill?: boolean;
  gear?: GearSlotFact[];
  hasFlask?: boolean;
  elixirs?: number;
  hasFood?: boolean;
  hasWellFedXpBoostOnly?: boolean;
  hasWeaponOil?: boolean;
  bracketPercent?: number | null;
  deaths?: Array<{ ability: string; tSec: number }>;
  debuffsTaken?: Array<{ abilityId: number; name: string; applications: number }>;
}

function makeSnapshot(opts: FixtureOpts): RaiderNightSnapshot {
  const raidNight = opts.raidNight ?? '2026-12-15';
  const reportCode = opts.reportCode ?? 'mjWkZ4rXxyM6FBdK';
  const fightId = opts.fightId ?? 44;
  const gear = opts.gear ?? makeGear(opts.hasWeaponOil === false ? { 15: { temporaryEnchant: null, temporaryEnchantName: null } } : {});
  const hasWeaponOil = opts.hasWeaponOil ?? true;
  const deaths = (opts.deaths ?? []).map((d, i) => ({
    timestamp: 1000 + d.tSec * 1000 + i,
    tSec: d.tSec,
    killerId: 99,
    killerName: opts.encounterName ?? 'Kathris the Haunted',
    killingAbilityId: 1286298,
    killingAbilityName: d.ability,
    overkill: 420,
  }));
  const elixirCount = opts.elixirs ?? 1;
  const detectedElixirAuras = Array.from({ length: elixirCount }, (_, i) => ({
    abilityId: 17538 + i,
    name: i === 0 ? 'Elixir of the Mongoose' : 'Greater Arcane Elixir',
    matchedBy: 'id' as const,
  }));

  return {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    snapshotId: computeSnapshotId({
      raidNight,
      reportCode,
      fightId,
      raiderName: opts.name,
      standardsVersion: null,
      policyVersion: null,
      revision: 1,
    }),
    revision: 1,
    raidNight,
    extractedAt: '2026-12-16T16:00:00.000Z',
    reportCode,
    fightId,
    encounterId: opts.encounterId ?? 3346,
    encounterName: opts.encounterName ?? 'Kathris the Haunted',
    kill: opts.kill ?? true,
    durationSec: 222,
    raider: {
      sourceID: 1,
      name: opts.name,
      className: opts.className,
      specName: opts.specName,
      characterId: opts.characterId ?? null,
    },
    standardsVersion: null,
    policyVersion: null,
    metrics: {
      avgItemLevel: 61.5,
      equippedSlotCount: 17,
      permanentEnchantCount: gear.filter(g => g.permanentEnchant).length,
      temporaryEnchantCount: hasWeaponOil ? 1 : 0,
      totalCasts: 140,
      consumableCastCount: 1,
      deathCount: deaths.length,
      dps: 720,
      hps: null,
      rankPercent: opts.bracketPercent ?? null,
      bracketPercent: opts.bracketPercent === undefined ? 65 : opts.bracketPercent,
    },
    rawFlags: [],
    facts: {
      gear,
      prePullAuras: [],
      totalCasts: 140,
      castCounts: [],
      consumableCasts: [],
      deaths,
      debuffsTaken: opts.debuffsTaken ?? [],
    },
    derived: {
      avgItemLevel: 61.5,
      equippedSlotCount: 17,
      permanentEnchantCount: gear.filter(g => g.permanentEnchant).length,
      temporaryEnchantCount: hasWeaponOil ? 1 : 0,
      unenchantedEquippedSlots: gear.filter(g => g.equipped && !g.permanentEnchant).map(g => g.slotName),
      weaponTemporaryEnchants: hasWeaponOil
        ? [{ slotIndex: 15, slotName: 'MainHand', enchantId: 25, enchantName: 'Shadow Oil' }]
        : [],
      detectedFlaskAuras: opts.hasFlask
        ? [{ abilityId: 17626, name: 'Flask of the Titans', matchedBy: 'id' }]
        : [],
      detectedElixirAuras,
      detectedFoodAuras: opts.hasFood === false
        ? []
        : [{ abilityId: 1249520, name: 'Well Fed', matchedBy: 'id' }],
      hasWellFedXpBoostOnly: Boolean(opts.hasWellFedXpBoostOnly),
      rawFlags: [],
    },
    extractionMeta: {
      instance: 'forever',
      costLedgerSummary: {
        totalQueries: 6,
        liveQueries: 6,
        cacheHits: 0,
        totalAppPointsDelta: 8,
        totalDbPointsDelta: 0,
      },
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Scoring tests
// ---------------------------------------------------------------------------

test('scoreSnapshots: enforces G3 preparedness (tank flask HARD, non-tank flask optional, core enchants, consumables) + performance + mechanics + attendance display-only', () => {
  // Tank (Protection Warrior): missing flask (HARD), missing chest & neck enchant (HARD), missing weapon oil (HARD), Head/Shoulder unenchanted (exempt!), Waist/Ring unenchanted (neverFlag!)
  const tankSnap = makeSnapshot({
    name: 'Sokr Brownmane',
    className: 'Warrior',
    specName: 'Protection',
    hasFlask: false,
    hasFood: true,
    elixirs: 1,
    hasWeaponOil: false,
    bracketPercent: 62,
    gear: makeGear({
      0: { permanentEnchant: null, permanentEnchantName: null }, // Head: exempt at baseline
      1: { permanentEnchant: null, permanentEnchantName: null }, // Neck: REQUIRED core slot in Forever
      2: { permanentEnchant: null, permanentEnchantName: null }, // Shoulder: exempt at baseline
      4: { permanentEnchant: null, permanentEnchantName: null }, // Chest: REQUIRED core slot
      5: { permanentEnchant: null, permanentEnchantName: null }, // Waist: neverFlag
      10: { permanentEnchant: null, permanentEnchantName: null }, // Finger1: neverFlag
      15: { temporaryEnchant: null, temporaryEnchantName: null }, // Weapon oil missing
    }),
  });

  // Non-tank DPS (Fire Mage): NO flask (allowed!), NO food (XP boost only -> HARD), NO elixir (HARD), ilvl parse 34% (< 50% -> SOFT), 1 death (SOFT), unrecognized enchant ID 999999 (0 penalty!)
  const mageSnap = makeSnapshot({
    name: 'Thunder Mage',
    className: 'Mage',
    specName: 'Fire',
    hasFlask: false, // optional for non-tanks
    hasFood: false,
    hasWellFedXpBoostOnly: true,
    elixirs: 0,
    hasWeaponOil: true,
    bracketPercent: 34,
    deaths: [{ ability: 'Fractured Soul', tSec: 126.6 }],
    gear: makeGear({
      4: { permanentEnchant: 999999, permanentEnchantName: null }, // Unrecognized enchant ID -> 0 penalty per R4 §6.5
    }),
  });

  // Clean Hunter (Marksmanship): weaponBuffApplicable=false so missing weapon oil MUST NOT flag; no flask MUST NOT flag; parse 78% OK
  const hunterSnap = makeSnapshot({
    name: 'Ngn Hunt',
    className: 'Hunter',
    specName: 'Marksmanship',
    hasFlask: false,
    hasFood: true,
    elixirs: 1,
    hasWeaponOil: false, // weaponBuffApplicable is false for MM Hunter!
    bracketPercent: 78,
  });

  const report = scoreSnapshots([hunterSnap, mageSnap, tankSnap], {
    now: '2026-12-16',
    attendance: {
      'Sokr Brownmane': { attendancePct: 100, raidsAttended: 4, raidsTotal: 4 },
      'Thunder Mage': { attendancePct: 75, raidsAttended: 3, raidsTotal: 4 },
      'Ngn Hunt': { attendancePct: 50, raidsAttended: 2, raidsTotal: 4 }, // low attendance = display ONLY, 0 flags!
    },
  });

  assert.equal(report.warnings.length, 0, 'fresh standards on 2026-12-16 must emit no staleness warning');
  assert.equal(report.parseTargetPercentile, 50);

  // Roster order: Sokr (4 HARD) -> Thunder Mage (2 HARD, 2 SOFT) -> Ngn Hunt (0 HARD, 0 SOFT)
  assert.deepStrictEqual(report.raiders.map(r => r.raiderName), [
    'Sokr Brownmane',
    'Thunder Mage',
    'Ngn Hunt',
  ]);

  const sokr = report.raiders[0];
  assert.deepStrictEqual(
    sokr.hardFlags.map(p => p.flagId),
    ['TANK_MISSING_FLASK', 'MISSING_CORE_ENCHANT', 'MISSING_CORE_ENCHANT', 'MISSING_WEAPON_BUFF'],
  );
  assert.ok(sokr.hardFlags.some(p => p.issue === 'Chest enchant 0% (0/1 pull)'), 'missing chest must be flagged');
  assert.ok(sokr.hardFlags.some(p => p.issue === 'Neck enchant 0% (0/1 pull)'), 'missing Forever neck must be flagged');
  assert.ok(!sokr.hardFlags.some(p => /head|shoulder|waist|finger/i.test(p.issue)), 'exempt/never-flag slots must not be flagged');
  assert.equal(sokr.softPoints.length, 0);
  assert.equal(sokr.attendanceDisplay, '100% (4/4)');
  assert.match(sokr.topFix, /^\[HARD\] Flask 0% \(0\/1 pull\)/);

  const mage = report.raiders[1];
  assert.ok(!mage.hardFlags.some(p => p.flagId === 'TANK_MISSING_FLASK'), 'non-tank missing flask must NOT flag');
  assert.ok(!mage.hardFlags.some(p => p.flagId === 'MISSING_CORE_ENCHANT'), 'unrecognized enchant ID must incur 0 penalty');
  assert.deepStrictEqual(mage.hardFlags.map(p => p.flagId), ['MISSING_FOOD', 'MISSING_ELIXIR']);
  assert.equal(mage.hardFlags[0].issue, 'Food 0% (0/1 pull) — XP boost only');
  assert.deepStrictEqual(mage.softPoints.map(p => p.flagId), ['MECHANICS_DEATHS_OR_AVOIDABLE', 'BELOW_ILVL_PARSE_TARGET']);
  assert.equal(mage.parseDisplay, '34% (-16 vs 50%)');
  assert.equal(mage.deaths, 1);

  const hunter = report.raiders[2];
  assert.equal(hunter.hardFlags.length, 0, 'MM Hunter without flask or weapon oil must have 0 hard flags');
  assert.equal(hunter.softPoints.length, 0, 'low attendance is display-only and must not emit flags');
  assert.equal(hunter.preparednessSummary, 'OK');
  assert.equal(hunter.attendanceDisplay, '50% (2/4)');
  assert.equal(hunter.parseDisplay, '78% (+28 vs 50%)');
  assert.equal(hunter.topFix, '—');

  // Fix list separates HARD before SOFT
  const severities = report.fixList.map(p => p.severity);
  const firstSoft = severities.indexOf('SOFT');
  assert.ok(firstSoft > 0, 'fix list must contain HARD points before SOFT points');
  assert.ok(severities.slice(0, firstSoft).every(s => s === 'HARD'));
  assert.ok(severities.slice(firstSoft).every(s => s === 'SOFT'));
});

test('scoreSnapshots: graceful degradation for unknown spec (REVIEW, 0 spec penalty) and stale standards warning', () => {
  const unknownSpecSnap = makeSnapshot({
    name: 'Mystery Raider',
    className: 'Evoker',
    specName: 'Augmentation',
    hasFlask: false,
    hasFood: true,
    elixirs: 1,
    hasWeaponOil: true,
    bracketPercent: null, // wipe-only / no parse -> should not falsely flag
  });

  const report = scoreSnapshots([unknownSpecSnap], {
    now: '2027-02-01', // after refreshAfter 2027-01-16
    debuffUptimeChecks: [
      { raiderName: 'Mystery Raider', debuffName: 'Sunder Armor', uptimePct: 62, targetPct: 85, encounterName: 'Kathris the Haunted' },
    ],
    avoidableDebuffs: [
      { abilityId: 1286298, name: 'Soul Rip', maxApplications: 1, advice: 'Move out of Soul Rip pool immediately' },
    ],
  });

  assert.equal(report.freshness.stale, true);
  assert.equal(report.warnings.length, 1);
  assert.match(report.warnings[0], /standards stale/i);

  const raider = report.raiders[0];
  assert.equal(raider.flaggedForReview, true);
  assert.equal(raider.reviewPoints.length, 1);
  assert.equal(raider.reviewPoints[0].severity, 'REVIEW');
  assert.equal(raider.reviewPoints[0].flagId, 'FLAGGED_FOR_REVIEW');
  assert.equal(raider.parseDisplay, '—');
  assert.equal(raider.softPoints.length, 1);
  assert.equal(raider.softPoints[0].flagId, 'MECHANICS_DEBUFF_UPTIME');
});

test('scoreSnapshots: strictly deterministic regardless of snapshot input order', () => {
  const s1 = makeSnapshot({ name: 'Apple Pi', className: 'Paladin', specName: 'Protection', hasFlask: true, bracketPercent: 70 });
  const s2 = makeSnapshot({ name: 'Myso Happy', className: 'Druid', specName: 'Restoration', hasFood: false, bracketPercent: 41, deaths: [{ ability: 'Fractured Soul', tSec: 126.6 }] });
  const s3 = makeSnapshot({ name: 'Koz Koz', className: 'Warlock', specName: 'Affliction', bracketPercent: 88 });

  const a = scoreSnapshots([s1, s2, s3], { now: '2026-12-16' });
  const b = scoreSnapshots([s3, s1, s2], { now: '2026-12-16' });
  assert.equal(JSON.stringify(a), JSON.stringify(b));
});

// ---------------------------------------------------------------------------
// 2. Google Sheet writer & --dry-run tests (mocked SheetsAdapter)
// ---------------------------------------------------------------------------

interface MockTabState {
  title: string;
  sheetId: number;
  index?: number;
  rowCount?: number;
  columnCount?: number;
}

function makeMockSheetsAdapter(opts: {
  tabs?: MockTabState[];
  tabValues?: Record<string, unknown[][]>;
  supportsBatchUpdate?: boolean;
  failUpdateWith?: Error;
} = {}): {
  adapter: SheetsAdapter;
  tabs: MockTabState[];
  clearedPaths: string[];
  writes: Array<{ path: string; values: string[][] }>;
  batches: Array<{ path: string; requests: Array<Record<string, any>> }>;
} {
  const tabs: MockTabState[] = (opts.tabs ?? [
    { title: 'Summary', sheetId: 100, index: 0 },
    { title: 'Roster', sheetId: 101, index: 1 },
    { title: 'Fix list', sheetId: 102, index: 2 },
  ]).map((t, i) => ({
    index: i,
    rowCount: 200,
    columnCount: 26,
    ...t,
  }));
  const tabValues = opts.tabValues ?? {};
  const clearedPaths: string[] = [];
  const writes: Array<{ path: string; values: string[][] }> = [];
  const batches: Array<{ path: string; requests: Array<Record<string, any>> }> = [];
  let nextSheetId = 500;

  const adapter: SheetsAdapter = {
    async tokenRequest() {
      return { access_token: 'mock-google-token', expires_in: 3600, token_type: 'Bearer' };
    },
    async request(reqPath, token) {
      assert.equal(token, 'mock-google-token');
      if (reqPath.includes('fields=properties(title),sheets.properties')) {
        return {
          properties: { title: 'BFFs Forever Raider Review' },
          sheets: tabs.map((t, idx) => ({
            properties: {
              title: t.title,
              sheetId: t.sheetId,
              index: t.index ?? idx,
              gridProperties: { rowCount: t.rowCount ?? 200, columnCount: t.columnCount ?? 26 },
            },
          })),
        };
      }
      if (reqPath.includes('fields=properties(title)')) {
        return { properties: { title: 'BFFs Forever Raider Review' } };
      }
      if (reqPath.includes('fields=sheets.properties')) {
        return {
          sheets: tabs.map((t, idx) => ({
            properties: {
              title: t.title,
              sheetId: t.sheetId,
              index: t.index ?? idx,
              gridProperties: { rowCount: t.rowCount ?? 200, columnCount: t.columnCount ?? 26 },
            },
          })),
        };
      }
      const valMatch = /\/values\/([^?]+)$/.exec(reqPath);
      if (valMatch) {
        const decodedRange = decodeURIComponent(valMatch[1]);
        const tabMatch = /^'?([^'!]+)'?!/.exec(decodedRange);
        const tabName = tabMatch ? tabMatch[1] : decodedRange;
        return { range: decodedRange, values: tabValues[tabName] ?? [] };
      }
      throw new Error(`unexpected GET path: ${reqPath}`);
    },
    async clearValues(reqPath, token) {
      assert.equal(token, 'mock-google-token');
      clearedPaths.push(reqPath);
      return { clearedRange: reqPath };
    },
    async updateValues(reqPath, token, body) {
      assert.equal(token, 'mock-google-token');
      if (opts.failUpdateWith) throw opts.failUpdateWith;
      writes.push({ path: reqPath, values: body.values as string[][] });
      return { updatedRows: (body.values as string[][]).length };
    },
  };

  if (opts.supportsBatchUpdate !== false) {
    adapter.batchUpdate = async (reqPath, token, body) => {
      assert.equal(token, 'mock-google-token');
      const requests = (body.requests ?? []) as Array<Record<string, any>>;
      batches.push({ path: reqPath, requests });

      const replies: Array<Record<string, unknown>> = [];
      for (const req of requests) {
        if (req.addSheet) {
          const props = req.addSheet.properties ?? {};
          const created: MockTabState = {
            title: String(props.title),
            sheetId: nextSheetId++,
            index: tabs.length,
            rowCount: props.gridProperties?.rowCount ?? 200,
            columnCount: props.gridProperties?.columnCount ?? 26,
          };
          tabs.push(created);
          replies.push({
            addSheet: {
              properties: {
                sheetId: created.sheetId,
                title: created.title,
                index: created.index,
                gridProperties: { rowCount: created.rowCount, columnCount: created.columnCount },
              },
            },
          });
        } else if (req.deleteSheet) {
          const delId = req.deleteSheet.sheetId;
          const idx = tabs.findIndex(t => t.sheetId === delId);
          if (idx >= 0) tabs.splice(idx, 1);
          replies.push({});
        } else if (req.updateSheetProperties) {
          const upd = req.updateSheetProperties.properties ?? {};
          const found = tabs.find(t => t.sheetId === upd.sheetId);
          if (found && typeof upd.index === 'number') {
            found.index = upd.index;
          }
          replies.push({});
        } else {
          replies.push({});
        }
      }
      return { spreadsheetId: 'sheet-abc', replies };
    };
  }

  return { adapter, tabs, clearedPaths, writes, batches };
}

test('ReviewSheetWriter: clears and writes deterministic Summary + Roster (no Attendance) + Fix list (with Report links) tabs', async () => {
  const report = scoreSnapshots([
    makeSnapshot({
      name: 'Apple Pi',
      className: 'Paladin',
      specName: 'Protection',
      characterId: 84219,
      hasFlask: false,
      bracketPercent: 72,
      reportCode: 'RepAlpha123',
    }),
    makeSnapshot({
      name: 'Thunder Mage',
      className: 'Mage',
      specName: 'Fire',
      characterId: null,
      hasFlask: false,
      bracketPercent: 38,
      deaths: [{ ability: 'Flame Breath', tSec: 95 }],
      reportCode: 'RepAlpha123',
    }),
  ], { now: '2026-12-16' });

  const { adapter, clearedPaths, writes, batches } = makeMockSheetsAdapter({
    tabs: [
      { title: 'Week 2 Summary', sheetId: 200 },
      { title: 'Week 2 Roster', sheetId: 201 },
      { title: 'Week 2 Fixes', sheetId: 202 },
    ],
  });
  const sheets = new GoogleSheetsService({
    adapter,
    sheetId: 'sheet-abc',
    clientId: 'cid',
    clientSecret: 'csec',
    refreshToken: 'rtok',
  });
  const logs: string[] = [];
  const writer = new ReviewSheetWriter({
    sheets,
    summaryTab: 'Week 2 Summary',
    rosterTab: 'Week 2 Roster',
    fixListTab: 'Week 2 Fixes',
    now: () => '2026-12-16T18:00:00.000Z',
    log: m => logs.push(m),
    logError: m => logs.push(`ERR:${m}`),
  });

  const res = await writer.push(report);
  assert.equal(res.ok, true);
  assert.equal(res.workbookTitle, 'BFFs Forever Raider Review');
  assert.equal(res.summaryTab, 'Week 2 Summary');
  assert.equal(res.rosterTab, 'Week 2 Roster');
  assert.equal(res.fixListTab, 'Week 2 Fixes');
  assert.equal(res.rosterRowsWritten, 2);
  assert.equal(res.fixListRowsWritten, report.fixList.length);
  assert.equal(res.formatted, true);
  assert.deepStrictEqual(res.createdTabs, []);
  assert.equal(res.deletedDefaultSheet1, false);

  assert.equal(clearedPaths.length, 3);
  assert.ok(clearedPaths[0].includes(encodeURIComponent("'Week 2 Summary'!A:Z")));
  assert.ok(clearedPaths[1].includes(encodeURIComponent("'Week 2 Roster'!A:Z")));
  assert.ok(clearedPaths[2].includes(encodeURIComponent("'Week 2 Fixes'!A:Z")));

  assert.equal(writes.length, 3);
  // Roster header: Attendance dropped (6 columns)
  assert.deepStrictEqual(writes[1].values[0], [
    'Name',
    'Class/Spec',
    'Preparedness flags',
    'ilvl-avg Parse vs 50% target',
    'Deaths',
    'Top fix',
  ]);
  // Fix list header: Report link column added (6 columns)
  assert.deepStrictEqual(writes[2].values[0], [
    'Raider',
    'Category',
    'Issue',
    'What to do',
    'Hard/SOFT',
    'Report',
  ]);
  // Character hyperlinks: ID-based for Apple Pi, search fallback for Thunder Mage
  assert.equal(
    writes[1].values[1][0],
    '=HYPERLINK("https://forever.warcraftlogs.com/character/id/84219","Apple Pi")',
  );
  assert.equal(
    writes[1].values[2][0],
    '=HYPERLINK("https://forever.warcraftlogs.com/search/?term=Thunder%20Mage","Thunder Mage")',
  );
  // Fix list includes WCL report hyperlink
  assert.equal(writes[2].values[1][0], 'Apple Pi');
  assert.equal(writes[2].values[1][4], 'HARD');
  assert.equal(
    writes[2].values[1][5],
    '=HYPERLINK("https://forever.warcraftlogs.com/reports/RepAlpha123","RepAlpha123")',
  );
  // Formatting batch sent
  assert.equal(batches.length, 1);
  assert.ok(batches[0].requests.length > 10);
});

test('ReviewSheetWriter: handles missing credentials and API errors gracefully without crashing', async () => {
  const report = scoreSnapshots([
    makeSnapshot({ name: 'Koz Koz', className: 'Warlock', specName: 'Affliction' }),
  ], { now: '2026-12-16' });

  // Case A: missing credentials in env (no custom adapter)
  const errLogsA: string[] = [];
  const writerNoCreds = new ReviewSheetWriter({
    env: {},
    log: () => {},
    logError: m => errLogsA.push(m),
  });
  const resA = await writerNoCreds.push(report);
  assert.equal(resA.ok, false);
  assert.equal(resA.skipped, true);
  assert.ok(errLogsA.some(m => /credentials not configured/i.test(m)));

  // Case B: missing Fix list tab when batchUpdate is unavailable -> MISSING_SHEET, never throws
  const { adapter: missingTabAdapter } = makeMockSheetsAdapter({
    tabs: [{ title: 'Roster', sheetId: 101 }], // missing 'Summary' and 'Fix list'
    supportsBatchUpdate: false,
  });
  const errLogsB: string[] = [];
  const writerMissingTab = new ReviewSheetWriter({
    sheets: new GoogleSheetsService({
      adapter: missingTabAdapter,
      sheetId: 'sheet-abc',
      clientId: 'cid',
      clientSecret: 'csec',
      refreshToken: 'rtok',
    }),
    log: () => {},
    logError: m => errLogsB.push(m),
  });
  const resB = await writerMissingTab.push(report);
  assert.equal(resB.ok, false);
  assert.equal(resB.errorCode, 'MISSING_SHEET');

  // Case C: write 403 -> NOT_AUTHENTICATED, never throws
  const { adapter: authFailAdapter } = makeMockSheetsAdapter({
    failUpdateWith: new GoogleSheetsError('NOT_AUTHENTICATED', 'Sheets API write returned 403'),
  });
  const writerAuthFail = new ReviewSheetWriter({
    sheets: new GoogleSheetsService({
      adapter: authFailAdapter,
      sheetId: 'sheet-abc',
      clientId: 'cid',
      clientSecret: 'csec',
      refreshToken: 'rtok',
    }),
    log: () => {},
    logError: () => {},
  });
  const resC = await writerAuthFail.push(report);
  assert.equal(resC.ok, false);
  assert.equal(resC.errorCode, 'NOT_AUTHENTICATED');
});

test('writeDryRunArtifacts + improve CLI: produces deterministic JSON/CSV previews from snapshot store', async (t) => {
  const stateDir = makeTempDir(t);
  const snaps = [
    makeSnapshot({ name: 'Apple Pi', className: 'Paladin', specName: 'Protection', hasFlask: false, bracketPercent: 64 }),
    makeSnapshot({ name: 'Thunder Mage', className: 'Mage', specName: 'Fire', bracketPercent: 42, deaths: [{ ability: 'Soul Rip', tSec: 88 }] }),
  ];
  appendSnapshots(stateDir, snaps);

  // Verify CSV escaping & dry-run writer
  const report = scoreSnapshots(snaps, { now: '2026-12-16' });
  const dry = writeDryRunArtifacts(stateDir, report, 'both');
  assert.ok(dry.jsonPath && fs.existsSync(dry.jsonPath));
  assert.ok(dry.rosterCsvPath && fs.existsSync(dry.rosterCsvPath));
  assert.ok(dry.fixListCsvPath && fs.existsSync(dry.fixListCsvPath));
  assert.equal(dry.rosterCsv, formatRowsAsCsv(renderRosterRows(report)));
  assert.equal(dry.fixListCsv, formatRowsAsCsv(renderFixListRows(report)));

  // Verify CLI option parsing & dispatch
  const calls: any[] = [];
  const handlers: Handlers = {
    timeline: () => {},
    mappings: () => {},
    community: () => {},
    generate: () => {},
    run: () => {},
    review: () => {},
    refine: () => {},
    explore: () => {},
    discover: () => {},
    extract: () => {},
    raidersList: () => {},
    raidersAdd: () => {},
    improve: (opts) => { calls.push(opts); },
  };
  const prog = createProgram(handlers);
  prog.exitOverride();
  for (const c of prog.commands) c.exitOverride();
  prog.parse([
    'improve', '-r', '2026-12-15', '-c', 'progression', '--dry-run', '--format', 'csv',
    '--roster-tab', 'Custom Roster', '--fix-list-tab', 'Custom Fixes', '--state', stateDir,
  ], { from: 'user' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].report, '2026-12-15');
  assert.equal(calls[0].context, 'progression');
  assert.equal(calls[0].dryRun, true);
  assert.equal(calls[0].format, 'csv');
  assert.equal(calls[0].rosterTab, 'Custom Roster');
  assert.equal(calls[0].fixListTab, 'Custom Fixes');

  // Verify liveHandlers.improve end-to-end with --dry-run reading JSONL snapshots by night
  const prevExit = process.exitCode;
  process.exitCode = undefined;
  await liveHandlers.improve({ state: stateDir, report: '2026-12-15', dryRun: true, format: 'both' });
  assert.notEqual(process.exitCode, 1);
  process.exitCode = prevExit;

  const writtenReport = JSON.parse(fs.readFileSync(artifactPath(stateDir, ARTIFACTS.improvementReport), 'utf8'));
  assert.equal(writtenReport.raiders.length, 2);
  assert.equal(writtenReport.raiders[0].raiderName, 'Apple Pi');
});

test('T15: scoreSnapshots retains known class+spec from earlier kills when a trailing wipe has specName=null, and uses role for Feral Tank vs DPS', () => {
  // Raider 1: Balance Druid kills boss #21 with spec='Balance', then wipes on boss #48 with specName=null
  const boomieKill = makeSnapshot({
    name: 'Moonkin Star',
    className: 'Druid',
    specName: 'Balance',
    fightId: 21,
    encounterName: 'Kathris the Haunted',
    hasFlask: false,
    bracketPercent: 72,
  });
  const boomieWipe = makeSnapshot({
    name: 'Moonkin Star',
    className: 'Druid',
    specName: null, // wipe skipped report.rankings
    fightId: 48,
    encounterName: 'Elder Minderel',
    hasFlask: false,
    bracketPercent: null,
  });

  // Raider 2: Feral Tank Druid (spec='Feral', role='tank') without flask -> must resolve druid:feral-tank and flag TANK_MISSING_FLASK
  const bearTank = makeSnapshot({
    name: 'Bearclaw',
    className: 'Druid',
    specName: 'Feral',
    fightId: 21,
    hasFlask: false,
    bracketPercent: 68,
  });
  bearTank.raider.role = 'tank';

  // Raider 3: Feral DPS Druid (spec='Feral', role='dps') without flask -> must resolve druid:feral-dps (flask optional, 0 HARD flags)
  const catDps = makeSnapshot({
    name: 'Catscratch',
    className: 'Druid',
    specName: 'Feral',
    fightId: 21,
    hasFlask: false,
    bracketPercent: 68,
  });
  catDps.raider.role = 'dps';

  const report = scoreSnapshots([boomieKill, boomieWipe, bearTank, catDps]);
  const boomie = report.raiders.find(r => r.raiderName === 'Moonkin Star');
  const bear = report.raiders.find(r => r.raiderName === 'Bearclaw');
  const cat = report.raiders.find(r => r.raiderName === 'Catscratch');

  assert.equal(boomie?.specName, 'Balance');
  assert.equal(boomie?.classSpec, 'Druid / Balance');
  assert.equal(boomie?.flaggedForReview, false);
  assert.equal(boomie?.reviewPoints.length, 0);

  assert.equal(bear?.role, 'tank');
  assert.equal(bear?.flaggedForReview, false);
  assert.ok(bear?.hardFlags.some(f => f.flagId === 'TANK_MISSING_FLASK'), 'Feral tank must enforce tank flask');

  assert.equal(cat?.role, 'dps');
  assert.equal(cat?.flaggedForReview, false);
  assert.equal(cat?.hardFlags.length, 0, 'Feral DPS has optional flask');
});

// ---------------------------------------------------------------------------
// 3. T18 Sheet writer polish tests
// ---------------------------------------------------------------------------

test('T18: Summary tab content, WCL character/report hyperlinks, Attendance dropped, and plain CSV mode', () => {
  const report = scoreSnapshots(
    [
      makeSnapshot({
        name: 'Apple Pi',
        className: 'Paladin',
        specName: 'Protection',
        characterId: 12345,
        raidNight: '2026-12-15',
        reportCode: 'RepOne111',
        fightId: 12,
        encounterName: 'Kathris the Haunted',
        kill: true,
        hasFlask: false,
        bracketPercent: 74,
      }),
      makeSnapshot({
        name: 'Thunder Mage',
        className: 'Mage',
        specName: 'Fire',
        characterId: null,
        raidNight: '2026-12-15',
        reportCode: 'RepTwo222',
        fightId: 18,
        encounterName: 'Elder Minderel',
        kill: false,
        hasFlask: false,
        bracketPercent: 32,
        deaths: [{ ability: 'Soul Rip', tSec: 88 }],
      }),
      makeSnapshot({
        name: 'Mystery Raider',
        className: 'Evoker',
        specName: 'Augmentation',
        characterId: 99999,
        raidNight: '2026-12-15',
        reportCode: 'RepOne111',
        fightId: 12,
        encounterName: 'Kathris the Haunted',
        kill: true,
        bracketPercent: null,
      }),
    ],
    {
      now: '2026-12-16',
      reportMeta: {
        RepOne111: { title: 'Tuesday Split 1', zoneName: 'Karazhan Crypts' },
        RepTwo222: { title: 'Tuesday Split 2', zoneName: 'Karazhan Crypts' },
      },
    },
  );

  // URL & formula helpers
  assert.equal(wclCharacterUrl(12345, 'Apple Pi'), 'https://forever.warcraftlogs.com/character/id/12345');
  assert.equal(wclCharacterUrl(null, 'Thunder Mage'), 'https://forever.warcraftlogs.com/search/?term=Thunder%20Mage');
  assert.equal(wclReportUrl('RepOne111'), 'https://forever.warcraftlogs.com/reports/RepOne111');
  assert.equal(
    sheetsHyperlinkFormula('https://forever.warcraftlogs.com/reports/RepOne111', 'RepOne111'),
    '=HYPERLINK("https://forever.warcraftlogs.com/reports/RepOne111","RepOne111")',
  );

  // Summary layout (with hyperlinks)
  const layout = buildSummaryLayout(report, {
    hyperlinks: true,
    workbookTitle: 'BFFs Forever Raider Review',
    generatedAt: '2026-12-16T19:00:00.000Z',
  });
  const flatSummary = layout.rows.map(r => r.join(' | ')).join('\n');
  assert.match(flatSummary, /BFFs Forever Raider Review/);
  assert.match(flatSummary, /2026-12-16T19:00:00\.000Z/);
  assert.match(flatSummary, new RegExp(`standards v${report.standardsVersion}.*policy v${report.policyVersion}`));
  assert.match(flatSummary, /2026-12-15/);
  assert.match(flatSummary, /Raiders scored \| 3/);
  assert.match(flatSummary, /HARD flags \| 1/);
  assert.match(flatSummary, /SOFT points \| 2/);
  assert.match(flatSummary, /REVIEW items \| 1/);
  assert.match(flatSummary, /=HYPERLINK\("https:\/\/forever\.warcraftlogs\.com\/reports\/RepOne111","RepOne111"\)/);
  assert.match(flatSummary, /Karazhan Crypts — Tuesday Split 1/);
  assert.match(flatSummary, /Bosses & Splits Covered/);
  assert.match(flatSummary, /Severity Legend/);
  assert.match(flatSummary, /HARD \| Objective preparedness violation/);
  assert.match(flatSummary, /SOFT \| Actionable improvement point/);
  assert.match(flatSummary, /REVIEW \| Needs officer\/raider verification/);
  assert.ok(layout.linkCells.length >= 2, 'Summary must track clickable report link cells');
  assert.ok(layout.severityCells.some(c => c.severity === 'HARD'));
  assert.ok(layout.severityCells.some(c => c.severity === 'SOFT'));
  assert.ok(layout.severityCells.some(c => c.severity === 'REVIEW'));

  // Plain CSV mode (hyperlinks: false) must NOT emit =HYPERLINK formulas
  const plainSummary = renderSummaryRows(report, { hyperlinks: false, generatedAt: 'dry-run' });
  assert.ok(!plainSummary.flat().some(cell => cell.startsWith('=HYPERLINK(')));
  const plainRoster = renderRosterRows(report, { hyperlinks: false });
  assert.ok(!plainRoster[0].includes('Attendance'), 'Attendance column must be dropped');
  assert.equal(plainRoster[0].length, 6);
  assert.equal(plainRoster[1][0], 'Apple Pi');
  const plainFixList = renderFixListRows(report, { hyperlinks: false });
  assert.equal(plainFixList[0][5], 'Report');
  assert.equal(plainFixList[1][5], 'https://forever.warcraftlogs.com/reports/RepOne111');

  // Sheets hyperlink mode
  const linkedRoster = renderRosterRows(report, { hyperlinks: true });
  assert.equal(linkedRoster[1][0], '=HYPERLINK("https://forever.warcraftlogs.com/character/id/12345","Apple Pi")');
  assert.equal(linkedRoster[2][0], '=HYPERLINK("https://forever.warcraftlogs.com/search/?term=Thunder%20Mage","Thunder Mage")');
  const linkedFixList = renderFixListRows(report, { hyperlinks: true });
  assert.equal(linkedFixList[1][5], '=HYPERLINK("https://forever.warcraftlogs.com/reports/RepOne111","RepOne111")');
});

test('T18: auto-creates missing Summary/Roster/Fix list tabs, applies dark-mode batchUpdate, and deletes empty Sheet1', async () => {
  const report = scoreSnapshots(
    [
      makeSnapshot({
        name: 'Apple Pi',
        className: 'Paladin',
        specName: 'Protection',
        characterId: 555,
        hasFlask: false,
        bracketPercent: 71,
        reportCode: 'RepFresh1',
      }),
      makeSnapshot({
        name: 'Thunder Mage',
        className: 'Mage',
        specName: 'Fire',
        characterId: 666,
        bracketPercent: 39,
        deaths: [{ ability: 'Shadow Nova', tSec: 45 }],
        reportCode: 'RepFresh1',
      }),
      makeSnapshot({
        name: 'Ngn Hunt',
        className: 'Hunter',
        specName: 'Marksmanship',
        characterId: 777,
        hasWeaponOil: false,
        bracketPercent: 85,
        reportCode: 'RepFresh1',
      }),
    ],
    { now: '2026-12-16' },
  );

  // Start from a brand-new Google Sheet containing only an empty default Sheet1
  const { adapter, tabs, writes, batches } = makeMockSheetsAdapter({
    tabs: [{ title: 'Sheet1', sheetId: 0, index: 0 }],
    tabValues: { Sheet1: [] },
  });
  const sheets = new GoogleSheetsService({
    adapter,
    sheetId: 'sheet-fresh',
    clientId: 'cid',
    clientSecret: 'csec',
    refreshToken: 'rtok',
  });
  const writer = new ReviewSheetWriter({
    sheets,
    now: () => '2026-12-16T20:00:00.000Z',
    log: () => {},
    logError: () => {},
  });

  const res = await writer.push(report);
  assert.equal(res.ok, true);
  assert.deepStrictEqual(res.createdTabs, ['Summary', 'Roster', 'Fix list']);
  assert.equal(res.deletedDefaultSheet1, true);
  assert.equal(res.formatted, true);
  assert.equal(writes.length, 3);

  // Batch 0 = addSheet for missing tabs; Batch 1 = dark-mode styling + ordering + deleteSheet(Sheet1)
  assert.equal(batches.length, 2);
  const addReqs = batches[0].requests;
  assert.deepStrictEqual(
    addReqs.map(r => r.addSheet?.properties?.title),
    ['Summary', 'Roster', 'Fix list'],
  );

  const fmtReqs = batches[1].requests;
  // Tab ordering: Summary=0, Roster=1, Fix list=2, frozen header + first column
  const propUpdates = fmtReqs.filter(r => r.updateSheetProperties).map(r => r.updateSheetProperties.properties);
  assert.equal(propUpdates.length, 3);
  assert.deepStrictEqual(propUpdates.map(p => p.index), [0, 1, 2]);
  assert.ok(propUpdates.every(p => p.gridProperties?.frozenRowCount === 1 && p.gridProperties?.frozenColumnCount === 1));

  // Dark-mode palette: base bg #1b1d21, light text #e8eaed, header #2a2f3a, zebra #22252b, HARD/SOFT/OK/link accents
  const repeatCells = fmtReqs.filter(r => r.repeatCell).map(r => r.repeatCell);
  assert.ok(
    repeatCells.some(rc =>
      JSON.stringify(rc.cell.userEnteredFormat.backgroundColor) === JSON.stringify(DARK_THEME.bgBase)
      && JSON.stringify(rc.cell.userEnteredFormat.textFormat?.foregroundColor) === JSON.stringify(DARK_THEME.textPrimary)
      && rc.range.startRowIndex === undefined, // unbounded full-sheet dark canvas
    ),
    'must apply full-sheet dark background + light text',
  );
  assert.ok(
    repeatCells.some(rc => JSON.stringify(rc.cell.userEnteredFormat.backgroundColor) === JSON.stringify(DARK_THEME.bgHeader)),
    'must style dark header row',
  );
  assert.ok(
    repeatCells.some(rc => JSON.stringify(rc.cell.userEnteredFormat.backgroundColor) === JSON.stringify(DARK_THEME.bgAltRow)),
    'must apply subtle dark zebra striping',
  );
  assert.ok(
    repeatCells.some(rc => JSON.stringify(rc.cell.userEnteredFormat.textFormat?.foregroundColor) === JSON.stringify(DARK_THEME.hardText)),
    'must style HARD flags in red/coral',
  );
  assert.ok(
    repeatCells.some(rc => JSON.stringify(rc.cell.userEnteredFormat.textFormat?.foregroundColor) === JSON.stringify(DARK_THEME.softText)),
    'must style SOFT points in amber',
  );
  assert.ok(
    repeatCells.some(rc => JSON.stringify(rc.cell.userEnteredFormat.textFormat?.foregroundColor) === JSON.stringify(DARK_THEME.okText)),
    'must style OK / above-target cells in green',
  );
  assert.ok(
    repeatCells.some(rc => JSON.stringify(rc.cell.userEnteredFormat.textFormat?.foregroundColor) === JSON.stringify(DARK_THEME.textLink)),
    'must style WCL hyperlinks in readable dark-mode blue',
  );

  // Column widths & header row heights
  const dimUpdates = fmtReqs.filter(r => r.updateDimensionProperties);
  assert.ok(dimUpdates.some(d => d.updateDimensionProperties.range.dimension === 'COLUMNS'));
  assert.ok(dimUpdates.some(d => d.updateDimensionProperties.range.dimension === 'ROWS'));

  // Empty Sheet1 deleted
  const deleteReqs = fmtReqs.filter(r => r.deleteSheet);
  assert.equal(deleteReqs.length, 1);
  assert.equal(deleteReqs[0].deleteSheet.sheetId, 0);
  assert.deepStrictEqual(tabs.map(t => t.title), ['Summary', 'Roster', 'Fix list']);
});

test('T18: preserves non-empty Sheet1 without deleting it', async () => {
  const report = scoreSnapshots(
    [makeSnapshot({ name: 'Apple Pi', className: 'Paladin', specName: 'Protection', hasFlask: true })],
    { now: '2026-12-16' },
  );

  const { adapter, tabs, batches } = makeMockSheetsAdapter({
    tabs: [
      { title: 'Sheet1', sheetId: 0, index: 0 },
      { title: 'Summary', sheetId: 100, index: 1 },
      { title: 'Roster', sheetId: 101, index: 2 },
      { title: 'Fix list', sheetId: 102, index: 3 },
    ],
    tabValues: { Sheet1: [['Officer Notes', 'Do not delete']] },
  });
  const writer = new ReviewSheetWriter({
    sheets: new GoogleSheetsService({
      adapter,
      sheetId: 'sheet-keep',
      clientId: 'cid',
      clientSecret: 'csec',
      refreshToken: 'rtok',
    }),
    now: () => '2026-12-16T20:00:00.000Z',
    log: () => {},
    logError: () => {},
  });

  const res = await writer.push(report);
  assert.equal(res.ok, true);
  assert.equal(res.deletedDefaultSheet1, false);
  assert.equal(batches.length, 1);
  assert.equal(batches[0].requests.filter(r => r.deleteSheet).length, 0);
  assert.ok(tabs.some(t => t.title === 'Sheet1'), 'non-empty Sheet1 must remain intact');
});

test('T18: re-running improve push is strictly idempotent (no duplicate tabs, banding, or conditional rules)', async () => {
  const report = scoreSnapshots(
    [
      makeSnapshot({
        name: 'Apple Pi',
        className: 'Paladin',
        specName: 'Protection',
        characterId: 555,
        hasFlask: false,
        bracketPercent: 71,
        reportCode: 'RepIdem1',
      }),
      makeSnapshot({
        name: 'Thunder Mage',
        className: 'Mage',
        specName: 'Fire',
        characterId: 666,
        bracketPercent: 39,
        deaths: [{ ability: 'Flame Breath', tSec: 40 }],
        reportCode: 'RepIdem1',
      }),
    ],
    { now: '2026-12-16' },
  );

  const { adapter, tabs, writes, batches } = makeMockSheetsAdapter({
    tabs: [{ title: 'Sheet1', sheetId: 0, index: 0 }],
    tabValues: { Sheet1: [] },
  });
  const sheets = new GoogleSheetsService({
    adapter,
    sheetId: 'sheet-idem',
    clientId: 'cid',
    clientSecret: 'csec',
    refreshToken: 'rtok',
  });
  const writer = new ReviewSheetWriter({
    sheets,
    now: () => '2026-12-16T20:00:00.000Z',
    log: () => {},
    logError: () => {},
  });

  // First push: creates 3 tabs + deletes empty Sheet1 + formats
  const r1 = await writer.push(report);
  assert.equal(r1.ok, true);
  assert.deepStrictEqual(r1.createdTabs, ['Summary', 'Roster', 'Fix list']);
  assert.equal(r1.deletedDefaultSheet1, true);
  const writesRun1 = writes.slice();
  const formatRun1WithoutDelete = batches[1].requests.filter(r => !r.deleteSheet);

  // Second push on same workbook: 0 tabs created, 0 tabs deleted, identical values & formatting
  const r2 = await writer.push(report);
  assert.equal(r2.ok, true);
  assert.deepStrictEqual(r2.createdTabs, []);
  assert.equal(r2.deletedDefaultSheet1, false);
  assert.equal(r2.formatted, true);
  assert.deepStrictEqual(tabs.map(t => t.title), ['Summary', 'Roster', 'Fix list']);

  const writesRun2 = writes.slice(writesRun1.length);
  assert.deepStrictEqual(writesRun2, writesRun1, 'second push must write identical cell values');

  // Batch count: 2 from run 1 + 1 (formatting only, no addSheet) from run 2 = 3
  assert.equal(batches.length, 3);
  const formatRun2 = batches[2].requests;
  assert.deepStrictEqual(formatRun2, formatRun1WithoutDelete, 'second push must emit identical idempotent format requests');
  assert.ok(
    !formatRun2.some(r => r.addBanding || r.addConditionalFormatRule),
    'must never emit non-idempotent addBanding or addConditionalFormatRule requests',
  );
});
