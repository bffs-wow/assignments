import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CANONICAL_SECTION_ORDER,
  CONSUMABLES_HEADER,
  ConsumablesSheetWriter,
  DEFAULT_CONSUMABLES_TAB,
  buildConsumablesFormatRequests,
  flattenConsumablesReference,
  loadConsumablesReference,
  renderConsumablesSheetRows,
} from '../../src/performance/consumables-sheet-writer.ts';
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

  assert.equal(rows[0].length, 8);
  assert.deepEqual(rows[0], [...CONSUMABLES_HEADER]);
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
                  gridProperties: { rowCount: 1100, columnCount: 8 },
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
    { sheetId: 99, title: 'Consumables', index: 3, rowCount: 1100, columnCount: 8 },
    flat,
  );
  const reqsB = buildConsumablesFormatRequests(
    { sheetId: 99, title: 'Consumables', index: 3, rowCount: 1100, columnCount: 8 },
    flat,
  );
  assert.deepEqual(reqsA, reqsB);
});
