import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  CANONICAL_SECTION_ORDER,
  CONSUMABLES_HEADER,
  ConsumablesSheetWriter,
  DEFAULT_CONSUMABLES_TAB,
  GUILD_EXPECTATION_COLUMN_INDEX,
  GUILD_EXPECTATION_HEADER,
  GUILD_EXPECTATION_LEGEND,
  GUILD_EXPECTATION_VALUES,
  buildConsumablesFormatRequests,
  consumableRowKey,
  defaultGuildExpectation,
  exportConsumablesPolicy,
  extractExistingExpectations,
  flattenConsumablesReference,
  loadConsumablesReference,
  parseConsumablesPolicyFromRows,
  renderConsumablesSheetRows,
} from '../../src/performance/consumables-sheet-writer.ts';
import type { ConsumablesReferenceData } from '../../src/performance/consumables-sheet-writer.ts';
import type { SheetsAdapter } from '../../src/services/google-sheets.ts';

test('T21: forever-consumables-reference.json covers all 28 class/spec/role combos with zero missing specs', () => {
  const data = loadConsumablesReference();

  assert.equal(data.source, 'wowhead-forever');
  assert.equal(data.specCount, 28);
  assert.equal(data.specs.length, 28);
  assert.deepEqual(data.missingSpecs, []);

  // All 9 Classic/Forever classes represented
  const classes = new Set(data.specs.map(s => s.class));
  assert.deepEqual(
    [...classes].sort(),
    ['Druid', 'Hunter', 'Mage', 'Paladin', 'Priest', 'Rogue', 'Shaman', 'Warlock', 'Warrior'],
  );

  // Feral Druid split into Tank & DPS
  const feralRoles = data.specs
    .filter(s => s.class === 'Druid' && s.spec === 'Feral')
    .map(s => s.role)
    .sort();
  assert.deepEqual(feralRoles, ['DPS', 'Tank']);

  // Every spec has valid Wowhead Forever URL, non-empty sections, and ZERO enchant items
  const enchantLeakPattern = /\b(enchant |arcanum of|armor kit|libram of|schematic:)/i;
  for (const spec of data.specs) {
    assert.match(spec.sourceUrl, /^https:\/\/www\.wowhead\.com\/forever\/guide\/classes\//);
    assert.ok(spec.fetchedAt.length > 0, `${spec.class} ${spec.spec} missing fetchedAt`);
    assert.ok(spec.sections.length > 0, `${spec.class} ${spec.spec} has no sections`);

    for (const sec of spec.sections) {
      assert.ok(sec.types.length > 0, `${spec.class} ${spec.spec} ${sec.section} has no types`);
      for (const t of sec.types) {
        const items = [...t.primary, ...t.alternatives];
        assert.ok(items.length > 0, `${spec.class} ${spec.spec} ${sec.section}/${t.type} empty`);
        for (const item of items) {
          assert.equal(
            enchantLeakPattern.test(item),
            false,
            `enchant leaked into consumables: ${spec.class} ${spec.spec} -> ${item}`,
          );
        }
      }
    }
  }
});

test('T21: flattenConsumablesReference enforces deterministic canonical sort order (Class, Spec, Role, Section, Type, Primary-first)', () => {
  const data = loadConsumablesReference();
  const { flat, rows } = renderConsumablesSheetRows(data);

  assert.equal(rows[0].length, 9);
  assert.deepEqual(rows[0], [...CONSUMABLES_HEADER]);
  assert.equal(rows[0][GUILD_EXPECTATION_COLUMN_INDEX], GUILD_EXPECTATION_HEADER);
  assert.equal(rows.length, flat.length + 1);
  assert.ok(flat.length >= 900, `expected >= 900 item rows across 28 specs, got ${flat.length}`);

  // Verify Protection Paladin canonical section sequence strictly respects CANONICAL_SECTION_ORDER
  const protPal = flat.filter(r => r.className === 'Paladin' && r.spec === 'Protection');
  assert.ok(protPal.length > 50);

  const seenOrder: number[] = [];
  for (const r of protPal) {
    const idx = CANONICAL_SECTION_ORDER.indexOf(r.section);
    assert.ok(idx >= 0, `unexpected section "${r.section}"`);
    if (seenOrder.length === 0 || seenOrder[seenOrder.length - 1] !== idx) {
      seenOrder.push(idx);
    }
  }
  for (let i = 1; i < seenOrder.length; i++) {
    assert.ok(
      seenOrder[i] > seenOrder[i - 1],
      `sections out of canonical order: ${seenOrder.join(', ')}`,
    );
  }

  // Verify Primary appears before Alternative within every (spec, section, type) group
  const byGroup = new Map<string, string[]>();
  for (const r of flat) {
    const key = `${r.className}|${r.spec}|${r.role}|${r.section}|${r.typeEffect}`;
    const list = byGroup.get(key) ?? [];
    list.push(r.tier);
    byGroup.set(key, list);
  }
  for (const [key, tiers] of byGroup.entries()) {
    let seenAlt = false;
    for (const tier of tiers) {
      if (tier === 'Alternative') seenAlt = true;
      if (tier === 'Primary' && seenAlt) {
        assert.fail(`Primary appeared after Alternative in group ${key}`);
      }
    }
  }
});

test('T21: ConsumablesSheetWriter auto-creates missing Consumables tab, writes rows, and applies dark-mode formatting + BasicFilter', async () => {
  const data = loadConsumablesReference();
  const flat = flattenConsumablesReference(data);

  const calls: {
    clears: string[];
    updates: Array<{ path: string; values: unknown[][] }>;
    batches: Array<Array<Record<string, unknown>>>;
  } = { clears: [], updates: [], batches: [] };

  const adapter: SheetsAdapter = {
    async tokenRequest() {
      return { access_token: 'tok-test', expires_in: 3600 };
    },
    async request(reqPath) {
      assert.match(reqPath, /\/v4\/spreadsheets\/sheet-123\?fields=/);
      return {
        properties: { title: 'Test Raider Review' },
        sheets: [
          { properties: { sheetId: 10, title: 'Summary', index: 0, gridProperties: { rowCount: 200, columnCount: 26 } } },
          { properties: { sheetId: 20, title: 'Roster', index: 1, gridProperties: { rowCount: 1000, columnCount: 26 } } },
          { properties: { sheetId: 30, title: 'Fix list', index: 2, gridProperties: { rowCount: 1000, columnCount: 26 } } },
        ],
      };
    },
    async clearValues(reqPath) {
      calls.clears.push(reqPath);
      return {};
    },
    async updateValues(reqPath, _token, body) {
      calls.updates.push({ path: reqPath, values: body.values as unknown[][] });
      return {};
    },
    async batchUpdate(_reqPath, _token, body) {
      const reqs = body.requests as Array<Record<string, unknown>>;
      calls.batches.push(reqs);
      if (reqs[0] && 'addSheet' in reqs[0]) {
        return {
          replies: [
            {
              addSheet: {
                properties: {
                  sheetId: 99,
                  title: DEFAULT_CONSUMABLES_TAB,
                  index: 3,
                  gridProperties: { rowCount: 1100, columnCount: 9 },
                },
              },
            },
          ],
        };
      }
      return {};
    },
  };

  const logs: string[] = [];
  const writer = new ConsumablesSheetWriter({
    adapter,
    sheetId: 'sheet-123',
    env: {
      GOOGLE_CLIENT_ID: 'cid',
      GOOGLE_CLIENT_SECRET: 'csec',
      GOOGLE_REFRESH_TOKEN: 'rtok',
      GOOGLE_SHEET_ID: 'sheet-123',
    },
    log: (m) => logs.push(m),
    logError: (m) => logs.push(`ERR:${m}`),
  });

  const res = await writer.push(data);
  assert.equal(res.ok, true);
  assert.equal(res.createdTab, true);
  assert.equal(res.formatted, true);
  assert.equal(res.tabTitle, 'Consumables');
  assert.equal(res.dataRowsWritten, flat.length);
  assert.equal(res.totalRowsWritten, flat.length + 1);
  assert.equal(res.specCount, 28);

  // Verified clear + write calls
  assert.equal(calls.clears.length, 1);
  assert.match(calls.clears[0], /Consumables/);
  assert.equal(calls.updates.length, 1);
  assert.equal(calls.updates[0].values.length, flat.length + 1);
  assert.deepEqual(calls.updates[0].values[0], [...CONSUMABLES_HEADER]);

  // Verified addSheet batch + dark-mode formatting batch (including frozenRowCount=1 & setBasicFilter)
  assert.equal(calls.batches.length, 2);
  assert.ok('addSheet' in calls.batches[0][0]);

  const fmtReqs = calls.batches[1];
  const hasFreeze = fmtReqs.some(
    r => 'updateSheetProperties' in r &&
      (r.updateSheetProperties as { properties?: { gridProperties?: { frozenRowCount?: number } } })
        .properties?.gridProperties?.frozenRowCount === 1,
  );
  const hasFilter = fmtReqs.some(r => 'setBasicFilter' in r);
  assert.equal(hasFreeze, true, 'expected frozenRowCount=1 in format batch');
  assert.equal(hasFilter, true, 'expected setBasicFilter in format batch');

  // Verify buildConsumablesFormatRequests is pure and deterministic
  const reqsA = buildConsumablesFormatRequests(
    { sheetId: 99, title: 'Consumables', index: 3, rowCount: 1100, columnCount: 9 },
    flat,
  );
  const reqsB = buildConsumablesFormatRequests(
    { sheetId: 99, title: 'Consumables', index: 3, rowCount: 1100, columnCount: 9 },
    flat,
  );
  assert.deepEqual(reqsA, reqsB);
});

// ---------------------------------------------------------------------------
// T24: Guild Expectation column, seeding, preservation, validation & export
// ---------------------------------------------------------------------------

function makeMiniRef(extraItem?: string): ConsumablesReferenceData {
  return {
    schemaVersion: '1.0.0',
    source: 'wowhead-forever',
    generatedAt: '2026-12-21T00:00:00Z',
    specCount: 2,
    missingSpecs: [],
    specs: [
      {
        class: 'Paladin',
        spec: 'Protection',
        role: 'Tank',
        sourceUrl: 'https://www.wowhead.com/forever/guide/classes/paladin/protection/enchants-consumables-pve-tank',
        fetchedAt: '2026-12-21T00:00:00Z',
        sections: [
          {
            section: 'Flasks',
            limitNote: '1 active',
            types: [
              {
                type: 'Health',
                primary: ['Flask of the Titans'],
                alternatives: ['Flask of Distilled Wisdom'],
              },
            ],
          },
          {
            section: 'Food',
            limitNote: '1 active',
            types: [
              {
                type: 'Stamina',
                primary: extraItem ? ['Dirge\'s Kickin\' Chimaerok Chops', extraItem] : ['Dirge\'s Kickin\' Chimaerok Chops'],
                alternatives: ['Tender Wolf Steak'],
              },
            ],
          },
        ],
      },
      {
        class: 'Druid',
        spec: 'Feral',
        role: 'DPS',
        sourceUrl: 'https://www.wowhead.com/forever/guide/classes/druid/feral/enchants-consumables-pve-dps',
        fetchedAt: '2026-12-21T00:00:00Z',
        sections: [
          {
            section: 'Elixirs / Juju',
            limitNote: 'Stacks with others',
            types: [
              {
                type: 'Agility',
                primary: ['Elixir of the Mongoose'],
                alternatives: ['Elixir of Greater Agility'],
              },
            ],
          },
        ],
      },
    ],
  };
}

test('T24: default seeding maps Primary -> Nice to Have and Alternative -> Low Priority (never auto-seeds Required/Ignore)', () => {
  assert.equal(defaultGuildExpectation('Primary'), 'Nice to Have');
  assert.equal(defaultGuildExpectation('Alternative'), 'Low Priority');

  const data = loadConsumablesReference();
  const { flat, rows, expectationCounts, seededDefaults, preservedEdits } = renderConsumablesSheetRows(data);

  assert.equal(preservedEdits, 0);
  assert.equal(seededDefaults, flat.length);
  assert.equal(expectationCounts['Required'] ?? 0, 0, 'Required must be an officer decision');
  assert.equal(expectationCounts['Ignore'] ?? 0, 0, 'Ignore must be an officer decision');

  const primaryCount = flat.filter(r => r.tier === 'Primary').length;
  const altCount = flat.filter(r => r.tier === 'Alternative').length;
  assert.equal(expectationCounts['Nice to Have'], primaryCount);
  assert.equal(expectationCounts['Low Priority'], altCount);
  assert.equal(primaryCount + altCount, flat.length);

  // Every rendered data row carries its seeded expectation in column I (index 8)
  for (let i = 0; i < flat.length; i++) {
    const expected = flat[i].tier === 'Primary' ? 'Nice to Have' : 'Low Priority';
    assert.equal(rows[i + 1][GUILD_EXPECTATION_COLUMN_INDEX], expected);
  }
});

test('T24: upgrading an existing 8-col tab expands columns to 9, seeds defaults, and attaches dropdown validation + I1 legend note', async () => {
  const ref = makeMiniRef();
  const existing8ColValues = [
    CONSUMABLES_HEADER.slice(0, 8),
    ...flattenConsumablesReference(ref).map(r => [
      r.className, r.spec, r.role, r.section, r.typeEffect, r.item, r.tier, r.notes,
    ]),
  ];

  const seenBatches: Array<Array<Record<string, any>>> = [];
  const writtenValues: unknown[][][] = [];

  const adapter: SheetsAdapter = {
    async tokenRequest() {
      return { access_token: 'tok-t24', expires_in: 3600 };
    },
    async request(reqPath) {
      if (reqPath.includes('fields=properties(title)')) {
        return {
          properties: { title: 'BFFs Forever Raider Review' },
          sheets: [
            { properties: { sheetId: 77, title: 'Consumables', index: 3, gridProperties: { rowCount: 1100, columnCount: 8 } } },
          ],
        };
      }
      if (reqPath.includes('/values/')) {
        return { values: existing8ColValues };
      }
      throw new Error(`unexpected GET: ${reqPath}`);
    },
    async clearValues() {
      return {};
    },
    async updateValues(_path, _tok, body) {
      writtenValues.push(body.values as unknown[][]);
      return {};
    },
    async batchUpdate(_path, _tok, body) {
      seenBatches.push(body.requests as Array<Record<string, any>>);
      return {};
    },
  };

  const writer = new ConsumablesSheetWriter({
    adapter,
    sheetId: 'sheet-live-sim',
    env: { GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's', GOOGLE_REFRESH_TOKEN: 'r', GOOGLE_SHEET_ID: 'sheet-live-sim' },
    log: () => {},
    logError: () => {},
  });

  const res = await writer.push(ref);
  assert.equal(res.ok, true);
  assert.equal(res.createdTab, false);
  assert.equal(res.seededDefaults, 6);
  assert.equal(res.preservedEdits, 0);
  assert.deepEqual(res.expectationCounts, { 'Nice to Have': 3, 'Low Priority': 3 });

  // Batch 0 must grow columnCount from 8 -> 9 before values.update
  assert.equal(seenBatches.length, 2);
  const growReq = seenBatches[0][0].updateSheetProperties;
  assert.equal(growReq.properties.gridProperties.columnCount, 9);

  // Written table has 9 columns including Guild Expectation
  assert.equal(writtenValues.length, 1);
  assert.deepEqual(writtenValues[0][0], [...CONSUMABLES_HEADER]);
  assert.equal(writtenValues[0][1][8], 'Nice to Have');

  // Batch 1 contains setDataValidation on Col I, legend note on I1, BasicFilter across 9 cols, and width for Col I
  const fmtReqs = seenBatches[1];
  const valReq = fmtReqs.find(r => 'setDataValidation' in r)?.setDataValidation;
  assert.ok(valReq, 'must emit setDataValidation for Guild Expectation dropdown');
  assert.deepEqual(valReq.range, {
    sheetId: 77,
    startRowIndex: 1,
    endRowIndex: 7,
    startColumnIndex: 8,
    endColumnIndex: 9,
  });
  assert.equal(valReq.rule.condition.type, 'ONE_OF_LIST');
  assert.deepEqual(
    valReq.rule.condition.values.map((v: { userEnteredValue: string }) => v.userEnteredValue),
    [...GUILD_EXPECTATION_VALUES],
  );
  assert.equal(valReq.rule.strict, false);
  assert.equal(valReq.rule.showCustomUi, true);

  const noteReq = fmtReqs.find(r => r.repeatCell?.fields === 'note')?.repeatCell;
  assert.ok(noteReq, 'must set legend note on header cell I1');
  assert.deepEqual(noteReq.range, {
    sheetId: 77,
    startRowIndex: 0,
    endRowIndex: 1,
    startColumnIndex: 8,
    endColumnIndex: 9,
  });
  assert.equal(noteReq.cell.note, GUILD_EXPECTATION_LEGEND);

  const filterReq = fmtReqs.find(r => 'setBasicFilter' in r)?.setBasicFilter;
  assert.equal(filterReq.filter.range.endColumnIndex, 9, 'BasicFilter must span columns A..I');
});

test('T24: refresh preserves officer edits keyed by Class|Spec|Role|Section|Type|Item|Tier and handles new/removed rows gracefully', async () => {
  const initialRef = makeMiniRef();
  const initialRendered = renderConsumablesSheetRows(initialRef);

  // Simulate officer edits on the live sheet + an obsolete row that will disappear on refresh
  const editedSheetRows: string[][] = initialRendered.rows.map(row => [...row]);
  for (let i = 1; i < editedSheetRows.length; i++) {
    const item = editedSheetRows[i][5];
    if (item === 'Flask of the Titans') editedSheetRows[i][8] = 'Required';
    if (item === 'Flask of Distilled Wisdom') editedSheetRows[i][8] = 'Ignore';
    if (item === 'Elixir of the Mongoose') editedSheetRows[i][8] = 'Progression Only'; // custom officer text
    if (item === 'Tender Wolf Steak') editedSheetRows[i][8] = ''; // intentionally blanked by officer
  }
  editedSheetRows.push([
    'Warrior', 'Arms', 'DPS', 'Food', 'Strength', 'Obsolete Removed Food', 'Primary', '1 active', 'Required',
  ]);

  // Verify pure extractor picks up all keys
  const extracted = extractExistingExpectations(editedSheetRows);
  assert.equal(extracted.hasExpectationColumn, true);
  assert.equal(extracted.expectationsByKey.get(consumableRowKey({
    className: 'Paladin',
    spec: 'Protection',
    role: 'Tank',
    section: 'Flasks',
    typeEffect: 'Health',
    item: 'Flask of the Titans',
    tier: 'Primary',
  })), 'Required');

  // Refresh with a NEW item added ('Grilled Squid') and 'Obsolete Removed Food' absent
  const refreshedRef = makeMiniRef('Grilled Squid');
  let liveSheetValues: unknown[][] = editedSheetRows;
  const seenBatches: Array<Array<Record<string, any>>> = [];

  const adapter: SheetsAdapter = {
    async tokenRequest() {
      return { access_token: 'tok-preserve', expires_in: 3600 };
    },
    async request(reqPath) {
      if (reqPath.includes('fields=properties(title)')) {
        return {
          properties: { title: 'BFFs Forever Raider Review' },
          sheets: [
            { properties: { sheetId: 77, title: 'Consumables', index: 3, gridProperties: { rowCount: 1100, columnCount: 9 } } },
          ],
        };
      }
      if (reqPath.includes('/values/')) {
        return { values: liveSheetValues };
      }
      throw new Error(`unexpected GET: ${reqPath}`);
    },
    async clearValues() {
      return {};
    },
    async updateValues(_path, _tok, body) {
      liveSheetValues = body.values as unknown[][];
      return {};
    },
    async batchUpdate(_path, _tok, body) {
      seenBatches.push(body.requests as Array<Record<string, any>>);
      return {};
    },
  };

  const writer = new ConsumablesSheetWriter({
    adapter,
    sheetId: 'sheet-preserve',
    env: { GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's', GOOGLE_REFRESH_TOKEN: 'r', GOOGLE_SHEET_ID: 'sheet-preserve' },
    log: () => {},
    logError: () => {},
  });

  const r1 = await writer.push(refreshedRef);
  assert.equal(r1.ok, true);
  assert.equal(r1.preservedEdits, 6, 'all 6 matching existing rows must keep officer values');
  assert.equal(r1.seededDefaults, 1, 'only the newly added item row gets seeded default');
  assert.equal(r1.droppedExistingRows, 1, 'removed row must be dropped gracefully');

  const byItem = new Map<string, string>();
  for (let i = 1; i < liveSheetValues.length; i++) {
    byItem.set(String(liveSheetValues[i][5]), String(liveSheetValues[i][8] ?? ''));
  }
  assert.equal(byItem.get('Flask of the Titans'), 'Required');
  assert.equal(byItem.get('Flask of Distilled Wisdom'), 'Ignore');
  assert.equal(byItem.get('Elixir of the Mongoose'), 'Progression Only');
  assert.equal(byItem.get('Tender Wolf Steak'), '');
  assert.equal(byItem.get('Grilled Squid'), 'Nice to Have', 'newly added Primary item seeded to Nice to Have');
  assert.equal(byItem.has('Obsolete Removed Food'), false);

  // Second re-push on the updated live sheet must be 100% idempotent
  const snapshotAfterR1 = liveSheetValues.map(r => [...r]);
  const r2 = await writer.push(refreshedRef);
  assert.equal(r2.ok, true);
  assert.equal(r2.preservedEdits, 7);
  assert.equal(r2.seededDefaults, 0);
  assert.equal(r2.droppedExistingRows, 0);
  assert.deepEqual(liveSheetValues, snapshotAfterR1);
  assert.deepEqual(seenBatches[1], seenBatches[0], 'repeat formatting + validation batch must be identical');
});

test('T24: parseConsumablesPolicyFromRows and exportConsumablesPolicy produce structured per-spec policy JSON', async (t) => {
  const sampleSheetRows: string[][] = [
    [...CONSUMABLES_HEADER],
    ['Paladin', 'Protection', 'Tank', 'Flasks', 'Health', 'Flask of the Titans', 'Primary', '1 active', 'Required'],
    ['Paladin', 'Protection', 'Tank', 'Flasks', 'Mana', 'Flask of Distilled Wisdom', 'Alternative', '1 active', 'Ignore'],
    ['Paladin', 'Protection', 'Tank', 'Food', 'Stamina', 'Dirge\'s Kickin\' Chimaerok Chops', 'Primary', '1 active', 'Nice to Have'],
    // Duplicate item across sections: Required must win over Low Priority
    ['Paladin', 'Protection', 'Tank', 'Special', 'Survival', 'Flask of the Titans', 'Alternative', 'Backup', 'Low Priority'],
    ['Druid', 'Feral', 'Tank', 'Elixirs / Juju', 'Agility', 'Elixir of the Mongoose', 'Primary', 'Stacks', 'Required'],
    ['Druid', 'Feral', 'DPS', 'Elixirs / Juju', 'Agility', 'Elixir of the Mongoose', 'Primary', 'Stacks', 'Nice to Have'],
  ];

  const parsed = parseConsumablesPolicyFromRows(sampleSheetRows, {
    exportedAt: '2026-12-21T22:00:00.000Z',
    workbookTitle: 'BFFs Forever Raider Review',
    tabTitle: 'Consumables',
  });

  assert.equal(parsed.schemaVersion, '1.0.0');
  assert.equal(parsed.specCount, 3);
  assert.equal(parsed.rowCount, 6);
  assert.deepEqual(parsed.countsByExpectation, {
    Required: 2,
    Ignore: 1,
    'Nice to Have': 2,
    'Low Priority': 1,
  });
  assert.equal(parsed.specs['Paladin/Protection/Tank'].items['Flask of the Titans'], 'Required');
  assert.equal(parsed.specs['Paladin/Protection/Tank'].items['Flask of Distilled Wisdom'], 'Ignore');
  assert.equal(parsed.specs['Druid/Feral/Tank'].items['Elixir of the Mongoose'], 'Required');
  assert.equal(parsed.specs['Druid/Feral/DPS'].items['Elixir of the Mongoose'], 'Nice to Have');

  // Missing Guild Expectation header throws a clear error
  assert.throws(
    () => parseConsumablesPolicyFromRows([CONSUMABLES_HEADER.slice(0, 8)]),
    /missing the "Guild Expectation" column/,
  );

  // Full exportConsumablesPolicy via mocked SheetsAdapter writes deterministic JSON to disk
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 't24-policy-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const outPath = path.join(tmpDir, 'forever-consumables-policy.json');

  const adapter: SheetsAdapter = {
    async tokenRequest() {
      return { access_token: 'tok-exp', expires_in: 3600 };
    },
    async request(reqPath) {
      if (reqPath.includes('fields=properties(title)')) {
        return {
          properties: { title: 'BFFs Forever Raider Review' },
          sheets: [
            { properties: { sheetId: 77, title: 'Consumables', index: 3, gridProperties: { rowCount: 1100, columnCount: 9 } } },
          ],
        };
      }
      if (reqPath.includes('/values/')) {
        return { values: sampleSheetRows };
      }
      throw new Error(`unexpected GET: ${reqPath}`);
    },
  };

  const exported = await exportConsumablesPolicy({
    adapter,
    sheetId: 'sheet-exp',
    outputPath: outPath,
    exportedAt: '2026-12-21T22:00:00.000Z',
    env: { GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's', GOOGLE_REFRESH_TOKEN: 'r', GOOGLE_SHEET_ID: 'sheet-exp' },
  });

  assert.equal(exported.ok, true);
  assert.equal(exported.outputPath, outPath);
  assert.ok(fs.existsSync(outPath));
  const onDisk = JSON.parse(fs.readFileSync(outPath, 'utf-8'));
  assert.deepEqual(onDisk, parsed);
});
