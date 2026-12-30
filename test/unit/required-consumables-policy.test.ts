import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  REQUIRED_CONSUMABLES_HEADER,
  REQUIRED_CONSUMABLES_TAB,
  SOURCE_CONSUMABLES_TAB,
  buildRequiredConsumablesFormatRequests,
  cleanBestFoodName,
  deriveRequiredConsumablesPolicy,
  mergeExistingRequiredTabEdits,
  publishRequiredConsumablesPolicy,
  renderRequiredConsumablesSheetRows,
  resolvePolicyForSpec,
} from '../../src/performance/required-consumables-policy.ts';
import type { RequiredConsumablesPolicyDocument } from '../../src/performance/required-consumables-policy.ts';
import { DARK_THEME } from '../../src/performance/review-sheet-writer.ts';
import type { SheetsAdapter } from '../../src/services/google-sheets.ts';

const ALL_CONSUMABLES_HEADER = [
  'Class',
  'Spec',
  'Role',
  'Section',
  'Type/Effect',
  'Item',
  'Tier (Primary/Alternative)',
  'Notes (limit/cooldown)',
  'Guild Expectation',
];

function makeFixtureRows(): string[][] {
  return [
    ALL_CONSUMABLES_HEADER,
    // Druid Balance (DPS): DPS potion MUST be dropped; Alternative food before Primary tests Primary preference; qualifiers stripped
    ['Druid', 'Balance', 'DPS', 'Flasks', 'Spell Power', 'Flask of Supreme Power', 'Primary', 'Limit: 1 total', 'Required'],
    ['Druid', 'Balance', 'DPS', 'Elixirs / Juju', 'Nature', 'Elixir of Nature Power', 'Primary', 'Limit: 1 per buff type', 'Required'],
    ['Druid', 'Balance', 'DPS', 'Elixirs / Juju', 'Stat and Crit', 'Mongoose/Elixir of Sages (Any 2% crit)', 'Primary', 'Limit: 1 per buff type', 'Required'],
    ['Druid', 'Balance', 'DPS', 'Food', 'Spell Power', 'Nightfin Soup', 'Alternative', 'Limit: 1 total', 'Required'],
    ['Druid', 'Balance', 'DPS', 'Food', 'Intellect', 'Soaring Pamplona (Relevant food)', 'Primary', 'Limit: 1 total', 'Required'],
    ['Druid', 'Balance', 'DPS', 'Food', 'Spell Power', 'Baked Salmon', 'Primary', 'Limit: 1 total', 'Required'],
    ['Druid', 'Balance', 'DPS', 'Potions', 'Damage (Spell Power)', 'Superior Spellblasting Potion or cheaper', 'Alternative', 'Shared 2m CD', 'Required'],
    // Druid Feral DPS vs Feral Tank split by Role; DPS potions & Thistle Tea dropped; Tank Stoneshield + Rumsey kept
    ['Druid', 'Feral', 'DPS', 'Elixirs / Juju', 'Agility', 'Elixir of the Mongoose', 'Primary', 'Limit: 1 per buff type', 'Required'],
    ['Druid', 'Feral', 'DPS', 'Elixirs / Juju', 'Agility', 'Elixir of the Mongoose', 'Alternative', 'Duplicate entry', 'Required'],
    ['Druid', 'Feral', 'DPS', 'Weapon Buffs', 'Weapon Buffs', 'Dense Weightstone', 'Primary', 'Limit: 1 per weapon', 'Required'],
    ['Druid', 'Feral', 'DPS', 'Food', 'Food', 'Flank au Poivre/Any food', 'Primary', 'Limit: 1 total', 'Required'],
    ['Druid', 'Feral', 'DPS', 'Food', 'Food', 'Swiftstrike Steak', 'Primary', 'Limit: 1 total', 'Required'],
    ['Druid', 'Feral', 'DPS', 'Potions', 'Combat Potion', 'Potion of Beast Slaying', 'Primary', 'Shared 2m CD', 'Required'],
    ['Druid', 'Feral', 'DPS', 'Resource Recovery', 'Energy', 'Thistle Tea', 'Primary', 'Shared 2m CD', 'Required'],
    ['Druid', 'Feral', 'Tank', 'Flasks', 'Health', 'Flask of the Titans', 'Primary', 'Limit: 1 total', 'Required'],
    ['Druid', 'Feral', 'Tank', 'Weapon Buffs', 'Mace / Staff', 'Dense Weightstone', 'Primary', 'Limit: 1 per weapon', 'Required'],
    ['Druid', 'Feral', 'Tank', 'Weapon Buffs', 'Polearm', 'Dense Sharpening Stone', 'Primary', 'Limit: 1 per weapon', 'Required'],
    ['Druid', 'Feral', 'Tank', 'Potions', 'Armor', 'Greater Stoneshield Potion', 'Primary', 'Shared 2m CD', 'Required'],
    ['Druid', 'Feral', 'Tank', 'Special', 'Stamina (Drink)', 'Rumsey Rum Black Label/Some Alcohol', 'Primary', 'Separate effects', 'Required'],
    // Hunter All: NO flask required (Nice to Have); YES Major + Superior/Greater Mana Potion & Dark/Demonic Runes required; DPS combat potion still dropped; Ammo pick-one
    ['Hunter', 'All', 'DPS', 'Flasks', 'Flasks', 'Flask of Distilled Wisdom', 'Primary', 'Limit: 1 total', 'Nice to Have'],
    ['Hunter', 'All', 'DPS', 'Elixirs / Juju', 'Agility', 'Elixir of the Mongoose', 'Primary', 'Limit: 1 per buff type', 'Required'],
    ['Hunter', 'All', 'DPS', 'Weapon Buffs', 'Weapon Buffs', 'Lesser Mana Oil', 'Primary', 'Limit: 1 per weapon', 'Required'],
    ['Hunter', 'All', 'DPS', 'Food', 'Food', 'Flank au Poivre/Any food', 'Primary', 'Limit: 1 total', 'Required'],
    ['Hunter', 'All', 'DPS', 'Potions', 'Combat Potion', 'Major Frenzy Potion', 'Primary', 'Shared 2m CD', 'Required'],
    ['Hunter', 'All', 'DPS', 'Potions', 'Mana', 'Major Mana Potion', 'Primary', 'Shared 2m CD', 'Required'],
    ['Hunter', 'All', 'DPS', 'Potions', 'Mana', 'Superior/Greater Mana Potion', 'Primary', 'Shared 2m CD', 'Required'],
    ['Hunter', 'All', 'DPS', 'Resource Recovery', 'Mana Recovery', 'Dark Rune', 'Primary', 'Shared 2m CD', 'Required'],
    ['Hunter', 'All', 'DPS', 'Resource Recovery', 'Mana Recovery', 'Demonic Rune', 'Primary', 'Shared 2m CD', 'Required'],
    ['Hunter', 'All', 'DPS', 'Ammo', 'Arrows / Bullets', 'Thorium Headed Arrow', 'Primary', 'Equipped ammo slot', 'Required'],
    ['Hunter', 'All', 'DPS', 'Ammo', 'Arrows / Bullets', 'Thorium Shells', 'Primary', 'Equipped ammo slot', 'Required'],
    // Paladin Protection: Elixir of the Phalanx duplicated under Armor + Health -> deduped with union of types
    ['Paladin', 'Protection', 'Tank', 'Flasks', 'Health', 'Flask of the Titans', 'Primary', 'Limit: 1 total', 'Required'],
    ['Paladin', 'Protection', 'Tank', 'Elixirs / Juju', 'Armor', 'Elixir of the Phalanx', 'Primary', 'Limit: 1 per buff type', 'Required'],
    ['Paladin', 'Protection', 'Tank', 'Elixirs / Juju', 'Health', 'Elixir of the Phalanx', 'Primary', 'Limit: 1 per buff type', 'Required'],
    ['Paladin', 'Protection', 'Tank', 'Potions', 'Armor', 'Greater Stoneshield Potion', 'Primary', 'Shared 2m CD', 'Required'],
    // Paladin Retribution: mutually exclusive weapon oils
    ['Paladin', 'Retribution', 'DPS', 'Weapon Buffs', 'Weapon Buffs', 'Brilliant Wizard Oil', 'Primary', 'AoE', 'Required'],
    ['Paladin', 'Retribution', 'DPS', 'Weapon Buffs', 'Weapon Buffs', 'Shadow Oil', 'Primary', 'ST', 'Required'],
    // Priest Holy/Discipline (Healer): keep mana potions, collapse Potions-misfiled + Resource Recovery runes into single Dark Rune/Demonic Rune; ignore non-required Healthstone
    ['Priest', 'Holy/Discipline', 'Healer', 'Flasks', 'Flasks', 'Flask of Distilled Wisdom', 'Primary', 'Limit: 1 total', 'Required'],
    ['Priest', 'Holy/Discipline', 'Healer', 'Potions', 'Potions', 'Major Mana Potion', 'Primary', 'Shared 2m CD', 'Required'],
    ['Priest', 'Holy/Discipline', 'Healer', 'Potions', 'Potions', 'Superior/Greater Mana Potion', 'Primary', 'Shared 2m CD', 'Required'],
    ['Priest', 'Holy/Discipline', 'Healer', 'Potions', 'Potions', 'Dark Rune/Demonic Rune', 'Primary', 'Shared 2m CD', 'Required'],
    ['Priest', 'Holy/Discipline', 'Healer', 'Resource Recovery', 'Runes', 'Dark Rune', 'Primary', 'Shared 2m CD', 'Required'],
    ['Priest', 'Holy/Discipline', 'Healer', 'Resource Recovery', 'Runes', 'Demonic Rune', 'Primary', 'Shared 2m CD', 'Required'],
    ['Priest', 'Holy/Discipline', 'Healer', 'Resource Recovery', 'Health', 'Major Healthstone', 'Primary', 'Shared 2m CD', 'Nice to Have'],
    // Rogue: Spec=All kept, Spec=Subtlety ignored, Thistle Tea dropped; Rule 4B drops Dense Weightstone and keeps Poisons + ES stone additive
    ['Rogue', 'All', 'DPS', 'Elixirs / Juju', 'Agility', 'Elixir of the Mongoose', 'Primary', 'Limit: 1 per buff type', 'Required'],
    ['Rogue', 'All', 'DPS', 'Weapon Buffs', 'Poisons (MH Instant / OH Deadly)', 'Deadly Poison IV', 'Primary', 'Limit: 1 per weapon', 'Required'],
    ['Rogue', 'All', 'DPS', 'Weapon Buffs', 'Poisons (MH Instant / OH Deadly)', 'Instant Poison VI', 'Primary', 'Limit: 1 per weapon', 'Required'],
    ['Rogue', 'All', 'DPS', 'Weapon Buffs', 'Weapon Buffs', 'Elemental Sharpening Stone', 'Primary', 'Limit: 1 per weapon', 'Required'],
    ['Rogue', 'All', 'DPS', 'Weapon Buffs', 'Weapon Buffs', 'Dense Weightstone', 'Primary', 'Limit: 1 per weapon', 'Required'],
    ['Rogue', 'All', 'DPS', 'Resource Recovery', 'Energy', 'Thistle Tea', 'Primary', 'Shared 2m CD', 'Required'],
    ['Rogue', 'Subtlety', 'DPS', 'Food', 'Food', 'Extra Non-Required Food', 'Primary', 'Limit: 1 total', 'Nice to Have'],
    ['Rogue', 'Subtlety', 'DPS', 'Elixirs / Juju', 'Agility', 'Subtlety Ignored Elixir', 'Primary', 'Limit: 1 per buff type', 'Required'],
    // Warlock All: Major Spellstone stacks with Wizard Oil -> mode 'all', rendered "Major Spellstone + Wizard Oil"
    ['Warlock', 'All', 'DPS', 'Flasks', 'Spell Power', 'Flask of Supreme Power', 'Primary', 'Limit: 1 total', 'Required'],
    ['Warlock', 'All', 'DPS', 'Elixirs / Juju', 'Shadow Power', 'Elixir of Shadow Power', 'Primary', 'Limit: 1 per buff type', 'Required'],
    ['Warlock', 'All', 'DPS', 'Weapon Buffs', 'Spell Power / Warlock Stones', 'Major Spellstone', 'Primary', 'Limit: 1 per weapon', 'Required'],
    ['Warlock', 'All', 'DPS', 'Weapon Buffs', 'Spell Power / Warlock Stones', 'Wizard Oil', 'Primary', 'Limit: 1 per weapon', 'Required'],
    ['Warlock', 'All', 'DPS', 'Food', 'Spell Power', 'Baked Salmon/Any food', 'Primary', 'Limit: 1 total', 'Required'],
    // Warrior Arms/Fury: Rule 4B drops Dense Weightstone -> Elemental Sharpening Stone alone
    ['Warrior', 'Arms/Fury', 'DPS', 'Elixirs / Juju', 'Agility', 'Elixir of the Mongoose/Any 2%', 'Primary', 'Limit: 1 per buff type', 'Required'],
    ['Warrior', 'Arms/Fury', 'DPS', 'Weapon Buffs', 'Damage/Threat', 'Elemental Sharpening Stone', 'Primary', 'Limit: 1 per weapon', 'Required'],
    ['Warrior', 'Arms/Fury', 'DPS', 'Weapon Buffs', 'Damage/Threat', 'Dense Weightstone', 'Primary', 'Limit: 1 per weapon', 'Required'],
    // Warrior Protection: Elemental Sharpening Stone alone
    ['Warrior', 'Protection', 'Tank', 'Weapon Buffs', 'Damage/Threat', 'Elemental Sharpening Stone', 'Primary', 'Limit: 1 per weapon', 'Required'],
    ['Warrior', 'Protection', 'Tank', 'Potions', 'Armor', 'Greater Stoneshield Potion', 'Primary', 'Shared 2m CD', 'Required'],
  ];
}

