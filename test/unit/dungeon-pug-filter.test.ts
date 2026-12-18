/**
 * Unit tests for T16 (Issue #94):
 *   1. Raid-only discovery & extraction filter (excludes WoW Forever dungeon logs
 *      like Stratholme `KNHw4rZWLPCGak7X` in zone `3000: Dungeons`, dungeon
 *      encounters 10000–19999, and 5-man fights by default; `--include-dungeons`
 *      opts back in).
 *   2. Raider eligibility filter (excludes non-guild personal-log pugs like
 *      `Silly Sal`, `Wfbot Stoneskin`, `Msmoya Grayhammer` from Raider Review
 *      scoring & sheet output unless they appear in a guild-835626 raid report
 *      or `raiders.json`; `--include-pugs` retains them flagged as ineligible).
 */
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import WCLService from '../../src/services/wcl.ts';
import { createProgram } from '../../src/cli.ts';
import type { Handlers } from '../../src/cli.ts';
import { ARTIFACTS, saveJson } from '../../src/state.ts';
import { addRaider } from '../../src/performance/raiders.ts';
import {
  DEFAULT_GUILD_ID,
  FOREVER_RAID_ZONE_IDS,
  buildDiscoverySelection,
  discoverReports,
  isDungeonFight,
  isDungeonZone,
} from '../../src/performance/discovery.ts';
import type { DiscoverySelection, RawReportSummary } from '../../src/performance/discovery.ts';
import { planExtractionTargets } from '../../src/performance/extract-runner.ts';
import {
  buildEligibilityFromState,
  scoreSnapshots,
} from '../../src/performance/scoring.ts';
import {
  renderFixListRows,
  renderRosterRows,
} from '../../src/performance/review-sheet-writer.ts';
import type { RaiderNightSnapshot } from '../../src/performance/types.ts';

