/**
 * Unit tests for T26 (Issue #113): Multi-encounter resumable Top Consumables
 * expansion (schemaVersion 2.0.0), zero-filtering full BiS aggregation,
 * per-encounter breakdown, upfront quota probe, stage priority gating,
 * and private/deleted report skip handling.
 */
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import WCLService from '../../src/services/wcl.ts';
import {
  DEFAULT_EXPANSION_ENCOUNTERS,
  aggregateMultiEncounterTopConsumables,
  classifyTopParserAura,
  runMultiEncounterExpansion,
} from '../../src/performance/top-consumables.ts';
import type {
  EncounterDataBundle,
  SpecRankingsCache,
  TopConsumablesCheckpoint,
} from '../../src/performance/top-consumables.ts';

function makeTempDir(t: TestContext, prefix = 't26-expand-'): string {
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

test('T26: aggregateMultiEncounterTopConsumables produces v2 schema with aggregate + per-encounter breakdown and zero low-usage filtering', () => {
  // 2 encounters: Bandalar (3337) has 2 Fire Mage parses, Kathris (3346) has 1 Fire Mage parse.
  // One parse uses a 1-off item (Dragonbreath Chili) -> MUST be retained (count=1, pct=33.3%).
  const rankings3337: SpecRankingsCache = {
    encounterId: 3337,
    encounterName: 'Bandalar, Summit Guardian',
    fetchedAt: '2026-12-22T00:00:00Z',
    specs: {
      'Mage|Fire|DPS': {
        className: 'Mage', specName: 'Fire', wclSpecName: 'Fire', role: 'DPS', metric: 'dps', count: 2, hasMorePages: false,
        rankings: [
          { name: 'PyroOne', class: 'Mage', spec: 'Fire', amount: 1200, report: { code: 'R1', fightID: 1 } },
          { name: 'PyroTwo', class: 'Mage', spec: 'Fire', amount: 1180, report: { code: 'R2', fightID: 1 } },
        ],
      },
    },
  };
  const cp3337: TopConsumablesCheckpoint = {
    version: 1,
    encounterId: 3337,
    updatedAt: '2026-12-22T00:01:00Z',
    reportFights: {
      'R1:1': {
        reportCode: 'R1',
        fightId: 1,
        fetchedAt: '2026-12-22T00:01:00Z',
        players: {
          pyroone: {
            name: 'PyroOne',
            className: 'Mage',
            auras: [
              { id: 17628, name: 'Supreme Power' },
              { id: 15852, name: 'Dragonbreath Chili' },
              { id: 18125, name: 'Blessed Sunfruit' },
            ],
            weaponTempEnchantIds: [2627],
            consumableCasts: [{ id: 1251932, name: 'Major Spellblasting Potion', category: 'Potion' }],
          },
        },
      },
      'R2:1': {
        reportCode: 'R2',
        fightId: 1,
        fetchedAt: '2026-12-22T00:01:00Z',
        players: {
          pyrotwo: {
            name: 'PyroTwo',
            className: 'Mage',
            auras: [{ id: 17628, name: 'Supreme Power' }],
            weaponTempEnchantIds: [2627],
            consumableCasts: [],
          },
        },
      },
    },
    enchantCatalog: { 2627: 'Wizard Oil' },
    costLedger: { rankingsQueries: 4, reportFightQueries: 2, enchantBatchQueries: 1, appPointsSpent: 4, dbPointsSpent: 28, rateLimitAfter: null },
  };

  const rankings3346: SpecRankingsCache = {
    encounterId: 3346,
    encounterName: 'Kathris the Haunted',
    fetchedAt: '2026-12-22T01:00:00Z',
    specs: {
      'Mage|Fire|DPS': {
        className: 'Mage', specName: 'Fire', wclSpecName: 'Fire', role: 'DPS', metric: 'dps', count: 1, hasMorePages: false,
        rankings: [
          { name: 'PyroThree', class: 'Mage', spec: 'Fire', amount: 1150, report: { code: 'R3', fightID: 2 } },
        ],
      },
    },
  };
  const cp3346: TopConsumablesCheckpoint = {
    version: 1,
    encounterId: 3346,
    updatedAt: '2026-12-22T01:01:00Z',
    reportFights: {
      'R3:2': {
        reportCode: 'R3',
        fightId: 2,
        fetchedAt: '2026-12-22T01:01:00Z',
        players: {
          pyrothree: {
            name: 'PyroThree',
            className: 'Mage',
            auras: [
              { id: 17628, name: 'Supreme Power' },
              { id: 17539, name: 'Greater Arcane Elixir' },
            ],
            weaponTempEnchantIds: [],
            consumableCasts: [{ id: 17548, name: 'Greater Shadow Protection Potion', category: 'Potion' }],
          },
        },
      },
    },
    enchantCatalog: {},
    costLedger: { rankingsQueries: 4, reportFightQueries: 1, enchantBatchQueries: 0, appPointsSpent: 2, dbPointsSpent: 28, rateLimitAfter: null },
  };

  const bundles: EncounterDataBundle[] = [
    { encounter: DEFAULT_EXPANSION_ENCOUNTERS[0], rankingsCache: rankings3337, checkpoint: cp3337 },
    { encounter: DEFAULT_EXPANSION_ENCOUNTERS[1], rankingsCache: rankings3346, checkpoint: cp3346 },
  ];

  const ds = aggregateMultiEncounterTopConsumables({ bundles, generatedAt: '2026-12-22T02:00:00Z' });
  assert.equal(ds.schemaVersion, '2.0.0');
  assert.equal(ds.status, 'complete');
  assert.equal(ds.completionPct, 100);
  assert.equal(ds.totalParsesAvailable, 3);
  assert.equal(ds.totalParsesSampled, 3);
  assert.equal(ds.uniqueReportFightsTotal, 3);
  assert.equal(ds.uniqueReportFightsQueried, 3);
  assert.equal(ds.costLedger.appPointsSpent, 6);
  assert.equal(ds.costLedger.dbPointsSpent, 56);

  // Verify Blessed Sunfruit aura 18125 classification
  assert.deepStrictEqual(classifyTopParserAura(18125, 'Blessed Sunfruit'), { category: 'Food', name: 'Blessed Sunfruit' });

  const fire = ds.specs.find(s => s.className === 'Mage' && s.specName === 'Fire')!;
  assert.equal(fire.parsesSampled, 3);
  assert.equal(fire.itemsByCategory.Flask?.[0].name, 'Flask of Supreme Power');
  assert.equal(fire.itemsByCategory.Flask?.[0].count, 3);
  assert.equal(fire.itemsByCategory.Flask?.[0].pct, 100);

  // 1-off items MUST be retained without filtering
  assert.equal(fire.itemsByCategory.Utility?.[0].name, 'Dragonbreath Chili');
  assert.equal(fire.itemsByCategory.Utility?.[0].count, 1);
  assert.equal(fire.itemsByCategory.Food?.[0].name, 'Blessed Sunfruit');
  assert.equal(fire.itemsByCategory.Food?.[0].count, 1);

  // Per-encounter breakdown present and exact
  assert.ok(fire.byEncounter);
  assert.equal(fire.byEncounter['3337'].parsesSampled, 2);
  assert.equal(fire.byEncounter['3346'].parsesSampled, 1);
  assert.equal(fire.byEncounter['3346'].itemsByCategory.Potion?.[0].name, 'Greater Shadow Protection Potion');
});

test('T26: runMultiEncounterExpansion respects upfront 850-pt quota guard, resumes stage 1 -> stage 2 in priority order, and skips null/private reports', async (t) => {
  const dir = makeTempDir(t);
  const outputPath = path.join(dir, 'out.json');

  // Pre-seed rankings for encounter 3337 (2 RFs: R1 ok, R2 private/null) and 3346 (1 RF: R3 ok)
  fs.writeFileSync(path.join(dir, 'top-consumables-rankings-3337.json'), JSON.stringify({
    encounterId: 3337,
    encounterName: 'Bandalar, Summit Guardian',
    fetchedAt: '2026-12-22T00:00:00Z',
    specs: {
      'Warrior|Fury|DPS': {
        className: 'Warrior', specName: 'Fury', wclSpecName: 'Fury', role: 'DPS', metric: 'dps', count: 2, hasMorePages: false,
        rankings: [
          { name: 'FuryA', class: 'Warrior', spec: 'Fury', amount: 1500, report: { code: 'R1', fightID: 1 } },
          { name: 'FuryPrivate', class: 'Warrior', spec: 'Fury', amount: 1490, report: { code: 'R2', fightID: 1 } },
        ],
      },
    },
  }));
  fs.writeFileSync(path.join(dir, 'top-consumables-rankings-3346.json'), JSON.stringify({
    encounterId: 3346,
    encounterName: 'Kathris the Haunted',
    fetchedAt: '2026-12-22T00:00:00Z',
    specs: {
      'Warrior|Fury|DPS': {
        className: 'Warrior', specName: 'Fury', wclSpecName: 'Fury', role: 'DPS', metric: 'dps', count: 1, hasMorePages: false,
        rankings: [
          { name: 'FuryB', class: 'Warrior', spec: 'Fury', amount: 1450, report: { code: 'R3', fightID: 5 } },
        ],
      },
    },
  }));

  const queriedReports: string[] = [];
  let appSpent = 860; // Already above 850 ceiling on Run 1!

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith('/oauth/token')) {
      return jsonResponse({ access_token: 'mock-tok', token_type: 'Bearer', expires_in: 3600 });
    }
    const body = JSON.parse(String(init?.body ?? '{}'));
    const query = String(body.query ?? '');
    const vars = (body.variables ?? {}) as Record<string, unknown>;

    if (query.includes('TopConsumablesRateLimitProbe')) {
      return jsonResponse({
        data: {
          rateLimitData: { pointsSpentThisHour: appSpent, limitPerHour: 1000, pointsResetIn: 900, databasePointsSpentThisHour: 0, databaseLimitPerHour: 250 },
        },
      });
    }

    if (query.includes('TopConsumablesReportFight')) {
      const code = String(vars.code);
      queriedReports.push(code);
      appSpent += 2;
      if (code === 'R2') {
        // Simulate private/deleted report returning null
        return jsonResponse({
          data: {
            reportData: { report: null },
            rateLimitData: { pointsSpentThisHour: appSpent, limitPerHour: 1000, pointsResetIn: 900, databasePointsSpentThisHour: 0, databaseLimitPerHour: 250 },
          },
        });
      }
      const pName = code === 'R1' ? 'FuryA' : 'FuryB';
      return jsonResponse({
        data: {
          reportData: {
            report: {
              masterData: { actors: [{ id: 1, name: pName, subType: 'Warrior' }], abilities: [] },
              ci: { data: [{ sourceID: 1, auras: [{ ability: 17538, name: 'Elixir of the Mongoose' }], gear: [] }] },
              casts: { data: [], nextPageTimestamp: null },
            },
          },
          rateLimitData: { pointsSpentThisHour: appSpent, limitPerHour: 1000, pointsResetIn: 900, databasePointsSpentThisHour: 0, databaseLimitPerHour: 250 },
        },
      });
    }

    throw new Error(`unexpected query: ${query}`);
  };

  const encounters = [DEFAULT_EXPANSION_ENCOUNTERS[0], DEFAULT_EXPANSION_ENCOUNTERS[1]];

  // Run 1: upfront probe sees 860 >= 850 -> exits cleanly with 0 report queries!
  const wcl1 = new WCLService('id', 'sec', { instance: 'forever', fetch: fetchImpl, cacheDir: path.join(dir, 'c1') });
  const r1 = await runMultiEncounterExpansion(wcl1, {
    encounters,
    stateDir: dir,
    outputPath,
    appPointCeiling: 850,
    delayMs: 0,
    log: () => {},
  });
  assert.equal(r1.stoppedForQuota, true);
  assert.equal(r1.fetchedThisRun, 0);
  assert.deepStrictEqual(queriedReports, []);
  assert.ok(fs.existsSync(outputPath));

  // Run 2: hourly quota resets to 849 -> fetches ONLY R1 (hits 851 >= 850), does NOT start stage 2 (3346)!
  appSpent = 849;
  const wcl2 = new WCLService('id', 'sec', { instance: 'forever', fetch: fetchImpl, cacheDir: path.join(dir, 'c2') });
  const r2 = await runMultiEncounterExpansion(wcl2, {
    encounters,
    stateDir: dir,
    outputPath,
    appPointCeiling: 850,
    delayMs: 0,
    log: () => {},
  });
  assert.equal(r2.stoppedForQuota, true);
  assert.deepStrictEqual(queriedReports, ['R1']);
  assert.equal(r2.stages[0].complete, false);
  assert.equal(r2.stages[1].fetchedThisRun, 0, 'stage 2 must not start before stage 1 completes');

  // Run 3: quota resets to 10 -> fetches R2 (null -> recorded as unavailable) to finish stage 1, then fetches R3 to finish stage 2!
  appSpent = 10;
  const wcl3 = new WCLService('id', 'sec', { instance: 'forever', fetch: fetchImpl, cacheDir: path.join(dir, 'c3') });
  const r3 = await runMultiEncounterExpansion(wcl3, {
    encounters,
    stateDir: dir,
    outputPath,
    appPointCeiling: 850,
    delayMs: 0,
    log: () => {},
  });
  assert.equal(r3.stoppedForQuota, false);
  assert.equal(r3.allComplete, true);
  assert.deepStrictEqual(queriedReports, ['R1', 'R2', 'R3'], 'must resume without re-querying R1');
  assert.equal(r3.dataset.status, 'complete');
  assert.equal(r3.dataset.totalParsesSampled, 2);
  assert.equal(r3.stages[0].complete, true);
  assert.equal(r3.stages[1].complete, true);
});