test('T25: deriveRequiredConsumablesPolicy enforces DPS potion drop, Required Resource Recovery inclusion, food condense, dedupe, Feral split, Rogue All, pick-one grouping, and Rule 4B', () => {
  const policy = deriveRequiredConsumablesPolicy(makeFixtureRows(), {
    policyVersion: '2026-12-22',
    generatedAt: '2026-12-22T17:00:00.000Z',
    workbookTitle: 'Test Workbook',
  });

  // 11 specs in fixture (Rogue Subtlety ignored; Druid Feral split into 2)
  assert.deepEqual(Object.keys(policy.specs), [
    'Druid/Balance',
    'Druid/Feral DPS',
    'Druid/Feral Tank',
    'Hunter/All',
    'Paladin/Protection',
    'Paladin/Retribution',
    'Priest/Holy/Discipline',
    'Rogue/All',
    'Warlock/All',
    'Warrior/Arms/Fury',
    'Warrior/Protection',
  ]);
  assert.equal(policy.policySpecCount, 11);

  // Rule 2 & 4: Druid Balance drops DPS potion, picks first Primary food (over earlier Alternative), strips qualifier -> "<Best> / Any Relevant", preserves full list in JSON
  const bal = policy.specs['Druid/Balance'];
  assert.deepEqual(bal.potions, []);
  assert.equal(bal.foodBest, 'Soaring Pamplona');
  assert.equal(bal.foodDisplay, 'Soaring Pamplona / Any Relevant');
  assert.deepEqual(bal.food, [
    'Nightfin Soup',
    'Soaring Pamplona (Relevant food)',
    'Baked Salmon',
  ]);
  assert.equal(cleanBestFoodName('Flank au Poivre/Any food'), 'Flank au Poivre');
  assert.equal(cleanBestFoodName('Bear Bruscitti/Any Food'), 'Bear Bruscitti');
  assert.equal(cleanBestFoodName("Sage's Tea/any food"), "Sage's Tea");
  assert.equal(cleanBestFoodName('Soaring Pamplona (Relevant food)'), 'Soaring Pamplona');

  // Rule 1, 2, 3, 5, 8: Druid Feral split by Role; DPS drops potions, keeps Required Thistle Tea, dedupes Mongoose; Tank keeps Stoneshield, Rumsey, both stones
  const feralDps = policy.specs['Druid/Feral DPS'];
  assert.equal(feralDps.role, 'DPS');
  assert.deepEqual(feralDps.elixirs.map(e => e.item), ['Elixir of the Mongoose']);
  assert.deepEqual(feralDps.weaponBuff?.items, ['Dense Weightstone']);
  assert.equal(feralDps.weaponBuff?.mode, 'all');
  assert.deepEqual(feralDps.potions, []);
  assert.deepEqual(feralDps.resourceRecovery, ['Thistle Tea']);

  const feralTank = policy.specs['Druid/Feral Tank'];
  assert.equal(feralTank.role, 'Tank');
  assert.deepEqual(feralTank.weaponBuff?.items, ['Dense Weightstone', 'Dense Sharpening Stone']);
  assert.equal(feralTank.weaponBuff?.mode, 'pick_one');
  assert.deepEqual(feralTank.potions, ['Greater Stoneshield Potion']);
  assert.deepEqual(feralTank.special, ['Rumsey Rum Black Label/Some Alcohol']);

  // Rule 5: Prot Paladin Elixir of the Phalanx deduplicated with union of Armor + Health types
  const protPal = policy.specs['Paladin/Protection'];
  assert.equal(protPal.elixirs.length, 1);
  assert.equal(protPal.elixirs[0].item, 'Elixir of the Phalanx');
  assert.deepEqual(protPal.elixirs[0].types, ['Armor', 'Health']);
  assert.deepEqual(protPal.potions, ['Greater Stoneshield Potion']);

  // Rule 6: Ret Paladin oils grouped as pick_one
  const retPal = policy.specs['Paladin/Retribution'];
  assert.equal(retPal.weaponBuff?.mode, 'pick_one');
  assert.deepEqual(retPal.weaponBuff?.items, ['Brilliant Wizard Oil', 'Shadow Oil']);

  // Rule 2 & 3: Priest Healer keeps both mana potions, collapses misfiled + Resource Recovery runes into single Dark Rune/Demonic Rune, excludes non-required Healthstone
  const priest = policy.specs['Priest/Holy/Discipline'];
  assert.deepEqual(priest.potions, ['Major Mana Potion', 'Superior/Greater Mana Potion']);
  assert.deepEqual(priest.resourceRecovery, ['Dark Rune/Demonic Rune']);

  // Hunter decision: no flask, mana potions required (combat potion dropped), Dark/Demonic Runes collapsed to Dark Rune/Demonic Rune, Ammo pick-one
  const hunter = policy.specs['Hunter/All'];
  assert.equal(hunter.flask, null);
  assert.equal(hunter.flaskStatus, undefined);
  assert.deepEqual(hunter.potions, ['Major Mana Potion', 'Superior/Greater Mana Potion']);
  assert.deepEqual(hunter.resourceRecovery, ['Dark Rune/Demonic Rune']);
  assert.equal(hunter.ammo?.mode, 'pick_one');
  assert.deepEqual(hunter.ammo?.items, ['Thorium Headed Arrow', 'Thorium Shells']);
  assert.equal(policy.tbdItems.length, 0);

  // Rule 4B: Rogue/All poisons + Elemental Sharpening Stone additive (Dense Weightstone dropped), keeps Required Thistle Tea
  const rogue = policy.specs['Rogue/All'];
  assert.equal(rogue.weaponBuff?.mode, 'all');
  assert.deepEqual(rogue.weaponBuff?.items, [
    'Deadly Poison IV',
    'Instant Poison VI',
    'Elemental Sharpening Stone',
  ]);
  assert.deepEqual(rogue.resourceRecovery, ['Thistle Tea']);

  // Warlock: Major Spellstone + Wizard Oil stack (mode 'all')
  const warlock = policy.specs['Warlock/All'];
  assert.equal(warlock.weaponBuff?.mode, 'all');
  assert.deepEqual(warlock.weaponBuff?.items, ['Major Spellstone', 'Wizard Oil']);

  // Rule 4B: Warrior Arms/Fury and Protection both use Elemental Sharpening Stone alone (Dense Weightstone dropped)
  const warrDps = policy.specs['Warrior/Arms/Fury'];
  assert.equal(warrDps.weaponBuff?.mode, 'all');
  assert.deepEqual(warrDps.weaponBuff?.items, ['Elemental Sharpening Stone']);

  const warrProt = policy.specs['Warrior/Protection'];
  assert.equal(warrProt.weaponBuff?.mode, 'all');
  assert.deepEqual(warrProt.weaponBuff?.items, ['Elemental Sharpening Stone']);

  // Rendered sheet rows verification (10 columns: Resource Recovery at col 8, Special at col 9)
  const layout = renderRequiredConsumablesSheetRows(policy);
  assert.deepEqual(layout.rows[0], [...REQUIRED_CONSUMABLES_HEADER]);
  assert.equal(layout.rows[0].length, 10);
  assert.equal(layout.dataRowCount, 11);

  const rogueRow = layout.rows.find(r => r[0] === 'Rogue' && r[1] === 'All');
  assert.equal(rogueRow?.[5], 'Deadly Poison IV + Instant Poison VI + Elemental Sharpening Stone');

  const warlockRow = layout.rows.find(r => r[0] === 'Warlock' && r[1] === 'All');
  assert.equal(warlockRow?.[5], 'Major Spellstone + Wizard Oil');
  assert.equal(rogueRow?.[8], 'Thistle Tea');

  const priestRow = layout.rows.find(r => r[0] === 'Priest' && r[1] === 'Holy/Discipline');
  assert.equal(priestRow?.[7], 'Major Mana Potion; Superior/Greater Mana Potion');
  assert.equal(priestRow?.[8], 'Dark Rune/Demonic Rune');

  const warrDpsRow = layout.rows.find(r => r[0] === 'Warrior' && r[1] === 'Arms/Fury');
  assert.equal(warrDpsRow?.[5], 'Elemental Sharpening Stone');

  const warrProtRow = layout.rows.find(r => r[0] === 'Warrior' && r[1] === 'Protection');
  assert.equal(warrProtRow?.[5], 'Elemental Sharpening Stone');

  const hunterRow = layout.rows.find(r => r[0] === 'Hunter');
  assert.ok(hunterRow);
  assert.equal(hunterRow[3], '—');
  assert.equal(hunterRow[7], 'Major Mana Potion; Superior/Greater Mana Potion');
  assert.equal(hunterRow[8], 'Dark Rune/Demonic Rune');
  assert.equal(hunterRow[9], 'Ammo — one of: Thorium Headed Arrow / Thorium Shells');

  const retRow = layout.rows.find(r => r[0] === 'Paladin' && r[1] === 'Retribution');
  assert.equal(retRow?.[5], 'one of: Brilliant Wizard Oil / Shadow Oil');

  const balRow = layout.rows.find(r => r[0] === 'Druid' && r[1] === 'Balance');
  assert.equal(balRow?.[4], 'Elixir of Nature Power\nMongoose/Elixir of Sages (Any 2% crit)');
  assert.equal(balRow?.[6], 'Soaring Pamplona / Any Relevant');
  assert.equal(balRow?.[7], '—');

  const feralDpsRow = layout.rows.find(r => r[0] === 'Druid' && r[1] === 'Feral DPS');
  assert.equal(feralDpsRow?.[6], 'Flank au Poivre / Any Relevant');

  // JSON policy keeps elixirs as structured arrays (not joined strings)
  assert.ok(Array.isArray(bal.elixirs));
  assert.deepEqual(bal.elixirs.map(e => e.item), [
    'Elixir of Nature Power',
    'Mongoose/Elixir of Sages (Any 2% crit)',
  ]);

  // Tab renders ONLY header + policy spec rows (no Policy Notes / TBD / Policy Scope footnote rows)
  assert.equal(layout.rows.length, layout.dataRowCount + 1);
  assert.equal(layout.rows.some(r => /Policy Notes|Policy Scope/i.test(r[0] ?? '')), false);
});