function makeTempDir(t: TestContext, prefix = 't16-filter-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const DEC15_START = Date.parse('2026-12-16T00:48:00Z'); // 2026-12-15 19:48 EST

function makeSnapshot(overrides: {
  name: string;
  characterId?: number | null;
  className?: string;
  specName?: string | null;
  role?: 'tank' | 'healer' | 'dps' | null;
  reportCode?: string;
  encounterName?: string;
  encounterId?: number;
  fightId?: number;
}): RaiderNightSnapshot {
  return {
    schemaVersion: '1.0.0',
    snapshotId: `snap-${overrides.name.toLowerCase().replace(/\s+/g, '-')}-${overrides.reportCode ?? 'R1'}-${overrides.fightId ?? 1}`,
    revision: 1,
    extractedAt: '2026-12-16T04:00:00.000Z',
    raidNight: '2026-12-15',
    reportCode: overrides.reportCode ?? 'mjWkZ4rXxyM6FBdK',
    fightId: overrides.fightId ?? 44,
    encounterId: overrides.encounterId ?? 3346,
    encounterName: overrides.encounterName ?? 'Kathris the Haunted',
    kill: true,
    durationSec: 222,
    raider: {
      sourceID: 10,
      name: overrides.name,
      characterId: overrides.characterId ?? null,
      className: overrides.className ?? 'Mage',
      specName: overrides.specName ?? 'Fire',
      role: overrides.role ?? 'dps',
    },
    standardsVersion: null,
    policyVersion: null,
    metrics: {
      avgItemLevel: 62,
      equippedSlotCount: 1,
      permanentEnchantCount: 0,
      temporaryEnchantCount: 0,
      totalCasts: 40,
      consumableCastCount: 0,
      deathCount: 0,
      dps: 450,
      hps: 0,
      rankPercent: 60,
      bracketPercent: 58,
    },
    rawFlags: [],
    facts: {
      gear: [
        {
          slotIndex: 4,
          slotName: 'Chest',
          itemId: 20004,
          itemLevel: 62,
          equipped: true,
          permanentEnchant: null,
          permanentEnchantName: null,
          temporaryEnchant: null,
          temporaryEnchantName: null,
          onUseEnchant: null,
          gems: [],
        },
      ],
      prePullAuras: [],
      totalCasts: 40,
      castCounts: [],
      consumableCasts: [],
      deaths: [],
      debuffsTaken: [],
    },
    derived: {
      avgItemLevel: 62,
      equippedSlotCount: 1,
      permanentEnchantCount: 0,
      temporaryEnchantCount: 0,
      unenchantedEquippedSlots: ['Chest'],
      detectedFlaskAuras: [],
      detectedFoodAuras: [],
      detectedElixirAuras: [],
      hasWellFedXpBoostOnly: false,
      weaponTemporaryEnchants: [],
      rawFlags: [],
    },
    extractionMeta: {
      instance: 'forever',
      costLedgerSummary: {
        totalQueries: 1,
        liveQueries: 0,
        cacheHits: 1,
        totalAppPointsDelta: 0,
        totalDbPointsDelta: 0,
      },
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Dungeon zone / encounter / size classifier
// ---------------------------------------------------------------------------

test('T16: isDungeonZone and isDungeonFight accept Forever raids and reject zone 3000, dungeon encounters, and 5-man fights', () => {
  assert.equal(DEFAULT_GUILD_ID, 835626);
  for (const z of [3001, 3002, 3003, 3004, 3005, 3006, 3500, 3501, 3502, 3503]) {
    assert.ok(FOREVER_RAID_ZONE_IDS.has(z), `expected raid zone ${z} in FOREVER_RAID_ZONE_IDS`);
    assert.equal(isDungeonZone({ id: z, name: 'Raid' }), false);
  }

  assert.equal(isDungeonZone({ id: 3000, name: 'Dungeons' }), true);
  assert.equal(isDungeonZone({ id: null, name: 'Dungeons' }), true);
  assert.equal(isDungeonZone({ id: 3001, name: "Onyxia's Lair" }), false);

  // Known Forever raid encounters must NOT be flagged as dungeons — even inside a mislabeled multi-zone log
  assert.equal(isDungeonFight(251084, { reportZone: { id: 3001, name: "Onyxia's Lair" }, fightSize: 40 }), false);
  assert.equal(isDungeonFight(3346, { reportZone: { id: 3002, name: 'Hyjal Summit' }, fightSize: 20 }), false);
  assert.equal(isDungeonFight(3489, { reportZone: { id: 3003, name: 'Barrow Deeps' }, fightSize: 10 }), false);
  assert.equal(isDungeonFight(251084, { reportZone: { id: 3000, name: 'Dungeons' }, fightSize: 40 }), false);

  // Known dungeon encounters (Stratholme 10329, LBRS 10250, UBRS 10255, RFD 10129) -> excluded
  for (const encId of [10329, 10250, 10255, 10129]) {
    assert.equal(isDungeonFight(encId, { reportZone: { id: 3000, name: 'Dungeons' }, fightSize: 5 }), true);
    assert.equal(isDungeonFight(encId, { reportZone: { id: 3001, name: "Onyxia's Lair" }, fightSize: 10 }), true);
  }

  // 5-man fights with unknown encounter ID -> excluded
  assert.equal(isDungeonFight(99999, { reportZone: { id: 3001, name: "Onyxia's Lair" }, fightSize: 5 }), true);
  // Unknown encounter in zone 3000 -> excluded
  assert.equal(isDungeonFight(99999, { reportZone: { id: 3000, name: 'Dungeons' }, fightSize: 10 }), true);
});

// ---------------------------------------------------------------------------
// 2. discoverReports pre-excludes zone 3000 dungeon reports (0 summary calls)
// ---------------------------------------------------------------------------

test('T16: discoverReports skips Stratholme dungeon log KNHw4rZWLPCGak7X by default (0 summary calls) and includes it with includeDungeons', async (t) => {
  const dir = makeTempDir(t);
  const summaryCodesFetched: string[] = [];

  const raidSummary: RawReportSummary = {
    code: 'mjWkZ4rXxyM6FBdK',
    title: "DeC15 Ony + Apple's 20m",
    startTime: DEC15_START,
    endTime: DEC15_START + 3 * 3600_000,
    zone: { id: 3001, name: "Onyxia's Lair" },
    guild: { id: 835626, name: 'Best Friends Forever' },
    owner: { name: 'Sokr' },
    rankedCharacters: [
      { id: 114351226, name: 'Apple Pi', classID: 4 },
      { id: 115000002, name: 'Boomiezoomie', classID: 2 },
    ],
    fights: [
      { id: 3, name: 'Onyxia', encounterID: 251084, kill: true, size: 40, startTime: 60_000, endTime: 598_000, bossPercentage: 0 },
    ],
  };

  const stratSummary: RawReportSummary = {
    code: 'KNHw4rZWLPCGak7X',
    title: 'Stratholme',
    startTime: DEC15_START - 4 * 3600_000,
    endTime: DEC15_START - 3 * 3600_000,
    zone: { id: 3000, name: 'Dungeons' },
    guild: null,
    owner: { name: 'Boomiezoomie' },
    rankedCharacters: [
      { id: 115000002, name: 'Boomiezoomie', classID: 2 },
      { id: 900001, name: 'Silly Sal', classID: 1 },
      { id: 900002, name: 'Wfbot Stoneskin', classID: 7 },
      { id: 900003, name: 'Msmoya Grayhammer', classID: 4 },
    ],
    fights: [
      { id: 1, name: 'Stratholme', encounterID: 10329, kill: true, size: 5, startTime: 0, endTime: 2_400_000, bossPercentage: 0 },
    ],
  };

  const rl = {
    pointsSpentThisHour: 5,
    limitPerHour: 1000,
    pointsResetIn: 3500,
    databasePointsSpentThisHour: 1,
    databaseLimitPerHour: 250,
  };

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith('/oauth/token')) {
      return jsonResponse({ access_token: 'mock-tok', token_type: 'Bearer', expires_in: 3600 });
    }
    const body = JSON.parse(String(init?.body ?? '{}'));
    const query = String(body.query ?? '');
    const vars = (body.variables ?? {}) as Record<string, unknown>;

    if (query.includes('CharacterRecentReports')) {
      return jsonResponse({
        data: {
          characterData: {
            character: {
              id: vars.id,
              name: 'Boomiezoomie',
              recentReports: {
                data: [
                  {
                    code: raidSummary.code,
                    title: raidSummary.title,
                    startTime: raidSummary.startTime,
                    endTime: raidSummary.endTime,
                    zone: raidSummary.zone,
                    guild: raidSummary.guild,
                    owner: raidSummary.owner,
                  },
                  {
                    code: stratSummary.code,
                    title: stratSummary.title,
                    startTime: stratSummary.startTime,
                    endTime: stratSummary.endTime,
                    zone: stratSummary.zone,
                    guild: stratSummary.guild,
                    owner: stratSummary.owner,
                  },
                ],
              },
            },
          },
          rateLimitData: rl,
        },
      });
    }

    if (query.includes('ReportDiscoverySummary')) {
      const code = String(vars.code);
      summaryCodesFetched.push(code);
      const report = code === raidSummary.code ? raidSummary : code === stratSummary.code ? stratSummary : null;
      return jsonResponse({ data: { reportData: { report }, rateLimitData: rl } });
    }

    throw new Error(`unexpected query: ${query}`);
  };

  const wcl = new WCLService('id', 'sec', { instance: 'forever', fetch: fetchImpl, cacheDir: path.join(dir, 'cache') });
  const seed = [{ id: 115000002, name: 'Boomiezoomie' }];

  // Default: raid-only -> KNHw4rZWLPCGak7X skipped before ReportDiscoverySummary
  const raidOnly = await discoverReports(wcl, { stateDir: dir, raiders: seed, useCache: false });
  assert.deepStrictEqual(summaryCodesFetched, ['mjWkZ4rXxyM6FBdK']);
  assert.deepStrictEqual(raidOnly.discoveredReportCodes, ['mjWkZ4rXxyM6FBdK']);
  assert.deepStrictEqual(raidOnly.excludedDungeonReports, ['KNHw4rZWLPCGak7X']);
  assert.equal(raidOnly.includeDungeons, false);
  assert.equal(raidOnly.guildId, 835626);
  assert.deepStrictEqual(
    raidOnly.eligibleRaiders.map(r => r.name),
    ['Apple Pi', 'Boomiezoomie'],
    'guild-835626 raid report + seed raiders populate eligibleRaiders, no dungeon pugs',
  );

  // Opt-in: includeDungeons: true -> fetches and includes Stratholme
  summaryCodesFetched.length = 0;
  const withDungeons = await discoverReports(wcl, { stateDir: dir, raiders: seed, includeDungeons: true, useCache: false });
  assert.deepStrictEqual(summaryCodesFetched, ['KNHw4rZWLPCGak7X', 'mjWkZ4rXxyM6FBdK']);
  assert.deepStrictEqual(withDungeons.discoveredReportCodes, ['KNHw4rZWLPCGak7X', 'mjWkZ4rXxyM6FBdK']);
  assert.deepStrictEqual(withDungeons.excludedDungeonReports, []);
  assert.equal(withDungeons.includeDungeons, true);
  // Even with includeDungeons, Stratholme is guild: null so its pugs must NOT enter eligibleRaiders
  assert.deepStrictEqual(withDungeons.eligibleRaiders.map(r => r.name), ['Apple Pi', 'Boomiezoomie']);
});

// ---------------------------------------------------------------------------
// 3. buildDiscoverySelection fight-level dungeon strip & guild-835626 eligibility
// ---------------------------------------------------------------------------

test('T16: buildDiscoverySelection drops dungeon logs, strips dungeon fights from mixed logs, and restricts eligibleRaiders to target guild + seed', () => {
  const guildRaid: RawReportSummary = {
    code: 'GUILD1',
    title: 'BFFs Hyjal',
    startTime: DEC15_START,
    endTime: DEC15_START + 3600_000,
    zone: { id: 3002, name: 'Hyjal Summit' },
    guild: { id: 835626, name: 'Best Friends Forever' },
    owner: { name: 'Sokr' },
    rankedCharacters: [
      { id: 114351226, name: 'Apple Pi', classID: 4 },
      { id: 113627379, name: 'Thunder Mage', classID: 3 },
    ],
    fights: [
      { id: 1, name: 'Kathris the Haunted', encounterID: 3346, kill: true, size: 20, startTime: 0, endTime: 200_000, bossPercentage: 0 },
    ],
  };

  // Mixed personal log containing both a 5-man LBRS dungeon fight and a 40-man Onyxia fight
  const mixedPersonal: RawReportSummary = {
    code: 'MIXED1',
    title: 'LBRS then Onyxia',
    startTime: DEC15_START,
    endTime: DEC15_START + 3600_000,
    zone: { id: 3000, name: 'Dungeons' },
    guild: null,
    owner: { name: 'Boomiezoomie' },
    rankedCharacters: [
      { id: 114351226, name: 'Apple Pi', classID: 4 },
      { id: 900001, name: 'Silly Sal', classID: 1 },
    ],
    fights: [
      { id: 1, name: 'Lower Blackrock Spire', encounterID: 10250, kill: true, size: 5, startTime: 0, endTime: 600_000, bossPercentage: 0 },
      { id: 2, name: 'Onyxia', encounterID: 251084, kill: true, size: 40, startTime: 1_200_000, endTime: 1_500_000, bossPercentage: 0 },
    ],
  };

  // Pure dungeon log (Stratholme)
  const pureDungeon: RawReportSummary = {
    code: 'KNHw4rZWLPCGak7X',
    title: 'Stratholme',
    startTime: DEC15_START,
    endTime: DEC15_START + 1800_000,
    zone: { id: 3000, name: 'Dungeons' },
    guild: null,
    owner: { name: 'Boomiezoomie' },
    rankedCharacters: [{ id: 900002, name: 'Wfbot Stoneskin', classID: 7 }],
    fights: [
      { id: 1, name: 'Stratholme', encounterID: 10329, kill: true, size: 5, startTime: 0, endTime: 1_800_000, bossPercentage: 0 },
    ],
  };

  // Raid log from a DIFFERENT guild (not 835626) — its players must NOT become eligible
  const otherGuildRaid: RawReportSummary = {
    code: 'OTHERG',
    title: 'Other Guild Ony',
    startTime: DEC15_START + 7200_000,
    endTime: DEC15_START + 7500_000,
    zone: { id: 3001, name: "Onyxia's Lair" },
    guild: { id: 999999, name: 'Some Pug Guild' },
    owner: { name: 'OtherLead' },
    rankedCharacters: [{ id: 900003, name: 'Msmoya Grayhammer', classID: 4 }],
    fights: [
      { id: 1, name: 'Onyxia', encounterID: 251084, kill: true, size: 40, startTime: 0, endTime: 300_000, bossPercentage: 0 },
    ],
  };

  const sel = buildDiscoverySelection([guildRaid, mixedPersonal, pureDungeon, otherGuildRaid], {
    guildId: 835626,
    seedRaiders: [
      { id: 114351226, name: 'Apple Pi' },
      { id: 113511284, name: 'Miyo Xd' },
    ],
  });

  // Pure Stratholme dungeon excluded; mixed log kept ONLY for Onyxia (LBRS stripped)
  assert.deepStrictEqual(sel.excludedDungeonReports, ['KNHw4rZWLPCGak7X']);
  assert.ok(!sel.discoveredReportCodes.includes('KNHw4rZWLPCGak7X'));
  assert.ok(sel.discoveredReportCodes.includes('MIXED1'));
  assert.equal(sel.reports.MIXED1.bossFightCount, 1);

  const encIds = sel.nights.flatMap(n => n.bosses.map(b => b.encounterID));
  assert.ok(!encIds.includes(10329), 'Stratholme must be excluded');
  assert.ok(!encIds.includes(10250), 'LBRS must be stripped from mixed log');
  assert.ok(encIds.includes(251084), 'Onyxia must be preserved from mixed log');
  assert.ok(encIds.includes(3346), 'Kathris must be preserved');

  // Eligible raiders: Apple Pi (both), Miyo Xd (seed), Thunder Mage (guild-report)
  assert.deepStrictEqual(sel.eligibleRaiders, [
    { id: 114351226, name: 'Apple Pi', source: 'both' },
    { id: 113511284, name: 'Miyo Xd', source: 'seed' },
    { id: 113627379, name: 'Thunder Mage', source: 'guild-report' },
  ]);
  assert.equal(sel.reports.GUILD1.isGuildReport, true);
  assert.equal(sel.reports.OTHERG.isGuildReport, false);
  assert.equal(sel.reports.MIXED1.isGuildReport, false);
});

// ---------------------------------------------------------------------------
// 4. planExtractionTargets defense-in-depth against dungeon targets
// ---------------------------------------------------------------------------

test('T16: planExtractionTargets skips dungeon bosses from discovery.json unless includeDungeons is set', () => {
  const legacySelection = {
    version: 1,
    mode: 'union',
    instance: 'forever',
    includeDungeons: true,
    guildId: 835626,
    seedRaiders: [],
    eligibleRaiders: [],
    excludedDungeonReports: [],
    discoveredReportCodes: ['KNHw4rZWLPCGak7X', 'mjWkZ4rXxyM6FBdK'],
    reports: {},
    nights: [
      {
        night: '2026-12-15',
        bossCount: 2,
        bosses: [
          {
            encounterID: 3346,
            bossName: 'Kathris the Haunted',
            zoneName: 'Hyjal Summit',
            splitCount: 1,
            splits: [{
              splitIndex: 1,
              reportCode: 'mjWkZ4rXxyM6FBdK',
              reportTitle: 'Hyjal',
              owner: 'Sokr',
              guild: 'Best Friends Forever',
              fightIds: [44],
              killFightIds: [44],
              bestBossPercentage: 0,
              wallStartTime: DEC15_START,
              wallEndTime: DEC15_START + 200_000,
              completeness: { pulls: 1, kills: 1, reportBossFights: 1, reportBossKills: 1, isGuildReport: true },
              duplicateCount: 1,
              candidates: [],
            }],
          },
          {
            encounterID: 10329,
            bossName: 'Stratholme',
            zoneName: 'Dungeons',
            splitCount: 1,
            splits: [{
              splitIndex: 1,
              reportCode: 'KNHw4rZWLPCGak7X',
              reportTitle: 'Stratholme',
              owner: 'Boomiezoomie',
              guild: null,
              fightIds: [1],
              killFightIds: [1],
              bestBossPercentage: 0,
              wallStartTime: DEC15_START,
              wallEndTime: DEC15_START + 1_800_000,
              completeness: { pulls: 1, kills: 1, reportBossFights: 1, reportBossKills: 1, isGuildReport: false },
              duplicateCount: 1,
              candidates: [],
            }],
          },
        ],
      },
    ],
    rateLimit: null,
  } as unknown as DiscoverySelection;

  const defaultTargets = planExtractionTargets(legacySelection);
  assert.deepStrictEqual(defaultTargets.map(t => t.encounterId), [3346]);

  const optInTargets = planExtractionTargets(legacySelection, { includeDungeons: true });
  assert.deepStrictEqual(optInTargets.map(t => t.encounterId), [3346, 10329]);
});

// ---------------------------------------------------------------------------
// 5. scoreSnapshots + sheet rows exclude non-guild personal-log pugs
// ---------------------------------------------------------------------------

test('T16: scoreSnapshots excludes personal-log pugs from Roster and Fix list by default, and flags them when --include-pugs is set', () => {
  const snapshots: RaiderNightSnapshot[] = [
    makeSnapshot({ name: 'Apple Pi', characterId: 114351226, className: 'Paladin', specName: 'Protection', role: 'tank', reportCode: 'mjWkZ4rXxyM6FBdK' }),
    makeSnapshot({ name: 'Boomiezoomie', characterId: 115000002, className: 'Druid', specName: 'Balance', role: 'dps', reportCode: 'KNHw4rZWLPCGak7X' }),
    makeSnapshot({ name: 'Silly Sal', characterId: 900001, className: 'Warrior', specName: 'Fury', role: 'dps', reportCode: 'KNHw4rZWLPCGak7X' }),
    makeSnapshot({ name: 'Wfbot Stoneskin', characterId: 900002, className: 'Shaman', specName: 'Restoration', role: 'healer', reportCode: 'KNHw4rZWLPCGak7X' }),
    makeSnapshot({ name: 'Msmoya Grayhammer', characterId: 900003, className: 'Paladin', specName: 'Holy', role: 'healer', reportCode: 'KNHw4rZWLPCGak7X' }),
  ];

  // Default: excludeIneligible = true
  const filtered = scoreSnapshots(snapshots, {
    now: '2026-12-20',
    eligibility: {
      eligibleNames: ['Apple Pi'],
      eligibleCharacterIds: [115000002], // Boomiezoomie matched by characterId
      excludeIneligible: true,
    },
  });

  assert.deepStrictEqual(
    filtered.raiders.map(r => r.raiderName).sort(),
    ['Apple Pi', 'Boomiezoomie'],
  );
  assert.ok(filtered.raiders.every(r => r.eligible === true));
  assert.deepStrictEqual(
    filtered.excludedPugs.map(p => p.raiderName),
    ['Msmoya Grayhammer', 'Silly Sal', 'Wfbot Stoneskin'],
    'excludedPugs must list all 3 non-guild pugs in deterministic ASCII order',
  );

  // Verify Roster & Fix list sheet outputs contain zero pugs
  const rosterNames = renderRosterRows(filtered).slice(1).map(row => row[0]);
  const fixRaiders = new Set(renderFixListRows(filtered).slice(1).map(row => row[0]));
  for (const pug of ['Silly Sal', 'Wfbot Stoneskin', 'Msmoya Grayhammer']) {
    assert.ok(!rosterNames.includes(pug), `Roster sheet must not contain pug ${pug}`);
    assert.ok(!fixRaiders.has(pug), `Fix list sheet must not contain pug ${pug}`);
  }

  // Opt-in (--include-pugs): pugs kept on sheet with eligible=false + REVIEW note
  const withPugs = scoreSnapshots(snapshots, {
    now: '2026-12-20',
    eligibility: {
      eligibleNames: ['Apple Pi'],
      eligibleCharacterIds: [115000002],
      excludeIneligible: false,
    },
  });

  assert.equal(withPugs.excludedPugs.length, 0);
  assert.equal(withPugs.raiders.length, 5);
  const silly = withPugs.raiders.find(r => r.raiderName === 'Silly Sal');
  assert.ok(silly);
  assert.equal(silly.eligible, false);
  assert.equal(silly.flaggedForReview, true);
  assert.ok(silly.reviewPoints.some(p => p.issue.includes('Non-guild participant')));
});

// ---------------------------------------------------------------------------
// 6. buildEligibilityFromState loader
// ---------------------------------------------------------------------------

test('T16: buildEligibilityFromState returns null without discovery.json and unions discovery.eligibleRaiders with raiders.json', (t) => {
  const dir = makeTempDir(t);
  assert.equal(buildEligibilityFromState(dir), null, 'missing discovery.json must disable filtering');

  // Legacy discovery.json without eligibleRaiders -> returns null
  saveJson(dir, ARTIFACTS.discovery, { version: 1, nights: [] });
  assert.equal(buildEligibilityFromState(dir), null, 'legacy discovery.json without eligibleRaiders must disable filtering');

  // T16 discovery.json + raiders.json -> union of both
  saveJson(dir, ARTIFACTS.discovery, {
    version: 1,
    eligibleRaiders: [
      { id: 114351226, name: 'Apple Pi', source: 'guild-report' },
    ],
  });
  addRaider(dir, { id: 115000002, name: 'Boomiezoomie' });

  const cfg = buildEligibilityFromState(dir);
  assert.ok(cfg);
  assert.equal(cfg.excludeIneligible, true);
  assert.ok(new Set(cfg.eligibleNames).has('apple pi'));
  assert.ok(new Set(cfg.eligibleNames).has('boomiezoomie'));
  assert.ok(new Set(cfg.eligibleCharacterIds).has(114351226));
  assert.ok(new Set(cfg.eligibleCharacterIds).has(115000002));

  const optInCfg = buildEligibilityFromState(dir, { excludeIneligible: false });
  assert.equal(optInCfg?.excludeIneligible, false);
});

test('T20: name-only raiders in raiders.json (e.g. Ragorog Deathweaver) pass T16 eligibility and are scored on personal-log splits', (t) => {
  const dir = makeTempDir(t, 't20-elig-');

  // Discovery only saw Apple Pi in a guild-tagged report; Ragorog only appears in a personal log with characterId=null
  saveJson(dir, ARTIFACTS.discovery, {
    version: 1,
    eligibleRaiders: [
      { id: 114351226, name: 'Apple Pi', source: 'guild-report' },
    ],
  });
  addRaider(dir, { name: 'Ragorog Deathweaver', className: 'Hunter', spec: 'Marksmanship' });

  const eligibility = buildEligibilityFromState(dir);
  assert.ok(eligibility);
  assert.ok(new Set(eligibility.eligibleNames).has('ragorog deathweaver'));
  assert.ok(new Set(eligibility.eligibleNames).has('apple pi'));
  assert.ok(![...(eligibility.eligibleCharacterIds ?? [])].some(id => !Number.isFinite(id)));

  const snaps = [
    makeSnapshot({ name: 'Apple Pi', characterId: 114351226, className: 'Paladin', specName: 'Protection', reportCode: 'GuildRep1' }),
    makeSnapshot({ name: 'Ragorog Deathweaver', characterId: null, className: 'Hunter', specName: 'Marksmanship', reportCode: 'PersonalRep1' }),
    makeSnapshot({ name: 'Silly Sal', characterId: 9001, className: 'Mage', specName: 'Fire', reportCode: 'PersonalRep1' }),
  ];

  const report = scoreSnapshots(snaps, { now: '2026-12-18', eligibility });
  assert.deepStrictEqual(
    report.raiders.map(r => r.raiderName).sort(),
    ['Apple Pi', 'Ragorog Deathweaver'],
    'name-only known raider Ragorog Deathweaver must be included alongside guild raiders',
  );
  assert.equal(report.raiders.find(r => r.raiderName === 'Ragorog Deathweaver')?.eligible, true);
  assert.deepStrictEqual(
    report.excludedPugs.map(p => p.raiderName),
    ['Silly Sal'],
    'non-guild personal-log pug must still be excluded',
  );
});

// ---------------------------------------------------------------------------
// 7. CLI flag parsing for T16 options
// ---------------------------------------------------------------------------

test('T16: CLI parses --guild-id / --include-dungeons on discover, --include-dungeons on extract, and --include-pugs on improve', async () => {
  const seen: Record<string, Record<string, unknown>> = {};
  const makeStubs = (): Handlers => ({
    mappings: async () => {},
    timeline: async () => {},
    community: async () => {},
    generate: async () => {},
    run: async () => {},
    review: async () => {},
    refine: async () => {},
    explore: async () => {},
    discover: async (o) => { seen.discover = o as Record<string, unknown>; },
    extract: async (o) => { seen.extract = o as Record<string, unknown>; },
    raidersList: async () => {},
    raidersAdd: async () => {},
    improve: async (o) => { seen.improve = o as Record<string, unknown>; },
  });

  await createProgram(makeStubs()).parseAsync(['discover', '--guild-id', '835626', '--include-dungeons'], { from: 'user' });
  assert.equal(seen.discover.guildId, 835626);
  assert.equal(seen.discover.includeDungeons, true);

  await createProgram(makeStubs()).parseAsync(['extract', '--include-dungeons'], { from: 'user' });
  assert.equal(seen.extract.includeDungeons, true);

  await createProgram(makeStubs()).parseAsync(['improve', '--include-pugs', '--dry-run'], { from: 'user' });
  assert.equal(seen.improve.includePugs, true);
  assert.equal(seen.improve.dryRun, true);
});
