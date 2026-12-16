/**
 * Unit tests for T17 (Issue #96): Unranked players — resolve spec from
 * `CombatantInfo.talentTree` (and `table(Summary)`), attempt by-name
 * `character.encounterRankings(byBracket: true)` parse lookup, and display
 * `— (unranked)` when truly rankless on WCL.
 *
 * Uses exact live-captured payload shapes from `forever.warcraftlogs.com`
 * report `mjWkZ4rXxyM6FBdK` fight 3 (Onyxia, 2026-12-15):
 *   - Ragorog Deathweaver (Hunter, unranked, specID 1485, talents [], 15 talentTree nodes = 51 ranks)
 *   - Lorien Windreaver (Hunter, ranked Marksmanship, 14 talentTree nodes = 51 ranks)
 *   - Ngn Hunt (Hunter, ranked Survival, 17 talentTree nodes = 51 ranks)
 */
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import WCLService from '../../src/services/wcl.ts';
import {
  TalentTreeSpecClassifier,
  classifyTalentTreeSpec,
} from '../../src/performance/talent-tree.ts';
import {
  buildBatchEncounterBracketByNameQuery,
  extractFight,
  parseSummaryTableSpecs,
  resolveCombatantSpecName,
} from '../../src/performance/extract.ts';
import { buildSnapshotsFromExtraction } from '../../src/performance/snapshot-store.ts';
import { scoreSnapshots } from '../../src/performance/scoring.ts';
import { renderRosterRows } from '../../src/performance/review-sheet-writer.ts';

