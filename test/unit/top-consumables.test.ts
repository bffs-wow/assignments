/**
 * Unit tests for T23 (Issue #107): Top-100 WCL consumable usage analyzer,
 * committed `src/data/forever-top-consumables.json` dataset, Wowhead T21
 * cross-referencing, quota-aware checkpoint resume, and `Top Consumables`
 * Google Sheets writer.
 */
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import WCLService from '../../src/services/wcl.ts';
import type { SheetsAdapter } from '../../src/services/google-sheets.ts';
import {
  CATEGORY_ORDER,
  FOREVER_28_SPECS,
  buildWowheadLookup,
  classifyTopParserAura,
  classifyTopParserCast,
  matchWowheadTier,
  runTopConsumablesAnalysis,
  selectReportFightsGreedy,
} from '../../src/performance/top-consumables.ts';
import type {
  TopConsumablesDataset,
  WowheadReferenceFile,
} from '../../src/performance/top-consumables.ts';
import {
  DEFAULT_TOP_CONSUMABLES_TAB,
  TopConsumablesSheetWriter,
  buildTopConsumablesRowData,
  renderTopConsumablesRows,
} from '../../src/performance/top-consumables-sheet-writer.ts';

function makeTempDir(t: TestContext, prefix = 't23-top-cons-'): string {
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
// 1. Committed dataset integrity check (src/data/forever-top-consumables.json)
// ---------------------------------------------------------------------------

test('T23: committed src/data/forever-top-consumables.json covers all 28 specs with valid empirical metrics', () => {
  const filePath = path.join(import.meta.dirname, '..', '..', 'src', 'data', 'forever-top-consumables.json');
  assert.ok(fs.existsSync(filePath), 'forever-top-consumables.json must exist in src/data');

  const dataset = JSON.parse(fs.readFileSync(filePath, 'utf8')) as TopConsumablesDataset;
  assert.ok(
    dataset.schemaVersion === '1.0.0' || dataset.schemaVersion === '2.0.0',
    `unexpected schemaVersion: ${dataset.schemaVersion}`,
  );
  assert.equal(dataset.instance, 'forever');
  assert.equal(dataset.totalSpecs, 28);
  assert.equal(dataset.specs.length, 28);
  assert.ok(dataset.totalParsesSampled >= 700, `expected >= 700 sampled parses, got ${dataset.totalParsesSampled}`);
  assert.ok(dataset.uniqueReportFightsQueried >= 300);

  for (const spec of dataset.specs) {
    assert.ok(spec.parsesSampled >= 25, `${spec.className} ${spec.specName} (${spec.role}) sampled ${spec.parsesSampled} < 25`);
    for (const cat of CATEGORY_ORDER) {
      const cov = spec.categoryCoverage[cat];
      assert.ok(cov.pct >= 0 && cov.pct <= 100);
      assert.ok(cov.count >= 0 && cov.count <= spec.parsesSampled);
      for (const item of spec.itemsByCategory[cat] ?? []) {
        assert.ok(item.pct >= 0 && item.pct <= 100);
        assert.ok(item.count > 0 && item.count <= spec.parsesSampled);
        assert.ok(item.name.trim().length > 0);
      }
    }
  }

  // Verify deterministic sheet rendering produces description header + shifted table header across all 28 specs
  const { descriptionRows, tableHeaderRowIndex, header, rows, meta } = buildTopConsumablesRowData(dataset, { minUsagePct: 4 });
  assert.equal(descriptionRows.length, 6, 'description block should occupy rows 1..6 (incl. spacer)');
  assert.equal(tableHeaderRowIndex, 6, 'table header should sit on 0-based index 6 (row 7)');
  assert.match(descriptionRows[0][0], /Top-100 Parser Consumable Usage/);
  assert.match(descriptionRows[1][0], /Bandalar, Summit Guardian/);
  assert.match(descriptionRows[2][0], /Usage %.*Parses \(n\/N\)/);
  assert.match(descriptionRows[3][0], /Category \/ Consumable/);
  assert.match(descriptionRows[4][0], /per-spec/);
  assert.deepStrictEqual(rows[tableHeaderRowIndex], header);
  assert.deepStrictEqual(header, ['Class', 'Spec', 'Role', 'Category', 'Consumable', 'Usage %', 'Parses (n/N)']);
  assert.equal(rows.length, descriptionRows.length + 1 + meta.length);
  assert.ok(!descriptionRows.some(r => /vs Wowhead Tier/i.test(r[0])), 'description must not mention removed vs Wowhead Tier column');
  assert.ok(meta.length >= 400, `expected >= 400 sheet data rows, got ${meta.length}`);
  const uniqueSpecsInSheet = new Set(meta.map(m => `${m.className}|${m.specName}|${m.role}`));
  assert.equal(uniqueSpecsInSheet.size, 28, 'all 28 specs must appear on Top Consumables sheet');
});

// ---------------------------------------------------------------------------
// 2. Canonical aura/cast classification & Wowhead cross-reference
// ---------------------------------------------------------------------------

test('T23: classifyTopParserAura & classifyTopParserCast normalize Forever flasks, elixirs, potions, and exclude Well Fed XP Boost', () => {
  assert.deepStrictEqual(classifyTopParserAura(17628, 'Supreme Power'), { category: 'Flask', name: 'Flask of Supreme Power' });
  assert.deepStrictEqual(classifyTopParserAura(1293741, 'Flask of Natural Aggression'), { category: 'Flask', name: 'Flask of Natural Aggression' });
  assert.deepStrictEqual(classifyTopParserAura(7844, 'Fire Power'), { category: 'Elixir', name: 'Elixir of Fire Power' });
  assert.deepStrictEqual(classifyTopParserAura(11405, 'Greater Strength'), { category: 'Elixir', name: 'Elixir of Greater Strength' });
  assert.deepStrictEqual(classifyTopParserAura(10669, 'Strike of the Scorpok'), { category: 'Elixir', name: 'Ground Scorpok Assay' });
  assert.deepStrictEqual(classifyTopParserAura(10668, 'Spirit of Boar'), { category: 'Elixir', name: 'Lung Juice Cocktail' });
  assert.deepStrictEqual(classifyTopParserAura(3593, 'Health II'), { category: 'Elixir', name: 'Elixir of Fortitude' });
  assert.deepStrictEqual(classifyTopParserAura(1249520, 'Well Fed'), { category: 'Food', name: 'Well Fed (Stat Food / Feast)' });
  assert.equal(classifyTopParserAura(1243969, 'Well Fed XP Boost'), null, 'Well Fed XP Boost must be excluded');

  assert.deepStrictEqual(classifyTopParserCast(17531, 'Restore Mana'), { category: 'Potion', name: 'Major Mana Potion' });
  assert.deepStrictEqual(classifyTopParserCast(17528, 'Mighty Rage'), { category: 'Potion', name: 'Mighty Rage Potion' });
  assert.deepStrictEqual(classifyTopParserCast(9512, 'Restore Energy'), { category: 'Utility', name: 'Thistle Tea' });
  assert.deepStrictEqual(classifyTopParserCast(1251932, 'Major Spellblasting Potion'), { category: 'Potion', name: 'Major Spellblasting Potion' });
  assert.deepStrictEqual(classifyTopParserCast(16666, 'Demonic Rune'), { category: 'Rune', name: 'Demonic Rune' });
  assert.deepStrictEqual(classifyTopParserCast(13241, 'Goblin Sapper Charge'), { category: 'Explosive', name: 'Goblin Sapper Charge' });
});

test('T23: matchWowheadTier handles exact matching, Cheapest 2% Crit bundle expansion, and avoids sloppy substring false positives', () => {
  const ref: WowheadReferenceFile = {
    specs: [
      {
        class: 'Mage',
        spec: 'Fire',
        role: 'DPS',
        sections: [
          {
            section: 'Weapon Buffs',
            types: [{ type: 'Oil', primary: ['Wizard Oil'], alternatives: ['Minor Wizard Oil'] }],
          },
          {
            section: 'Elixirs / Juju',
            types: [{
              type: 'Crit',
              primary: ['Cheapest 2% Crit Elixir (Owl / Sages / Whale / Mongoose / Grizzly)', 'Elixir of Fire Power'],
              alternatives: [],
            }],
          },
        ],
      },
    ],
  };

  const lookup = buildWowheadLookup(ref);
  const fireMage = FOREVER_28_SPECS.find(s => s.className === 'Mage' && s.specName === 'Fire')!;

  assert.equal(matchWowheadTier(fireMage, 'Weapon Buff', 'Wizard Oil', lookup), 'Primary');
  assert.equal(matchWowheadTier(fireMage, 'Weapon Buff', 'Minor Wizard Oil', lookup), 'Alternative');
  // Must NOT falsely match "Lesser Wizard Oil" against "Wizard Oil"!
  assert.equal(matchWowheadTier(fireMage, 'Weapon Buff', 'Lesser Wizard Oil', lookup), 'Not on Wowhead');
  assert.equal(matchWowheadTier(fireMage, 'Elixir', 'Elixir of the Mongoose', lookup), 'Primary');
  assert.equal(matchWowheadTier(fireMage, 'Elixir', 'Elixir of the Owl', lookup), 'Primary');
  assert.equal(matchWowheadTier(fireMage, 'Elixir', 'Elixir of Fire Power', lookup), 'Primary');
  assert.equal(matchWowheadTier(fireMage, 'Food', 'Well Fed (Stat Food / Feast)', lookup), 'Primary');
});

// ---------------------------------------------------------------------------
// 3. Greedy multi-spec deduplication & quota-aware checkpoint resume
// ---------------------------------------------------------------------------

test('T23: selectReportFightsGreedy deduplicates shared guild kills and respects alreadyExtracted', () => {
  const rankings = {
    'Mage|Fire|DPS': {
      className: 'Mage', specName: 'Fire', wclSpecName: 'Fire', role: 'DPS' as const, metric: 'dps' as const, count: 2, hasMorePages: false,
      rankings: [
        { name: 'FireA', class: 'Mage', spec: 'Fire', amount: 1000, report: { code: 'SHARED1', fightID: 1 } },
        { name: 'FireB', class: 'Mage', spec: 'Fire', amount: 950, report: { code: 'SOLO_M', fightID: 2 } },
      ],
    },
    'Warrior|Fury|DPS': {
      className: 'Warrior', specName: 'Fury', wclSpecName: 'Fury', role: 'DPS' as const, metric: 'dps' as const, count: 2, hasMorePages: false,
      rankings: [
        { name: 'FuryA', class: 'Warrior', spec: 'Fury', amount: 1100, report: { code: 'SHARED1', fightID: 1 } },
        { name: 'FuryB', class: 'Warrior', spec: 'Fury', amount: 1050, report: { code: 'SOLO_W', fightID: 3 } },
      ],
    },
  };

  // Picking 1 report-fight should choose SHARED1:1 first (covers both specs in 1 call!)
  const one = selectReportFightsGreedy(rankings, { targetPerSpec: 1, maxReportFights: 1 });
  assert.equal(one.schedule.length, 1);
  assert.equal(one.schedule[0].rfKey, 'SHARED1:1');
  assert.equal(one.expectedCountsBySpec['Mage|Fire|DPS'], 1);
  assert.equal(one.expectedCountsBySpec['Warrior|Fury|DPS'], 1);

  // When SHARED1:1 is already extracted, it is credited at 0 new calls
  const resumed = selectReportFightsGreedy(rankings, {
    targetPerSpec: 2,
    maxReportFights: 2,
    alreadyExtracted: new Set(['SHARED1:1']),
  });
  assert.equal(resumed.schedule.length, 3);
  assert.equal(resumed.expectedCountsBySpec['Mage|Fire|DPS'], 2);
  assert.equal(resumed.expectedCountsBySpec['Warrior|Fury|DPS'], 2);
});

test('T23: runTopConsumablesAnalysis stops cleanly on quota ceiling and resumes from checkpoint with 0 duplicate queries', async (t) => {
  const dir = makeTempDir(t);
  const rankingsPath = path.join(dir, 'rankings.json');
  fs.writeFileSync(rankingsPath, JSON.stringify({
    encounterId: 3337,
    encounterName: 'Bandalar, Summit Guardian',
    fetchedAt: '2026-12-21T22:00:00Z',
    specs: {
      'Mage|Fire|DPS': {
        className: 'Mage', specName: 'Fire', wclSpecName: 'Fire', role: 'DPS', metric: 'dps', count: 2, hasMorePages: false,
        rankings: [
          { name: 'FireOne', class: 'Mage', spec: 'Fire', amount: 1200, report: { code: 'REP1', fightID: 1 } },
          { name: 'FireTwo', class: 'Mage', spec: 'Fire', amount: 1150, report: { code: 'REP2', fightID: 1 } },
        ],
      },
    },
  }));

  const queriedCodes: string[] = [];
  let appSpent = 939; // Will cross ceiling 940 right after REP1!

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith('/oauth/token')) {
      return jsonResponse({ access_token: 'mock-tok', token_type: 'Bearer', expires_in: 3600 });
    }
    const body = JSON.parse(String(init?.body ?? '{}'));
    const query = String(body.query ?? '');
    const vars = (body.variables ?? {}) as Record<string, unknown>;

    if (query.includes('TopConsumablesReportFight')) {
      const code = String(vars.code);
      queriedCodes.push(code);
      appSpent += 2;
      const pName = code === 'REP1' ? 'FireOne' : 'FireTwo';
      return jsonResponse({
        data: {
          reportData: {
            report: {
              masterData: {
                actors: [{ id: 10, name: pName, subType: 'Mage' }],
                abilities: [{ gameID: 1251932, name: 'Major Spellblasting Potion' }],
              },
              ci: {
                data: [{
                  sourceID: 10,
                  auras: [
                    { ability: 17628, name: 'Supreme Power' },
                    { ability: 1249520, name: 'Well Fed' },
                    { ability: 17539, name: 'Greater Arcane Elixir' },
                  ],
                  gear: Array.from({ length: 19 }, (_, idx) => (idx === 15 ? { id: 20015, itemLevel: 65, temporaryEnchant: 2627 } : { id: 0, itemLevel: 0 })),
                }],
              },
              casts: {
                data: [{ type: 'cast', sourceID: 10, abilityGameID: 1251932 }],
                nextPageTimestamp: null,
              },
            },
          },
          rateLimitData: { pointsSpentThisHour: appSpent, limitPerHour: 1000, pointsResetIn: 1800, databasePointsSpentThisHour: 10, databaseLimitPerHour: 250 },
        },
      });
    }

    if (query.includes('BatchEnchants')) {
      return jsonResponse({
        data: {
          gameData: { e_2627: { id: 2627, name: 'Wizard Oil' } },
          rateLimitData: { pointsSpentThisHour: appSpent, limitPerHour: 1000, pointsResetIn: 1800, databasePointsSpentThisHour: 10, databaseLimitPerHour: 250 },
        },
      });
    }

    throw new Error(`unexpected query: ${query}`);
  };

  // Run 1: hits quota ceiling after REP1 (stops before REP2)
  const wcl1 = new WCLService('id', 'sec', { instance: 'forever', fetch: fetchImpl, cacheDir: path.join(dir, 'c1') });
  const r1 = await runTopConsumablesAnalysis(wcl1, {
    encounterId: 3337,
    encounterName: 'Bandalar, Summit Guardian',
    encounterZone: 'Hyjal Summit',
    stateDir: dir,
    rankingsPath,
    specKeys: ['Mage|Fire|DPS'],
    targetPerSpec: 2,
    appPointCeiling: 940,
    delayMs: 0,
    log: () => {},
  });
  assert.equal(r1.stoppedForQuota, true);
  assert.deepStrictEqual(queriedCodes, ['REP1']);
  assert.equal(r1.dataset.totalParsesSampled, 1);

  // Run 2 (next hour after quota reset): resumes checkpoint — ONLY queries REP2!
  appSpent = 10;
  const wcl2 = new WCLService('id', 'sec', { instance: 'forever', fetch: fetchImpl, cacheDir: path.join(dir, 'c2') });
  const r2 = await runTopConsumablesAnalysis(wcl2, {
    encounterId: 3337,
    encounterName: 'Bandalar, Summit Guardian',
    encounterZone: 'Hyjal Summit',
    stateDir: dir,
    rankingsPath,
    specKeys: ['Mage|Fire|DPS'],
    targetPerSpec: 2,
    appPointCeiling: 940,
    delayMs: 0,
    log: () => {},
  });
  assert.equal(r2.stoppedForQuota, false);
  assert.deepStrictEqual(queriedCodes, ['REP1', 'REP2'], 'must NOT re-query REP1 from checkpoint');
  assert.equal(r2.dataset.totalParsesSampled, 2);
  const fire = r2.dataset.specs.find(s => s.className === 'Mage' && s.specName === 'Fire')!;
  assert.equal(fire.parsesSampled, 2);
  assert.equal(fire.categoryCoverage.Flask.pct, 100);
  assert.equal(fire.itemsByCategory.Flask?.[0].name, 'Flask of Supreme Power');
  assert.equal(fire.itemsByCategory['Weapon Buff']?.[0].name, 'Wizard Oil');
});