test('T25: generic TBD exclusion still records TBD metadata in JSON without appending sheet footnote rows', () => {
  const tbdPolicy = deriveRequiredConsumablesPolicy([
    ALL_CONSUMABLES_HEADER,
    ['Mage', 'All', 'DPS', 'Flasks', 'Flasks', 'Flask of Supreme Power OR Wisdom?', 'Primary', 'Limit: 1', 'Required'],
    ['Mage', 'All', 'DPS', 'Potions', 'Mana', 'Major Mana Potion', 'Primary', '2m CD', 'TBD'],
  ], { policyVersion: '2026-12-22', generatedAt: '2026-12-22T18:00:00.000Z' });

  assert.equal(tbdPolicy.tbdItems.length, 2);
  assert.equal(tbdPolicy.specs['Mage/All'].flask, null);
  assert.equal(tbdPolicy.specs['Mage/All'].flaskStatus, 'tbd');
  const layout = renderRequiredConsumablesSheetRows(tbdPolicy);
  assert.equal(layout.rows.length, 2, 'sheet contains only header + 1 policy row (no footnote rows)');
  assert.equal(layout.rows[1][3], 'TBD (pending decision)');
});

test('T25: committed src/data/forever-consumables-policy.json covers all 18 policy specs, all 28 standards aliases, and passes all rules', () => {
  const policyPath = path.resolve('src/data/forever-consumables-policy.json');
  const standardsPath = path.resolve('src/data/forever-standards.json');
  const policy = JSON.parse(fs.readFileSync(policyPath, 'utf-8')) as RequiredConsumablesPolicyDocument;
  const standards = JSON.parse(fs.readFileSync(standardsPath, 'utf-8')) as { specs: Record<string, unknown> };

  assert.equal(policy.schemaVersion, '1.0.0');
  assert.equal(policy.sourceTab, SOURCE_CONSUMABLES_TAB);
  assert.equal(policy.policySpecCount, 19);
  assert.equal(Object.keys(policy.specs).length, 19);

  // Every single one of the 28 canonical specs in forever-standards.json maps to an existing policy row
  const standardKeys = Object.keys(standards.specs);
  assert.equal(standardKeys.length, 28);
  for (const stdKey of standardKeys) {
    const mapped = policy.aliasMap[stdKey];
    assert.ok(mapped, `missing aliasMap entry for ${stdKey}`);
    assert.ok(policy.specs[mapped], `aliasMap["${stdKey}"] -> "${mapped}" missing in policy.specs`);
  }

  // Spot-check WCL resolver across merged specs, Hunter split, & Feral/Guardian split
  assert.equal(resolvePolicyForSpec(policy, { className: 'Hunter', specName: 'Marksmanship' })?.policyKey, 'Hunter/MM/Beast Master');
  assert.equal(resolvePolicyForSpec(policy, { className: 'Hunter', specName: 'Beast Mastery' })?.policyKey, 'Hunter/MM/Beast Master');
  assert.equal(resolvePolicyForSpec(policy, { className: 'Hunter', specName: 'Survival' })?.policyKey, 'Hunter/Survival');
  assert.equal(resolvePolicyForSpec(policy, { className: 'Mage', specName: 'Fire' })?.policyKey, 'Mage/All');
  assert.equal(resolvePolicyForSpec(policy, { className: 'Warlock', specName: 'Destruction' })?.policyKey, 'Warlock/All');
  assert.equal(resolvePolicyForSpec(policy, { className: 'Priest', specName: 'Discipline' })?.policyKey, 'Priest/Holy/Discipline');
  assert.equal(resolvePolicyForSpec(policy, { className: 'Warrior', specName: 'Fury' })?.policyKey, 'Warrior/Arms/Fury');
  assert.equal(resolvePolicyForSpec(policy, { className: 'Rogue', specName: 'Subtlety' })?.policyKey, 'Rogue/All');
  assert.equal(resolvePolicyForSpec(policy, { className: 'Druid', specName: 'Feral', role: 'DPS' })?.policyKey, 'Druid/Feral DPS');
  assert.equal(resolvePolicyForSpec(policy, { className: 'Druid', specName: 'Feral', role: 'Tank' })?.policyKey, 'Druid/Feral Tank');
  assert.equal(resolvePolicyForSpec(policy, { className: 'Druid', specName: 'Guardian', role: 'Tank' })?.policyKey, 'Druid/Feral Tank');

  // Verify zero TBD items remain and Hunter split + all 4 healers + Feral DPS / Rogue Resource Recovery populated
  assert.deepEqual(policy.tbdItems, []);
  const hunterRanged = policy.specs['Hunter/MM/Beast Master'];
  assert.equal(hunterRanged.flask, null);
  assert.equal(hunterRanged.flaskStatus, undefined);
  assert.deepEqual(hunterRanged.potions, ['Major Mana Potion', 'Superior/Greater Mana Potion']);
  assert.deepEqual(hunterRanged.resourceRecovery, ['Dark Rune/Demonic Rune']);
  assert.equal(hunterRanged.ammo?.mode, 'pick_one');
  assert.deepEqual(hunterRanged.ammo?.items, ['Thorium Headed Arrow', 'Thorium Shells']);

  const hunterSurv = policy.specs['Hunter/Survival'];
  assert.deepEqual(hunterSurv.weaponBuff?.items, ['Elemental Sharpening Stone']);
  assert.deepEqual(hunterSurv.potions, ['Major Mana Potion', 'Superior/Greater Mana Potion']);
  assert.deepEqual(hunterSurv.resourceRecovery, ['Dark Rune/Demonic Rune']);

  for (const healerKey of ['Druid/Restoration', 'Paladin/Holy', 'Priest/Holy/Discipline', 'Shaman/Restoration']) {
    assert.deepEqual(
      policy.specs[healerKey].resourceRecovery,
      ['Dark Rune/Demonic Rune'],
      `${healerKey} must include Dark Rune/Demonic Rune in resourceRecovery`,
    );
    assert.deepEqual(
      policy.specs[healerKey].potions,
      ['Major Mana Potion', 'Superior/Greater Mana Potion'],
      `${healerKey} potions must contain mana potions only (no runes leaked)`,
    );
  }
  assert.deepEqual(policy.specs['Druid/Feral DPS'].resourceRecovery, ['Thistle Tea']);
  assert.deepEqual(policy.specs['Rogue/All'].resourceRecovery, ['Thistle Tea']);

  // Verify zero non-Hunter DPS potions and consistent "<Best> / Any Relevant" food formatting across all specs
  for (const sp of Object.values(policy.specs)) {
    assert.ok(sp.foodBest && sp.foodBest.length > 0, `${sp.policyKey} must have foodBest`);
    assert.equal(sp.foodDisplay, `${sp.foodBest} / Any Relevant`, `${sp.policyKey} foodDisplay must be "<Best> / Any Relevant"`);
    assert.equal(/\(Relevant food\)|\/Any food/i.test(sp.foodBest), false, `${sp.policyKey} foodBest must strip qualifiers`);
    if (sp.class === 'Hunter') continue;
    if (sp.role === 'DPS') {
      assert.deepEqual(sp.potions, [], `${sp.policyKey} (DPS) must have 0 required potions`);
    }
  }

  // Verify Warlock stacks Major Spellstone + Wizard Oil (mode 'all')
  assert.equal(policy.specs['Warlock/All'].weaponBuff?.mode, 'all');
  assert.deepEqual(policy.specs['Warlock/All'].weaponBuff?.items, ['Major Spellstone', 'Wizard Oil']);

  // Verify Prot Paladin Elixir of the Phalanx deduplicated
  const protPal = policy.specs['Paladin/Protection'];
  const phalanxEntries = protPal.elixirs.filter(e => e.item === 'Elixir of the Phalanx');
  assert.equal(phalanxEntries.length, 1);
  assert.deepEqual(phalanxEntries[0].types, ['Armor', 'Health']);

  // Verify Rule 4B weapon buffs on Rogue/All, Warrior/Arms/Fury, and Warrior/Protection in committed JSON
  assert.equal(policy.specs['Rogue/All'].weaponBuff?.mode, 'all');
  assert.deepEqual(policy.specs['Rogue/All'].weaponBuff?.items, [
    'Deadly Poison IV',
    'Instant Poison VI',
    'Elemental Sharpening Stone',
  ]);
  assert.equal(policy.specs['Warrior/Arms/Fury'].weaponBuff?.mode, 'all');
  assert.deepEqual(policy.specs['Warrior/Arms/Fury'].weaponBuff?.items, ['Elemental Sharpening Stone']);
  assert.equal(policy.specs['Warrior/Protection'].weaponBuff?.mode, 'all');
  assert.deepEqual(policy.specs['Warrior/Protection'].weaponBuff?.items, ['Elemental Sharpening Stone']);
});

