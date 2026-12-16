/**
 * Unit tests for per-fight WCL extraction (src/performance/extract.ts) — Issue #80 (T9).
 *
 * All tests use fixture-based mock fetch responses modeled on real T7 live
 * forever.warcraftlogs.com payloads (mjWkZ4rXxyM6FBdK #44 Kathris the Haunted).
 * No live network calls or WCL credentials are used.
 */
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import WCLService, { WCLServiceError } from '../../src/services/wcl.ts';
import {
  WELL_FED_XP_BOOST_SPELL_ID,
  WCL_CLASS_ID_TO_NAME,
  buildBatchEnchantQuery,
  buildBatchEncounterBracketQuery,
  classifyConsumableCast,
  classifyPrePullAuras,
  deriveRaidNight,
  extractFight,
  lookupRankingEntry,
  matchFightBracketRank,
  parseGearSlots,
  parseReportRankings,
  resolveCombatantSpecName,
  resolveWclClassName,
} from '../../src/performance/extract.ts';
import { buildSnapshotsFromExtraction } from '../../src/performance/snapshot-store.ts';
import { scoreSnapshots } from '../../src/performance/scoring.ts';

function makeTempCache(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wcl-extract-unit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

interface RecordedCall {
  url: string;
  query?: string;
  variables?: Record<string, unknown>;
}

/** Build a 19-slot raw WCL CombatantInfo gear array with overrides by slot index. */
function makeRawGear(overrides: Record<number, Record<string, unknown>>): Array<Record<string, unknown>> {
  const slots: Array<Record<string, unknown>> = [];
  for (let i = 0; i < 19; i++) {
    slots.push({
      id: 0,
      itemLevel: 0,
      ...(overrides[i] ?? {}),
    });
  }
  return slots;
}

/**
 * Fixture server modeled on mjWkZ4rXxyM6FBdK #44 (Kathris the Haunted, 20m Hyjal Summit).
 * Simulates realistic rateLimitData increments (app pts + DB pts) per GraphQL query.
 */
function makeExtractionMockFetch(opts: {
  kill?: boolean;
  rankingsEmpty?: boolean;
  rankingsError?: boolean;
  paginateCasts?: boolean;
} = {}): { fetchImpl: typeof fetch; calls: RecordedCall[] } {
  const {
    kill = true,
    rankingsEmpty = false,
    rankingsError = false,
    paginateCasts = true,
  } = opts;

  const calls: RecordedCall[] = [];
  let appPoints = 50.0;
  let dbPoints = 6;

  // Report start: 2026-12-16T01:30:00Z => 2026-12-15 20:30 EST
  const reportStartTime = Date.parse('2026-12-16T01:30:00Z');
  const fightStart = 100_000;
  const fightEnd = 322_000; // 222s

  const rl = (appDelta: number, dbDelta = 0) => {
    appPoints = Math.round((appPoints + appDelta) * 100) / 100;
    dbPoints += dbDelta;
    return {
      pointsSpentThisHour: appPoints,
      limitPerHour: 1000,
      pointsResetIn: 2400,
      databasePointsSpentThisHour: dbPoints,
      databaseLimitPerHour: 250,
    };
  };

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith('/oauth/token')) {
      calls.push({ url });
      return jsonResponse({ access_token: 'mock-forever-token', token_type: 'Bearer', expires_in: 3600 });
    }

    const body = JSON.parse(String(init?.body ?? '{}'));
    const query = String(body.query ?? '');
    const variables = (body.variables ?? {}) as Record<string, any>;
    calls.push({ url, query, variables });

    if (query.includes('ExtractReportProbe')) {
      if (variables.code === 'MISSING') {
        return jsonResponse({ data: { reportData: { report: null }, rateLimitData: rl(1) } });
      }
      return jsonResponse({
        data: {
          reportData: {
            report: {
              code: variables.code,
              title: 'ony + summit',
              startTime: reportStartTime,
              endTime: reportStartTime + 3_600_000,
              zone: { id: 3001, name: "Onyxia's Lair" },
              fights: [
                {
                  id: 44,
                  name: 'Kathris the Haunted',
                  startTime: fightStart,
                  endTime: fightEnd,
                  encounterID: 3346,
                  kill,
                  difficulty: 3,
                  size: 20,
                  bossPercentage: kill ? 0 : 18.4,
                  fightPercentage: kill ? 0 : 18.4,
                  lastPhase: 1,
                },
              ],
              masterData: {
                actors: [
                  { id: 1, name: 'Kathris the Haunted', type: 'NPC', subType: 'Boss', petOwner: null },
                  { id: 45, name: 'Myso Happy', type: 'Player', subType: 'Druid', petOwner: null },
                  { id: 18, name: 'Apple Pi', type: 'Player', subType: 'Paladin', petOwner: null },
                  { id: 9, name: 'Albinoelf Achromas', type: 'Player', subType: 'Priest', petOwner: null },
                ],
                abilities: [
                  { gameID: 1251932, name: 'Major Spellblasting Potion' },
                  { gameID: 1251940, name: 'Major Frenzy Potion' },
                  { gameID: 16666, name: 'Demonic Rune' },
                  { gameID: 4941, name: 'Stoneshield Potion' },
                  { gameID: 11732, name: 'Major Healthstone' },
                  { gameID: 4064, name: 'Rough Copper Bomb' },
                  { gameID: 20925, name: 'Holy Shield' },
                  { gameID: 25368, name: 'Mind Blast' },
                  { gameID: 1289433, name: 'Shadow Vent' },
                  { gameID: 1289440, name: 'Fractured Soul' },
                ],
              },
            },
          },
          rateLimitData: rl(2, 0),
        },
      });
    }

    if (query.includes('ExtractEvents')) {
      const dt = variables.dataType;
      if (dt === 'CombatantInfo') {
        return jsonResponse({
          data: {
            reportData: {
              report: {
                events: {
                  data: [
                    // Myso Happy (Druid): missing several enchants, has XP boost ONLY (no real combat food), dies later
                    {
                      type: 'combatantinfo',
                      timestamp: fightStart,
                      sourceID: 45,
                      gear: makeRawGear({
                        0: { id: 287019, itemLevel: 53 },
                        1: { id: 275736, itemLevel: 61 },
                        2: { id: 12082, itemLevel: 58 },
                        4: { id: 15064, itemLevel: 55, permanentEnchant: 8490 },
                        5: { id: 226789, itemLevel: 65 },
                        6: { id: 15065, itemLevel: 57, permanentEnchant: 8490 },
                        7: { id: 280078, itemLevel: 57, permanentEnchant: 8490 },
                        8: { id: 226788, itemLevel: 60 },
                        9: { id: 226787, itemLevel: 58 },
                        14: { id: 272411, itemLevel: 62 },
                        15: { id: 12969, itemLevel: 60, temporaryEnchant: 1643 },
                      }),
                      auras: [
                        { source: 45, ability: WELL_FED_XP_BOOST_SPELL_ID, stacks: 1, name: 'Well Fed XP Boost' },
                        { source: 45, ability: 17538, stacks: 1, name: 'Elixir of the Mongoose' },
                      ],
                    },
                    // Apple Pi (Paladin tank): Flask of the Titans + Forever combat food + Frost Oil + Neck/Core enchants
                    {
                      type: 'combatantinfo',
                      timestamp: fightStart,
                      sourceID: 18,
                      gear: makeRawGear({
                        0: { id: 278417, itemLevel: 65, permanentEnchant: 2545 },
                        1: { id: 22340, itemLevel: 63, permanentEnchant: 8218 },
                        4: { id: 13944, itemLevel: 62, permanentEnchant: 1891 },
                        6: { id: 252486, itemLevel: 61, permanentEnchant: 8491 },
                        7: { id: 13967, itemLevel: 61, permanentEnchant: 911 },
                        8: { id: 227017, itemLevel: 65, permanentEnchant: 927 },
                        9: { id: 227022, itemLevel: 55, permanentEnchant: 931 },
                        14: { id: 272411, itemLevel: 65, permanentEnchant: 904 },
                        15: { id: 12969, itemLevel: 63, permanentEnchant: 1900, temporaryEnchant: 26 },
                        16: { id: 227000, itemLevel: 63, permanentEnchant: 929 },
                      }),
                      auras: [
                        { source: 18, ability: 17626, stacks: 1, name: 'Flask of the Titans' },
                        { source: 18, ability: WELL_FED_XP_BOOST_SPELL_ID, stacks: 1, name: 'Well Fed XP Boost' },
                        { source: 18, ability: 1249523, stacks: 1, name: 'Well Fed' },
                        { source: 18, ability: 17038, stacks: 1, name: 'Winterfall Firewater' },
                      ],
                    },
                    // Albinoelf Achromas (Priest): Supreme Power + Wizard Oil + Forever combat food
                    {
                      type: 'combatantinfo',
                      timestamp: fightStart,
                      sourceID: 9,
                      gear: makeRawGear({
                        4: { id: 14136, itemLevel: 62, permanentEnchant: 8485 },
                        15: { id: 19356, itemLevel: 65, permanentEnchant: 8217, temporaryEnchant: 2627 },
                      }),
                      auras: [
                        { source: 9, ability: 17628, stacks: 1, name: 'Supreme Power' },
                        { source: 9, ability: WELL_FED_XP_BOOST_SPELL_ID, stacks: 1, name: 'Well Fed XP Boost' },
                        { source: 9, ability: 1248422, stacks: 1, name: 'Well Fed' },
                        { source: 9, ability: 17539, stacks: 1, name: 'Greater Arcane Elixir' },
                      ],
                    },
                  ],
                  nextPageTimestamp: null,
                },
              },
            },
            rateLimitData: rl(1, 0),
          },
        });
      }

      if (dt === 'Casts') {
        if (paginateCasts && variables.start === fightStart) {
          return jsonResponse({
            data: {
              reportData: {
                report: {
                  events: {
                    data: [
                      { type: 'cast', timestamp: fightStart + 5_500, sourceID: 18, abilityGameID: 4941 },
                      { type: 'cast', timestamp: fightStart + 8_000, sourceID: 18, abilityGameID: 20925 },
                      { type: 'cast', timestamp: fightStart + 29_800, sourceID: 9, abilityGameID: 16666 },
                      { type: 'cast', timestamp: fightStart + 35_000, sourceID: 9, abilityGameID: 25368 },
                    ],
                    nextPageTimestamp: fightStart + 100_000,
                  },
                },
              },
              rateLimitData: rl(1, 0),
            },
          });
        }
        return jsonResponse({
          data: {
            reportData: {
              report: {
                events: {
                  data: [
                    { type: 'cast', timestamp: fightStart + 144_700, sourceID: 18, abilityGameID: 4064 },
                    { type: 'cast', timestamp: fightStart + 183_400, sourceID: 9, abilityGameID: 1251932 },
                    { type: 'cast', timestamp: fightStart + 195_000, sourceID: 9, abilityGameID: 25368 },
                    { type: 'cast', timestamp: fightStart + 200_300, sourceID: 45, abilityGameID: 11732 },
                  ],
                  nextPageTimestamp: null,
                },
              },
            },
            rateLimitData: rl(1, 0),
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
                    {
                      type: 'death',
                      timestamp: fightStart + 126_600,
                      targetID: 45,
                      killerID: 1,
                      killingAbilityGameID: 1289440,
                      overkill: 1420,
                    },
                  ],
                  nextPageTimestamp: null,
                },
              },
            },
            rateLimitData: rl(1, 0),
          },
        });
      }

      if (dt === 'Debuffs') {
        return jsonResponse({
          data: {
            reportData: {
              report: {
                events: {
                  data: [
                    { type: 'applydebuff', timestamp: fightStart + 20_000, targetID: 45, abilityGameID: 1289433 },
                    { type: 'applydebuff', timestamp: fightStart + 60_000, targetID: 45, abilityGameID: 1289433 },
                    { type: 'applydebuff', timestamp: fightStart + 40_000, targetID: 18, abilityGameID: 1289433 },
                  ],
                  nextPageTimestamp: null,
                },
              },
            },
            rateLimitData: rl(1, 0),
          },
        });
      }
    }

    if (query.includes('ExtractTable')) {
      const dt = variables.dataType;
      const host = variables.hostility;
      if (dt === 'Debuffs' && host === 'Enemies') {
        return jsonResponse({
          data: {
            reportData: {
              report: {
                table: {
                  data: {
                    auras: [
                      { guid: 1311680, name: 'Curse of the Elements', totalUses: 1, totalUptime: 220_849 },
                      { guid: 15258, name: 'Shadow Weaving', totalUses: 90, totalUptime: 221_380 },
                    ],
                  },
                },
              },
            },
            rateLimitData: rl(1, 0),
          },
        });
      }
      if (dt === 'Buffs' && host === 'Friendlies') {
        return jsonResponse({
          data: {
            reportData: {
              report: {
                table: {
                  data: {
                    auras: [
                      { guid: 25898, name: 'Greater Blessing of Kings', totalUses: 20, totalUptime: 222_000 },
                    ],
                  },
                },
              },
            },
            rateLimitData: rl(1, 0),
          },
        });
      }
      if (dt === 'Debuffs' && host === 'Friendlies') {
        return jsonResponse({
          data: {
            reportData: {
              report: {
                table: {
                  data: {
                    auras: [
                      { guid: 1289433, name: 'Shadow Vent', totalUses: 41, totalUptime: 24_139 },
                    ],
                  },
                },
              },
            },
            rateLimitData: rl(1, 0),
          },
        });
      }
    }

    if (query.includes('BatchEnchants')) {
      const names: Record<number, string> = {
        26: 'Frost Oil',
        904: 'Agility +5',
        911: 'Minor Speed',
        927: 'Strength +7',
        929: 'Stamina +7',
        931: 'Haste +1%',
        1643: 'Sharpened +8',
        1891: 'All Stats +4',
        1900: 'Crusader',
        2545: 'Haste +1%',
        2627: 'Wizard Oil',
        8217: 'Revelation',
        8218: '+6 Spell Power',
        8485: 'Spell Power +4 and Armor +24',
        8490: 'Stamina +5 and Armor +40',
        8491: 'Attack Power +10 and Armor +40',
      };
      const gd: Record<string, { id: number; name: string }> = {};
      for (const [idStr, name] of Object.entries(names)) {
        if (query.includes(`e_${idStr}:`)) {
          gd[`e_${idStr}`] = { id: Number(idStr), name };
        }
      }
      return jsonResponse({
        data: {
          gameData: gd,
          rateLimitData: rl(1, 0),
        },
      });
    }

    if (query.includes('ExtractReportRankings')) {
      if (rankingsError) {
        return jsonResponse({
          data: null,
          errors: [{ message: 'Rankings temporarily unavailable' }],
          rateLimitData: rl(1, 0),
        });
      }
      if (rankingsEmpty) {
        return jsonResponse({
          data: {
            reportData: { report: { rankings: { data: [] } } },
            rateLimitData: rl(1, 0),
          },
        });
      }
      if (variables.playerMetric === 'hps') {
        return jsonResponse({
          data: {
            reportData: {
              report: {
                rankings: {
                  data: [{
                    fightID: 44,
                    roles: {
                      healers: {
                        characters: [
                          { id: 114000009, name: 'Albinoelf Achromas', class: 'Priest', spec: 'Holy', amount: 412.8, rankPercent: 89, bracketPercent: 92 },
                        ],
                      },
                    },
                  }],
                },
              },
            },
            rateLimitData: rl(1, 1),
          },
        });
      }
      return jsonResponse({
        data: {
          reportData: {
            report: {
              rankings: {
                data: [{
                  fightID: 44,
                  roles: {
                    tanks: {
                      characters: [
                        { id: 114351226, name: 'Apple Pi', class: 'Paladin', spec: 'Protection', amount: 245.6, rankPercent: 84, bracketPercent: 88 },
                      ],
                    },
                    dps: {
                      characters: [
                        { id: 114000045, name: 'Myso Happy', class: 'Druid', spec: 'Feral', amount: 618.4, rankPercent: 62, bracketPercent: 71 },
                        { id: 114000009, name: 'Albinoelf Achromas', class: 'Priest', spec: 'Shadow', amount: 742.1, rankPercent: 93, bracketPercent: 95 },
                      ],
                    },
                  },
                }],
              },
            },
          },
          rateLimitData: rl(1, 1),
        },
      });
    }

    throw new Error(`Unexpected GraphQL query in test: ${query.slice(0, 120)}`);
  };

  return { fetchImpl, calls };
}

