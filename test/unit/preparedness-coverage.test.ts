/**
 * Unit tests for T19 (Issue #100): Preparedness metrics as pull-coverage %
 * with tiered severity (HARD < 50%, SOFT 50–99%, clean 100%, policy-configurable).
 */
import { test } from 'node:test';
import assert from 'node:assert';

import {
  StandardsError,
  getPreparednessCoverageThresholds,
  loadForeverPolicy,
  parseForeverPolicy,
} from '../../src/shared/forever-standards.ts';
import {
  classifyCoverageSeverity,
  computeCoverage,
  formatCoverageIssue,
  scoreSnapshots,
} from '../../src/performance/scoring.ts';
import {
  DARK_THEME,
  buildDarkModeFormatRequests,
  buildSummaryLayout,
  renderFixListRows,
  renderRosterRows,
} from '../../src/performance/review-sheet-writer.ts';
import { GEAR_SLOT_NAMES, SNAPSHOT_SCHEMA_VERSION } from '../../src/performance/types.ts';
import type { GearSlotFact, RaiderNightSnapshot } from '../../src/performance/types.ts';

function makeGear(overrides: Partial<Record<number, Partial<GearSlotFact>>> = {}): GearSlotFact[] {
  return GEAR_SLOT_NAMES.map((slotName, slotIndex) => {
    const isCosmetic = slotIndex === 3 || slotIndex === 18;
    const isOffhand = slotIndex === 16;
    const base: GearSlotFact = {
      slotIndex,
      slotName,
      equipped: !isCosmetic && !isOffhand,
      itemId: !isCosmetic && !isOffhand ? 20000 + slotIndex : 0,
      itemLevel: !isCosmetic && !isOffhand ? 62 : 0,
      permanentEnchant: !isCosmetic && !isOffhand ? 1891 : null,
      permanentEnchantName: !isCosmetic && !isOffhand ? 'Enchant' : null,
      temporaryEnchant: slotIndex === 15 ? 25 : null,
      temporaryEnchantName: slotIndex === 15 ? 'Weapon Buff' : null,
      onUseEnchant: null,
      gems: [],
    };
    return { ...base, ...(overrides[slotIndex] ?? {}) };
  });
}

