/**
 * Unit tests for T13 `extract` CLI & batch extraction runner
 * (`src/performance/extract-runner.ts` + `src/cli.ts`), including full
 * offline end-to-end proof of the ADR-0002 pipeline:
 *   `discover` (discovery.json) -> `extract` (snapshots/*.jsonl) -> `improve --dry-run` (JSON + CSV)
 *
 * All WCL HTTP calls are mocked via `WCLService`'s injected `fetch`.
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
import { handlers as liveHandlers } from '../../src/index.ts';
import { ARTIFACTS, artifactPath, saveJson } from '../../src/state.ts';
import { buildDiscoverySelection, discoverReports } from '../../src/performance/discovery.ts';
import type { RawReportSummary } from '../../src/performance/discovery.ts';
import {
  planExtractionTargets,
  runExtractionFromDiscovery,
} from '../../src/performance/extract-runner.ts';
import { readLatestSnapshots, readSnapshots } from '../../src/performance/snapshot-store.ts';

function makeTempDir(t: TestContext, prefix = 't13-extract-'): string {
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
const DEC14_START = Date.parse('2026-12-15T02:02:00Z'); // 2026-12-14 21:02 EST

function makeMockWclFetch(): {
  fetchImpl: typeof fetch;
  calls: Array<{ op: string; vars: Record<string, unknown> }>;
} {
  const calls: Array<{ op: string; vars: Record<string, unknown> }> = [];
  let appPts = 10;
  let dbPts = 0;

  const rl = () => ({
    pointsSpentThisHour: Number(appPts.toFixed(2)),
    limitPerHour: 1000,
    pointsResetIn: 3500,
    databasePointsSpentThisHour: dbPts,
    databaseLimitPerHour: 250,
  });

  const sampleReport: RawReportSummary = {
    code: 'mjWkZ4rXxyM6FBdK',
    title: "DeC15 Ony + Apple's 20m",
    startTime: DEC15_START,
    endTime: DEC15_START + 3 * 3600_000,
    zone: { id: 3001, name: "Onyxia's Lair" },
    guild: { id: 9001, name: 'Best Friends Forever' },
    owner: { name: 'Sokr' },
    rankedCharacters: [
      { id: 114351226, name: 'Apple Pi', classID: 4 },
      { id: 113627379, name: 'Thunder Mage', classID: 3 },
    ],
    fights: [
      { id: 43, name: 'Kathris the Haunted', encounterID: 3346, kill: false, size: 20, startTime: 7_200_000, endTime: 7_380_000, bossPercentage: 12 },
      { id: 44, name: 'Kathris the Haunted', encounterID: 3346, kill: true, size: 20, startTime: 7_500_000, endTime: 7_722_000, bossPercentage: 0 },
    ],
  };

  // Build 19-slot gear arrays (slot 4 = Chest, slot 15 = MainHand, etc.)
  const makeRawGear = (missingChest: boolean) =>
    Array.from({ length: 19 }, (_, idx) => {
      if (idx === 3 || idx === 18) return { id: 0, itemLevel: 0 };
      const isEnchantedSlot = [1, 4, 6, 7, 8, 9, 14, 15, 16].includes(idx);
      return {
        id: 20000 + idx,
        itemLevel: 62,
        permanentEnchant: isEnchantedSlot && !(missingChest && idx === 4) ? 8492 : 0,
        temporaryEnchant: idx === 15 ? 25 : 0,
      };
    });

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith('/oauth/token')) {
      return jsonResponse({ access_token: 'mock-tok', token_type: 'Bearer', expires_in: 3600 });
    }
    const body = JSON.parse(String(init?.body ?? '{}'));
    const query = String(body.query ?? '');
    const vars = (body.variables ?? {}) as Record<string, unknown>;

    if (query.includes('CharacterRecentReports')) {
      calls.push({ op: 'CharacterRecentReports', vars });
      appPts += 1.4;
      dbPts += 1;
      return jsonResponse({
        data: {
          characterData: {
            character: {
              id: vars.id,
              name: `Char${vars.id}`,
              recentReports: {
                data: [{
                  code: sampleReport.code,
                  title: sampleReport.title,
                  startTime: sampleReport.startTime,
                  endTime: sampleReport.endTime,
                  zone: sampleReport.zone,
                  guild: sampleReport.guild,
                  owner: sampleReport.owner,
                }],
              },
            },
          },
          rateLimitData: rl(),
        },
      });
    }

    if (query.includes('ReportDiscoverySummary')) {
      calls.push({ op: 'ReportDiscoverySummary', vars });
      appPts += 1.03;
      return jsonResponse({
        data: {
          reportData: { report: vars.code === sampleReport.code ? sampleReport : null },
          rateLimitData: rl(),
        },
      });
    }

    if (query.includes('ExtractReportProbe')) {
      calls.push({ op: 'ExtractReportProbe', vars });
      appPts += 2;
      return jsonResponse({
        data: {
          reportData: {
            report: {
              ...sampleReport,
              masterData: {
                actors: [
                  { id: 10, name: 'Apple Pi', type: 'Player', subType: 'Paladin', server: 'Normal' },
                  { id: 11, name: 'Thunder Mage', type: 'Player', subType: 'Mage', server: 'Normal' },
                  { id: 99, name: 'Kathris the Haunted', type: 'NPC', subType: 'Boss' },
                ],
                abilities: [
                  { gameID: 1251932, name: 'Major Spellblasting Potion' },
                  { gameID: 1286298, name: 'Soul Rip' },
                ],
              },
            },
          },
          rateLimitData: rl(),
        },
      });
    }

    if (query.includes('ExtractEvents')) {
      const dt = String(vars.dataType);
      calls.push({ op: `ExtractEvents:${dt}`, vars });
      appPts += 1;
      if (dt === 'CombatantInfo') {
        return jsonResponse({
          data: {
            reportData: {
              report: {
                events: {
                  data: [
                    {
                      type: 'combatantinfo',
                      sourceID: 10,
                      gear: makeRawGear(true), // Tank missing chest enchant & missing flask -> HARD
                      auras: [
                        { ability: 1249520, name: 'Well Fed' },
                        { ability: 17538, name: 'Elixir of the Mongoose' },
                      ],
                    },
                    {
                      type: 'combatantinfo',
                      sourceID: 11,
                      gear: makeRawGear(false),
                      auras: [
                        { ability: 1249520, name: 'Well Fed' },
                        { ability: 17539, name: 'Greater Arcane Elixir' },
                      ],
                    },
                  ],
                  nextPageTimestamp: null,
                },
              },
            },
            rateLimitData: rl(),
          },
        });
      }
      if (dt === 'Casts') {
        return jsonResponse({
          data: {
            reportData: {
              report: {
                events: {
                  data: [
                    { type: 'cast', timestamp: 7_510_000, sourceID: 11, abilityGameID: 1251932 },
                  ],
                  nextPageTimestamp: null,
                },
              },
            },
            rateLimitData: rl(),
          },
        });
      }
      if (dt === 'Deaths') {
        return jsonResponse({
          data: {
            reportData: {
              report: {
                events: {
                  data: [
                    { type: 'death', timestamp: 7_600_000, targetID: 11, killerID: 99, killingAbilityGameID: 1286298, overkill: 500 },
                  ],
                  nextPageTimestamp: null,
                },
              },
            },
            rateLimitData: rl(),
          },
        });
      }
      return jsonResponse({
        data: {
          reportData: { report: { events: { data: [], nextPageTimestamp: null } } },
          rateLimitData: rl(),
        },
      });
    }

    if (query.includes('ExtractTable')) {
      calls.push({ op: `ExtractTable:${vars.dataType}`, vars });
      appPts += 1;
      return jsonResponse({
        data: {
          reportData: { report: { table: { data: { auras: [] } } } },
          rateLimitData: rl(),
        },
      });
    }

    if (query.includes('BatchEnchants')) {
      calls.push({ op: 'BatchEnchants', vars });
      appPts += 1;
      return jsonResponse({
        data: {
          gameData: {
            e_25: { id: 25, name: 'Shadow Oil' },
            e_8492: { id: 8492, name: 'Spell Power +6 and Armor +40' },
          },
          rateLimitData: rl(),
        },
      });
    }

    if (query.includes('ExtractReportRankings')) {
      calls.push({ op: 'ExtractReportRankings', vars });
      appPts += 1;
      return jsonResponse({
        data: {
          reportData: {
            report: {
              rankings: {
                data: [{
                  roles: {
                    tanks: {
                      characters: [{ id: 114351226, name: 'Apple Pi', spec: 'Protection', amount: 420, rankPercent: 72, bracketPercent: 68 }],
                    },
                    dps: {
                      characters: [{ id: 113627379, name: 'Thunder Mage', spec: 'Fire', amount: 610, rankPercent: 40, bracketPercent: 39 }],
                    },
                  },
                }],
              },
            },
          },
          rateLimitData: rl(),
        },
      });
    }

    throw new Error(`unexpected WCL query: ${query}`);
  };

  return { fetchImpl, calls };
}

test('planExtractionTargets: selects kills (and last wipe on 0-kill bosses) and honours night/report/boss/allPulls filters', () => {
  const selection = buildDiscoverySelection([
    {
      code: 'mjWkZ4rXxyM6FBdK',
      title: 'Dec15',
      startTime: DEC15_START,
      endTime: DEC15_START + 3600_000,
      zone: { id: 3001, name: "Onyxia's Lair" },
      guild: { id: 1, name: 'BFFs' },
      owner: { name: 'Sokr' },
      rankedCharacters: [{ id: 1 }, { id: 2 }],
      fights: [
        { id: 3, name: 'Onyxia', encounterID: 251084, kill: true, startTime: 0, endTime: 500_000 },
        { id: 43, name: 'Kathris the Haunted', encounterID: 3346, kill: false, startTime: 600_000, endTime: 780_000 },
        { id: 44, name: 'Kathris the Haunted', encounterID: 3346, kill: true, startTime: 800_000, endTime: 1_020_000 },
      ],
    },
    {
      code: 'MN4wjb3gmrVq2hnG',
      title: 'Dec14 Barrow',
      startTime: DEC14_START,
      endTime: DEC14_START + 3600_000,
      zone: { id: 3003, name: 'Barrow Deeps' },
      guild: { id: 1, name: 'BFFs' },
      owner: { name: 'Sokr' },
      rankedCharacters: [{ id: 3 }],
      fights: [
        { id: 10, name: 'Amethrax', encounterID: 3484, kill: false, startTime: 0, endTime: 200_000 },
        { id: 11, name: 'Amethrax', encounterID: 3484, kill: false, startTime: 300_000, endTime: 520_000 },
      ],
    },
  ]);

  // Default: kills for Dec 15 (3, 44) + last wipe for Dec 14 0-kill boss (11)
  const def = planExtractionTargets(selection);
  assert.deepStrictEqual(def.map(t => `${t.raidNight}:${t.reportCode}#${t.fightId}`), [
    '2026-12-15:mjWkZ4rXxyM6FBdK#44',
    '2026-12-15:mjWkZ4rXxyM6FBdK#3',
    '2026-12-14:MN4wjb3gmrVq2hnG#11',
  ]);

  // --all-pulls includes wipes too
  const all = planExtractionTargets(selection, { night: '2026-12-15', boss: 'kathris', allPulls: true });
  assert.deepStrictEqual(all.map(t => t.fightId), [43, 44]);

  // numeric --boss encounterID filter
  const byId = planExtractionTargets(selection, { boss: '251084' });
  assert.deepStrictEqual(byId.map(t => `${t.reportCode}#${t.fightId}`), ['mjWkZ4rXxyM6FBdK#3']);
});

test('end-to-end ADR-0002 pipeline: discover -> extract (--dry-run, live, idempotent re-run) -> improve --dry-run', async (t) => {
  const stateDir = makeTempDir(t, 't13-e2e-state-');
  const cacheDir = makeTempDir(t, 't13-e2e-cache-');
  const { fetchImpl, calls } = makeMockWclFetch();
  const wcl = new WCLService('id', 'secret', { instance: 'forever', cacheDir, fetch: fetchImpl });

  // Step 1: discover -> writes discovery.json
  const disc = await discoverReports(wcl, { stateDir });
  assert.ok(fs.existsSync(artifactPath(stateDir, ARTIFACTS.discovery)));
  assert.deepStrictEqual(disc.discoveredReportCodes, ['mjWkZ4rXxyM6FBdK']);

  // Step 2a: extract --dry-run lists target without calling extractFight or writing snapshots
  const callsBeforeDry = calls.length;
  const dryLogs: string[] = [];
  const drySummary = await runExtractionFromDiscovery(wcl, {
    stateDir,
    dryRun: true,
    log: m => dryLogs.push(m),
  });
  assert.equal(calls.length, callsBeforeDry, 'dry-run must not call WCL extract queries');
  assert.equal(drySummary.targets.length, 1);
  assert.equal(drySummary.targets[0].fightId, 44);
  assert.equal(readSnapshots(stateDir).length, 0);
  assert.ok(dryLogs.some(l => /DRY-RUN.*Kathris the Haunted.*would extract/.test(l)));

  // Step 2b: extract live -> calls extractFight + appendSnapshots
  const liveLogs: string[] = [];
  const liveSummary = await runExtractionFromDiscovery(wcl, {
    stateDir,
    log: m => liveLogs.push(m),
  });
  assert.equal(liveSummary.extractedFights, 1);
  assert.equal(liveSummary.skippedFights, 0);
  assert.equal(liveSummary.snapshotsWritten, 2);
  assert.equal(liveSummary.snapshotsSkipped, 0);
  assert.ok(liveSummary.totalAppPointsDelta > 0);
  assert.ok(liveLogs.some(l => /WCL quota: app /.test(l)), 'summary must print WCL rate-limit summary');

  const stored = readLatestSnapshots(stateDir, { raidNight: '2026-12-15' });
  assert.equal(stored.length, 2);

  // Step 2c: idempotent re-run skips already-extracted fight with 0 WCL calls
  const callsBeforeRerun = calls.length;
  const rerunLogs: string[] = [];
  const rerunSummary = await runExtractionFromDiscovery(wcl, {
    stateDir,
    log: m => rerunLogs.push(m),
  });
  assert.equal(calls.length, callsBeforeRerun, 'idempotent re-run must make 0 WCL calls');
  assert.equal(rerunSummary.extractedFights, 0);
  assert.equal(rerunSummary.skippedFights, 1);
  assert.equal(rerunSummary.snapshotsWritten, 0);
  assert.equal(rerunSummary.snapshotsSkipped, 2);
  assert.ok(rerunLogs.some(l => /SKIP.*already in store/.test(l)));

  // Step 3: improve --dry-run consumes those extracted snapshots end-to-end!
  const prevExit = process.exitCode;
  process.exitCode = undefined;
  await liveHandlers.improve({ state: stateDir, report: '2026-12-15', dryRun: true, format: 'both' });
  assert.notEqual(process.exitCode, 1);
  process.exitCode = prevExit;

  const report = JSON.parse(fs.readFileSync(artifactPath(stateDir, ARTIFACTS.improvementReport), 'utf8'));
  assert.equal(report.raiders.length, 2);
  assert.equal(report.raiders[0].raiderName, 'Apple Pi'); // 2 HARD flags: Flask 0% (0/1 pull), Chest enchant 0% (0/1 pull)
  assert.ok(report.raiders[0].hardFlags.some((f: any) => f.flagId === 'TANK_MISSING_FLASK'));
  assert.ok(report.raiders[0].hardFlags.some((f: any) => f.issue === 'Chest enchant 0% (0/1 pull)'));
  assert.equal(report.raiders[1].raiderName, 'Thunder Mage'); // 2 SOFT points: 1 death + 39% parse
  assert.equal(report.raiders[1].hardFlags.length, 0);
  assert.equal(report.raiders[1].softPoints.length, 2);
  assert.ok(fs.existsSync(artifactPath(stateDir, ARTIFACTS.rosterCsv)));
  assert.ok(fs.existsSync(artifactPath(stateDir, ARTIFACTS.fixListCsv)));
});

test('runExtractionFromDiscovery: manual --report works without discovery.json (0 DB points)', async (t) => {
  const stateDir = makeTempDir(t, 't13-manual-state-');
  const cacheDir = makeTempDir(t, 't13-manual-cache-');
  const { fetchImpl, calls } = makeMockWclFetch();
  const wcl = new WCLService('id', 'secret', { instance: 'forever', cacheDir, fetch: fetchImpl });

  const summary = await runExtractionFromDiscovery(wcl, {
    stateDir,
    reportCode: 'mjWkZ4rXxyM6FBdK',
    log: () => {},
  });

  assert.equal(calls.filter(c => c.op === 'CharacterRecentReports').length, 0, 'must not poll character.recentReports');
  assert.equal(summary.extractedFights, 1);
  assert.equal(summary.snapshotsWritten, 2);
  assert.equal(summary.rateLimit?.databasePointsSpent, 0);
});

test('CLI dispatches extract command with night/report/fight/boss/all-pulls/dry-run/force options', () => {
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
    extract: (opts) => { calls.push(opts); },
    raidersList: () => {},
    raidersAdd: () => {},
    improve: () => {},
  };
  const prog = createProgram(handlers);
  prog.exitOverride();
  for (const c of prog.commands) c.exitOverride();

  prog.parse([
    'extract', '-n', '2026-12-15', '-r', 'mjWkZ4rXxyM6FBdK', '-f', '44',
    '-b', 'Kathris', '--all-pulls', '--dry-run', '--force', '--no-cache',
  ], { from: 'user' });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].night, '2026-12-15');
  assert.equal(calls[0].report, 'mjWkZ4rXxyM6FBdK');
  assert.equal(calls[0].fight, 44);
  assert.equal(calls[0].boss, 'Kathris');
  assert.equal(calls[0].allPulls, true);
  assert.equal(calls[0].dryRun, true);
  assert.equal(calls[0].force, true);
  assert.equal(calls[0].cache, false);
  assert.equal(calls[0].instance, 'forever');
});

test('T15: runExtractionFromDiscovery backfills class+spec+role from kill fights onto wipe snapshots in the same raid night', async (t) => {
  const stateDir = makeTempDir(t, 't15-runner-state-');
  const cacheDir = makeTempDir(t, 't15-runner-cache-');
  const { fetchImpl } = makeMockWclFetch();
  const wcl = new WCLService('id', 'secret', { instance: 'forever', cacheDir, fetch: fetchImpl });

  // Extract BOTH the wipe (#43) and the kill (#44) via --all-pulls
  const summary = await runExtractionFromDiscovery(wcl, {
    stateDir,
    reportCode: 'mjWkZ4rXxyM6FBdK',
    allPulls: true,
    log: () => {},
  });

  assert.equal(summary.extractedFights, 2);
  const allSnaps = readSnapshots(stateDir, { raidNight: '2026-12-15' });
  assert.equal(allSnaps.length, 4); // 2 raiders x 2 fights

  const wipeSnaps = allSnaps.filter(s => s.fightId === 43);
  assert.equal(wipeSnaps.length, 2);
  const wipeApple = wipeSnaps.find(s => s.raider.name === 'Apple Pi');
  const wipeMage = wipeSnaps.find(s => s.raider.name === 'Thunder Mage');
  assert.equal(wipeApple?.raider.specName, 'Protection', 'wipe snapshot inherits Protection from kill rankings');
  assert.equal(wipeApple?.raider.role, 'tank');
  assert.equal(wipeMage?.raider.specName, 'Fire', 'wipe snapshot inherits Fire from kill rankings');
  assert.equal(wipeMage?.raider.role, 'dps');
});