test('extractFight: extracts gear, enchants, auras, paginated casts, consumables, debuffs, deaths, rankings, and cost ledger', async (t) => {
  const cacheDir = makeTempCache(t);
  const { fetchImpl, calls } = makeExtractionMockFetch({ kill: true, paginateCasts: true });
  const wcl = new WCLService('test-id', 'test-secret', {
    instance: 'forever',
    cacheDir,
    fetch: fetchImpl,
  });

  const res = await extractFight(wcl, 'mjWkZ4rXxyM6FBdK', 44, {
    now: () => '2026-12-16T18:00:00.000Z',
  });

  assert.equal(res.instance, 'forever');
  assert.equal(res.raidNight, '2026-12-15'); // 2026-12-16T01:30Z -> 2026-12-15 EST
  assert.equal(res.fight.encounterId, 3346);
  assert.equal(res.fight.encounterName, 'Kathris the Haunted');
  assert.equal(res.fight.durationSec, 222);
  assert.equal(res.raiders.length, 3);

  // Sorted deterministically by sourceID (9, 18, 45)
  assert.deepEqual(res.raiders.map(r => r.sourceID), [9, 18, 45]);

  // Verify Albinoelf (sourceID 9): Supreme Power + Wizard Oil + combat food + Demonic Rune + Major Spellblasting Potion + DPS parse
  const albino = res.raiders[0];
  assert.equal(albino.name, 'Albinoelf Achromas');
  assert.equal(albino.className, 'Priest');
  assert.equal(albino.specName, 'Shadow');
  assert.equal(albino.derived.detectedFlaskAuras.length, 1);
  assert.equal(albino.derived.detectedFlaskAuras[0].abilityId, 17628);
  assert.equal(albino.derived.detectedFoodAuras.length, 1);
  assert.equal(albino.derived.detectedFoodAuras[0].abilityId, 1248422);
  assert.equal(albino.derived.hasWellFedXpBoostOnly, false);
  assert.equal(albino.derived.detectedElixirAuras.length, 1);
  assert.equal(albino.facts.totalCasts, 4); // across 2 cast pages
  assert.equal(albino.facts.consumableCasts.length, 2);
  assert.deepEqual(albino.facts.consumableCasts.map(c => [c.abilityId, c.category]), [
    [16666, 'rune'],
    [1251932, 'potion'],
  ]);
  assert.equal(albino.parse.dps?.amount, 742.1);
  assert.equal(albino.parse.dps?.rankPercent, 93);
  assert.equal(albino.facts.gear[15].permanentEnchantName, 'Revelation');
  assert.equal(albino.facts.gear[15].temporaryEnchantName, 'Wizard Oil');
  assert.deepEqual(albino.facts.gear[15].gems, []); // No gems in Forever

  // Verify Apple Pi (sourceID 18): all equipped slots enchanted, Frost Oil, Stoneshield + Rough Copper Bomb
  const apple = res.raiders[1];
  assert.equal(apple.name, 'Apple Pi');
  assert.equal(apple.characterId, 114351226);
  assert.deepEqual(apple.derived.unenchantedEquippedSlots, []);
  assert.equal(apple.derived.permanentEnchantCount, 10);
  assert.equal(apple.facts.gear[1].permanentEnchantName, '+6 Spell Power'); // Forever Neck enchant
  assert.equal(apple.derived.weaponTemporaryEnchants[0].enchantName, 'Frost Oil');
  assert.deepEqual(apple.facts.consumableCasts.map(c => c.category), ['potion', 'explosive']);
  assert.ok(!apple.derived.rawFlags.includes('NO_FLASK_AURA'));
  assert.ok(!apple.derived.rawFlags.includes('NO_FOOD_AURA'));
  assert.ok(!apple.derived.rawFlags.includes('HAD_DEATH'));

  // Verify Myso Happy (sourceID 45): XP Boost ONLY excluded from combat food, unenchanted slots listed factually, death captured
  const myso = res.raiders[2];
  assert.equal(myso.name, 'Myso Happy');
  assert.equal(myso.derived.hasWellFedXpBoostOnly, true);
  assert.equal(myso.derived.detectedFoodAuras.length, 0);
  assert.ok(myso.derived.rawFlags.includes('WELL_FED_XP_BOOST_ONLY'));
  assert.ok(myso.derived.rawFlags.includes('NO_FOOD_AURA'));
  assert.ok(myso.derived.rawFlags.includes('NO_FLASK_AURA'));
  assert.ok(myso.derived.rawFlags.includes('HAD_DEATH'));
  assert.equal(myso.facts.deaths.length, 1);
  assert.equal(myso.facts.deaths[0].tSec, 126.6);
  assert.equal(myso.facts.deaths[0].killerName, 'Kathris the Haunted');
  assert.equal(myso.facts.deaths[0].killingAbilityName, 'Fractured Soul');
  assert.equal(myso.facts.deaths[0].overkill, 1420);
  assert.deepEqual(myso.facts.debuffsTaken, [{ abilityId: 1289433, name: 'Shadow Vent', applications: 2 }]);
  assert.deepEqual(myso.facts.consumableCasts.map(c => c.category), ['healthstone']);

  // Boss & friendly buff/debuff tables
  assert.equal(res.bossDebuffs.length, 2);
  assert.equal(res.bossDebuffs[0].name, 'Shadow Weaving');
  assert.equal(res.bossDebuffs[0].uptimePct, 99.7);
  assert.equal(res.bossDebuffs[1].name, 'Curse of the Elements');
  assert.equal(res.friendlyBuffs[0].name, 'Greater Blessing of Kings');
  assert.equal(res.friendlyDebuffs[0].name, 'Shadow Vent');

  // Verify report.rankings was used (NEVER characterRankings)
  assert.equal(res.rankingsAvailable, true);
  assert.ok(!calls.some(c => (c.query ?? '').includes('characterRankings')));
  assert.equal(calls.filter(c => (c.query ?? '').includes('ExtractReportRankings')).length, 1);

  // Verify cost ledger
  assert.ok(res.costLedger.totalQueries >= 9);
  assert.equal(res.costLedger.cacheHits, 0);
  assert.equal(res.costLedger.liveQueries, res.costLedger.totalQueries);
  assert.ok(res.costLedger.totalAppPointsDelta > 0);
  assert.equal(res.costLedger.totalDbPointsDelta, 1); // only report.rankings used 1 DB pt
  assert.equal(res.costLedger.rateLimitAfter?.databaseLimit, 250);

  // Second extraction on same fight: 100% disk cache hit, 0 new HTTP calls, 0 API points spent!
  const fetchCountBefore = calls.length;
  const cachedRes = await extractFight(wcl, 'mjWkZ4rXxyM6FBdK', 44, {
    now: () => '2026-12-16T18:05:00.000Z',
  });
  assert.equal(calls.length, fetchCountBefore);
  assert.equal(cachedRes.costLedger.liveQueries, 0);
  assert.equal(cachedRes.costLedger.cacheHits, cachedRes.costLedger.totalQueries);
  assert.equal(cachedRes.costLedger.totalAppPointsDelta, 0);
  assert.equal(cachedRes.costLedger.totalDbPointsDelta, 0);
  assert.deepEqual(cachedRes.raiders, res.raiders);
});

