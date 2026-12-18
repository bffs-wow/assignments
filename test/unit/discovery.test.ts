/**
 * Unit tests for T8 report discovery + night/split selection module
 * (`src/performance/raiders.ts`, `src/performance/discovery.ts`, and `discover` /
 * `raiders` CLI entries).
 *
 * Uses fixture shapes modeled on T7's real BFFs WoW:Forever sample reports:
 *   - mjWkZ4rXxyM6FBdK (Dec 15 Onyxia + Apple's 20m Hyjal split, guild, 15 boss fights / 8 kills)
 *   - Bg6ymtYJKHRQaTrw (Dec 15 sh1ftry mirror of Apple's 20m + Onyxia, guild, 15 boss fights / 8 kills)
 *   - PRT2pzhZwrkVFMYg (Dec 15 Omo's parallel 20m Hyjal split, guild, 15 boss fights / 8 kills)
 *   - MN4wjb3gmrVq2hnG (Dec 14 Barrow Deeps, guild, 9 boss fights / 0 kills)
 *   - RZWGBdhMTckxmJ6n (Dec 15 personal log mirror of Apple's 20m, guild: null, 16 boss fights / 9 kills)
 *
 * All WCL HTTP calls are mocked via WCLService's injected `fetch`; no live network.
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
import { ARTIFACTS, artifactPath } from '../../src/state.ts';
import {
  addRaider,
  listRaiders,
  loadRaiders,
  normalizeRaider,
} from '../../src/performance/raiders.ts';
import { handlers as liveHandlers } from '../../src/index.ts';
import {
  buildDiscoverySelection,
  computeCompleteness,
  discoverReports,
  rosterJaccard,
  toRaidNight,
} from '../../src/performance/discovery.ts';
import type { RawReportSummary } from '../../src/performance/discovery.ts';

function makeTempDir(t: TestContext, prefix = 't8-disc-'): string {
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

// ---------------------------------------------------------------------------
// Realistic T7-derived fixtures
// ---------------------------------------------------------------------------

// 2026-12-16T00:48:00Z = 2026-12-15 19:48 EST (Tuesday raid night)
const DEC15_START = Date.parse('2026-12-16T00:48:00Z');
// 2026-12-15T02:02:00Z = 2026-12-14 21:02 EST (Monday Barrow Deeps)
const DEC14_START = Date.parse('2026-12-15T02:02:00Z');

// Disjoint 20m split rosters + 40m Onyxia superset (mirrors real BFFs split structure):
//   Apple 20m = IDs 1..20 (includes Apple Pi 114351226 & Thunder Mage 113627379)
//   Omo 20m   = IDs 21..39 (19 players, includes Miyo Xd 113511284)
//   Extra swaps in Sokr's 53-char log = IDs 40..53
const APPLE_SPLIT_IDS = [114351226, 113627379, ...Array.from({ length: 18 }, (_, i) => 1001 + i)];
const OMO_SPLIT_IDS = [113511284, ...Array.from({ length: 18 }, (_, i) => 2001 + i)];
const ONY_39_IDS = [...APPLE_SPLIT_IDS, ...OMO_SPLIT_IDS]; // 39 players
const ONY_53_IDS = [...ONY_39_IDS, ...Array.from({ length: 14 }, (_, i) => 3001 + i)]; // 53 players
const BARROW_IDS = [113627379, ...Array.from({ length: 9 }, (_, i) => 4001 + i)];

const toChars = (ids: number[]) => ids.map(id => ({ id, name: `Char${id}`, classID: 1 }));

function makeSampleFixtures(): Record<string, RawReportSummary> {
  // 1. mjWkZ4rXxyM6FBdK — Sokr's guild log: header zone = Onyxia's Lair, contains Onyxia + Apple's 20m Hyjal
  const mjWk: RawReportSummary = {
    code: 'mjWkZ4rXxyM6FBdK',
    title: "DeC15 Ony + Apple's 20m",
    startTime: DEC15_START,
    endTime: DEC15_START + 3 * 3600_000,
    zone: { id: 3001, name: "Onyxia's Lair" },
    guild: { id: 9001, name: 'Best Friends Forever' },
    owner: { name: 'Sokr' },
    rankedCharacters: toChars(ONY_53_IDS),
    fights: [
      { id: 1, name: 'Trash', encounterID: 0, kill: false, startTime: 0, endTime: 30_000 },
      { id: 3, name: 'Onyxia', encounterID: 251084, kill: true, size: 40, startTime: 60_000, endTime: 598_000, bossPercentage: 0 },
      { id: 10, name: 'Bandalar, Summit Guardian', encounterID: 3337, kill: true, size: 20, startTime: 2_400_000, endTime: 2_569_000, bossPercentage: 0 },
      { id: 39, name: 'Kathris the Haunted', encounterID: 3346, kill: false, size: 20, startTime: 6_000_000, endTime: 6_180_000, bossPercentage: 42 },
      { id: 40, name: 'Kathris the Haunted', encounterID: 3346, kill: false, size: 20, startTime: 6_300_000, endTime: 6_480_000, bossPercentage: 25 },
      { id: 41, name: 'Kathris the Haunted', encounterID: 3346, kill: false, size: 20, startTime: 6_600_000, endTime: 6_780_000, bossPercentage: 18 },
      { id: 42, name: 'Kathris the Haunted', encounterID: 3346, kill: false, size: 20, startTime: 6_900_000, endTime: 7_080_000, bossPercentage: 9 },
      { id: 43, name: 'Kathris the Haunted', encounterID: 3346, kill: false, size: 20, startTime: 7_200_000, endTime: 7_380_000, bossPercentage: 4 },
      { id: 44, name: 'Kathris the Haunted', encounterID: 3346, kill: true, size: 20, startTime: 7_500_000, endTime: 7_722_000, bossPercentage: 0 },
    ],
  };

  // 2. Bg6ymtYJKHRQaTrw — sh1ftry's mirror of Apple's 20m + Onyxia (Jaccard 39/53 = 0.736 >= 0.65, overlapping wall-clock)
  // Slightly fewer pulls on Kathris (5 instead of 6) so mjWkZ4rXxyM6FBdK wins on Kathris, tied on Bandalar & Onyxia.
  const bg6y: RawReportSummary = {
    code: 'Bg6ymtYJKHRQaTrw',
    title: 'ony + summit',
    startTime: DEC15_START + 420_000, // started 7 min later
    endTime: DEC15_START + 3 * 3600_000,
    zone: { id: 3001, name: "Onyxia's Lair" },
    guild: { id: 9001, name: 'Best Friends Forever' },
    owner: { name: 'sh1ftry' },
    rankedCharacters: toChars(ONY_39_IDS),
    fights: [
      { id: 3, name: 'Onyxia', encounterID: 251084, kill: true, size: 40, startTime: 0, endTime: 538_000, bossPercentage: 0 },
      { id: 7, name: 'Bandalar, Summit Guardian', encounterID: 3337, kill: true, size: 20, startTime: 1_980_000, endTime: 2_149_000, bossPercentage: 0 },
      { id: 37, name: 'Kathris the Haunted', encounterID: 3346, kill: false, size: 20, startTime: 5_880_000, endTime: 6_060_000, bossPercentage: 25 },
      { id: 38, name: 'Kathris the Haunted', encounterID: 3346, kill: false, size: 20, startTime: 6_180_000, endTime: 6_360_000, bossPercentage: 18 },
      { id: 39, name: 'Kathris the Haunted', encounterID: 3346, kill: false, size: 20, startTime: 6_480_000, endTime: 6_660_000, bossPercentage: 9 },
      { id: 40, name: 'Kathris the Haunted', encounterID: 3346, kill: false, size: 20, startTime: 6_780_000, endTime: 6_960_000, bossPercentage: 4 },
      { id: 41, name: 'Kathris the Haunted', encounterID: 3346, kill: true, size: 20, startTime: 7_080_000, endTime: 7_302_000, bossPercentage: 0 },
    ],
  };

  // 3. PRT2pzhZwrkVFMYg — Omo's parallel 20m Hyjal split (19 chars -> Jaccard vs mjWk = 19/53 = 0.358 < 0.65)
  const prt2: RawReportSummary = {
    code: 'PRT2pzhZwrkVFMYg',
    title: '20261215 BFFs hyjal summit wk2 omo split',
    startTime: DEC15_START + 240_000,
    endTime: DEC15_START + 3 * 3600_000,
    zone: { id: 3002, name: 'Hyjal Summit' },
    guild: { id: 9001, name: 'Best Friends Forever' },
    owner: { name: 'omoplata' },
    rankedCharacters: toChars(OMO_SPLIT_IDS),
    fights: [
      { id: 1, name: 'Bandalar, Summit Guardian', encounterID: 3337, kill: true, size: 20, startTime: 2_160_000, endTime: 2_338_000, bossPercentage: 0 },
      { id: 5, name: 'Kathris the Haunted', encounterID: 3346, kill: false, size: 20, startTime: 5_900_000, endTime: 6_100_000, bossPercentage: 31 },
      { id: 6, name: 'Kathris the Haunted', encounterID: 3346, kill: false, size: 20, startTime: 6_300_000, endTime: 6_520_000, bossPercentage: 12 },
      { id: 7, name: 'Kathris the Haunted', encounterID: 3346, kill: true, size: 20, startTime: 6_800_000, endTime: 7_078_000, bossPercentage: 0 },
      { id: 12, name: 'Anara Chillwind', encounterID: 3341, kill: true, size: 20, startTime: 8_200_000, endTime: 8_408_000, bossPercentage: 0 },
    ],
  };

  // 4. MN4wjb3gmrVq2hnG — Dec 14 Barrow Deeps (wipe-only prog night, 0 kills)
  const mn4w: RawReportSummary = {
    code: 'MN4wjb3gmrVq2hnG',
    title: 'Larfs Barrow Deeps 12/14',
    startTime: DEC14_START,
    endTime: DEC14_START + 2 * 3600_000,
    zone: { id: 3003, name: 'Barrow Deeps' },
    guild: { id: 9001, name: 'Best Friends Forever' },
    owner: { name: 'Sokr' },
    rankedCharacters: toChars(BARROW_IDS),
    fights: [
      { id: 2, name: 'Khalith the Dreadspinner', encounterID: 3489, kill: false, size: 10, startTime: 300_000, endTime: 480_000, bossPercentage: 54 },
      { id: 3, name: 'Khalith the Dreadspinner', encounterID: 3489, kill: false, size: 10, startTime: 600_000, endTime: 800_000, bossPercentage: 28 },
      { id: 4, name: 'Khalith the Dreadspinner', encounterID: 3489, kill: false, size: 10, startTime: 900_000, endTime: 1_120_000, bossPercentage: 19 },
      { id: 5, name: 'Khalith the Dreadspinner', encounterID: 3489, kill: false, size: 10, startTime: 1_200_000, endTime: 1_450_000, bossPercentage: 11 },
      { id: 10, name: 'Amethrax', encounterID: 3484, kill: false, size: 10, startTime: 2_000_000, endTime: 2_220_000, bossPercentage: 65 },
      { id: 11, name: 'Amethrax', encounterID: 3484, kill: false, size: 10, startTime: 2_400_000, endTime: 2_650_000, bossPercentage: 47 },
      { id: 12, name: 'Amethrax', encounterID: 3484, kill: false, size: 10, startTime: 2_800_000, endTime: 3_040_000, bossPercentage: 33 },
      { id: 13, name: 'Amethrax', encounterID: 3484, kill: false, size: 10, startTime: 3_200_000, endTime: 3_460_000, bossPercentage: 21 },
      { id: 14, name: 'Amethrax', encounterID: 3484, kill: false, size: 10, startTime: 3_600_000, endTime: 3_900_000, bossPercentage: 15 },
    ],
  };

  // 5. RZWGBdhMTckxmJ6n — guild-less personal log mirror of Apple's 20m with MORE coverage (extra boss kill + extra pull)
  const rzwg: RawReportSummary = {
    code: 'RZWGBdhMTckxmJ6n',
    title: 'Onyxia',
    startTime: DEC15_START + 60_000,
    endTime: DEC15_START + 3.2 * 3600_000,
    zone: { id: 3001, name: "Onyxia's Lair" },
    guild: null, // personal log!
    owner: { name: 'C3Puyau' },
    rankedCharacters: toChars(ONY_39_IDS),
    fights: [
      { id: 1, name: 'Onyxia', encounterID: 251084, kill: true, size: 40, startTime: 0, endTime: 538_000, bossPercentage: 0 },
      { id: 5, name: 'Bandalar, Summit Guardian', encounterID: 3337, kill: true, size: 20, startTime: 2_340_000, endTime: 2_509_000, bossPercentage: 0 },
      { id: 20, name: 'Kathris the Haunted', encounterID: 3346, kill: false, size: 20, startTime: 5_940_000, endTime: 6_120_000, bossPercentage: 42 },
      { id: 21, name: 'Kathris the Haunted', encounterID: 3346, kill: false, size: 20, startTime: 6_240_000, endTime: 6_420_000, bossPercentage: 25 },
      { id: 22, name: 'Kathris the Haunted', encounterID: 3346, kill: false, size: 20, startTime: 6_540_000, endTime: 6_720_000, bossPercentage: 18 },
      { id: 23, name: 'Kathris the Haunted', encounterID: 3346, kill: false, size: 20, startTime: 6_840_000, endTime: 7_020_000, bossPercentage: 9 },
      { id: 24, name: 'Kathris the Haunted', encounterID: 3346, kill: false, size: 20, startTime: 7_140_000, endTime: 7_320_000, bossPercentage: 4 },
      { id: 25, name: 'Kathris the Haunted', encounterID: 3346, kill: true, size: 20, startTime: 7_440_000, endTime: 7_662_000, bossPercentage: 0 },
      // Extra boss kill missed by guild logs (just like T7's 16 fights / 9 kills vs 15 / 8)
      { id: 30, name: 'Sylvestris Dusksong', encounterID: 3340, kill: true, size: 20, startTime: 8_100_000, endTime: 8_402_000, bossPercentage: 0 },
    ],
  };

  return {
    mjWkZ4rXxyM6FBdK: mjWk,
    Bg6ymtYJKHRQaTrw: bg6y,
    PRT2pzhZwrkVFMYg: prt2,
    MN4wjb3gmrVq2hnG: mn4w,
    RZWGBdhMTckxmJ6n: rzwg,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('raiders store: seeds BFFs defaults (including name-only Ragorog Deathweaver), persists raiders.json, and upserts deterministically', (t) => {
  const dir = makeTempDir(t);
  const seeded = listRaiders(dir);

  assert.equal(seeded.length, 4);
  assert.deepStrictEqual(
    seeded.filter(r => r.id !== undefined).map(r => r.id),
    [113511284, 113627379, 114351226],
    'must seed Miyo Xd, Thunder Mage, and Apple Pi sorted by id',
  );
  assert.equal(seeded.find(r => r.id === 114351226)?.name, 'Apple Pi');
  const rag = seeded.find(r => r.name === 'Ragorog Deathweaver');
  assert.ok(rag, 'must seed name-only Ragorog Deathweaver');
  assert.equal(rag?.id, undefined);
  assert.ok(fs.existsSync(artifactPath(dir, ARTIFACTS.raiders)), 'raiders.json must be written to stateDir');

  // Add a new ID-backed raider
  const res1 = addRaider(dir, { id: 115000001, name: 'Sokr Brownmane', className: 'Warrior', spec: 'Protection' });
  assert.equal(res1.added, true);
  assert.equal(res1.raiders.length, 5);

  // Update existing raider (Miyo Xd) with class/spec
  const res2 = addRaider(dir, { id: 113511284, name: 'Miyo Xd', className: 'Rogue', spec: 'Combat' });
  assert.equal(res2.added, false);
  assert.equal(res2.raiders.length, 5);

  const reloaded = loadRaiders(dir);
  assert.equal(reloaded.find(r => r.id === 113511284)?.className, 'Rogue');
  assert.equal(reloaded.find(r => r.id === 113511284)?.spec, 'Combat');
  assert.equal(reloaded.find(r => r.id === 115000001)?.name, 'Sokr Brownmane');

  // Validation
  assert.throws(() => addRaider(dir, { id: -5, name: 'Bad' }), /positive integer/);
  assert.throws(() => addRaider(dir, { id: 123, name: '   ' }), /non-empty/);
  assert.throws(() => addRaider(dir, { name: '   ' }), /non-empty/);
});

test('T20: name-only known raiders normalize, persist without id, upsert cleanly, and upgrade when id is later supplied', (t) => {
  const dir = makeTempDir(t, 't20-raiders-');

  // normalizeRaider accepts name-only entries and omits id key
  const norm = normalizeRaider({ name: '  Ragorog Deathweaver  ', className: 'Hunter' });
  assert.deepStrictEqual(norm, { name: 'Ragorog Deathweaver', className: 'Hunter' });
  assert.equal('id' in norm, false);

  // Add a brand-new name-only raider
  const add1 = addRaider(dir, { name: 'Guild Alt', className: 'Priest' });
  assert.equal(add1.added, true);
  assert.equal(add1.raider.id, undefined);
  assert.equal(add1.raider.name, 'Guild Alt');

  // Persisted JSON omits id on name-only entries and reloads cleanly
  const raw = JSON.parse(fs.readFileSync(artifactPath(dir, ARTIFACTS.raiders), 'utf8'));
  const rawAlt = raw.raiders.find((r: any) => r.name === 'Guild Alt');
  assert.ok(rawAlt);
  assert.equal('id' in rawAlt, false);
  const loaded = loadRaiders(dir);
  assert.equal(loaded.find(r => r.name === 'Guild Alt')?.id, undefined);

  // Upserting same name-only raider (case-insensitive) updates metadata without duplicating
  const countBefore = loaded.length;
  const upd1 = addRaider(dir, { name: 'guild alt', spec: 'Holy' });
  assert.equal(upd1.added, false);
  assert.equal(upd1.raiders.length, countBefore);
  assert.equal(upd1.raider.className, 'Priest');
  assert.equal(upd1.raider.spec, 'Holy');

  // Upgrading a name-only raider once their WCL character id becomes known
  const upgrade = addRaider(dir, { id: 119000001, name: 'Guild Alt' });
  assert.equal(upgrade.added, false);
  assert.equal(upgrade.raiders.length, countBefore);
  assert.equal(upgrade.raider.id, 119000001);
  assert.equal(upgrade.raider.className, 'Priest');
  assert.equal(upgrade.raider.spec, 'Holy');

  // Updating an ID-backed raider without passing --id preserves its existing id
  const preserveId = addRaider(dir, { name: 'Apple Pi', spec: 'Protection' });
  assert.equal(preserveId.added, false);
  assert.equal(preserveId.raider.id, 114351226);
  assert.equal(preserveId.raider.spec, 'Protection');
});

test('T20: discoverReports skips WCL polling for name-only raiders while keeping them in seedRaiders and eligibleRaiders', async (t) => {
  const stateDir = makeTempDir(t, 't20-disc-');
  const cacheDir = makeTempDir(t, 't20-cache-');
  const f = makeSampleFixtures();

  const polledIds: number[] = [];
  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith('/oauth/token')) {
      return jsonResponse({ access_token: 'mock-tok', token_type: 'Bearer', expires_in: 3600 });
    }
    const body = JSON.parse(String(init?.body ?? '{}'));
    const query = String(body.query ?? '');
    const vars = (body.variables ?? {}) as Record<string, unknown>;

    if (query.includes('CharacterRecentReports')) {
      polledIds.push(Number(vars.id));
      return jsonResponse({
        data: {
          characterData: {
            character: {
              id: Number(vars.id),
              name: 'Apple Pi',
              recentReports: {
                data: [{
                  code: 'mjWkZ4rXxyM6FBdK',
                  title: f.mjWkZ4rXxyM6FBdK.title,
                  startTime: f.mjWkZ4rXxyM6FBdK.startTime,
                  endTime: f.mjWkZ4rXxyM6FBdK.endTime,
                  zone: f.mjWkZ4rXxyM6FBdK.zone,
                  guild: f.mjWkZ4rXxyM6FBdK.guild,
                  owner: f.mjWkZ4rXxyM6FBdK.owner,
                }],
              },
            },
          },
          rateLimitData: {
            pointsSpentThisHour: 1.4,
            limitPerHour: 1000,
            pointsResetIn: 3500,
            databasePointsSpentThisHour: 1,
            databaseLimitPerHour: 250,
          },
        },
      });
    }
    if (query.includes('ReportDiscoverySummary')) {
      return jsonResponse({
        data: {
          reportData: { report: f[String(vars.code)] ?? null },
          rateLimitData: {
            pointsSpentThisHour: 2.5,
            limitPerHour: 1000,
            pointsResetIn: 3500,
            databasePointsSpentThisHour: 1,
            databaseLimitPerHour: 250,
          },
        },
      });
    }
    throw new Error(`unexpected query: ${query}`);
  };

  const wcl = new WCLService('id', 'secret', { instance: 'forever', cacheDir, fetch: mockFetch });
  const sel = await discoverReports(wcl, {
    stateDir,
    raiders: [
      { id: 114351226, name: 'Apple Pi', className: 'Paladin' },
      { name: 'Ragorog Deathweaver', className: 'Hunter' },
    ],
    useCache: false,
  });

  // Only Apple Pi (with numeric id) is polled on WCL
  assert.deepStrictEqual(polledIds, [114351226]);
  // Both raiders are recorded in seedRaiders and eligibleRaiders
  assert.deepStrictEqual(sel.seedRaiders.map(r => r.name), ['Apple Pi', 'Ragorog Deathweaver']);
  const ragElig = sel.eligibleRaiders.find(e => e.name === 'Ragorog Deathweaver');
  assert.deepStrictEqual(ragElig, { id: null, name: 'Ragorog Deathweaver', source: 'seed' });

  // Name-only-only raiders list fails loudly in union mode (cannot poll WCL without an id)
  await assert.rejects(
    () => discoverReports(wcl, { stateDir, raiders: [{ name: 'Ragorog Deathweaver' }], useCache: false }),
    /no known raiders with a WCL character id/,
  );
});

test('toRaidNight keeps a midnight-crossing raid night in one date bucket', () => {
  assert.equal(toRaidNight(Date.parse('2026-12-16T00:48:00Z')), '2026-12-15'); // 19:48 EST
  assert.equal(toRaidNight(Date.parse('2026-12-16T05:30:00Z')), '2026-12-15'); // 00:30 EST -> still Dec 15 night
  assert.equal(toRaidNight(Date.parse('2026-12-15T02:02:00Z')), '2026-12-14'); // 21:02 EST
  assert.equal(toRaidNight(Date.parse('2026-12-16T14:00:00Z')), '2026-12-16'); // 09:00 EST -> next day
});

test('buildDiscoverySelection: groups by per-fight encounterID (never report.zone), dedupes mirrors, and preserves parallel splits', () => {
  const f = makeSampleFixtures();
  const selection = buildDiscoverySelection([
    f.mjWkZ4rXxyM6FBdK,
    f.Bg6ymtYJKHRQaTrw,
    f.PRT2pzhZwrkVFMYg,
    f.MN4wjb3gmrVq2hnG,
  ]);

  // Sanity-check real Jaccard values used in split clustering
  assert.ok(rosterJaccard(ONY_53_IDS, ONY_39_IDS) >= 0.65, 'same-split mirror must exceed 0.65 Jaccard');
  assert.ok(rosterJaccard(ONY_53_IDS, OMO_SPLIT_IDS) < 0.65, 'parallel 20m split must be below 0.65 Jaccard');

  // Two raid nights: 2026-12-15 (newest first) and 2026-12-14
  assert.deepStrictEqual(selection.nights.map(n => n.night), ['2026-12-15', '2026-12-14']);

  const dec15 = selection.nights[0];
  const bandalar = dec15.bosses.find(b => b.encounterID === 3337);
  const kathris = dec15.bosses.find(b => b.encounterID === 3346);
  const anara = dec15.bosses.find(b => b.encounterID === 3341);
  const onyxia = dec15.bosses.find(b => b.encounterID === 251084);

  // Multi-zone check: Hyjal bosses inside mjWkZ4rXxyM6FBdK (report.zone = Onyxia's Lair) are NOT misclassified under Onyxia's Lair
  assert.equal(bandalar?.zoneName, 'Hyjal Summit');
  assert.equal(kathris?.zoneName, 'Hyjal Summit');
  assert.equal(onyxia?.zoneName, "Onyxia's Lair");

  // Parallel splits preserved on Bandalar & Kathris (Apple 20m + Omo 20m = 2 splits)
  assert.equal(bandalar?.splitCount, 2);
  assert.equal(kathris?.splitCount, 2);
  assert.equal(anara?.splitCount, 1);
  assert.equal(anara?.splits[0].reportCode, 'PRT2pzhZwrkVFMYg');

  // On Kathris: Apple split deduped mjWk + Bg6y -> mjWk wins (6 pulls > 5 pulls); Omo split keeps PRT2 (3 pulls)
  const appleKathris = kathris?.splits.find(s => s.reportCode === 'mjWkZ4rXxyM6FBdK');
  const omoKathris = kathris?.splits.find(s => s.reportCode === 'PRT2pzhZwrkVFMYg');
  assert.ok(appleKathris, 'expected mjWkZ4rXxyM6FBdK to win Apple split on Kathris (6 pulls > 5 pulls)');
  assert.equal(appleKathris.duplicateCount, 2);
  assert.deepStrictEqual(appleKathris.fightIds, [39, 40, 41, 42, 43, 44]);
  assert.deepStrictEqual(appleKathris.killFightIds, [44]);
  assert.equal(appleKathris.completeness.pulls, 6);
  assert.equal(appleKathris.completeness.kills, 1);

  assert.ok(omoKathris, 'expected PRT2pzhZwrkVFMYg to survive as parallel Omo split on Kathris');
  assert.equal(omoKathris.duplicateCount, 1);
  assert.deepStrictEqual(omoKathris.fightIds, [5, 6, 7]);
  assert.deepStrictEqual(omoKathris.killFightIds, [7]);

  // Onyxia: 40-man raid had 2 mirrors -> deduped to 1 split; mjWk beats Bg6y (8 total boss fights vs 7)
  assert.equal(onyxia?.splitCount, 1);
  assert.equal(onyxia?.splits[0].duplicateCount, 2);
  assert.equal(onyxia?.splits[0].reportCode, 'mjWkZ4rXxyM6FBdK');

  // Dec 14 Barrow Deeps: wipe-only prog night
  const dec14 = selection.nights[1];
  assert.deepStrictEqual(dec14.bosses.map(b => b.encounterID), [3484, 3489]);
  assert.equal(dec14.bosses[0].zoneName, 'Barrow Deeps');
  assert.equal(dec14.bosses[0].splits[0].reportCode, 'MN4wjb3gmrVq2hnG');
  assert.equal(dec14.bosses[0].splits[0].completeness.pulls, 5);
  assert.equal(dec14.bosses[0].splits[0].completeness.kills, 0);
  assert.equal(dec14.bosses[0].splits[0].bestBossPercentage, 15);
});

test('buildDiscoverySelection: guild-less personal log wins when it has fuller coverage than guild-tagged logs', () => {
  const f = makeSampleFixtures();
  const selection = buildDiscoverySelection([
    f.mjWkZ4rXxyM6FBdK, // guild-tagged, 8 boss fights / 3 kills, 6 Kathris pulls
    f.Bg6ymtYJKHRQaTrw, // guild-tagged, 7 boss fights / 3 kills, 5 Kathris pulls
    f.RZWGBdhMTckxmJ6n, // personal (guild: null), 9 boss fights / 4 kills, 6 Kathris pulls + Sylvestris kill
  ]);

  const dec15 = selection.nights[0];
  const kathris = dec15.bosses.find(b => b.encounterID === 3346);
  assert.equal(kathris?.splitCount, 1, 'all 3 mirrors of Apple split should cluster together');
  assert.equal(kathris?.splits[0].duplicateCount, 3);
  assert.equal(
    kathris?.splits[0].reportCode,
    'RZWGBdhMTckxmJ6n',
    'personal log with 9 report boss fights / 4 kills must beat guild log with 8 / 3 when boss pulls tie',
  );
  assert.equal(kathris?.splits[0].guild, null);

  // Verify completeness tie-breaker: when all counts match exactly, guild-tagged report beats personal
  const guildScore = computeCompleteness({ pulls: 6, kills: 1, reportBossFights: 8, reportBossKills: 3, isGuildReport: true });
  const personalTie = computeCompleteness({ pulls: 6, kills: 1, reportBossFights: 8, reportBossKills: 3, isGuildReport: false });
  const personalFuller = computeCompleteness({ pulls: 6, kills: 1, reportBossFights: 9, reportBossKills: 4, isGuildReport: false });
  assert.ok(guildScore.score > personalTie.score, 'guild-tagged wins exact tie');
  assert.ok(personalFuller.score > guildScore.score, 'fuller personal log beats guild-tagged');
});

test('buildDiscoverySelection: output is strictly deterministic regardless of input order', () => {
  const f = makeSampleFixtures();
  const orderA = [f.mjWkZ4rXxyM6FBdK, f.PRT2pzhZwrkVFMYg, f.Bg6ymtYJKHRQaTrw, f.MN4wjb3gmrVq2hnG, f.RZWGBdhMTckxmJ6n];
  const orderB = [f.RZWGBdhMTckxmJ6n, f.MN4wjb3gmrVq2hnG, f.Bg6ymtYJKHRQaTrw, f.PRT2pzhZwrkVFMYg, f.mjWkZ4rXxyM6FBdK];

  const a = buildDiscoverySelection(orderA);
  const b = buildDiscoverySelection(orderB);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
});

test('discoverReports: unions recentReports across seeded raiders on forever host, writes discovery.json, and reuses WCL disk cache', async (t) => {
  const stateDir = makeTempDir(t, 't8-state-');
  const cacheDir = makeTempDir(t, 't8-wcl-cache-');
  const f = makeSampleFixtures();

  const recentByChar: Record<number, string[]> = {
    114351226: ['mjWkZ4rXxyM6FBdK', 'Bg6ymtYJKHRQaTrw'],
    113511284: ['PRT2pzhZwrkVFMYg', 'mjWkZ4rXxyM6FBdK', 'Bg6ymtYJKHRQaTrw'],
    113627379: ['MN4wjb3gmrVq2hnG', 'mjWkZ4rXxyM6FBdK', 'Bg6ymtYJKHRQaTrw'],
  };

  let dbSpent = 0;
  let appSpent = 0;
  const gqlCalls: Array<{ url: string; op: string; vars: Record<string, unknown> }> = [];

  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith('/oauth/token')) {
      return jsonResponse({ access_token: 'mock-tok', token_type: 'Bearer', expires_in: 3600 });
    }
    const body = JSON.parse(String(init?.body ?? '{}'));
    const query = String(body.query ?? '');
    const vars = (body.variables ?? {}) as Record<string, unknown>;

    if (query.includes('CharacterRecentReports')) {
      const charId = Number(vars.id);
      gqlCalls.push({ url, op: 'CharacterRecentReports', vars });
      dbSpent += 1;
      appSpent += 1.4;
      const codes = recentByChar[charId] ?? [];
      return jsonResponse({
        data: {
          characterData: {
            character: {
              id: charId,
              name: `Char${charId}`,
              recentReports: {
                data: codes.map(code => ({
                  code,
                  title: f[code].title,
                  startTime: f[code].startTime,
                  endTime: f[code].endTime,
                  zone: f[code].zone,
                  guild: f[code].guild,
                  owner: f[code].owner,
                })),
              },
            },
          },
          rateLimitData: {
            pointsSpentThisHour: Number(appSpent.toFixed(2)),
            limitPerHour: 1000,
            pointsResetIn: 3500,
            databasePointsSpentThisHour: dbSpent,
            databaseLimitPerHour: 250,
          },
        },
      });
    }

    if (query.includes('ReportDiscoverySummary')) {
      const code = String(vars.code);
      gqlCalls.push({ url, op: 'ReportDiscoverySummary', vars });
      appSpent += 1.03;
      return jsonResponse({
        data: {
          reportData: { report: f[code] ?? null },
          rateLimitData: {
            pointsSpentThisHour: Number(appSpent.toFixed(2)),
            limitPerHour: 1000,
            pointsResetIn: 3500,
            databasePointsSpentThisHour: dbSpent,
            databaseLimitPerHour: 250,
          },
        },
      });
    }

    throw new Error(`unexpected query: ${query}`);
  };

  const wcl = new WCLService('id', 'secret', { instance: 'forever', cacheDir, fetch: mockFetch });
  const result = await discoverReports(wcl, { stateDir });

  // Verify forever endpoint + exact call counts (3 chars + 4 unique reports = 7 GraphQL calls)
  assert.ok(gqlCalls.every(c => c.url === 'https://forever.warcraftlogs.com/api/v2/client'));
  assert.equal(gqlCalls.filter(c => c.op === 'CharacterRecentReports').length, 3);
  assert.equal(gqlCalls.filter(c => c.op === 'ReportDiscoverySummary').length, 4);

  assert.equal(result.mode, 'union');
  assert.equal(result.instance, 'forever');
  assert.deepStrictEqual(result.discoveredReportCodes, [
    'Bg6ymtYJKHRQaTrw',
    'MN4wjb3gmrVq2hnG',
    'PRT2pzhZwrkVFMYg',
    'mjWkZ4rXxyM6FBdK',
  ]);
  assert.equal(result.rateLimit?.databasePointsSpent, 3);
  assert.equal(result.rateLimit?.databaseLimit, 250);

  // Persisted discovery.json matches returned object
  const savedFile = artifactPath(stateDir, ARTIFACTS.discovery);
  assert.ok(fs.existsSync(savedFile));
  const saved = JSON.parse(fs.readFileSync(savedFile, 'utf8'));
  assert.deepStrictEqual(saved, result);

  // Re-running with the same cacheDir hits 0 network calls (disk cache skips already-cached responses)
  const callsBeforeSecondRun = gqlCalls.length;
  const second = await discoverReports(wcl, { stateDir });
  assert.equal(gqlCalls.length, callsBeforeSecondRun, 'second run must be served entirely from WCL disk cache');
  assert.deepStrictEqual(second.nights, result.nights);
});

test('discoverReports: manual --report override skips character polling (0 DB points) and selects that report directly', async (t) => {
  const stateDir = makeTempDir(t, 't8-manual-');
  const cacheDir = makeTempDir(t, 't8-manual-cache-');
  const f = makeSampleFixtures();

  const gqlOps: string[] = [];
  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith('/oauth/token')) {
      return jsonResponse({ access_token: 'mock-tok', token_type: 'Bearer', expires_in: 3600 });
    }
    const body = JSON.parse(String(init?.body ?? '{}'));
    const query = String(body.query ?? '');
    const vars = (body.variables ?? {}) as Record<string, unknown>;
    if (query.includes('CharacterRecentReports')) {
      gqlOps.push('CharacterRecentReports');
      throw new Error('manual --report override must not poll character.recentReports');
    }
    if (query.includes('ReportDiscoverySummary')) {
      gqlOps.push(`ReportDiscoverySummary:${vars.code}`);
      return jsonResponse({
        data: {
          reportData: { report: f[String(vars.code)] ?? null },
          rateLimitData: {
            pointsSpentThisHour: 1.03,
            limitPerHour: 1000,
            pointsResetIn: 3500,
            databasePointsSpentThisHour: 0,
            databaseLimitPerHour: 250,
          },
        },
      });
    }
    throw new Error(`unexpected query: ${query}`);
  };

  const wcl = new WCLService('id', 'secret', { instance: 'forever', cacheDir, fetch: mockFetch });
  const result = await discoverReports(wcl, { stateDir, reportCode: 'PRT2pzhZwrkVFMYg' });

  assert.deepStrictEqual(gqlOps, ['ReportDiscoverySummary:PRT2pzhZwrkVFMYg']);
  assert.equal(result.mode, 'manual');
  assert.equal(result.overrideReportCode, 'PRT2pzhZwrkVFMYg');
  assert.deepStrictEqual(result.discoveredReportCodes, ['PRT2pzhZwrkVFMYg']);
  assert.equal(result.rateLimit?.databasePointsSpent, 0);
  assert.equal(result.nights.length, 1);
  assert.deepStrictEqual(result.nights[0].bosses.map(b => b.encounterID), [3337, 3341, 3346]);
});

test('discoverReports: night filter restricts output nights to the requested date', () => {
  const f = makeSampleFixtures();
  const selection = buildDiscoverySelection(
    [f.mjWkZ4rXxyM6FBdK, f.PRT2pzhZwrkVFMYg, f.MN4wjb3gmrVq2hnG],
    { night: '2026-12-14' },
  );
  assert.equal(selection.nightFilter, '2026-12-14');
  assert.equal(selection.nights.length, 1);
  assert.equal(selection.nights[0].night, '2026-12-14');
  assert.deepStrictEqual(selection.nights[0].bosses.map(b => b.encounterID), [3484, 3489]);
});

test('CLI dispatches discover, raiders list, and raiders add with validated options', () => {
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
    discover: (opts) => { calls.push(['discover', opts]); },
    extract: () => {},
    raidersList: (opts) => { calls.push(['raidersList', opts]); },
    raidersAdd: (opts) => { calls.push(['raidersAdd', opts]); },
    improve: () => {},
  };
  const makeProg = () => {
    const p = createProgram(handlers);
    const apply = (cmd: ReturnType<typeof createProgram>) => {
      cmd.exitOverride();
      for (const sub of cmd.commands) apply(sub);
    };
    apply(p);
    return p;
  };

  makeProg().parse(['discover', '-r', 'mjWkZ4rXxyM6FBdK', '-n', '2026-12-15', '--limit', '10', '--no-cache'], { from: 'user' });
  assert.equal(calls[0][0], 'discover');
  assert.equal(calls[0][1].report, 'mjWkZ4rXxyM6FBdK');
  assert.equal(calls[0][1].night, '2026-12-15');
  assert.equal(calls[0][1].limit, 10);
  assert.equal(calls[0][1].cache, false);
  assert.equal(calls[0][1].instance, 'forever');

  makeProg().parse(['raiders', 'list', '--state', '/tmp/s'], { from: 'user' });
  assert.equal(calls[1][0], 'raidersList');
  assert.equal(calls[1][1].state, '/tmp/s');

  makeProg().parse(['raiders', 'add', '--id', '114351226', '--name', 'Apple Pi', '--class', 'Paladin', '--spec', 'Protection'], { from: 'user' });
  assert.equal(calls[2][0], 'raidersAdd');
  assert.equal(calls[2][1].id, 114351226);
  assert.equal(calls[2][1].name, 'Apple Pi');
  assert.equal(calls[2][1].class, 'Paladin');
  assert.equal(calls[2][1].spec, 'Protection');

  // T20: raiders add --name without --id (name-only)
  makeProg().parse(['raiders', 'add', '--name', 'Ragorog Deathweaver', '--class', 'Hunter', '--spec', 'Marksmanship'], { from: 'user' });
  assert.equal(calls[3][0], 'raidersAdd');
  assert.equal(calls[3][1].id, undefined);
  assert.equal(calls[3][1].name, 'Ragorog Deathweaver');
  assert.equal(calls[3][1].class, 'Hunter');
  assert.equal(calls[3][1].spec, 'Marksmanship');

  assert.throws(
    () => makeProg().parse(['raiders', 'add', '--id', 'not-an-int', '--name', 'Bad'], { from: 'user' }),
    /must be an integer/,
  );
});

test('T20: live CLI handlers raidersAdd (without --id) and raidersList persist and display name-only raiders cleanly', async (t) => {
  const dir = makeTempDir(t, 't20-cli-live-');
  const prevExit = process.exitCode;
  process.exitCode = undefined;

  const logs: string[] = [];
  const origLog = console.log;
  console.log = (...args: unknown[]) => { logs.push(args.map(String).join(' ')); };
  try {
    await liveHandlers.raidersAdd({ state: dir, name: 'Shadow Guildie', class: 'Priest', spec: 'Shadow' });
    await liveHandlers.raidersList({ state: dir });
  } finally {
    console.log = origLog;
  }
  assert.notEqual(process.exitCode, 1);
  process.exitCode = prevExit;

  assert.ok(logs.some(l => /Added raider Shadow Guildie \(name-only\)/.test(l)), 'raidersAdd must log name-only label');
  assert.ok(logs.some(l => /\(name-only\)\s+Shadow Guildie \(Priest\/Shadow\)/.test(l)), 'raidersList must display name-only entries cleanly');
  assert.ok(logs.some(l => /\(name-only\)\s+Ragorog Deathweaver \(Hunter\)/.test(l)), 'raidersList must display seeded Ragorog Deathweaver');
  const loaded = loadRaiders(dir);
  assert.equal(loaded.find(r => r.name === 'Shadow Guildie')?.id, undefined);
});