function makeTempDir(t: TestContext, prefix = 't17-unranked-'): string {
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
// Live-captured talentTree fixtures from mjWkZ4rXxyM6FBdK fight 3 (Onyxia)
// ---------------------------------------------------------------------------

const RAGOROG_TALENT_TREE = [
  { id: 129621, rank: 5, nodeID: 104960 },
  { id: 129660, rank: 5, nodeID: 104996 },
  { id: 129661, rank: 1, nodeID: 104997 },
  { id: 129662, rank: 5, nodeID: 104998 },
  { id: 129663, rank: 2, nodeID: 104999 },
  { id: 129665, rank: 3, nodeID: 105001 },
  { id: 129666, rank: 5, nodeID: 105002 },
  { id: 129668, rank: 1, nodeID: 105004 },
  { id: 129669, rank: 2, nodeID: 105005 },
  { id: 129670, rank: 3, nodeID: 105006 },
  { id: 129671, rank: 1, nodeID: 105007 },
  { id: 129672, rank: 5, nodeID: 105008 },
  { id: 129673, rank: 5, nodeID: 105009 },
  { id: 129675, rank: 5, nodeID: 105011 },
  { id: 137868, rank: 3, nodeID: 110870 },
];

const LORIEN_MM_TALENT_TREE = [
  { id: 129666, rank: 5, nodeID: 105002 },
  { id: 129621, rank: 5, nodeID: 104960 },
  { id: 129636, rank: 2, nodeID: 104975 },
  { id: 129660, rank: 5, nodeID: 104996 },
  { id: 129661, rank: 1, nodeID: 104997 },
  { id: 129662, rank: 5, nodeID: 104998 },
  { id: 129663, rank: 2, nodeID: 104999 },
  { id: 129668, rank: 1, nodeID: 105004 },
  { id: 129669, rank: 2, nodeID: 105005 },
  { id: 129670, rank: 5, nodeID: 105006 },
  { id: 129672, rank: 5, nodeID: 105008 },
  { id: 129673, rank: 5, nodeID: 105009 },
  { id: 129675, rank: 5, nodeID: 105011 },
  { id: 137868, rank: 3, nodeID: 110870 },
];

const NGN_SURV_TALENT_TREE = [
  { id: 129630, rank: 5, nodeID: 104969 },
  { id: 129675, rank: 5, nodeID: 105011 },
  { id: 137852, rank: 1, nodeID: 110860 },
  { id: 137853, rank: 5, nodeID: 110861 },
  { id: 129621, rank: 5, nodeID: 104960 },
  { id: 129627, rank: 1, nodeID: 104966 },
  { id: 129636, rank: 2, nodeID: 104975 },
  { id: 129637, rank: 3, nodeID: 104976 },
  { id: 129645, rank: 1, nodeID: 104981 },
  { id: 129647, rank: 1, nodeID: 104983 },
  { id: 129649, rank: 2, nodeID: 104985 },
  { id: 129651, rank: 3, nodeID: 104987 },
  { id: 129655, rank: 2, nodeID: 104991 },
  { id: 129657, rank: 2, nodeID: 104993 },
  { id: 129659, rank: 3, nodeID: 104995 },
  { id: 129660, rank: 5, nodeID: 104996 },
  { id: 129672, rank: 5, nodeID: 105008 },
];

function makeEnchantedGear() {
  return Array.from({ length: 19 }, (_, idx) => {
    if (idx === 3 || idx === 16 || idx === 18) return { id: 0, itemLevel: 0 };
    const enchanted = [1, 4, 6, 7, 8, 9, 14, 15, 17].includes(idx);
    return {
      id: 25000 + idx,
      itemLevel: 61,
      permanentEnchant: enchanted ? 1891 : 0,
      temporaryEnchant: idx === 15 ? 2625 : 0,
    };
  });
}

// ---------------------------------------------------------------------------
// 1. TalentTreeSpecClassifier: live-calibrated & static seed
// ---------------------------------------------------------------------------

test('T17: TalentTreeSpecClassifier calibrated from ranked Hunters classifies Ragorog Deathweaver as Marksmanship (without seed)', () => {
  const res = classifyTalentTreeSpec('Hunter', RAGOROG_TALENT_TREE, {
    useSeed: false,
    labeledPeers: [
      { className: 'Hunter', specName: 'Marksmanship', talentTree: LORIEN_MM_TALENT_TREE },
      { className: 'Hunter', specName: 'Survival', talentTree: NGN_SURV_TALENT_TREE },
    ],
  });

  assert.ok(res, 'must classify Ragorog');
  assert.equal(res.specName, 'Marksmanship');
  assert.equal(res.source, 'calibrated');
  assert.ok(res.confidence >= 0.85, `expected high MM similarity, got ${res.confidence}`);
  assert.ok(res.scores.Marksmanship > res.scores.Survival + 0.5, `expected clear margin over Survival: ${JSON.stringify(res.scores)}`);

  // Safety check: if ONLY Marksmanship is observed (no seed), a Survival hunter must NOT be misclassified as MM
  const survVsMmOnly = classifyTalentTreeSpec('Hunter', NGN_SURV_TALENT_TREE, {
    useSeed: false,
    labeledPeers: [
      { className: 'Hunter', specName: 'Marksmanship', talentTree: LORIEN_MM_TALENT_TREE },
    ],
  });
  assert.equal(survVsMmOnly, null, 'must not falsely force a Survival tree onto a solo Marksmanship peer');
});

test('T17: resolveCombatantSpecName decodes Forever talentTree via static seed even with 0 ranked peers', () => {
  const ragorogCi = {
    sourceID: 1,
    specID: 1485,
    talents: [],
    talentTree: RAGOROG_TALENT_TREE,
  };
  assert.equal(resolveCombatantSpecName(ragorogCi, 'Hunter'), 'Marksmanship');

  const ngnCi = {
    sourceID: 47,
    specID: 1485,
    talents: [],
    talentTree: NGN_SURV_TALENT_TREE,
  };
  assert.equal(resolveCombatantSpecName(ngnCi, 'Hunter'), 'Survival');

  // Warrior Protection & Druid Feral live Forever nodeIDs
  const protWarrCi = {
    specID: 1491,
    talents: [],
    talentTree: [
      { rank: 5, nodeID: 105931 }, { rank: 5, nodeID: 105937 }, { rank: 5, nodeID: 105939 },
      { rank: 4, nodeID: 105957 }, { rank: 3, nodeID: 105961 }, { rank: 5, nodeID: 105962 },
      { rank: 5, nodeID: 105975 }, { rank: 5, nodeID: 105976 }, { rank: 3, nodeID: 110856 },
    ],
  };
  assert.equal(resolveCombatantSpecName(protWarrCi, 'Warrior'), 'Protection');

  const feralDruidCi = {
    specID: 1484,
    talents: [],
    talentTree: [
      { rank: 5, nodeID: 104922 }, { rank: 5, nodeID: 104938 }, { rank: 3, nodeID: 104940 },
      { rank: 3, nodeID: 104945 }, { rank: 3, nodeID: 104952 }, { rank: 5, nodeID: 104953 },
      { rank: 5, nodeID: 104958 },
    ],
  };
  assert.equal(resolveCombatantSpecName(feralDruidCi, 'Druid'), 'Feral');
});

// ---------------------------------------------------------------------------
// 2. parseSummaryTableSpecs & buildBatchEncounterBracketByNameQuery
// ---------------------------------------------------------------------------

test('T17: parseSummaryTableSpecs extracts spec, role, server, and region from live table(Summary) shape', () => {
  const liveSummary = {
    data: {
      composition: [
        {
          name: 'Ragorog Deathweaver',
          id: 1,
          guid: 9972054,
          type: 'Hunter',
          specs: [{ spec: 'Marksmanship', role: 'dps' }],
        },
      ],
      playerDetails: {
        tanks: [],
        healers: [],
        dps: [
          {
            name: 'Ragorog Deathweaver',
            id: 1,
            guid: 9972054,
            type: 'Hunter',
            server: 'Normal',
            region: 'US',
            icon: 'Hunter-Marksmanship',
            specs: ['Marksmanship'],
            combatantInfo: { talentTree: RAGOROG_TALENT_TREE },
          },
        ],
      },
    },
  };

  const parsed = parseSummaryTableSpecs(liveSummary);
  const rag = parsed.byActorId.get(1);
  assert.ok(rag);
  assert.equal(rag.name, 'Ragorog Deathweaver');
  assert.equal(rag.className, 'Hunter');
  assert.equal(rag.specName, 'Marksmanship');
  assert.equal(rag.role, 'dps');
  assert.equal(rag.server, 'Normal');
  assert.equal(rag.region, 'US');
  assert.equal(rag.gameId, 9972054);
});

test('T17: buildBatchEncounterBracketByNameQuery uses safe GraphQL variables for spaced names', () => {
  const built = buildBatchEncounterBracketByNameQuery(
    [{ name: 'Ragorog Deathweaver', serverSlug: 'normal', serverRegion: 'US' }],
    251084,
    'dps',
  );
  assert.match(built.query, /BatchEncounterBracketRankingsByName/);
  assert.match(built.query, /cn_0: character\(name: \$n0, serverSlug: \$s0, serverRegion: \$r0\)/);
  assert.match(built.query, /encounterRankings\(encounterID: 251084, byBracket: true, metric: dps\)/);
  assert.deepStrictEqual(built.variables, {
    n0: 'Ragorog Deathweaver',
    s0: 'normal',
    r0: 'US',
  });
});

// ---------------------------------------------------------------------------
// 3. End-to-end extractFight -> snapshot -> scoreSnapshots on Ragorog live shape
// ---------------------------------------------------------------------------

function makeOnyxiaMockFetch(opts: {
  byNameResponse?: unknown;
  includeSummary?: boolean;
}) {
  const queries: Array<{ op: string; vars: Record<string, unknown> }> = [];
  const REPORT_START = Date.parse('2026-12-16T00:48:00Z');
  const FIGHT_START = 906_729;
  const FIGHT_END = 1_444_385;
  const rl = {
    pointsSpentThisHour: 15,
    limitPerHour: 1000,
    pointsResetIn: 3400,
    databasePointsSpentThisHour: 10,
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

    if (query.includes('ExtractReportProbe')) {
      queries.push({ op: 'ExtractReportProbe', vars });
      return jsonResponse({
        data: {
          reportData: {
            report: {
              code: 'mjWkZ4rXxyM6FBdK',
              title: "DeC15 Ony + Apple's 20m",
              startTime: REPORT_START,
              endTime: REPORT_START + 3 * 3600_000,
              zone: { id: 3001, name: "Onyxia's Lair" },
              // Ragorog Deathweaver is absent from rankedCharacters (live behavior)
              rankedCharacters: [
                { id: 114351391, name: 'Lorien Windreaver', server: { slug: 'normal', region: { slug: 'US' } } },
                { id: 114351402, name: 'Ngn Hunt', server: { slug: 'normal', region: { slug: 'US' } } },
              ],
              fights: [
                { id: 3, name: 'Onyxia', encounterID: 251084, kill: true, size: 40, startTime: FIGHT_START, endTime: FIGHT_END, bossPercentage: 0 },
              ],
              masterData: {
                actors: [
                  { id: 1, gameID: 9972054, name: 'Ragorog Deathweaver', type: 'Player', subType: 'Hunter', server: 'Normal' },
                  { id: 37, gameID: 6579287, name: 'Lorien Windreaver', type: 'Player', subType: 'Hunter', server: 'Normal' },
                  { id: 47, gameID: 6784117, name: 'Ngn Hunt', type: 'Player', subType: 'Hunter', server: 'Normal' },
                ],
                abilities: [],
              },
            },
          },
          rateLimitData: rl,
        },
      });
    }

    if (query.includes('ExtractEvents')) {
      const dt = String(vars.dataType);
      queries.push({ op: `ExtractEvents:${dt}`, vars });
      if (dt === 'CombatantInfo') {
        const auras = [
          { ability: 1249520, name: 'Well Fed' },
          { ability: 17538, name: 'Elixir of the Mongoose' },
        ];
        return jsonResponse({
          data: {
            reportData: {
              report: {
                events: {
                  data: [
                    { type: 'combatantinfo', sourceID: 1, specID: 1485, talents: [], talentTree: RAGOROG_TALENT_TREE, gear: makeEnchantedGear(), auras },
                    { type: 'combatantinfo', sourceID: 37, specID: 1485, talents: [], talentTree: LORIEN_MM_TALENT_TREE, gear: makeEnchantedGear(), auras },
                    { type: 'combatantinfo', sourceID: 47, specID: 1485, talents: [], talentTree: NGN_SURV_TALENT_TREE, gear: makeEnchantedGear(), auras },
                  ],
                  nextPageTimestamp: null,
                },
              },
            },
            rateLimitData: rl,
          },
        });
      }
      return jsonResponse({
        data: { reportData: { report: { events: { data: [], nextPageTimestamp: null } } }, rateLimitData: rl },
      });
    }

    if (query.includes('BatchEnchants')) {
      queries.push({ op: 'BatchEnchants', vars });
      return jsonResponse({
        data: {
          gameData: {
            e_1891: { id: 1891, name: 'All Stats +4' },
            e_2625: { id: 2625, name: 'Lesser Mana Oil' },
          },
          rateLimitData: rl,
        },
      });
    }

    if (query.includes('ExtractTable')) {
      const dt = String(vars.dataType);
      queries.push({ op: `ExtractTable:${dt}`, vars });
      if (dt === 'Summary' && opts.includeSummary) {
        return jsonResponse({
          data: {
            reportData: {
              report: {
                table: {
                  data: {
                    composition: [
                      { name: 'Ragorog Deathweaver', id: 1, guid: 9972054, type: 'Hunter', specs: [{ spec: 'Marksmanship', role: 'dps' }] },
                      { name: 'Lorien Windreaver', id: 37, guid: 6579287, type: 'Hunter', specs: [{ spec: 'Marksmanship', role: 'dps' }] },
                      { name: 'Ngn Hunt', id: 47, guid: 6784117, type: 'Hunter', specs: [{ spec: 'Survival', role: 'dps' }] },
                    ],
                    playerDetails: {
                      tanks: [],
                      healers: [],
                      dps: [
                        { name: 'Ragorog Deathweaver', id: 1, guid: 9972054, type: 'Hunter', server: 'Normal', region: 'US', icon: 'Hunter-Marksmanship', specs: ['Marksmanship'], combatantInfo: { talentTree: RAGOROG_TALENT_TREE } },
                      ],
                    },
                  },
                },
              },
            },
            rateLimitData: rl,
          },
        });
      }
      return jsonResponse({
        data: { reportData: { report: { table: { data: { auras: [] } } } }, rateLimitData: rl },
      });
    }

    if (query.includes('ExtractReportRankings')) {
      queries.push({ op: 'ExtractReportRankings', vars });
      // Live shape: 2 of 3 Hunters ranked, Ragorog omitted
      return jsonResponse({
        data: {
          reportData: {
            report: {
              rankings: {
                data: [
                  {
                    fightID: 3,
                    roles: {
                      tanks: { characters: [] },
                      healers: { characters: [] },
                      dps: {
                        characters: [
                          { id: 114351391, name: 'Lorien Windreaver', class: 'Hunter', spec: 'Marksmanship', amount: 610, rankPercent: 82 },
                          { id: 114351402, name: 'Ngn Hunt', class: 'Hunter', spec: 'Survival', amount: 540, rankPercent: 62 },
                        ],
                      },
                    },
                  },
                ],
              },
            },
          },
          rateLimitData: rl,
        },
      });
    }

    if (query.includes('BatchEncounterBracketRankingsByName')) {
      queries.push({ op: 'BatchEncounterBracketRankingsByName', vars });
      return jsonResponse({
        data: {
          characterData: { cn_0: opts.byNameResponse ?? null },
          rateLimitData: rl,
        },
      });
    }

    if (query.includes('BatchEncounterBracketRankings')) {
      queries.push({ op: 'BatchEncounterBracketRankings', vars });
      return jsonResponse({
        data: {
          characterData: {
            c_114351391: {
              id: 114351391,
              name: 'Lorien Windreaver',
              encounterRankings: {
                ranks: [{ report: { code: 'mjWkZ4rXxyM6FBdK', fightID: 3 }, rankPercent: 84, spec: 'Marksmanship', amount: 610, startTime: REPORT_START + FIGHT_START }],
              },
            },
            c_114351402: {
              id: 114351402,
              name: 'Ngn Hunt',
              encounterRankings: {
                ranks: [{ report: { code: 'mjWkZ4rXxyM6FBdK', fightID: 3 }, rankPercent: 65, spec: 'Survival', amount: 540, startTime: REPORT_START + FIGHT_START }],
              },
            },
          },
          rateLimitData: rl,
        },
      });
    }

    throw new Error(`unexpected query: ${query}`);
  };

  return { fetchImpl, queries, REPORT_START, FIGHT_START };
}

test('T17: extractFight resolves unranked Ragorog -> Hunter / Marksmanship via talentTree alone and renders "— (unranked)" when WCL has no character record', async (t) => {
  const dir = makeTempDir(t);
  const { fetchImpl, queries } = makeOnyxiaMockFetch({ byNameResponse: null, includeSummary: false });
  const wcl = new WCLService('id', 'sec', { instance: 'forever', fetch: fetchImpl, cacheDir: path.join(dir, 'cache') });

  // Disable table(Summary) to prove pure talentTree calibration resolves Ragorog -> Marksmanship
  const extraction = await extractFight(wcl, 'mjWkZ4rXxyM6FBdK', 3, {
    useCache: false,
    includeSummaryFallback: false,
    talentTreeClassifier: new TalentTreeSpecClassifier({ useSeed: false }),
  });

  // Verify by-name encounterRankings lookup was attempted for Ragorog
  const byNameCall = queries.find(q => q.op === 'BatchEncounterBracketRankingsByName');
  assert.ok(byNameCall, 'must attempt character(name, serverSlug, serverRegion).encounterRankings(byBracket: true)');
  assert.equal(byNameCall.vars.n0, 'Ragorog Deathweaver');
  assert.equal(byNameCall.vars.s0, 'normal');
  assert.equal(byNameCall.vars.r0, 'US');

  const rag = extraction.raiders.find(r => r.name === 'Ragorog Deathweaver');
  assert.ok(rag);
  assert.equal(rag.className, 'Hunter');
  assert.equal(rag.specName, 'Marksmanship');
  assert.equal(rag.parse.dps, null);
  assert.ok(rag.derived.rawFlags.includes('UNRANKED_PLAYER'), 'must mark genuinely unranked kill player with UNRANKED_PLAYER');

  // Score snapshots & render Roster sheet
  const snaps = buildSnapshotsFromExtraction(extraction);
  const report = scoreSnapshots(snaps, { now: '2026-12-20' });

  const ragCard = report.raiders.find(r => r.raiderName === 'Ragorog Deathweaver');
  assert.ok(ragCard);
  assert.equal(ragCard.classSpec, 'Hunter / Marksmanship');
  assert.equal(ragCard.flaggedForReview, false, 'recognized Hunter/Marksmanship spec must NOT be flagged as unknown spec');
  assert.equal(ragCard.unranked, true);
  assert.equal(ragCard.ilvlAvgParse, null);
  assert.equal(ragCard.parseDisplay, '— (unranked)');
  assert.ok(
    !ragCard.softPoints.some(p => p.flagId === 'BELOW_ILVL_PARSE_TARGET'),
    'unranked player must not receive a false BELOW_ILVL_PARSE_TARGET penalty',
  );

  const rosterRows = renderRosterRows(report);
  const ragRow = rosterRows.find(row => row[0] === 'Ragorog Deathweaver');
  assert.ok(ragRow);
  assert.equal(ragRow[1], 'Hunter / Marksmanship');
  assert.equal(ragRow[4], '— (unranked)');
});

test('T17: extractFight recovers bracketPercent and characterId when by-name encounterRankings(byBracket:true) returns a mirror-report match', async (t) => {
  const dir = makeTempDir(t);
  const REPORT_START = Date.parse('2026-12-16T00:48:00Z');
  const FIGHT_START = 906_729;

  const { fetchImpl } = makeOnyxiaMockFetch({
    includeSummary: true,
    byNameResponse: {
      id: 114999999,
      name: 'Ragorog Deathweaver',
      encounterRankings: {
        ranks: [
          {
            // Mirror report code, same Onyxia kill timestamp (+4s skew)
            report: { code: 'RZWGBdhMTckxmJ6n', fightID: 1 },
            rankPercent: 74.2,
            spec: 'Marksmanship',
            amount: 562.4,
            startTime: REPORT_START + FIGHT_START + 4_000,
          },
        ],
      },
    },
  });
  const wcl = new WCLService('id', 'sec', { instance: 'forever', fetch: fetchImpl, cacheDir: path.join(dir, 'cache') });

  const extraction = await extractFight(wcl, 'mjWkZ4rXxyM6FBdK', 3, { useCache: false });
  const rag = extraction.raiders.find(r => r.name === 'Ragorog Deathweaver');
  assert.ok(rag);
  assert.equal(rag.className, 'Hunter');
  assert.equal(rag.specName, 'Marksmanship');
  assert.equal(rag.characterId, 114999999);
  assert.equal(rag.parse.dps?.bracketPercent, 74.2);
  assert.ok(!rag.derived.rawFlags.includes('UNRANKED_PLAYER'));

  const snaps = buildSnapshotsFromExtraction(extraction);
  const report = scoreSnapshots(snaps, { now: '2026-12-20' });
  const ragCard = report.raiders.find(r => r.raiderName === 'Ragorog Deathweaver');
  assert.ok(ragCard);
  assert.equal(ragCard.unranked, false);
  assert.equal(ragCard.ilvlAvgParse, 74.2);
  assert.equal(ragCard.parseDisplay, '74.2% (+24.2 vs 50%)');
});
