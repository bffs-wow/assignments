import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import {
  DEFAULT_POLICY_DISCREPANCIES_TAB,
  INFORMATIONAL_NOTE,
  PolicyDiscrepanciesSheetWriter,
  buildPolicyDiscrepanciesFormatRequests,
  buildPolicyDiscrepanciesLayout,
  evaluatePolicyCompliance,
  isInformationalCategory,
  loadRequiredConsumablesPolicy,
  loadTop100ObservedItems,
  writePolicyComplianceDryRunArtifacts,
} from '../../src/performance/policy-compliance.ts';
import { DARK_THEME } from '../../src/performance/review-sheet-writer.ts';
import { appendSnapshots, computeSnapshotId } from '../../src/performance/snapshot-store.ts';
import { GEAR_SLOT_NAMES, SNAPSHOT_SCHEMA_VERSION } from '../../src/performance/types.ts';
import type { RaiderNightSnapshot } from '../../src/performance/types.ts';
import type { SheetsAdapter } from '../../src/services/google-sheets.ts';
import { createProgram } from '../../src/cli.ts';
import type { Handlers } from '../../src/cli.ts';
import { handlers as liveHandlers } from '../../src/index.ts';
import { ARTIFACTS, artifactPath } from '../../src/state.ts';

function makeTempDir(t: TestContext, prefix = 't28-policy-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

interface SnapOpts {
  raidNight?: string;
  reportCode?: string;
  fightId: number;
  name: string;
  className: string;
  specName: string | null;
  role?: 'tank' | 'healer' | 'dps' | null;
  characterId?: number | null;
  flaskAuras?: string[];
  elixirAuras?: string[];
  prePullAuras?: string[];
  foodAuras?: string[];
  hasWellFedXpBoostOnly?: boolean;
  weaponEnchants?: string[];
  consumableCasts?: Array<{ name: string; category?: 'potion' | 'rune' | 'healthstone' | 'explosive' | 'utility' }>;
}

function makeSnap(opts: SnapOpts): RaiderNightSnapshot {
  const raidNight = opts.raidNight ?? '2026-12-17';
  const reportCode = opts.reportCode ?? 'RepTest28';
  const weaponEnchants = (opts.weaponEnchants ?? []).map((enchantName, idx) => ({
    slotIndex: 15 + idx,
    slotName: idx === 0 ? 'MainHand' : 'OffHand',
    enchantId: 1000 + idx,
    enchantName,
  }));
  const gear = GEAR_SLOT_NAMES.map((slotName, slotIndex) => ({
    slotIndex,
    slotName,
    equipped: slotIndex !== 3 && slotIndex !== 18,
    itemId: 20000 + slotIndex,
    itemLevel: 65,
    permanentEnchant: 1,
    permanentEnchantName: 'Enchant',
    temporaryEnchant: slotIndex === 15 && weaponEnchants[0] ? weaponEnchants[0].enchantId : null,
    temporaryEnchantName: slotIndex === 15 && weaponEnchants[0] ? weaponEnchants[0].enchantName : null,
    onUseEnchant: null,
    gems: [],
  }));

  const flaskAuras = (opts.flaskAuras ?? []).map((name, i) => ({
    abilityId: 17620 + i,
    name,
    matchedBy: 'id' as const,
  }));
  const elixirAuras = (opts.elixirAuras ?? []).map((name, i) => ({
    abilityId: 17530 + i,
    name,
    matchedBy: 'id' as const,
  }));
  const foodAuras = (opts.foodAuras ?? []).map((name, i) => ({
    abilityId: 1249520 + i,
    name,
    matchedBy: 'id' as const,
  }));
  const prePullAuras = (opts.prePullAuras ?? []).map((name, i) => ({
    abilityId: 9000 + i,
    name,
    stacks: null,
    sourceId: 1,
  }));
  const consumableCasts = (opts.consumableCasts ?? []).map((c, i) => ({
    timestamp: 1000 + i * 1000,
    tSec: 10 + i * 5,
    abilityId: 5000 + i,
    name: c.name,
    category: c.category ?? 'potion',
    matchedBy: 'id' as const,
  }));

  return {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    snapshotId: computeSnapshotId({
      raidNight,
      reportCode,
      fightId: opts.fightId,
      raiderName: opts.name,
      standardsVersion: null,
      policyVersion: null,
      revision: 1,
    }),
    revision: 1,
    raidNight,
    extractedAt: '2026-12-22T18:00:00.000Z',
    reportCode,
    fightId: opts.fightId,
    encounterId: 3346,
    encounterName: 'Kathris the Haunted',
    kill: true,
    durationSec: 180,
    raider: {
      sourceID: 1,
      name: opts.name,
      className: opts.className,
      specName: opts.specName,
      role: opts.role ?? null,
      characterId: opts.characterId ?? null,
    },
    standardsVersion: null,
    policyVersion: null,
    metrics: {
      avgItemLevel: 65,
      equippedSlotCount: 17,
      permanentEnchantCount: 10,
      temporaryEnchantCount: weaponEnchants.length,
      totalCasts: 100,
      consumableCastCount: consumableCasts.length,
      deathCount: 0,
      dps: 800,
      hps: null,
      rankPercent: 75,
      bracketPercent: 72,
    },
    rawFlags: [],
    facts: {
      gear,
      prePullAuras,
      totalCasts: 100,
      castCounts: consumableCasts.map(c => ({ abilityId: c.abilityId, name: c.name, count: 1 })),
      consumableCasts,
      deaths: [],
      debuffsTaken: [],
    },
    derived: {
      avgItemLevel: 65,
      equippedSlotCount: 17,
      permanentEnchantCount: 10,
      temporaryEnchantCount: weaponEnchants.length,
      unenchantedEquippedSlots: [],
      weaponTemporaryEnchants: weaponEnchants,
      detectedFlaskAuras: flaskAuras,
      detectedElixirAuras: elixirAuras,
      detectedFoodAuras: foodAuras,
      hasWellFedXpBoostOnly: Boolean(opts.hasWellFedXpBoostOnly),
      rawFlags: [],
    },
    extractionMeta: {
      instance: 'forever',
      costLedgerSummary: {
        totalQueries: 5,
        liveQueries: 5,
        cacheHits: 0,
        totalAppPointsDelta: 7,
        totalDbPointsDelta: 0,
      },
    },
  };
}

test('T28: alias matching (flasks, 2% crit set, weapon enchants, Restore Mana, Stoneshield, runes, Thistle Tea, alcohol) + coverage severity + undetectable skips', () => {
  const policy = loadRequiredConsumablesPolicy();
  const top100 = loadTop100ObservedItems();

  const snaps: RaiderNightSnapshot[] = [
    // 1. Clean Fire Mage (2/2 pulls): Supreme Power, Elixir of the Owl (2% crit set!), Lesser Wizard Oil (matches Wizard Oil!), Well Fed
    makeSnap({
      fightId: 1,
      name: 'Clean Mage',
      className: 'Mage',
      specName: 'Fire',
      characterId: 1001,
      flaskAuras: ['Supreme Power'],
      elixirAuras: ['Elixir of the Owl'],
      foodAuras: ['Well Fed'],
      weaponEnchants: ['Lesser Wizard Oil'],
    }),
    makeSnap({
      fightId: 2,
      name: 'Clean Mage',
      className: 'Mage',
      specName: 'Fire',
      characterId: 1001,
      flaskAuras: ['Supreme Power'],
      elixirAuras: ['Elixir of the Grizzly'],
      foodAuras: ['Well Fed'],
      weaponEnchants: ['Wizard Oil'],
    }),
    // 2. Partial Restoration Shaman (3 pulls):
    //    - Distilled Wisdom 2/3 -> 67% SOFT
    //    - Any 2% crit 1/3 -> 33% HARD
    //    - Lesser Mana Oil 3/3 -> OK
    //    - Well Fed: 2/3 real Well Fed, 1/3 XP Boost Only -> 67% SOFT
    //    - Mana Potion (Restore Mana) 3/3 -> OK
    //    - Dark Rune/Demonic Rune 1/3 -> 33% HARD
    //    - Greater Cleric's Elixir & Greater Mageblood Elixir -> 0 pulls + absent from top-100 -> NOT_OBSERVED (NOT blamed!)
    makeSnap({
      fightId: 1,
      name: 'Partial Sham',
      className: 'Shaman',
      specName: 'Restoration',
      role: 'healer',
      flaskAuras: ['Distilled Wisdom'],
      elixirAuras: ['Elixir of the Mongoose'],
      foodAuras: ['Well Fed'],
      weaponEnchants: ['Lesser Mana Oil'],
      consumableCasts: [{ name: 'Restore Mana' }, { name: 'Dark Rune', category: 'rune' }],
    }),
    makeSnap({
      fightId: 2,
      name: 'Partial Sham',
      className: 'Shaman',
      specName: 'Restoration',
      role: 'healer',
      flaskAuras: ['Distilled Wisdom'],
      foodAuras: ['Well Fed'],
      weaponEnchants: ['Lesser Mana Oil'],
      consumableCasts: [{ name: 'Restore Mana' }],
    }),
    makeSnap({
      fightId: 3,
      name: 'Partial Sham',
      className: 'Shaman',
      specName: 'Restoration',
      role: 'healer',
      foodAuras: [],
      hasWellFedXpBoostOnly: true,
      weaponEnchants: ['Lesser Mana Oil'],
      consumableCasts: [{ name: 'Restore Mana' }],
    }),
    // 3. Guardian Druid (= Druid/Feral Tank): verifies Guardian alias, Weighted +8 / Sharpened +8, Stoneshield pre-pull aura, alcohol special (Gordok Green Grog)
    makeSnap({
      fightId: 1,
      name: 'Bear Tank',
      className: 'Druid',
      specName: 'Guardian',
      role: 'tank',
      flaskAuras: ['Flask of the Titans'],
      elixirAuras: ['Elixir of the Mongoose', 'Elixir of the Phalanx', 'Gift of Arthas', 'Gordok Green Grog'],
      prePullAuras: ['Greater Stoneshield'],
      foodAuras: ['Well Fed'],
      weaponEnchants: ['Sharpened +8'],
    }),
    // 4. Combat Rogue: verifies poisons skipped as undetectable, Restore Energy -> Thistle Tea, Greater Strength alias,
    //    Elemental Sharpening Stone (0/1 pulls, BUT present in top-100!) -> HARD discrepancy (NOT hidden by unavailable guard!),
    //    Elixir of Minor Force (0/1 pulls AND absent from top-100!) -> NOT_OBSERVED!
    makeSnap({
      fightId: 1,
      name: 'Sneaky Rogue',
      className: 'Rogue',
      specName: 'Combat',
      role: 'dps',
      elixirAuras: ['Elixir of the Mongoose', 'Greater Strength'],
      foodAuras: ['Well Fed'],
      consumableCasts: [{ name: 'Restore Energy', category: 'utility' }],
    }),
    // 5. Marksmanship Hunter: verifies Ammo skipped, Restore Mana + Demonic Rune satisfied
    makeSnap({
      fightId: 1,
      name: 'Arrow Hunter',
      className: 'Hunter',
      specName: 'Marksmanship',
      role: 'dps',
      elixirAuras: ['Elixir of the Mongoose'],
      foodAuras: ['Well Fed'],
      weaponEnchants: ['Lesser Mana Oil'],
      consumableCasts: [{ name: 'Restore Mana' }, { name: 'Demonic Rune', category: 'rune' }],
    }),
    // 6. Affliction Warlock (clean): verifies Shadow Power alias + Wizard Oil detected + Major Spellstone skipped as undetectable
    makeSnap({
      fightId: 1,
      name: 'Dot Lock',
      className: 'Warlock',
      specName: 'Affliction',
      role: 'dps',
      flaskAuras: ['Supreme Power'],
      elixirAuras: ['Shadow Power', 'Elixir of the Whale'],
      foodAuras: ['Well Fed'],
      weaponEnchants: ['Wizard Oil'],
    }),
    // 7. Destruction Warlock (missing Wizard Oil): verifies Warlock Wizard Oil IS flagged HARD while Major Spellstone stays skipped (undetectable)
    makeSnap({
      fightId: 1,
      name: 'NoOil Lock',
      className: 'Warlock',
      specName: 'Destruction',
      role: 'dps',
      flaskAuras: ['Supreme Power'],
      elixirAuras: ['Shadow Power', 'Elixir of the Owl'],
      foodAuras: ['Well Fed'],
      weaponEnchants: [],
    }),
  ];

  const report = evaluatePolicyCompliance(snaps, {
    policy,
    top100ObservedItems: top100,
    now: '2026-12-22T20:00:00.000Z',
  });

  assert.equal(report.unmappedRaiders.length, 0, 'Druid Guardian and all other specs must map cleanly');
  assert.equal(report.raiderNightsEvaluated, 7);

  // Clean Mage, Bear Tank (Guardian), Arrow Hunter, Dot Lock -> 0 discrepancies!
  for (const cleanName of ['Clean Mage', 'Bear Tank', 'Arrow Hunter', 'Dot Lock']) {
    const misses = report.discrepancies.filter(d => d.raiderName === cleanName);
    assert.deepEqual(misses, [], `${cleanName} must have 0 discrepancies`);
  }

  // NoOil Lock: Wizard Oil flagged HARD; Major Spellstone NOT flagged (stays in skippedUndetectable)
  const noOilMisses = report.discrepancies.filter(d => d.raiderName === 'NoOil Lock');
  assert.equal(noOilMisses.length, 1);
  assert.equal(noOilMisses[0].category, 'Weapon Buff');
  assert.equal(noOilMisses[0].requirement, 'Wizard Oil');
  assert.equal(noOilMisses[0].severity, 'HARD');

  // Partial Sham enforced discrepancies (T29): HARD on 2% Crit (1/3=33%), SOFT on Flask (2/3=67%) & Food (2/3=67%).
  // Mana Potion & Dark Rune/Demonic Rune are informational (situational) -> NOT in discrepancies!
  const shamMisses = report.discrepancies.filter(d => d.raiderName === 'Partial Sham');
  assert.equal(shamMisses.length, 3);
  assert.equal(shamMisses.find(d => d.requirementKey === 'elixir:any-2pct-crit')?.severity, 'HARD');
  assert.equal(shamMisses.find(d => d.requirementKey === 'flask:flask of distilled wisdom')?.severity, 'SOFT');
  assert.equal(shamMisses.find(d => d.requirementKey === 'food:well-fed')?.severity, 'SOFT');
  assert.equal(shamMisses.find(d => d.requirementKey === 'food:well-fed')?.requirement, "Sage's Tea / Any Relevant");
  assert.equal(shamMisses.some(d => d.category === 'Potion' || d.category === 'Resource Recovery'), false);

  // Informational observations still record real coverage for Partial Sham, Bear Tank, Sneaky Rogue, Arrow Hunter
  const shamInfo = report.informational.filter(i => i.raiderName === 'Partial Sham');
  assert.equal(shamInfo.length, 2);
  assert.deepEqual(
    shamInfo.map(i => ({ key: i.requirementKey, covered: i.coveredPulls, total: i.totalPulls, enforced: i.enforced })),
    [
      { key: 'potion:mana-potion', covered: 3, total: 3, enforced: false },
      { key: 'resource:dark-or-demonic-rune', covered: 1, total: 3, enforced: false },
    ],
  );
  assert.equal(report.informational.find(i => i.raiderName === 'Bear Tank')?.requirementKey, 'potion:greater-stoneshield');
  assert.equal(report.informational.find(i => i.raiderName === 'Bear Tank')?.coveredPulls, 1);
  assert.equal(report.informational.find(i => i.raiderName === 'Sneaky Rogue')?.requirementKey, 'resource:thistle-tea');
  assert.equal(report.informational.find(i => i.raiderName === 'Sneaky Rogue')?.coveredPulls, 1);
  assert.equal(report.informational.filter(i => i.raiderName === 'Arrow Hunter').length, 2);
  assert.equal(report.counts.informational, 6);

  // Enforced requirementSummary and discrepancies never contain Potion or Resource Recovery
  assert.equal(report.requirementSummary.some(r => r.category === 'Potion' || r.category === 'Resource Recovery'), false);
  assert.equal(report.discrepancies.some(d => d.category === 'Potion' || d.category === 'Resource Recovery'), false);

  // Aggregate Food label uses cross-spec "Well Fed (Relevant Food)"
  const foodAgg = report.requirementSummary.find(r => r.requirementKey === 'food:well-fed');
  assert.equal(foodAgg?.requirement, 'Well Fed (Relevant Food)');

  // Sneaky Rogue: Elemental Sharpening Stone IS in top-100 -> flagged as HARD; poisons skipped; Minor Force -> NOT_OBSERVED
  const rogueMisses = report.discrepancies.filter(d => d.raiderName === 'Sneaky Rogue');
  assert.equal(rogueMisses.length, 1);
  assert.equal(rogueMisses[0].requirement, 'Elemental Sharpening Stone');
  assert.equal(rogueMisses[0].severity, 'HARD');

  // Unavailable-items guard captured Greater Cleric's Elixir, Greater Mageblood Elixir, and Elixir of Minor Force
  const notObsNames = report.notObservedItems.map(i => i.requirement).sort();
  assert.deepEqual(notObsNames, [
    'Elixir of Minor Force',
    "Greater Cleric's Elixir",
    'Greater Mageblood Elixir',
  ]);

  // Undetectable items skipped (poisons, Major Spellstone, Hunter Ammo)
  const skippedItems = report.skippedUndetectable.map(s => s.item);
  assert.ok(skippedItems.includes('Deadly Poison IV'));
  assert.ok(skippedItems.includes('Instant Poison VI'));
  assert.ok(skippedItems.includes('Major Spellstone'));
  assert.ok(skippedItems.some(s => /Thorium Headed Arrow/.test(s)));

  // Strictly deterministic regardless of input order
  const reversed = evaluatePolicyCompliance([...snaps].reverse(), {
    policy,
    top100ObservedItems: top100,
    now: '2026-12-22T20:00:00.000Z',
  });
  assert.equal(JSON.stringify(report), JSON.stringify(reversed));
});

test('T28: PolicyDiscrepanciesSheetWriter creates dark-mode Policy Discrepancies tab with WCL links, is idempotent, and CLI policy-check --dry-run writes JSON/CSV', async (t) => {
  const dir = makeTempDir(t);
  const policy = loadRequiredConsumablesPolicy();
  const top100 = loadTop100ObservedItems();

  const snaps = [
    makeSnap({
      raidNight: '2026-12-17',
      fightId: 10,
      name: 'Thunder Mage',
      className: 'Mage',
      specName: 'Fire',
      characterId: 113627379,
      flaskAuras: [], // missing Flask of Supreme Power -> HARD
      elixirAuras: ['Elixir of the Mongoose'],
      foodAuras: ['Well Fed'],
      weaponEnchants: ['Wizard Oil'],
    }),
    makeSnap({
      raidNight: '2026-12-17',
      fightId: 10,
      name: 'Apple Pi',
      className: 'Paladin',
      specName: 'Protection',
      role: 'tank',
      characterId: 114351226,
      flaskAuras: ['Flask of the Titans'],
      elixirAuras: ['Elixir of the Mongoose', 'Elixir of the Phalanx', 'Gift of Arthas', 'Rumsey Rum Black Label'],
      foodAuras: ['Well Fed'],
      weaponEnchants: ['Frost Oil'],
      consumableCasts: [{ name: 'Greater Stoneshield' }],
    }),
  ];
  appendSnapshots(dir, snaps);

  const report = evaluatePolicyCompliance(snaps, {
    policy,
    top100ObservedItems: top100,
    now: '2026-12-22T20:00:00.000Z',
  });

  // Verify layout + hyperlinks + T29 required-but-informational section
  const layout = buildPolicyDiscrepanciesLayout(report, { hyperlinks: true });
  const flatText = layout.rows.flat().join('\n');
  assert.match(flatText, /Aggregate Compliance by Requirement \(Enforced\)/);
  assert.match(flatText, /Discrepancy Detail — Enforced Only/);
  assert.match(flatText, /Required Policy — Informational Only \(Situational\): Potion \/ Resource Recovery/);
  assert.match(flatText, /Greater Stoneshield Potion/);
  assert.equal(
    INFORMATIONAL_NOTE,
    'Required policy — informational only: usage is situational and not counted as a log violation',
  );
  assert.match(flatText, new RegExp(INFORMATIONAL_NOTE));
  assert.match(flatText, /Policy Items Not Observed/);
  assert.match(flatText, /=HYPERLINK\("https:\/\/forever\.warcraftlogs\.com\/character\/id\/113627379","Thunder Mage"\)/);
  assert.match(flatText, /Elixir of Holy Power/);
  assert.match(flatText, /Elixir of Minor Force/);

  // Mocked SheetsAdapter push + idempotency
  const tabs = [{ sheetId: 10, title: 'Summary', index: 0, rowCount: 200, columnCount: 26 }];
  const writes: string[][][] = [];
  const batches: Array<Array<Record<string, any>>> = [];

  const adapter: SheetsAdapter = {
    async tokenRequest() {
      return { access_token: 'tok-t28', expires_in: 3600 };
    },
    async request(reqPath) {
      if (reqPath.includes('fields=properties(title)')) {
        return {
          properties: { title: 'BFFs Forever Raider Review' },
          sheets: tabs.map(tb => ({
            properties: {
              sheetId: tb.sheetId,
              title: tb.title,
              index: tb.index,
              gridProperties: { rowCount: tb.rowCount, columnCount: tb.columnCount },
            },
          })),
        };
      }
      throw new Error(`unexpected GET: ${reqPath}`);
    },
    async clearValues() {
      return {};
    },
    async updateValues(_path, _tok, body) {
      writes.push(body.values as string[][]);
      return {};
    },
    async batchUpdate(_path, _tok, body) {
      const reqs = body.requests as Array<Record<string, any>>;
      batches.push(reqs);
      if (reqs[0]?.addSheet) {
        const created = {
          sheetId: 88,
          title: DEFAULT_POLICY_DISCREPANCIES_TAB,
          index: tabs.length,
          rowCount: 300,
          columnCount: 9,
        };
        tabs.push(created);
        return {
          replies: [
            {
              addSheet: {
                properties: {
                  sheetId: created.sheetId,
                  title: created.title,
                  index: created.index,
                  gridProperties: { rowCount: created.rowCount, columnCount: created.columnCount },
                },
              },
            },
          ],
        };
      }
      return {};
    },
  };

  const writer = new PolicyDiscrepanciesSheetWriter({
    adapter,
    sheetId: 'sheet-t28',
    env: { GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's', GOOGLE_REFRESH_TOKEN: 'r', GOOGLE_SHEET_ID: 'sheet-t28' },
    log: () => {},
    logError: () => {},
  });

  const r1 = await writer.push(report);
  assert.equal(r1.ok, true);
  assert.equal(r1.createdTab, true);
  assert.equal(r1.discrepancyRowsWritten, 1);
  assert.equal(r1.notObservedCount, 2); // Elixir of Holy Power + Elixir of Minor Force for Prot Paladin
  assert.equal(r1.formatted, true);

  // Dark-mode formatting checks
  const fmt1 = batches[1];
  assert.ok(fmt1.some(r => JSON.stringify(r.repeatCell?.cell?.userEnteredFormat?.backgroundColor) === JSON.stringify(DARK_THEME.bgBase)));
  assert.ok(fmt1.some(r => JSON.stringify(r.repeatCell?.cell?.userEnteredFormat?.textFormat?.foregroundColor) === JSON.stringify(DARK_THEME.hardText)));
  assert.ok(fmt1.some(r => r.updateSheetProperties?.properties?.gridProperties?.frozenRowCount === 1));

  // Second push is strictly idempotent
  const r2 = await writer.push(report);
  assert.equal(r2.ok, true);
  assert.equal(r2.createdTab, false);
  assert.deepEqual(writes[1], writes[0]);
  assert.deepEqual(batches[2], fmt1);

  // Pure format builder check
  assert.deepEqual(
    buildPolicyDiscrepanciesFormatRequests(tabs[1], layout),
    buildPolicyDiscrepanciesFormatRequests(tabs[1], layout),
  );

  // Dry-run artifacts + CLI option parsing + liveHandlers.policyCheck
  const dry = writePolicyComplianceDryRunArtifacts(dir, report, 'both');
  assert.ok(dry.jsonPath && fs.existsSync(dry.jsonPath));
  assert.ok(dry.csvPath && fs.existsSync(dry.csvPath));
  assert.match(dry.discrepanciesCsv, /Thunder Mage,Mage \/ Fire,DPS,Flask,Flask of Supreme Power,0\/1,0%,HARD/);

  const calls: any[] = [];
  const stubHandlers: Handlers = {
    timeline: () => {},
    mappings: () => {},
    community: () => {},
    generate: () => {},
    run: () => {},
    review: () => {},
    refine: () => {},
    explore: () => {},
    discover: () => {},
    extract: () => {},
    raidersList: () => {},
    raidersAdd: () => {},
    improve: () => {},
    policyCheck: (opts) => { calls.push(opts); },
  };
  const prog = createProgram(stubHandlers);
  prog.exitOverride();
  for (const c of prog.commands) c.exitOverride();
  prog.parse([
    'policy-check', '-n', '2026-12-17', '--dry-run', '--format', 'csv',
    '--tab', 'Custom Discrepancies', '--state', dir,
  ], { from: 'user' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].night, '2026-12-17');
  assert.equal(calls[0].dryRun, true);
  assert.equal(calls[0].format, 'csv');
  assert.equal(calls[0].tab, 'Custom Discrepancies');

  const prevExit = process.exitCode;
  process.exitCode = undefined;
  await liveHandlers.policyCheck?.({ state: dir, night: '2026-12-17', dryRun: true, format: 'both' });
  assert.notEqual(process.exitCode, 1);
  process.exitCode = prevExit;
  const writtenJson = JSON.parse(fs.readFileSync(artifactPath(dir, ARTIFACTS.policyComplianceReport), 'utf-8'));
  assert.equal(writtenJson.counts.hard, 1);
  assert.equal(writtenJson.counts.informational, 1); // Apple Pi Greater Stoneshield Potion
  assert.equal(writtenJson.informationalSummary.length, 1);
});

test('T29: 0% usage on Potion & Resource Recovery never creates HARD/SOFT flags or inflates raider counts while Special (alcohol) stays enforced', () => {
  assert.equal(isInformationalCategory('Potion'), true);
  assert.equal(isInformationalCategory('Resource Recovery'), true);
  assert.equal(isInformationalCategory('Flask'), false);
  assert.equal(isInformationalCategory('Elixir'), false);
  assert.equal(isInformationalCategory('Weapon Buff'), false);
  assert.equal(isInformationalCategory('Food'), false);
  assert.equal(isInformationalCategory('Special'), false);

  const policy = loadRequiredConsumablesPolicy();
  const top100 = loadTop100ObservedItems();

  // Healer with 100% enforced consumables, 0% Mana Potion & 0% Dark Rune (e.g. easy farm pulls)
  // Tank with 100% Flask/Elixirs/Weapon/Food, 0% Greater Stoneshield (informational -> clean) and 0% Alcohol Special (enforced -> HARD)
  const snaps = [
    makeSnap({
      fightId: 1,
      name: 'Farm Healer',
      className: 'Paladin',
      specName: 'Holy',
      role: 'healer',
      flaskAuras: ['Distilled Wisdom'],
      elixirAuras: ['Elixir of the Owl'],
      foodAuras: ['Well Fed'],
      weaponEnchants: ['Lesser Mana Oil'],
      consumableCasts: [], // 0% mana potion, 0% rune
    }),
    makeSnap({
      fightId: 1,
      name: 'Dry Tank',
      className: 'Warrior',
      specName: 'Protection',
      role: 'tank',
      flaskAuras: ['Flask of the Titans'],
      elixirAuras: ['Elixir of the Mongoose', 'Elixir of the Phalanx', 'Gift of Arthas'], // missing Rumsey Rum alcohol -> enforced HARD
      foodAuras: ['Well Fed'],
      weaponEnchants: ['Critical +2%'],
      consumableCasts: [], // 0% Stoneshield -> informational, NOT HARD!
    }),
  ];

  const report = evaluatePolicyCompliance(snaps, {
    policy,
    top100ObservedItems: top100,
    now: '2026-12-24T12:00:00.000Z',
  });

  // Farm Healer: 0 HARD, 0 SOFT, 4 enforced clean, 2 informational (0% mana potion + 0% rune)
  const healerSummary = report.raiderSummaries.find(r => r.raiderName === 'Farm Healer');
  assert.ok(healerSummary);
  assert.equal(healerSummary.hardCount, 0);
  assert.equal(healerSummary.softCount, 0);
  assert.equal(healerSummary.okCount, 4);
  assert.equal(healerSummary.checkedRequirements, 4);
  assert.equal(healerSummary.informationalCount, 2);

  // Dry Tank: ONLY Rumsey Rum (Special) is HARD; 0% Greater Stoneshield is informational
  const tankMisses = report.discrepancies.filter(d => d.raiderName === 'Dry Tank');
  assert.equal(tankMisses.length, 1);
  assert.equal(tankMisses[0].category, 'Special');
  assert.equal(tankMisses[0].severity, 'HARD');
  const tankSummary = report.raiderSummaries.find(r => r.raiderName === 'Dry Tank');
  assert.equal(tankSummary?.hardCount, 1);
  assert.equal(tankSummary?.informationalCount, 1);

  // Totals exclude all 3 informational observations from HARD/SOFT/ok
  assert.equal(report.counts.hard, 1);
  assert.equal(report.counts.soft, 0);
  assert.equal(report.counts.informational, 3);
  assert.equal(report.informationalSummary.length, 3);
  assert.ok(report.informationalSummary.every(s => s.enforced === false && s.note === INFORMATIONAL_NOTE));
});