test('extractFight: skips report.rankings on wipes and degrades cleanly on rankings errors', async (t) => {
  const cacheDir1 = makeTempCache(t);
  const { fetchImpl: wipeFetch, calls: wipeCalls } = makeExtractionMockFetch({ kill: false, paginateCasts: false });
  const wcl1 = new WCLService('id', 'secret', { instance: 'forever', cacheDir: cacheDir1, fetch: wipeFetch });

  const wipeRes = await extractFight(wcl1, 'WIPECODE1', 44);
  assert.equal(wipeRes.fight.kill, false);
  assert.equal(wipeRes.rankingsAvailable, false);
  assert.match(wipeRes.rankingsNote, /Skipped on wipe/i);
  assert.equal(wipeCalls.filter(c => (c.query ?? '').includes('ExtractReportRankings')).length, 0);
  assert.equal(wipeRes.costLedger.totalDbPointsDelta, 0);

  // Rankings GraphQL error degrades gracefully without failing extraction
  const cacheDir2 = makeTempCache(t);
  const { fetchImpl: errFetch } = makeExtractionMockFetch({ kill: true, rankingsError: true, paginateCasts: false });
  const wcl2 = new WCLService('id', 'secret', { instance: 'forever', cacheDir: cacheDir2, fetch: errFetch });
  const errRes = await extractFight(wcl2, 'ERRRANK1', 44);
  assert.equal(errRes.rankingsAvailable, false);
  assert.match(errRes.rankingsNote, /degraded cleanly/i);
  assert.equal(errRes.raiders.length, 3);
  assert.equal(errRes.raiders[0].parse.dps, null);
});