test('T25: mergeExistingRequiredTabEdits preserves manual Hunter split and Warrior elixirs without losing newly derived Warlock Wizard Oil', () => {
  const derived = deriveRequiredConsumablesPolicy(makeFixtureRows(), {
    policyVersion: '2026-12-23',
    generatedAt: '2026-12-23T04:00:00.000Z',
  });
  const merged = mergeExistingRequiredTabEdits(derived, [
    [...REQUIRED_CONSUMABLES_HEADER],
    ['Hunter', 'MM/Beast Master', 'DPS', '—', 'Elixir of the Mongoose', 'Lesser Mana Oil', 'Flank au Poivre / Any Relevant', 'Major Mana Potion; Superior/Greater Mana Potion', 'Dark Rune/Demonic Rune', 'Ammo — one of: Thorium Headed Arrow / Thorium Shells'],
    ['Hunter', 'Survival', 'DPS', '—', 'Elixir of the Mongoose\nElixir of Greater Strength', 'Elemental Sharpening Stone', 'Flank au Poivre / Any Relevant', 'Major Mana Potion; Superior/Greater Mana Potion', 'Dark Rune/Demonic Rune', 'Ammo — one of: Thorium Headed Arrow / Thorium Shells'],
    ['Warrior', 'Arms/Fury', 'DPS', '—', 'Elixir of the Mongoose/Any 2%\nElixir of Greater Strength', 'Elemental Sharpening Stone', 'Bear Bruscitti / Any Relevant', '—', '—', '—'],
  ]);

  assert.equal('Hunter/All' in merged.specs, false);
  assert.ok(merged.specs['Hunter/MM/Beast Master']);
  assert.ok(merged.specs['Hunter/Survival']);
  assert.deepEqual(merged.specs['Hunter/Survival'].weaponBuff?.items, ['Elemental Sharpening Stone']);
  assert.equal(merged.aliasMap['hunter:marksmanship'], 'Hunter/MM/Beast Master');
  assert.equal(merged.aliasMap['hunter:survival'], 'Hunter/Survival');
  assert.ok(merged.specs['Warrior/Arms/Fury'].elixirs.some(e => e.item === 'Elixir of Greater Strength'));
  assert.deepEqual(merged.specs['Warlock/All'].weaponBuff?.items, ['Major Spellstone', 'Wizard Oil']);
});

