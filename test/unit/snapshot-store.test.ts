/**
 * Unit tests for the append-only snapshot store (src/performance/snapshot-store.ts) — Issue #80 (T9).
 *
 * Verifies deterministic snapshot IDs, strict append-only writes (never overwriting
 * prior bytes), idempotence on repeat writes, revisioning & multi-standardsVersion
 * history preservation, filtering queries, and input validation.
 */
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  SnapshotStoreError,
  appendSnapshots,
  buildSnapshotsFromExtraction,
  computeSnapshotId,
  listSnapshotNights,
  readLatestSnapshots,
  readSnapshots,
  snapshotFilePath,
} from '../../src/performance/snapshot-store.ts';
import { EXTRACTION_SCHEMA_VERSION } from '../../src/performance/types.ts';
import type { FightExtractionResult } from '../../src/performance/types.ts';

function makeTempStateDir(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapshot-store-unit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeFixtureExtraction(overrides: Partial<FightExtractionResult> = {}): FightExtractionResult {
  return {
    schemaVersion: EXTRACTION_SCHEMA_VERSION,
    extractedAt: '2026-12-16T18:00:00.000Z',
    instance: 'forever',
    raidNight: '2026-12-15',
    fight: {
      reportCode: 'mjWkZ4rXxyM6FBdK',
      reportTitle: 'ony + summit',
      reportStartTime: Date.parse('2026-12-16T01:30:00Z'),
      zoneId: 3001,
      zoneName: "Onyxia's Lair",
      fightId: 44,
      encounterId: 3346,
      encounterName: 'Kathris the Haunted',
      kill: true,
      size: 20,
      difficulty: 3,
      startTime: 100_000,
      endTime: 322_000,
      durationMs: 222_000,
      durationSec: 222,
      bossPercentage: 0,
      fightPercentage: 0,
      lastPhase: 1,
    },
    raiders: [
      {
        sourceID: 18,
        name: 'Apple Pi',
        className: 'Paladin',
        specName: 'Protection',
        characterId: 114351226,
        facts: {
          gear: [],
          prePullAuras: [{ abilityId: 17626, name: 'Flask of the Titans', stacks: 1, sourceId: 18 }],
          totalCasts: 142,
          castCounts: [{ abilityId: 20925, name: 'Holy Shield', count: 18 }],
          consumableCasts: [
            { timestamp: 105_500, tSec: 5.5, abilityId: 4941, name: 'Stoneshield Potion', category: 'potion', matchedBy: 'id' },
          ],
          deaths: [],
          debuffsTaken: [],
        },
        derived: {
          avgItemLevel: 59.4,
          equippedSlotCount: 16,
          permanentEnchantCount: 9,
          temporaryEnchantCount: 1,
          unenchantedEquippedSlots: ['Neck'],
          weaponTemporaryEnchants: [{ slotIndex: 15, slotName: 'MainHand', enchantId: 26, enchantName: 'Frost Oil' }],
          detectedFlaskAuras: [{ abilityId: 17626, name: 'Flask of the Titans', matchedBy: 'id' }],
          detectedElixirAuras: [],
          detectedFoodAuras: [{ abilityId: 1249523, name: 'Well Fed', matchedBy: 'id' }],
          hasWellFedXpBoostOnly: false,
          rawFlags: ['UNENCHANTED_SLOTS_PRESENT'],
        },
        parse: {
          dps: { metric: 'dps', role: 'tank', specName: 'Protection', amount: 245.6, rankPercent: 84, bracketPercent: 88, characterId: 114351226 },
          hps: null,
        },
      },
      {
        sourceID: 45,
        name: 'Myso Happy',
        className: 'Druid',
        specName: 'Feral',
        characterId: null,
        facts: {
          gear: [],
          prePullAuras: [],
          totalCasts: 98,
          castCounts: [],
          consumableCasts: [],
          deaths: [
            { timestamp: 226_600, tSec: 126.6, killerId: 1, killerName: 'Kathris the Haunted', killingAbilityId: 1289440, killingAbilityName: 'Fractured Soul', overkill: 1420 },
          ],
          debuffsTaken: [{ abilityId: 1289433, name: 'Shadow Vent', applications: 2 }],
        },
        derived: {
          avgItemLevel: 57.9,
          equippedSlotCount: 15,
          permanentEnchantCount: 3,
          temporaryEnchantCount: 1,
          unenchantedEquippedSlots: ['Head', 'Neck', 'Wrist', 'Hands', 'MainHand'],
          weaponTemporaryEnchants: [{ slotIndex: 15, slotName: 'MainHand', enchantId: 1643, enchantName: 'Sharpened +8' }],
          detectedFlaskAuras: [],
          detectedElixirAuras: [],
          detectedFoodAuras: [],
          hasWellFedXpBoostOnly: true,
          rawFlags: ['UNENCHANTED_SLOTS_PRESENT', 'NO_FLASK_AURA', 'NO_FOOD_AURA', 'WELL_FED_XP_BOOST_ONLY', 'HAD_DEATH'],
        },
        parse: { dps: null, hps: null },
      },
    ],
    bossDebuffs: [],
    friendlyBuffs: [],
    friendlyDebuffs: [],
    enchantCatalog: { 26: 'Frost Oil', 1643: 'Sharpened +8' },
    rankingsAvailable: true,
    rankingsNote: 'test fixture',
    costLedger: {
      entries: [],
      totalQueries: 9,
      liveQueries: 9,
      cacheHits: 0,
      totalAppPointsDelta: 10,
      totalDbPointsDelta: 1,
      appPointsStart: 50,
      appPointsEnd: 60,
      dbPointsStart: 6,
      dbPointsEnd: 7,
      rateLimitAfter: null,
    },
    ...overrides,
  };
}

test('computeSnapshotId: deterministic, case-insensitive on raider name, distinct across versions/revisions/fights', () => {
  const base = {
    raidNight: '2026-12-15',
    reportCode: 'mjWkZ4rXxyM6FBdK',
    fightId: 44,
    raiderName: 'Apple Pi',
    standardsVersion: null,
    policyVersion: null,
  };
  const id1 = computeSnapshotId(base);
  const id2 = computeSnapshotId({ ...base, raiderName: '  apple pi  ' });
  assert.match(id1, /^snap_[0-9a-f]{16}$/);
  assert.equal(id1, id2);

  // Distinct across standardsVersion, policyVersion, fightId, revision
  assert.notEqual(id1, computeSnapshotId({ ...base, standardsVersion: '2026-12-16' }));
  assert.notEqual(id1, computeSnapshotId({ ...base, policyVersion: '2026-12-16' }));
  assert.notEqual(id1, computeSnapshotId({ ...base, fightId: 45 }));
  assert.notEqual(id1, computeSnapshotId({ ...base, revision: 2 }));
});

test('buildSnapshotsFromExtraction: produces unscored snapshots with null standards/policy placeholders and full metrics', () => {
  const extraction = makeFixtureExtraction();
  const snaps = buildSnapshotsFromExtraction(extraction);

  assert.equal(snaps.length, 2);
  const [apple, myso] = snaps;
  assert.equal(apple.standardsVersion, null);
  assert.equal(apple.policyVersion, null);
  assert.equal(apple.revision, 1);
  assert.equal(apple.metrics.avgItemLevel, 59.4);
  assert.equal(apple.metrics.totalCasts, 142);
  assert.equal(apple.metrics.consumableCastCount, 1);
  assert.equal(apple.metrics.deathCount, 0);
  assert.equal(apple.metrics.dps, 245.6);
  assert.equal(apple.metrics.rankPercent, 84);
  assert.equal(apple.extractionMeta.costLedgerSummary.totalAppPointsDelta, 10);
  assert.equal(apple.extractionMeta.costLedgerSummary.totalDbPointsDelta, 1);

  assert.equal(myso.metrics.deathCount, 1);
  assert.equal(myso.metrics.dps, null);
  assert.ok(myso.rawFlags.includes('HAD_DEATH'));
});

test('appendSnapshots: idempotent on repeat writes and strictly append-only (never overwrites prior bytes)', (t) => {
  const stateDir = makeTempStateDir(t);
  const extraction = makeFixtureExtraction();
  const snapsV0 = buildSnapshotsFromExtraction(extraction);

  // 1. Initial write
  const first = appendSnapshots(stateDir, snapsV0);
  assert.equal(first.written.length, 2);
  assert.equal(first.skipped.length, 0);
  const file = snapshotFilePath(stateDir, '2026-12-15');
  const bytesAfterFirst = fs.readFileSync(file, 'utf8');
  assert.equal(bytesAfterFirst.trim().split('\n').length, 2);

  // 2. Repeat identical write -> idempotent no-op, file untouched
  const second = appendSnapshots(stateDir, snapsV0);
  assert.equal(second.written.length, 0);
  assert.equal(second.skipped.length, 2);
  assert.equal(fs.readFileSync(file, 'utf8'), bytesAfterFirst);

  // 3. Re-score under a new standardsVersion -> appends 2 new lines; original bytes are an exact prefix
  const snapsV1 = buildSnapshotsFromExtraction(extraction, {
    standardsVersion: '2026-12-16',
    policyVersion: '2026-12-18',
  });
  const third = appendSnapshots(stateDir, snapsV1);
  assert.equal(third.written.length, 2);
  assert.equal(third.skipped.length, 0);
  const bytesAfterThird = fs.readFileSync(file, 'utf8');
  assert.ok(bytesAfterThird.startsWith(bytesAfterFirst));
  assert.equal(bytesAfterThird.trim().split('\n').length, 4);

  // 4. forceNewRevision appends revision 2 without overwriting revision 1
  const fourth = appendSnapshots(stateDir, snapsV0, { forceNewRevision: true });
  assert.equal(fourth.written.length, 2);
  assert.deepEqual(fourth.written.map(s => s.revision), [2, 2]);
  const bytesAfterFourth = fs.readFileSync(file, 'utf8');
  assert.ok(bytesAfterFourth.startsWith(bytesAfterThird));
  assert.equal(bytesAfterFourth.trim().split('\n').length, 6);

  // readSnapshots preserves full append-only history; readLatestSnapshots returns latest per (night, fight, raider)
  assert.equal(readSnapshots(stateDir, { raidNight: '2026-12-15' }).length, 6);
  const latest = readLatestSnapshots(stateDir, { raidNight: '2026-12-15' });
  assert.equal(latest.length, 2);
  assert.deepEqual(latest.map(s => s.revision), [2, 2]);
});

test('readSnapshots & listSnapshotNights: supports multi-night partitioning and filters', (t) => {
  const stateDir = makeTempStateDir(t);
  const night1 = buildSnapshotsFromExtraction(makeFixtureExtraction({ raidNight: '2026-12-14' }));
  const night2 = buildSnapshotsFromExtraction(makeFixtureExtraction({
    raidNight: '2026-12-15',
    fight: { ...makeFixtureExtraction().fight, reportCode: 'PRT2pzhZwrkVFMYg', fightId: 12, encounterId: 3337, encounterName: 'Bandalar' },
  }));

  appendSnapshots(stateDir, [...night2, ...night1]);
  assert.deepEqual(listSnapshotNights(stateDir), ['2026-12-14', '2026-12-15']);

  assert.equal(readSnapshots(stateDir, { raiderName: 'apple pi' }).length, 2);
  assert.equal(readSnapshots(stateDir, { reportCode: 'PRT2pzhZwrkVFMYg' }).length, 2);
  assert.equal(readSnapshots(stateDir, { encounterId: 3337, raiderName: 'Myso Happy' }).length, 1);
  assert.equal(readSnapshots(stateDir, { standardsVersion: '2099-01-01' }).length, 0);
});

test('snapshot store rejects invalid raidNight and corrupt JSONL cleanly', (t) => {
  const stateDir = makeTempStateDir(t);

  assert.throws(
    () => computeSnapshotId({
      raidNight: '../evil',
      reportCode: 'ABC',
      fightId: 1,
      raiderName: 'Apple Pi',
      standardsVersion: null,
      policyVersion: null,
    }),
    (err: unknown) => err instanceof SnapshotStoreError && err.code === 'INVALID_RAID_NIGHT',
  );

  const file = snapshotFilePath(stateDir, '2026-12-15');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{"valid":true}\n{not-json\n', 'utf8');
  assert.throws(
    () => readSnapshots(stateDir, { raidNight: '2026-12-15' }),
    (err: unknown) => err instanceof SnapshotStoreError && err.code === 'CORRUPT_SNAPSHOT',
  );
});

test('appendSnapshots: handles empty input without creating files or dirs', (t) => {
  const stateDir = makeTempStateDir(t);
  const res = appendSnapshots(stateDir, []);
  assert.deepEqual(res, { written: [], skipped: [], files: [] });
  assert.deepEqual(listSnapshotNights(stateDir), []);
});