test('extractFight: supports optional healer HPS rankings lane', async (t) => {
  const cacheDir = makeTempCache(t);
  const { fetchImpl } = makeExtractionMockFetch({ kill: true, paginateCasts: false });
  const wcl = new WCLService('id', 'secret', { instance: 'forever', cacheDir, fetch: fetchImpl });

  const res = await extractFight(wcl, 'HPSCODE1', 44, { includeHealerRankings: true });
  const priest = res.raiders.find(r => r.name === 'Albinoelf Achromas');
  assert.equal(priest?.parse.hps?.amount, 412.8);
  assert.equal(priest?.parse.hps?.rankPercent, 89);
});

test('extractFight: throws typed NOT_FOUND for missing report or missing fight', async (t) => {
  const cacheDir = makeTempCache(t);
  const { fetchImpl } = makeExtractionMockFetch({ paginateCasts: false });
  const wcl = new WCLService('id', 'secret', { instance: 'forever', cacheDir, fetch: fetchImpl });

  await assert.rejects(
    () => extractFight(wcl, 'MISSING', 44),
    (err: unknown) => err instanceof WCLServiceError && err.code === 'NOT_FOUND',
  );
  await assert.rejects(
    () => extractFight(wcl, 'mjWkZ4rXxyM6FBdK', 999),
    (err: unknown) => err instanceof WCLServiceError && err.code === 'NOT_FOUND',
  );
});