test('T25: publishRequiredConsumablesPolicy creates tab, applies idempotent dark-mode styling, and writes JSON without touching other tabs', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 't25-pub-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const jsonOut = path.join(tmpDir, 'forever-consumables-policy.json');

  const tabs = [
    { sheetId: 10, title: 'Summary', index: 0, rowCount: 200, columnCount: 26 },
    { sheetId: 20, title: 'All Consumables', index: 1, rowCount: 800, columnCount: 9 },
  ];
  const writes: Array<{ path: string; values: string[][] }> = [];
  const batches: Array<Array<Record<string, any>>> = [];

  const adapter: SheetsAdapter = {
    async tokenRequest() {
      return { access_token: 'tok-t25', expires_in: 3600 };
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
      if (reqPath.includes('/values/')) {
        return { values: makeFixtureRows() };
      }
      throw new Error(`unexpected GET: ${reqPath}`);
    },
    async clearValues() {
      return {};
    },
    async updateValues(reqPath, _tok, body) {
      writes.push({ path: reqPath, values: body.values as string[][] });
      return {};
    },
    async batchUpdate(_path, _tok, body) {
      const reqs = body.requests as Array<Record<string, any>>;
      batches.push(reqs);
      if (reqs[0]?.addSheet) {
        const created = {
          sheetId: 99,
          title: REQUIRED_CONSUMABLES_TAB,
          index: tabs.length,
          rowCount: 100,
          columnCount: 10,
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

  const res1 = await publishRequiredConsumablesPolicy({
    adapter,
    sheetId: 'sheet-t25',
    jsonOutputPath: jsonOut,
    policyVersion: '2026-12-22',
    generatedAt: '2026-12-22T17:30:00.000Z',
    env: { GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's', GOOGLE_REFRESH_TOKEN: 'r', GOOGLE_SHEET_ID: 'sheet-t25' },
    log: () => {},
    logError: () => {},
  });

  assert.equal(res1.ok, true);
  assert.equal(res1.createdTab, true);
  assert.equal(res1.policySpecCount, 11);
  assert.equal(res1.formatted, true);
  assert.ok(fs.existsSync(jsonOut));

  // Verify dark-mode formatting, wrapStrategy=WRAP on Elixirs, autoResizeDimensions on data rows, frozen header & BasicFilter
  const fmt1 = batches[1];
  assert.ok(fmt1.some(r => r.updateSheetProperties?.properties?.gridProperties?.frozenRowCount === 1));
  assert.ok(fmt1.some(r => r.setBasicFilter?.filter?.range?.endRowIndex === 12));
  assert.ok(fmt1.some(r => JSON.stringify(r.repeatCell?.cell?.userEnteredFormat?.backgroundColor) === JSON.stringify(DARK_THEME.bgBase)));
  assert.ok(fmt1.some(r =>
    r.repeatCell?.range?.startColumnIndex === 4
    && r.repeatCell?.range?.endColumnIndex === 5
    && r.repeatCell?.cell?.userEnteredFormat?.wrapStrategy === 'WRAP',
  ));
  assert.ok(fmt1.some(r =>
    r.autoResizeDimensions?.dimensions?.dimension === 'ROWS'
    && r.autoResizeDimensions?.dimensions?.startIndex === 1
    && r.autoResizeDimensions?.dimensions?.endIndex === 12,
  ));

  // Second run on existing tab must be 100% idempotent
  const res2 = await publishRequiredConsumablesPolicy({
    adapter,
    sheetId: 'sheet-t25',
    jsonOutputPath: jsonOut,
    policyVersion: '2026-12-22',
    generatedAt: '2026-12-22T17:30:00.000Z',
    env: { GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's', GOOGLE_REFRESH_TOKEN: 'r', GOOGLE_SHEET_ID: 'sheet-t25' },
    log: () => {},
    logError: () => {},
  });

  assert.equal(res2.ok, true);
  assert.equal(res2.createdTab, false);
  assert.deepEqual(writes[1].values, writes[0].values);
  assert.deepEqual(batches[2], fmt1);

  // Verify buildRequiredConsumablesFormatRequests is pure
  const layout = renderRequiredConsumablesSheetRows(res1.policy!);
  const pureA = buildRequiredConsumablesFormatRequests(tabs[2], layout);
  const pureB = buildRequiredConsumablesFormatRequests(tabs[2], layout);
  assert.deepEqual(pureA, pureB);
});

test('T33: mergeExistingRequiredTabEdits dedupes officer any-2%-crit elixir against derived same requirement', () => {
  const base = deriveRequiredConsumablesPolicy([
    ['Class', 'Spec', 'Role', 'Section', 'Type/Effect', 'Item', 'Tier (Primary/Alternative)', 'Notes (limit/cooldown)', 'Guild Expectation'],
    ['Mage', 'All', 'DPS', 'Elixirs', 'Spell Crit', 'Elixir of the Mongoose/Any 2% Crit', 'Primary', 'Limit: 1', 'Required'],
  ]);
  const existing = [
    ['Class', 'Spec', 'Role', 'Flask', 'Elixirs', 'Weapon Buff', 'Food', 'Potions', 'Resource Recovery', 'Special'],
    ['Mage', 'All', 'DPS', '—', 'Elixir of the Mongoose/ Any 2% crit', '—', '—', '—', '—', '—'],
  ];
  const merged = mergeExistingRequiredTabEdits(base, existing);
  const elixirs = merged.specs['Mage/All'].elixirs.map(e => e.item);
  assert.equal(elixirs.filter(i => /2%\s*crit|any 2%/i.test(i)).length, 1);
});