// ---------------------------------------------------------------------------
// 4. TopConsumablesSheetWriter (mocked SheetsAdapter, dark mode, idempotent)
// ---------------------------------------------------------------------------

test('T23: TopConsumablesSheetWriter creates tab, writes sorted rows, applies dark-mode batchUpdate, and is idempotent', async () => {
  const filePath = path.join(import.meta.dirname, '..', '..', 'src', 'data', 'forever-top-consumables.json');
  const dataset = JSON.parse(fs.readFileSync(filePath, 'utf8')) as TopConsumablesDataset;

  const tabs: Array<{ sheetId: number; title: string; index: number; rowCount: number; columnCount: number }> = [
    { sheetId: 10, title: 'Summary', index: 0, rowCount: 50, columnCount: 6 },
    { sheetId: 20, title: 'Consumables', index: 1, rowCount: 1000, columnCount: 8 },
  ];
  const writes: Array<{ path: string; values: string[][] }> = [];
  const batchPayloads: Array<Record<string, unknown>> = [];

  const adapter: SheetsAdapter = {
    async tokenRequest() {
      return { access_token: 'mock-google-tok', expires_in: 3600 };
    },
    async request() {
      return {
        properties: { title: 'Best Friends Forever Raider Review' },
        sheets: tabs.map(t => ({
          properties: { sheetId: t.sheetId, title: t.title, index: t.index, gridProperties: { rowCount: t.rowCount, columnCount: t.columnCount } },
        })),
      };
    },
    async clearValues() {
      return {};
    },
    async updateValues(p, _tok, body) {
      writes.push({ path: p, values: body.values as string[][] });
      return {};
    },
    async batchUpdate(_p, _tok, body) {
      batchPayloads.push(body);
      const reqs = (body.requests ?? []) as Array<Record<string, any>>;
      const replies: Array<Record<string, unknown>> = [];
      for (const req of reqs) {
        if (req.addSheet) {
          const added = {
            sheetId: 999,
            title: String(req.addSheet.properties.title),
            index: tabs.length,
            rowCount: req.addSheet.properties.gridProperties.rowCount,
            columnCount: req.addSheet.properties.gridProperties.columnCount,
          };
          tabs.push(added);
          replies.push({ addSheet: { properties: { ...added, gridProperties: { rowCount: added.rowCount, columnCount: added.columnCount } } } });
        } else {
          replies.push({});
        }
      }
      return { replies };
    },
  };

  const writer = new TopConsumablesSheetWriter({
    adapter,
    env: {
      GOOGLE_CLIENT_ID: 'mock-client-id',
      GOOGLE_CLIENT_SECRET: 'mock-client-secret',
      GOOGLE_REFRESH_TOKEN: 'mock-refresh-token',
      GOOGLE_SHEET_ID: 'mock-sheet-id',
    },
    log: () => {},
    logError: () => {},
  });

  // First push: creates tab + writes description header + shifted table + dark mode + BasicFilter on table range
  const res1 = await writer.push(dataset);
  assert.equal(res1.ok, true);
  assert.equal(res1.tabName, DEFAULT_TOP_CONSUMABLES_TAB);
  assert.equal(res1.createdTab, true);
  assert.equal(res1.formatted, true);
  assert.equal(res1.rowsWritten, renderTopConsumablesRows(dataset).length);
  assert.equal(writes.length, 1);

  // Verify format batchUpdate freezes down through table header (row 7) and scopes BasicFilter to table range only
  const fmtBatch = batchPayloads[batchPayloads.length - 1] as { requests: Array<Record<string, any>> };
  const sheetPropsReq = fmtBatch.requests.find(r => r.updateSheetProperties);
  assert.equal(sheetPropsReq?.updateSheetProperties?.properties?.gridProperties?.frozenRowCount, 7);
  assert.equal(sheetPropsReq?.updateSheetProperties?.properties?.gridProperties?.frozenColumnCount, 0);
  const filterReq = fmtBatch.requests.find(r => r.setBasicFilter);
  assert.equal(filterReq?.setBasicFilter?.filter?.range?.startRowIndex, 6);
  assert.equal(filterReq?.setBasicFilter?.filter?.range?.endRowIndex, res1.rowsWritten);
  assert.equal(filterReq?.setBasicFilter?.filter?.range?.endColumnIndex, 7);
  assert.ok(fmtBatch.requests.some(r => r.unmergeCells), 'must unmerge before re-merging for idempotency');
  assert.equal(fmtBatch.requests.filter(r => r.mergeCells).length, 5, 'must merge the 5 text rows of the description block');

  // Second push: idempotent (does NOT recreate tab)
  const res2 = await writer.push(dataset);
  assert.equal(res2.ok, true);
  assert.equal(res2.createdTab, false);
  assert.equal(tabs.filter(t => t.title === DEFAULT_TOP_CONSUMABLES_TAB).length, 1);
  assert.deepStrictEqual(writes[0].values, writes[1].values);
});