test('pure helpers: gear parsing, aura classification, consumable detection, batch enchant query determinism, raid night TZ', () => {
  // Batch enchant query sorts and deduplicates IDs so disk cache keys are deterministic
  const q1 = buildBatchEnchantQuery([8218, 26, 8218, 1900, 0, -1]);
  const q2 = buildBatchEnchantQuery([1900, 8218, 26]);
  assert.equal(q1, q2);
  assert.ok(q1.indexOf('e_26:') < q1.indexOf('e_1900:'));
  assert.ok(q1.indexOf('e_1900:') < q1.indexOf('e_8218:'));

  // parseGearSlots handles string numeric IDs, empty slots, and optional gems
  const slots = parseGearSlots(
    [{ id: '278417', itemLevel: '65', permanentEnchant: '2545', gems: [] }],
    { 2545: 'Haste +1%' },
  );
  assert.equal(slots.length, 19);
  assert.equal(slots[0].slotName, 'Head');
  assert.equal(slots[0].equipped, true);
  assert.equal(slots[0].itemLevel, 65);
  assert.equal(slots[0].permanentEnchantName, 'Haste +1%');
  assert.equal(slots[1].equipped, false);
  assert.equal(slots[1].permanentEnchant, null);

  // classifyPrePullAuras excludes 1243969 XP boost and catches new patch Flasks by name heuristic
  const classified = classifyPrePullAuras([
    { abilityId: WELL_FED_XP_BOOST_SPELL_ID, name: 'Well Fed XP Boost', stacks: 1, sourceId: 1 },
    { abilityId: 999999, name: 'Flask of Natural Precision', stacks: 1, sourceId: 1 },
    { abilityId: 888888, name: 'Elixir of the Phalanx', stacks: 1, sourceId: 1 },
  ]);
  assert.equal(classified.hasWellFedXpBoostOnly, true);
  assert.equal(classified.detectedFoodAuras.length, 0);
  assert.equal(classified.detectedFlaskAuras[0].matchedBy, 'name-heuristic');
  assert.equal(classified.detectedElixirAuras[0].matchedBy, 'name-heuristic');

  // classifyConsumableCast: known IDs vs name heuristic vs non-consumable (poisons must not false-match potion!)
  assert.deepEqual(classifyConsumableCast(1251932, 'Major Spellblasting Potion'), { category: 'potion', matchedBy: 'id' });
  assert.deepEqual(classifyConsumableCast(999001, 'Future Phase Mana Potion'), { category: 'potion', matchedBy: 'name-heuristic' });
  assert.equal(classifyConsumableCast(2842, 'Deadly Poison IV'), null);

  // deriveRaidNight: late-night EST stays on previous calendar date vs UTC
  assert.equal(deriveRaidNight(Date.parse('2026-12-16T03:00:00Z'), 'America/New_York'), '2026-12-15');
  assert.equal(deriveRaidNight(Date.parse('2026-12-16T03:00:00Z'), 'UTC'), '2026-12-16');
});

test('extractFight: cost ledger reports exact per-query deltas on warm WCLService and skips optional debuff/enchant calls when disabled', async (t) => {
  const cacheDir = makeTempCache(t);
  const { fetchImpl, calls } = makeExtractionMockFetch({ kill: true, paginateCasts: false });
  const wcl = new WCLService('id', 'secret', { instance: 'forever', cacheDir, fetch: fetchImpl });

  // Warm the service (simulating T8 discovery having already populated rateLimit)
  await extractFight(wcl, 'WARMREPORT1', 44, {
    includeFriendlyDebuffEvents: false,
    resolveEnchantNames: false,
    includeRankings: false,
  });

  // Extract a second distinct report on the same warm WCLService so query #1 has a known baseline
  const res2 = await extractFight(wcl, 'WARMREPORT2', 44, {
    includeFriendlyDebuffEvents: false,
    resolveEnchantNames: false,
    includeRankings: false,
  });

  // Every query has a non-null exact appPointsDelta and 0 DB points spent
  assert.equal(res2.costLedger.entries.length, 7); // probe + CombatantInfo + Casts + 3 tables + Deaths
  assert.ok(res2.costLedger.entries.every(e => e.appPointsDelta !== null && e.appPointsDelta > 0));
  assert.equal(res2.costLedger.totalAppPointsDelta, 8); // 2 (probe) + 6 * 1
  assert.equal(res2.costLedger.totalDbPointsDelta, 0);
  assert.equal(res2.costLedger.entries[0].label, 'report.probe(fights+masterData)');
  assert.equal(res2.costLedger.entries[0].appPointsDelta, 2);
  assert.equal(calls.filter(c => (c.query ?? '').includes('BatchEnchants')).length, 0);
  assert.equal(calls.filter(c => (c.query ?? '').includes('ExtractReportRankings')).length, 0);
});