function makePullSnapshot(opts: {
  name: string;
  className: string;
  specName: string;
  role?: 'tank' | 'healer' | 'dps';
  fightId: number;
  encounterName: string;
  hasFlask?: boolean;
  hasFood?: boolean;
  xpBoostOnly?: boolean;
  elixirs?: number;
  hasWeaponBuff?: boolean;
  missingSlots?: number[];
  bracketPercent?: number | null;
}): RaiderNightSnapshot {
  const gearOverrides: Partial<Record<number, Partial<GearSlotFact>>> = {};
  for (const slotIdx of opts.missingSlots ?? []) {
    gearOverrides[slotIdx] = { permanentEnchant: null, permanentEnchantName: null };
  }
  if (opts.hasWeaponBuff === false) {
    gearOverrides[15] = { ...(gearOverrides[15] ?? {}), temporaryEnchant: null, temporaryEnchantName: null };
  }
  const gear = makeGear(gearOverrides);
  const elixirsCount = opts.elixirs ?? 1;

  return {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    snapshotId: `snap-${opts.name.toLowerCase().replace(/\s+/g, '-')}-f${opts.fightId}`,
    revision: 1,
    raidNight: '2026-12-15',
    extractedAt: '2026-12-16T04:00:00.000Z',
    reportCode: 'mjWkZ4rXxyM6FBdK',
    fightId: opts.fightId,
    encounterId: 3330 + opts.fightId,
    encounterName: opts.encounterName,
    kill: true,
    durationSec: 200,
    raider: {
      sourceID: 10,
      name: opts.name,
      className: opts.className,
      specName: opts.specName,
      role: opts.role,
      characterId: 114351226,
    },
    standardsVersion: null,
    policyVersion: null,
    metrics: {
      avgItemLevel: 62,
      equippedSlotCount: 16,
      permanentEnchantCount: 16 - (opts.missingSlots?.length ?? 0),
      temporaryEnchantCount: opts.hasWeaponBuff === false ? 0 : 1,
      totalCasts: 100,
      consumableCastCount: 0,
      deathCount: 0,
      dps: 500,
      hps: 0,
      rankPercent: 65,
      bracketPercent: opts.bracketPercent === undefined ? 65 : opts.bracketPercent,
    },
    rawFlags: [],
    facts: {
      gear,
      prePullAuras: [],
      totalCasts: 100,
      castCounts: [],
      consumableCasts: [],
      deaths: [],
      debuffsTaken: [],
    },
    derived: {
      avgItemLevel: 62,
      equippedSlotCount: 16,
      permanentEnchantCount: 16 - (opts.missingSlots?.length ?? 0),
      temporaryEnchantCount: opts.hasWeaponBuff === false ? 0 : 1,
      unenchantedEquippedSlots: [],
      weaponTemporaryEnchants: opts.hasWeaponBuff === false
        ? []
        : [{ slotIndex: 15, slotName: 'MainHand', enchantId: 25, enchantName: 'Dense Sharpening Stone' }],
      detectedFlaskAuras: opts.hasFlask ? [{ abilityId: 17626, name: 'Flask of the Titans', matchedBy: 'id' }] : [],
      detectedFoodAuras: opts.hasFood !== false ? [{ abilityId: 1249520, name: 'Well Fed', matchedBy: 'id' }] : [],
      detectedElixirAuras: Array.from({ length: elixirsCount }, (_, idx) => ({
        abilityId: 17538 + idx,
        name: `Elixir ${idx + 1}`,
        matchedBy: 'id' as const,
      })),
      hasWellFedXpBoostOnly: Boolean(opts.xpBoostOnly),
      rawFlags: [],
    },
    extractionMeta: {
      instance: 'forever',
      costLedgerSummary: {
        totalQueries: 6,
        liveQueries: 0,
        cacheHits: 6,
        totalAppPointsDelta: 0,
        totalDbPointsDelta: 0,
      },
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Coverage math, boundary classification, and text formatting
// ---------------------------------------------------------------------------

test('T19: computeCoverage math and 0%/49%/50%/99%/100% severity boundaries', () => {
  assert.deepStrictEqual(computeCoverage(0, 8), { covered: 0, total: 8, pct: 0 });
  assert.deepStrictEqual(computeCoverage(3, 8), { covered: 3, total: 8, pct: 38 });
  assert.deepStrictEqual(computeCoverage(4, 8), { covered: 4, total: 8, pct: 50 });
  assert.deepStrictEqual(computeCoverage(6, 8), { covered: 6, total: 8, pct: 75 });
  assert.deepStrictEqual(computeCoverage(7, 8), { covered: 7, total: 8, pct: 88 });
  assert.deepStrictEqual(computeCoverage(8, 8), { covered: 8, total: 8, pct: 100 });
  assert.deepStrictEqual(computeCoverage(199, 200), { covered: 199, total: 200, pct: 99 }, 'incomplete coverage must never round up to 100%');
  assert.deepStrictEqual(computeCoverage(0, 0), { covered: 0, total: 0, pct: 100 });

  // Default policy boundaries: HARD < 50%, SOFT 50%..99%, clean at 100%
  const policy = loadForeverPolicy();
  const thresholds = getPreparednessCoverageThresholds(policy);
  assert.deepStrictEqual(thresholds, { hardBelowPct: 50, cleanAtPct: 100 });

  assert.equal(classifyCoverageSeverity(computeCoverage(0, 100), thresholds), 'HARD', '0% -> HARD');
  assert.equal(classifyCoverageSeverity(computeCoverage(3, 8), thresholds), 'HARD', '37.5% (38%) -> HARD');
  assert.equal(classifyCoverageSeverity(computeCoverage(49, 100), thresholds), 'HARD', '49% -> HARD');
  assert.equal(classifyCoverageSeverity(computeCoverage(99, 200), thresholds), 'HARD', '49.5% -> HARD');
  assert.equal(classifyCoverageSeverity(computeCoverage(50, 100), thresholds), 'SOFT', '50% -> SOFT');
  assert.equal(classifyCoverageSeverity(computeCoverage(4, 8), thresholds), 'SOFT', '4/8 (50%) -> SOFT');
  assert.equal(classifyCoverageSeverity(computeCoverage(6, 8), thresholds), 'SOFT', '6/8 (75%) -> SOFT');
  assert.equal(classifyCoverageSeverity(computeCoverage(7, 8), thresholds), 'SOFT', '7/8 (88%) -> SOFT');
  assert.equal(classifyCoverageSeverity(computeCoverage(99, 100), thresholds), 'SOFT', '99% -> SOFT');
  assert.equal(classifyCoverageSeverity(computeCoverage(199, 200), thresholds), 'SOFT', '199/200 (99.5% -> 99%) -> SOFT');
  assert.equal(classifyCoverageSeverity(computeCoverage(100, 100), thresholds), null, '100% -> clean');
  assert.equal(classifyCoverageSeverity(computeCoverage(8, 8), thresholds), null, '8/8 -> clean');

  // Formatting checks
  assert.equal(formatCoverageIssue('Flask', computeCoverage(3, 8)), 'Flask 38% (3/8 pulls)');
  assert.equal(formatCoverageIssue('Food', computeCoverage(6, 8)), 'Food 75% (6/8 pulls)');
  assert.equal(formatCoverageIssue('Elixirs', computeCoverage(7, 8)), 'Elixirs 88% (7/8 pulls)');
  assert.equal(formatCoverageIssue('Food', computeCoverage(0, 1), 'XP boost only'), 'Food 0% (0/1 pull) — XP boost only');
  assert.equal(formatCoverageIssue('Chest enchant', computeCoverage(4, 8)), 'Chest enchant 50% (4/8 pulls)');
});

test('T19: forever-policy.json validates custom preparednessCoverage thresholds and rejects invalid bounds', () => {
  const base = loadForeverPolicy();
  const valid = parseForeverPolicy({
    ...base,
    preparednessCoverage: { hardBelowPct: 60, cleanAtPct: 90 },
  });
  assert.deepStrictEqual(getPreparednessCoverageThresholds(valid), { hardBelowPct: 60, cleanAtPct: 90 });

  assert.equal(classifyCoverageSeverity(computeCoverage(59, 100), getPreparednessCoverageThresholds(valid)), 'HARD');
  assert.equal(classifyCoverageSeverity(computeCoverage(60, 100), getPreparednessCoverageThresholds(valid)), 'SOFT');
  assert.equal(classifyCoverageSeverity(computeCoverage(89, 100), getPreparednessCoverageThresholds(valid)), 'SOFT');
  assert.equal(classifyCoverageSeverity(computeCoverage(90, 100), getPreparednessCoverageThresholds(valid)), null);

  assert.throws(
    () => parseForeverPolicy({
      ...base,
      preparednessCoverage: { hardBelowPct: 95, cleanAtPct: 80 },
    }),
    (err: unknown) => err instanceof StandardsError && err.code === 'INVALID_POLICY',
  );
});

// ---------------------------------------------------------------------------
// 2. End-to-end 8-pull raid night scoring & sheet output
// ---------------------------------------------------------------------------

test('T19: scoreSnapshots computes per-raider 8-pull coverage %, tiers HARD<50% vs SOFT 50-99%, preserves encounter detail, and drops HARD count', () => {
  const bosses = [
    'Onyxia',
    'Bandalar, Summit Guardian',
    'Old Gloomlurker',
    'Ancient of Decay',
    'Time-Lost Battalion',
    'Gharalis the Abyssal',
    'Kathris the Haunted',
    'Sylvestris Dusksong',
  ];

  // Tank across 8 pulls:
  //   - Flask:       3/8 (38%) -> HARD (missed bosses 4..8)
  //   - Neck enchant: 0/8 (0%) -> HARD (missed all 8)
  //   - Food:        6/8 (75%) -> SOFT (missed bosses 7..8)
  //   - Elixirs:     7/8 (88%) -> SOFT (missed boss 8)
  //   - Weapon buff: 4/8 (50%) -> SOFT (missed bosses 5..8)
  //   - Chest ench:  6/8 (75%) -> SOFT (looted new chest before bosses 7..8)
  const tankPulls = bosses.map((boss, i) => makePullSnapshot({
    name: 'Sokr Brownmane',
    className: 'Warrior',
    specName: 'Protection',
    role: 'tank',
    fightId: i + 1,
    encounterName: boss,
    hasFlask: i < 3,
    hasFood: i < 6,
    elixirs: i < 7 ? 1 : 0,
    hasWeaponBuff: i < 4,
    missingSlots: i >= 6 ? [1, 4] : [1], // slot 1 = Neck (all 8), slot 4 = Chest (last 2)
    bracketPercent: 72,
  }));

  // Partial-only DPS across 8 pulls (0 HARD, 1 SOFT food 75%):
  const partialDpsPulls = bosses.map((boss, i) => makePullSnapshot({
    name: 'Partial Mage',
    className: 'Mage',
    specName: 'Fire',
    role: 'dps',
    fightId: i + 1,
    encounterName: boss,
    hasFlask: false, // optional for DPS
    hasFood: i < 6,  // 6/8 = 75% -> SOFT
    elixirs: 1,
    hasWeaponBuff: true,
    bracketPercent: 70,
  }));

  // 100% clean MM Hunter across 8 pulls:
  const cleanHunterPulls = bosses.map((boss, i) => makePullSnapshot({
    name: 'Clean Hunter',
    className: 'Hunter',
    specName: 'Marksmanship',
    role: 'dps',
    fightId: i + 1,
    encounterName: boss,
    hasFlask: false,
    hasFood: true,
    elixirs: 1,
    hasWeaponBuff: false, // weaponBuffApplicable=false for MM Hunter
    bracketPercent: 80,
  }));

  const report = scoreSnapshots([...cleanHunterPulls, ...partialDpsPulls, ...tankPulls], {
    now: '2026-12-16',
  });

  // Deterministic roster order: Sokr (2 HARD) -> Partial Mage (0 HARD, 1 SOFT) -> Clean Hunter (0 HARD, 0 SOFT)
  assert.deepStrictEqual(report.raiders.map(r => r.raiderName), [
    'Sokr Brownmane',
    'Partial Mage',
    'Clean Hunter',
  ]);

  const sokr = report.raiders[0];
  // Structured coverage metrics
  assert.deepStrictEqual(sokr.preparednessCoverage.flask, { covered: 3, total: 8, pct: 38 });
  assert.deepStrictEqual(sokr.preparednessCoverage.food, { covered: 6, total: 8, pct: 75 });
  assert.deepStrictEqual(sokr.preparednessCoverage.elixirs, { covered: 7, total: 8, pct: 88 });
  assert.deepStrictEqual(sokr.preparednessCoverage.weaponBuff, { covered: 4, total: 8, pct: 50 });
  assert.deepStrictEqual(sokr.preparednessCoverage.enchants, { covered: 0, total: 8, pct: 0 });
  assert.deepStrictEqual(sokr.preparednessCoverage.enchantsBySlot.neck, { covered: 0, total: 8, pct: 0 });
  assert.deepStrictEqual(sokr.preparednessCoverage.enchantsBySlot.chest, { covered: 6, total: 8, pct: 75 });

  // Only 2 HARD flags (< 50%: Flask 38% + Neck enchant 0%); 4 partial preparedness points moved to SOFT!
  assert.deepStrictEqual(
    sokr.hardFlags.map(p => p.issue),
    ['Flask 38% (3/8 pulls)', 'Neck enchant 0% (0/8 pulls)'],
  );
  assert.deepStrictEqual(
    sokr.softPoints.map(p => p.issue),
    [
      'Chest enchant 75% (6/8 pulls)',
      'Food 75% (6/8 pulls)',
      'Elixirs 88% (7/8 pulls)',
      'Weapon buff 50% (4/8 pulls)',
    ],
  );

  // Missed encounter detail lists preserved
  const flaskPt = sokr.hardFlags.find(p => p.flagId === 'TANK_MISSING_FLASK')!;
  assert.equal(
    flaskPt.detail,
    'Ancient of Decay, Time-Lost Battalion, Gharalis the Abyssal, Kathris the Haunted, Sylvestris Dusksong',
  );
  assert.deepStrictEqual(flaskPt.coverage, { covered: 3, total: 8, pct: 38 });

  const chestPt = sokr.softPoints.find(p => p.flagId === 'MISSING_CORE_ENCHANT')!;
  assert.equal(chestPt.detail, 'Kathris the Haunted, Sylvestris Dusksong');
  assert.deepStrictEqual(chestPt.coverage, { covered: 6, total: 8, pct: 75 });

  // Roster Preparedness summary displays both HARD and SOFT coverage labels
  assert.equal(
    sokr.preparednessSummary,
    '2 HARD: Flask 38% (3/8 pulls); Neck enchant 0% (0/8 pulls) | 4 SOFT: Chest enchant 75% (6/8 pulls); Food 75% (6/8 pulls); Elixirs 88% (7/8 pulls); Weapon buff 50% (4/8 pulls)',
  );

  // Partial-only DPS has 0 HARD, 1 SOFT preparedness
  const partial = report.raiders[1];
  assert.equal(partial.hardFlags.length, 0);
  assert.equal(partial.softPoints.length, 1);
  assert.equal(partial.softPoints[0].issue, 'Food 75% (6/8 pulls)');
  assert.equal(partial.preparednessSummary, '1 SOFT: Food 75% (6/8 pulls)');
  assert.equal(partial.preparednessCoverage.flask, null, 'non-tank flask coverage must be null');

  // Clean Hunter has 0 HARD, 0 SOFT, OK summary, 100% on applicable requirements
  const clean = report.raiders[2];
  assert.equal(clean.hardFlags.length, 0);
  assert.equal(clean.softPoints.length, 0);
  assert.equal(clean.preparednessSummary, 'OK');
  assert.equal(clean.preparednessCoverage.flask, null);
  assert.equal(clean.preparednessCoverage.weaponBuff, null);
  assert.deepStrictEqual(clean.preparednessCoverage.food, { covered: 8, total: 8, pct: 100 });
  assert.deepStrictEqual(clean.preparednessCoverage.elixirs, { covered: 8, total: 8, pct: 100 });
  assert.deepStrictEqual(clean.preparednessCoverage.enchants, { covered: 8, total: 8, pct: 100 });

  // Sheet rows (Roster + Fix list) show percentage + pull counts & severities
  const rosterRows = renderRosterRows(report);
  assert.equal(rosterRows[1][2], sokr.preparednessSummary);
  assert.equal(rosterRows[2][2], '1 SOFT: Food 75% (6/8 pulls)');
  assert.equal(rosterRows[3][2], 'OK');

  const fixRows = renderFixListRows(report);
  assert.ok(fixRows.some(r => r[0] === 'Sokr Brownmane' && r[2] === 'Flask 38% (3/8 pulls)' && r[4] === 'HARD'));
  assert.ok(fixRows.some(r => r[0] === 'Sokr Brownmane' && r[2] === 'Food 75% (6/8 pulls)' && r[4] === 'SOFT'));
  assert.ok(fixRows.some(r => r[0] === 'Partial Mage' && r[2] === 'Food 75% (6/8 pulls)' && r[4] === 'SOFT'));

  // Partial-only SOFT preparedness row gets amber softBg styling on Col C in Sheets dark mode
  const fmtReqs = buildDarkModeFormatRequests({
    report,
    summaryTab: { sheetId: 1, title: 'Summary', index: 0, rowCount: 30, columnCount: 6 },
    rosterTab: { sheetId: 2, title: 'Roster', index: 1, rowCount: rosterRows.length, columnCount: 6 },
    fixListTab: { sheetId: 3, title: 'Fix list', index: 2, rowCount: fixRows.length, columnCount: 6 },
    summaryLayout: buildSummaryLayout(report),
    rosterRowCount: rosterRows.length,
    fixListRowCount: fixRows.length,
  }) as Array<Record<string, any>>;
  const partialColC = fmtReqs.find(
    r => r.repeatCell?.range?.sheetId === 2
      && r.repeatCell?.range?.startRowIndex === 2
      && r.repeatCell?.range?.startColumnIndex === 2
      && r.repeatCell?.range?.endColumnIndex === 3,
  );
  assert.deepStrictEqual(partialColC?.repeatCell?.cell?.userEnteredFormat?.backgroundColor, DARK_THEME.softBg);

  // Determinism check across shuffled snapshot input order
  const reversed = scoreSnapshots([...tankPulls, ...partialDpsPulls, ...cleanHunterPulls].reverse(), {
    now: '2026-12-16',
  });
  assert.equal(JSON.stringify(reversed), JSON.stringify(report));
});

test('T19: custom policy preparednessCoverage thresholds dynamically shift HARD/SOFT/clean tiers in scoreSnapshots', () => {
  const basePolicy = loadForeverPolicy();
  const stricterPolicy = parseForeverPolicy({
    ...basePolicy,
    preparednessCoverage: {
      hardBelowPct: 80, // 75% becomes HARD
      cleanAtPct: 85,   // 88% becomes clean!
    },
  });

  const pulls = Array.from({ length: 8 }, (_, i) => makePullSnapshot({
    name: 'Policy Tester',
    className: 'Mage',
    specName: 'Fire',
    role: 'dps',
    fightId: i + 1,
    encounterName: `Boss ${i + 1}`,
    hasFood: i < 6,       // 6/8 = 75% (< 80 -> HARD)
    elixirs: i < 7 ? 1 : 0, // 7/8 = 87.5% (>= 85 -> clean!)
    hasWeaponBuff: true,
    bracketPercent: 75,
  }));

  const report = scoreSnapshots(pulls, { policy: stricterPolicy, now: '2026-12-16' });
  const card = report.raiders[0];
  assert.deepStrictEqual(card.hardFlags.map(p => p.issue), ['Food 75% (6/8 pulls)']);
  assert.equal(card.softPoints.length, 0, 'Elixirs at 88% must be clean when cleanAtPct=85');
});
