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
  ReviewSheetWriter,
  formatRowsAsCsv,
  renderFixListRows,
  renderRosterRows,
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
  raidNight?: string;
  reportCode?: string;
  fightId?: number;
  encounterId?: number;
  encounterName?: string;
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
    kill: true,
    durationSec: 222,
    raider: {
      sourceID: 1,
      name: opts.name,
      className: opts.className,
      specName: opts.specName,
      characterId: null,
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
  assert.ok(sokr.hardFlags.some(p => p.issue === 'No chest enchant'), 'missing chest must be flagged');
  assert.ok(sokr.hardFlags.some(p => p.issue === 'No neck enchant'), 'missing Forever neck must be flagged');
  assert.ok(!sokr.hardFlags.some(p => /head|shoulder|waist|finger/i.test(p.issue)), 'exempt/never-flag slots must not be flagged');
  assert.equal(sokr.softPoints.length, 0);
  assert.equal(sokr.attendanceDisplay, '100% (4/4)');
  assert.match(sokr.topFix, /^\[HARD\] No flask \(tank\)/);

  const mage = report.raiders[1];
  assert.ok(!mage.hardFlags.some(p => p.flagId === 'TANK_MISSING_FLASK'), 'non-tank missing flask must NOT flag');
  assert.ok(!mage.hardFlags.some(p => p.flagId === 'MISSING_CORE_ENCHANT'), 'unrecognized enchant ID must incur 0 penalty');
  assert.deepStrictEqual(mage.hardFlags.map(p => p.flagId), ['MISSING_FOOD', 'MISSING_ELIXIR']);
  assert.equal(mage.hardFlags[0].issue, 'No food buff (XP boost only)');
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

function makeMockSheetsAdapter(opts: {
  tabs?: Array<{ title: string; sheetId: number }>;
  failUpdateWith?: Error;
} = {}): {
  adapter: SheetsAdapter;
  clearedPaths: string[];
  writes: Array<{ path: string; values: string[][] }>;
} {
  const tabs = opts.tabs ?? [
    { title: 'Roster', sheetId: 101 },
    { title: 'Fix list', sheetId: 102 },
  ];
  const clearedPaths: string[] = [];
  const writes: Array<{ path: string; values: string[][] }> = [];

  const adapter: SheetsAdapter = {
    async tokenRequest() {
      return { access_token: 'mock-google-token', expires_in: 3600, token_type: 'Bearer' };
    },
    async request(reqPath, token) {
      assert.equal(token, 'mock-google-token');
      if (reqPath.includes('fields=properties(title)')) {
        return { properties: { title: 'BFFs Forever Raider Review' } };
      }
      if (reqPath.includes('fields=sheets.properties')) {
        return {
          sheets: tabs.map(t => ({
            properties: { title: t.title, sheetId: t.sheetId, gridProperties: { rowCount: 200, columnCount: 10 } },
          })),
        };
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

  return { adapter, clearedPaths, writes };
}

test('ReviewSheetWriter: clears and writes deterministic Roster + Fix list tabs with parameterized tab names', async () => {
  const report = scoreSnapshots([
    makeSnapshot({
      name: 'Apple Pi',
      className: 'Paladin',
      specName: 'Protection',
      hasFlask: false,
      bracketPercent: 72,
    }),
    makeSnapshot({
      name: 'Thunder Mage',
      className: 'Mage',
      specName: 'Fire',
      hasFlask: false,
      bracketPercent: 38,
      deaths: [{ ability: 'Flame Breath', tSec: 95 }],
    }),
  ], { now: '2026-12-16' });

  const { adapter, clearedPaths, writes } = makeMockSheetsAdapter({
    tabs: [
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
    rosterTab: 'Week 2 Roster',
    fixListTab: 'Week 2 Fixes',
    log: m => logs.push(m),
    logError: m => logs.push(`ERR:${m}`),
  });

  const res = await writer.push(report);
  assert.equal(res.ok, true);
  assert.equal(res.workbookTitle, 'BFFs Forever Raider Review');
  assert.equal(res.rosterTab, 'Week 2 Roster');
  assert.equal(res.fixListTab, 'Week 2 Fixes');
  assert.equal(res.rosterRowsWritten, 2);
  assert.equal(res.fixListRowsWritten, report.fixList.length);

  assert.equal(clearedPaths.length, 2);
  assert.ok(clearedPaths[0].includes(encodeURIComponent("'Week 2 Roster'!A:Z")));
  assert.ok(clearedPaths[1].includes(encodeURIComponent("'Week 2 Fixes'!A:Z")));

  assert.equal(writes.length, 2);
  assert.deepStrictEqual(writes[0].values[0], [
    'Name',
    'Class/Spec',
    'Attendance',
    'Preparedness flags',
    'ilvl-avg Parse vs 50% target',
    'Deaths',
    'Top fix',
  ]);
  assert.deepStrictEqual(writes[1].values[0], [
    'Raider',
    'Category',
    'Issue',
    'What to do',
    'Hard/SOFT',
  ]);
  assert.equal(writes[0].values[1][0], 'Apple Pi'); // 1 HARD flag first
  assert.equal(writes[1].values[1][0], 'Apple Pi');
  assert.equal(writes[1].values[1][4], 'HARD');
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

  // Case B: missing Fix list tab -> MISSING_SHEET, never throws
  const { adapter: missingTabAdapter } = makeMockSheetsAdapter({
    tabs: [{ title: 'Roster', sheetId: 101 }], // missing 'Fix list'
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