test('T14: extractFight populates bracketPercent via batched encounterRankings(byBracket:true), caches on disk, and drives SOFT performance points in scoreSnapshots', async (t) => {
  const cacheDir = makeTempCache(t);
  const calls: RecordedCall[] = [];
  let appPoints = 100.0;
  let dbPoints = 10;

  const reportStartTime = Date.parse('2026-12-16T01:30:00Z');
  const fightStart = 100_000;
  const fightEnd = 322_000;
  const fightStartEpoch = reportStartTime + fightStart;

  const rl = (appDelta: number, dbDelta = 0) => {
    appPoints = Math.round((appPoints + appDelta) * 100) / 100;
    dbPoints += dbDelta;
    return {
      pointsSpentThisHour: appPoints,
      limitPerHour: 1000,
      pointsResetIn: 2400,
      databasePointsSpentThisHour: dbPoints,
      databaseLimitPerHour: 250,
    };
  };

  // Live Forever shape: report.rankings omits bracketPercent (carries rankPercent + bracketData only).
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith('/oauth/token')) {
      calls.push({ url });
      return jsonResponse({ access_token: 'mock-tok', token_type: 'Bearer', expires_in: 3600 });
    }
    const body = JSON.parse(String(init?.body ?? '{}'));
    const query = String(body.query ?? '');
    const variables = (body.variables ?? {}) as Record<string, any>;
    calls.push({ url, query, variables });

    if (query.includes('ExtractReportProbe')) {
      return jsonResponse({
        data: {
          reportData: {
            report: {
              code: variables.code,
              title: 'ony + summit',
              startTime: reportStartTime,
              endTime: reportStartTime + 3_600_000,
              zone: { id: 3001, name: "Onyxia's Lair" },
              rankedCharacters: [
                { id: 114351226, name: 'Apple Pi' },
                { id: 113627379, name: 'Thunder Mage' },
                { id: 113750878, name: 'Vahn Swiftdr' },
                { id: 114000099, name: 'Unranked Alt' },
              ],
              fights: [{
                id: 44,
                name: 'Kathris the Haunted',
                startTime: fightStart,
                endTime: fightEnd,
                encounterID: 3346,
                kill: true,
                difficulty: 3,
                size: 20,
                bossPercentage: 0,
                fightPercentage: 0,
                lastPhase: 1,
              }],
              masterData: {
                actors: [
                  { id: 18, name: 'Apple Pi', type: 'Player', subType: 'Paladin', petOwner: null },
                  { id: 21, name: 'Thunder Mage', type: 'Player', subType: 'Mage', petOwner: null },
                  { id: 22, name: 'Vahn Swiftdr', type: 'Player', subType: 'Druid', petOwner: null },
                  { id: 23, name: 'Unranked Alt', type: 'Player', subType: 'Warrior', petOwner: null },
                ],
                abilities: [],
              },
            },
          },
          rateLimitData: rl(2, 0),
        },
      });
    }

    if (query.includes('ExtractEvents')) {
      if (variables.dataType === 'CombatantInfo') {
        const enchantedGear = makeRawGear({
          4: { id: 13944, itemLevel: 62, permanentEnchant: 1891 },
          15: { id: 12969, itemLevel: 63, permanentEnchant: 1900, temporaryEnchant: 26 },
        });
        return jsonResponse({
          data: {
            reportData: {
              report: {
                events: {
                  data: [
                    { type: 'combatantinfo', sourceID: 18, gear: enchantedGear, auras: [{ ability: 17626, name: 'Flask of the Titans' }, { ability: 1249523, name: 'Well Fed' }] },
                    { type: 'combatantinfo', sourceID: 21, gear: enchantedGear, auras: [{ ability: 17628, name: 'Supreme Power' }, { ability: 1249523, name: 'Well Fed' }] },
                    { type: 'combatantinfo', sourceID: 22, gear: enchantedGear, auras: [{ ability: 17627, name: 'Distilled Wisdom' }, { ability: 1249523, name: 'Well Fed' }] },
                    { type: 'combatantinfo', sourceID: 23, gear: enchantedGear, auras: [{ ability: 1249523, name: 'Well Fed' }] },
                  ],
                  nextPageTimestamp: null,
                },
              },
            },
            rateLimitData: rl(1, 0),
          },
        });
      }
      return jsonResponse({
        data: { reportData: { report: { events: { data: [], nextPageTimestamp: null } } }, rateLimitData: rl(1, 0) },
      });
    }

    if (query.includes('ExtractTable')) {
      return jsonResponse({
        data: { reportData: { report: { table: { data: { auras: [] } } } }, rateLimitData: rl(1, 0) },
      });
    }

    if (query.includes('BatchEnchants')) {
      return jsonResponse({
        data: {
          gameData: {
            e_26: { id: 26, name: 'Frost Oil' },
            e_1891: { id: 1891, name: 'All Stats +4' },
            e_1900: { id: 1900, name: 'Crusader' },
          },
          rateLimitData: rl(1, 0),
        },
      });
    }

    if (query.includes('ExtractReportRankings')) {
      // Exact live WCL Forever shape: NO bracketPercent field!
      return jsonResponse({
        data: {
          reportData: {
            report: {
              rankings: {
                data: [{
                  fightID: 44,
                  roles: {
                    tanks: {
                      characters: [{ id: 114351226, name: 'Apple Pi', class: 'Paladin', spec: 'Protection', amount: 256.01, bracketData: 59, bracket: 0, rankPercent: 42 }],
                    },
                    healers: {
                      characters: [{ id: 113750878, name: 'Vahn Swiftdr', class: 'Druid', spec: 'Restoration', amount: 8.97, bracketData: 62, bracket: 0, rankPercent: 26 }],
                    },
                    dps: {
                      characters: [{ id: 113627379, name: 'Thunder Mage', class: 'Mage', spec: 'Arcane', amount: 570.58, bracketData: 62, bracket: 0, rankPercent: 61 }],
                    },
                  },
                }],
              },
            },
          },
          rateLimitData: rl(1, 0),
        },
      });
    }

    if (query.includes('BatchEncounterBracketRankings')) {
      if (query.includes('metric: hps')) {
        return jsonResponse({
          data: {
            characterData: {
              c_113750878: {
                id: 113750878,
                name: 'Vahn Swiftdr',
                encounterRankings: {
                  metric: 'hps',
                  ranks: [{
                    rankPercent: 74.52,
                    amount: 412.8,
                    spec: 'Restoration',
                    report: { code: 'mjWkZ4rXxyM6FBdK', fightID: 44 },
                    startTime: fightStartEpoch,
                  }],
                },
              },
            },
            rateLimitData: rl(3, 3),
          },
        });
      }
      return jsonResponse({
        data: {
          characterData: {
            c_114351226: {
              id: 114351226,
              name: 'Apple Pi',
              encounterRankings: {
                metric: 'dps',
                ranks: [{
                  rankPercent: 42.59035168519984,
                  amount: 256.01,
                  spec: 'Protection',
                  report: { code: 'mjWkZ4rXxyM6FBdK', fightID: 44 },
                  startTime: fightStartEpoch,
                }],
              },
            },
            c_113627379: {
              id: 113627379,
              name: 'Thunder Mage',
              encounterRankings: {
                metric: 'dps',
                // Indexed under mirror report code with same startTime (+4s)
                ranks: [{
                  rankPercent: 31.755,
                  amount: 570.58,
                  spec: 'Arcane',
                  report: { code: 'Bg6ymtYJKHRQaTrw', fightID: 41 },
                  startTime: fightStartEpoch + 4_000,
                }],
              },
            },
            c_114000099: {
              id: 114000099,
              name: 'Unranked Alt',
              encounterRankings: { metric: 'dps', ranks: [] },
            },
          },
          rateLimitData: rl(5.01, 5),
        },
      });
    }

    throw new Error(`Unexpected query: ${query}`);
  };

  const wcl = new WCLService('id', 'secret', { instance: 'forever', cacheDir, fetch: fetchImpl });
  const extraction = await extractFight(wcl, 'mjWkZ4rXxyM6FBdK', 44, {
    includeFriendlyDebuffEvents: false,
  });

  // Verify batched queries fired: 1 DPS batch (3 non-healers) + 1 HPS batch (1 healer)
  const bracketCalls = calls.filter(c => (c.query ?? '').includes('BatchEncounterBracketRankings'));
  assert.equal(bracketCalls.length, 2);
  assert.match(extraction.rankingsNote, /byBracket matched 3\/4/);
  assert.equal(extraction.costLedger.totalDbPointsDelta, 8); // 5 (dps batch) + 3 (hps batch)

  const apple = extraction.raiders.find(r => r.name === 'Apple Pi')!;
  const thunder = extraction.raiders.find(r => r.name === 'Thunder Mage')!;
  const vahn = extraction.raiders.find(r => r.name === 'Vahn Swiftdr')!;
  const alt = extraction.raiders.find(r => r.name === 'Unranked Alt')!;

  assert.equal(apple.parse.dps?.bracketPercent, 42.6);
  assert.equal(thunder.parse.dps?.bracketPercent, 31.8); // matched via mirror timestamp
  assert.equal(vahn.parse.hps?.bracketPercent, 74.5); // healer uses HPS bracket parse!
  assert.equal(vahn.parse.hps?.amount, 412.8);
  assert.equal(alt.parse.dps, null); // fallback null when WCL returns no ranks

  // Snapshots -> scoring: verify metrics.bracketPercent populates and drives SOFT performance points
  const snapshots = buildSnapshotsFromExtraction(extraction);
  const appleSnap = snapshots.find(s => s.raider.name === 'Apple Pi')!;
  const thunderSnap = snapshots.find(s => s.raider.name === 'Thunder Mage')!;
  const vahnSnap = snapshots.find(s => s.raider.name === 'Vahn Swiftdr')!;
  const altSnap = snapshots.find(s => s.raider.name === 'Unranked Alt')!;

  assert.equal(appleSnap.metrics.bracketPercent, 42.6);
  assert.equal(thunderSnap.metrics.bracketPercent, 31.8);
  assert.equal(vahnSnap.metrics.bracketPercent, 74.5);
  assert.equal(vahnSnap.metrics.hps, 412.8);
  assert.equal(altSnap.metrics.bracketPercent, null);

  const report = scoreSnapshots(snapshots);
  const appleCard = report.raiders.find(r => r.raiderName === 'Apple Pi')!;
  const thunderCard = report.raiders.find(r => r.raiderName === 'Thunder Mage')!;
  const vahnCard = report.raiders.find(r => r.raiderName === 'Vahn Swiftdr')!;
  const altCard = report.raiders.find(r => r.raiderName === 'Unranked Alt')!;

  // Below 50% target -> SOFT Performance point emitted
  assert.equal(appleCard.ilvlAvgParse, 42.6);
  assert.ok(appleCard.softPoints.some(p => p.flagId === 'BELOW_ILVL_PARSE_TARGET' && p.category === 'Performance' && p.severity === 'SOFT'));
  assert.equal(thunderCard.ilvlAvgParse, 31.8);
  assert.ok(thunderCard.softPoints.some(p => p.flagId === 'BELOW_ILVL_PARSE_TARGET'));

  // Healer at 74.5% (>= 50%) -> NO BELOW_ILVL_PARSE_TARGET
  assert.equal(vahnCard.ilvlAvgParse, 74.5);
  assert.ok(!vahnCard.softPoints.some(p => p.flagId === 'BELOW_ILVL_PARSE_TARGET'));

  // Unranked alt -> null parse, NO false BELOW_ILVL_PARSE_TARGET
  assert.equal(altCard.ilvlAvgParse, null);
  assert.ok(!altCard.softPoints.some(p => p.flagId === 'BELOW_ILVL_PARSE_TARGET'));

  // Re-extraction hits 100% disk cache: 0 new fetch calls, 0 DB pts spent!
  const beforeCached = calls.length;
  const cachedRes = await extractFight(wcl, 'mjWkZ4rXxyM6FBdK', 44, {
    includeFriendlyDebuffEvents: false,
  });
  assert.equal(calls.length, beforeCached);
  assert.equal(cachedRes.costLedger.liveQueries, 0);
  assert.equal(cachedRes.costLedger.totalDbPointsDelta, 0);
});

test('T14: matchFightBracketRank and buildBatchEncounterBracketQuery handle exact match, mirror fallback, stale kills, and graceful errors', async (t) => {
  // Deterministic sorted query
  const q1 = buildBatchEncounterBracketQuery([114351226, 113627379, 114351226], 3346, 'dps');
  const q2 = buildBatchEncounterBracketQuery([113627379, 114351226], 3346, 'dps');
  assert.equal(q1, q2);
  assert.ok(q1.indexOf('c_113627379:') < q1.indexOf('c_114351226:'));
  assert.match(q1, /encounterRankings\(encounterID: 3346, byBracket: true, metric: dps\)/);

  const fightEpoch = 1_797_391_811_108;
  // Exact match preferred over closer-or-other mirror
  const exact = matchFightBracketRank(
    {
      ranks: [
        { rankPercent: 80.1, spec: 'Protection', report: { code: 'OTHER', fightID: 12 }, startTime: fightEpoch + 1_000 },
        { rankPercent: 42.59, spec: 'Protection', amount: 256.01, report: { code: 'mjWkZ4rXxyM6FBdK', fightID: 44 }, startTime: fightEpoch },
      ],
    },
    { reportCode: 'mjWkZ4rXxyM6FBdK', fightId: 44, fightStartEpochMs: fightEpoch },
  );
  assert.deepEqual(exact, { bracketPercent: 42.6, specName: 'Protection', amount: 256, matchedBy: 'exact-fight' });

  // Different week (> 60s away) returns null — never attaches stale parse
  const stale = matchFightBracketRank(
    {
      ranks: [
        { rankPercent: 95.0, spec: 'Protection', report: { code: 'LASTWEEK', fightID: 10 }, startTime: fightEpoch - 7 * 86_400_000 },
      ],
    },
    { reportCode: 'mjWkZ4rXxyM6FBdK', fightId: 44, fightStartEpochMs: fightEpoch },
  );
  assert.equal(stale, null);

  // includeBracketParses: false skips bracket query even when report.rankings lacks bracketPercent
  const cacheDir = makeTempCache(t);
  const { fetchImpl, calls } = makeExtractionMockFetch({ kill: true, paginateCasts: false });
  const wcl = new WCLService('id', 'secret', { instance: 'forever', cacheDir, fetch: fetchImpl });
  const skipped = await extractFight(wcl, 'NOBRACKET1', 44, {
    includeBracketParses: false,
    includeFriendlyDebuffEvents: false,
  });
  assert.equal(calls.filter(c => (c.query ?? '').includes('BatchEncounterBracketRankings')).length, 0);
  assert.match(skipped.rankingsNote, /byBracket skipped/);
});

test('T15: parseReportRankings captures class+spec+role across all buckets, resolves WCL classIDs, and handles realm suffixes', () => {
  const rankings = parseReportRankings({
    data: [{
      fightID: 44,
      roles: {
        tanks: {
          characters: [
            { id: 114351226, name: 'Apple Pi', class: 'Paladin', spec: 'Protection', amount: 245.6, rankPercent: 84, bracketPercent: 88 },
            { id: 114000010, name: 'Bear Tank', class: 'Druid', spec: 'Feral', amount: 210.0, rankPercent: 70, bracketPercent: 75 },
          ],
        },
        healers: {
          characters: [
            { id: 114000009, name: 'Albinoelf Achromas-Normal', classID: 7, spec: 'Holy', amount: 412.8, rankPercent: 89, bracketPercent: 92 },
          ],
        },
        dps: {
          characters: [
            { id: 114000045, name: 'Myso Happy', class: 'Druid', spec: 'Balance', amount: 618.4, rankPercent: 62, bracketPercent: 71 },
            // Duplicate appearance in dps should NOT downgrade Bear Tank from tank role or erase class/spec
            { id: 114000010, name: 'Bear Tank', amount: 210.0, rankPercent: 70, bracketPercent: 75 },
          ],
        },
      },
    }],
  }, 'dps');

  const myso = lookupRankingEntry(rankings, 'Myso Happy');
  assert.equal(myso?.className, 'Druid');
  assert.equal(myso?.specName, 'Balance');
  assert.equal(myso?.role, 'dps');

  const apple = lookupRankingEntry(rankings, 'Apple Pi');
  assert.equal(apple?.className, 'Paladin');
  assert.equal(apple?.specName, 'Protection');
  assert.equal(apple?.role, 'tank');

  const bear = lookupRankingEntry(rankings, 'Bear Tank');
  assert.equal(bear?.className, 'Druid');
  assert.equal(bear?.specName, 'Feral');
  assert.equal(bear?.role, 'tank', 'tank role must not be downgraded by duplicate dps entry');

  // Realm suffix matching + numeric classID resolution
  const healer = lookupRankingEntry(rankings, 'Albinoelf Achromas');
  assert.equal(healer?.className, 'Priest');
  assert.equal(healer?.specName, 'Holy');
  assert.equal(healer?.role, 'healer');

  // Complete Forever classID mapping verification
  assert.equal(WCL_CLASS_ID_TO_NAME[2], 'Druid');
  assert.equal(WCL_CLASS_ID_TO_NAME[4], 'Mage');
  assert.equal(WCL_CLASS_ID_TO_NAME[6], 'Paladin');
  assert.equal(WCL_CLASS_ID_TO_NAME[11], 'Warrior');
  assert.equal(resolveWclClassName('6'), 'Paladin');
  assert.equal(resolveWclClassName('Unknown'), null);

  // CombatantInfo Classic 3-tree talent fallback (and ignores retail node IDs > 71)
  assert.equal(resolveCombatantSpecName({ talents: [{ id: 31 }, { id: 0 }, { id: 20 }] }, 'Druid'), 'Balance');
  assert.equal(resolveCombatantSpecName({ talents: [{ id: 12000 }, { id: 12001 }, { id: 12002 }] }, 'Druid'), null);
});

test('T15: extractFight populates class+spec+role from rankings even when actor subType is Unknown/numeric, eliminating REVIEW in scoring', async (t) => {
  const cacheDir = makeTempCache(t);
  const { fetchImpl: baseFetch } = makeExtractionMockFetch({ kill: true, paginateCasts: false });

  // Wrap mock fetch to simulate partial/missing actor.subType and realistic rankings with class+spec for all raiders
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!url.endsWith('/oauth/token')) {
      const body = JSON.parse(String(init?.body ?? '{}'));
      const query = String(body.query ?? '');
      if (query.includes('ExtractReportProbe')) {
        const res = await baseFetch(input, init);
        const json = await res.json();
        // Simulate missing / numeric classID subType in masterData.actors
        json.data.reportData.report.masterData.actors = [
          { id: 1, name: 'Kathris the Haunted', type: 'NPC', subType: 'Boss', petOwner: null },
          { id: 45, name: 'Myso Happy', type: 'Player', subType: 'Unknown', petOwner: null },
          { id: 18, name: 'Apple Pi', type: 'Player', subType: '6', petOwner: null },
          { id: 9, name: 'Albinoelf Achromas', type: 'Player', subType: 'Unknown', petOwner: null },
        ];
        return jsonResponse(json);
      }
      if (query.includes('ExtractReportRankings')) {
        return jsonResponse({
          data: {
            reportData: {
              report: {
                rankings: {
                  data: [{
                    fightID: 44,
                    roles: {
                      tanks: {
                        characters: [
                          { id: 114351226, name: 'Apple Pi', class: 'Paladin', spec: 'Protection', amount: 245.6, rankPercent: 84, bracketPercent: 88 },
                        ],
                      },
                      healers: {
                        characters: [
                          { id: 114000009, name: 'Albinoelf Achromas', class: 'Priest', spec: 'Holy', amount: 412.8, rankPercent: 89, bracketPercent: 92 },
                        ],
                      },
                      dps: {
                        characters: [
                          { id: 114000045, name: 'Myso Happy', class: 'Druid', spec: 'Balance', amount: 618.4, rankPercent: 62, bracketPercent: 71 },
                        ],
                      },
                    },
                  }],
                },
              },
            },
          },
        });
      }
    }
    return baseFetch(input, init);
  };

  const wcl = new WCLService('test-id', 'test-secret', { instance: 'forever', cacheDir, fetch: fetchImpl });
  const extraction = await extractFight(wcl, 'T15TEST01', 44, { includeBracketParses: false });

  const myso = extraction.raiders.find(r => r.name === 'Myso Happy');
  const apple = extraction.raiders.find(r => r.name === 'Apple Pi');
  const albino = extraction.raiders.find(r => r.name === 'Albinoelf Achromas');

  assert.equal(myso?.className, 'Druid');
  assert.equal(myso?.specName, 'Balance');
  assert.equal(myso?.role, 'dps');

  assert.equal(apple?.className, 'Paladin');
  assert.equal(apple?.specName, 'Protection');
  assert.equal(apple?.role, 'tank');

  assert.equal(albino?.className, 'Priest');
  assert.equal(albino?.specName, 'Holy');
  assert.equal(albino?.role, 'healer');

  // Snapshots carry className + specName + role, and scoring resolves per-spec standards with 0 REVIEW points
  const snaps = buildSnapshotsFromExtraction(extraction);
  assert.ok(snaps.every(s => s.raider.className !== 'Unknown' && s.raider.specName !== null));

  const report = scoreSnapshots(snaps);
  assert.equal(report.raiders.length, 3);
  for (const card of report.raiders) {
    assert.equal(card.flaggedForReview, false, `${card.raiderName} should resolve per-spec standard without REVIEW`);
    assert.equal(card.reviewPoints.length, 0);
  }
  const mysoCard = report.raiders.find(r => r.raiderName === 'Myso Happy');
  assert.equal(mysoCard?.classSpec, 'Druid / Balance');
  const albinoCard = report.raiders.find(r => r.raiderName === 'Albinoelf Achromas');
  assert.equal(albinoCard?.classSpec, 'Priest / Holy');
});
