/**
 * Official "Required Consumables" guild policy derivation, JSON exporter, and
 * dark-mode Google Sheet publisher (Issue #111 / T25).
 *
 * Reads the officer-curated live `All Consumables` tab (column I `Guild Expectation`),
 * applies Sean's 2026-12-22 derivation rules deterministically, and publishes:
 *   1. Simplified `Required Consumables` tab (one row per policy spec, dark mode,
 *      frozen header, TBD footnote below the table).
 *   2. Machine-readable `src/data/forever-consumables-policy.json` with a full
 *      28-spec WCL/standards alias map for future scoring integration.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  GoogleSheetsError,
  GoogleSheetsService,
  sheetsCredsPresent,
} from '../services/google-sheets.ts';
import type { SheetsAdapter, WorkbookTabInfo } from '../services/google-sheets.ts';
import { DARK_THEME, quoteSheetTab } from './review-sheet-writer.ts';

export const SOURCE_CONSUMABLES_TAB = 'All Consumables';
export const REQUIRED_CONSUMABLES_TAB = 'Required Consumables';
export const POLICY_SCHEMA_VERSION = '1.0.0';

export const REQUIRED_CONSUMABLES_HEADER: readonly string[] = [
  'Class',
  'Spec',
  'Role',
  'Flask',
  'Elixirs',
  'Weapon Buff',
  'Food (pick 1)',
  'Potions',
  'Resource Recovery',
  'Special',
];

export const DERIVATION_RULES_SUMMARY: readonly string[] = [
  'Split Druid Feral into Feral DPS (Role=DPS) and Feral Tank (Role=Tank); Rogue policy uses Spec=All (Subtlety non-required extras excluded).',
  'DPS on-use combat potions are excluded from Required enforcement; Healers and Hunters keep required mana potions; Tanks keep Greater Stoneshield Potion.',
  'Resource Recovery rows marked Required are included (normalized into the Resource Recovery column: Dark Rune/Demonic Rune for healers & Hunters; Thistle Tea for Feral DPS & Rogues; non-required rows stay excluded).',
  'Food (pick 1) picks the single best Required food per spec (first Required row preferring Tier=Primary, stripping qualifiers like "(Relevant food)" / "/Any food") and formats consistently as "<Best> / Any Relevant" (full food list retained in JSON metadata).',
  'Duplicate items within a spec+section are deduplicated while retaining the union of their types/notes.',
  'Mutually exclusive 1-slot picks (Hunter Ammo, Ret Paladin weapon oils, Feral Tank stones, Food) are grouped as "one of: a / b"; additive Weapon Buff stacks (Warlock Major Spellstone + Wizard Oil; Rogue Poisons + Elemental Sharpening Stone) join with " + "; distinct buff-type Elixirs render one per line.',
  'Rule 4B (Elemental Sharpening Stone): if Elemental Sharpening Stone works for a class/spec, it must be used and Dense Weightstone is dropped (applies to Rogue/All and Warrior/Arms/Fury + Protection).',
  'TBD items (Guild Expectation = TBD or "?" in item text) are excluded from required enforcement and listed in the TBD footnote when present.',
];

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface RawAllConsumablesRow {
  rowNumber: number;
  className: string;
  spec: string;
  role: string;
  section: string;
  typeEffect: string;
  item: string;
  tier: string;
  notes: string;
  expectation: string;
}

export interface PolicyItemGroup {
  mode: 'all' | 'pick_one';
  items: string[];
  types: string[];
  notes: string[];
}

export interface PolicyElixirEntry {
  item: string;
  types: string[];
  notes: string[];
}

export interface PolicyTbdItem {
  policyKey: string;
  class: string;
  spec: string;
  role: string;
  section: string;
  item: string;
  reason: string;
}

export interface RequiredConsumablesSpecPolicy {
  policyKey: string;
  class: string;
  spec: string;
  role: string;
  flask: PolicyItemGroup | null;
  flaskStatus?: 'tbd';
  flaskTbdNote?: string;
  elixirs: PolicyElixirEntry[];
  weaponBuff: PolicyItemGroup | null;
  foodBest: string | null;
  foodDisplay: string | null;
  food: string[];
  potions: string[];
  ammo: PolicyItemGroup | null;
  resourceRecovery: string[];
  special: string[];
  tbdItems: Array<{ section: string; item: string; reason: string }>;
}

export interface RequiredConsumablesPolicyDocument {
  schemaVersion: typeof POLICY_SCHEMA_VERSION;
  policyVersion: string;
  generatedAt: string;
  sourceTab: string;
  workbookTitle?: string;
  sourceRowCount: number;
  sourceRequiredRowCount: number;
  policySpecCount: number;
  derivationRules: string[];
  /** Canonical standards spec key (`class:spec`, e.g. `hunter:marksmanship`) -> `policyKey`. */
  aliasMap: Record<string, string>;
  /** WCL display key (`Class/Spec` or `Class/Spec/Role`) -> `policyKey`. */
  wclAliasMap: Record<string, string>;
  tbdItems: PolicyTbdItem[];
  specs: Record<string, RequiredConsumablesSpecPolicy>;
}

// ---------------------------------------------------------------------------
// Spec Alias Map (all 28 WoW Forever specs -> official policy keys)
// ---------------------------------------------------------------------------

/**
 * Build deterministic alias maps linking all 28 canonical WoW Forever specs
 * (matching `src/data/forever-standards.json` and WCL class/spec/role names)
 * to the official policy rows. Adapts automatically if officers split Hunter
 * into `Hunter/MM/Beast Master` and `Hunter/Survival`.
 */
export function buildSpecAliasMaps(specKeys?: ReadonlySet<string>): {
  aliasMap: Record<string, string>;
  wclAliasMap: Record<string, string>;
} {
  const hasHunterSplit = Boolean(
    specKeys &&
    specKeys.has('Hunter/MM/Beast Master') &&
    specKeys.has('Hunter/Survival'),
  );
  const hunterRangedKey = hasHunterSplit ? 'Hunter/MM/Beast Master' : 'Hunter/All';
  const hunterSurvKey = hasHunterSplit ? 'Hunter/Survival' : 'Hunter/All';

  const aliasMap: Record<string, string> = {
    'druid:balance': 'Druid/Balance',
    'druid:feral-dps': 'Druid/Feral DPS',
    'druid:feral-tank': 'Druid/Feral Tank',
    'druid:restoration': 'Druid/Restoration',
    'hunter:beast-mastery': hunterRangedKey,
    'hunter:marksmanship': hunterRangedKey,
    'hunter:survival': hunterSurvKey,
    'mage:arcane': 'Mage/All',
    'mage:fire': 'Mage/All',
    'mage:frost': 'Mage/All',
    'paladin:holy': 'Paladin/Holy',
    'paladin:protection': 'Paladin/Protection',
    'paladin:retribution': 'Paladin/Retribution',
    'priest:discipline': 'Priest/Holy/Discipline',
    'priest:holy': 'Priest/Holy/Discipline',
    'priest:shadow': 'Priest/Shadow',
    'rogue:assassination': 'Rogue/All',
    'rogue:combat': 'Rogue/All',
    'rogue:subtlety': 'Rogue/All',
    'shaman:elemental': 'Shaman/Elemental',
    'shaman:enhancement': 'Shaman/Enhancement',
    'shaman:restoration': 'Shaman/Restoration',
    'warlock:affliction': 'Warlock/All',
    'warlock:demonology': 'Warlock/All',
    'warlock:destruction': 'Warlock/All',
    'warrior:arms': 'Warrior/Arms/Fury',
    'warrior:fury': 'Warrior/Arms/Fury',
    'warrior:protection': 'Warrior/Protection',
  };

  const wclAliasMap: Record<string, string> = {
    'Druid/Balance': 'Druid/Balance',
    'Druid/Feral/DPS': 'Druid/Feral DPS',
    'Druid/Feral/Tank': 'Druid/Feral Tank',
    'Druid/Feral DPS': 'Druid/Feral DPS',
    'Druid/Feral Tank': 'Druid/Feral Tank',
    'Druid/Guardian': 'Druid/Feral Tank',
    'Druid/Restoration': 'Druid/Restoration',
    'Hunter/All': hunterRangedKey,
    'Hunter/MM/Beast Master': hunterRangedKey,
    'Hunter/Beast Mastery': hunterRangedKey,
    'Hunter/BeastMastery': hunterRangedKey,
    'Hunter/Marksmanship': hunterRangedKey,
    'Hunter/Survival': hunterSurvKey,
    'Mage/All': 'Mage/All',
    'Mage/Arcane': 'Mage/All',
    'Mage/Fire': 'Mage/All',
    'Mage/Frost': 'Mage/All',
    'Paladin/Holy': 'Paladin/Holy',
    'Paladin/Protection': 'Paladin/Protection',
    'Paladin/Retribution': 'Paladin/Retribution',
    'Priest/Discipline': 'Priest/Holy/Discipline',
    'Priest/Holy': 'Priest/Holy/Discipline',
    'Priest/Holy/Discipline': 'Priest/Holy/Discipline',
    'Priest/Shadow': 'Priest/Shadow',
    'Rogue/All': 'Rogue/All',
    'Rogue/Assassination': 'Rogue/All',
    'Rogue/Combat': 'Rogue/All',
    'Rogue/Subtlety': 'Rogue/All',
    'Shaman/Elemental': 'Shaman/Elemental',
    'Shaman/Enhancement': 'Shaman/Enhancement',
    'Shaman/Restoration': 'Shaman/Restoration',
    'Warlock/Affliction': 'Warlock/All',
    'Warlock/All': 'Warlock/All',
    'Warlock/Demonology': 'Warlock/All',
    'Warlock/Destruction': 'Warlock/All',
    'Warrior/Arms': 'Warrior/Arms/Fury',
    'Warrior/Arms/Fury': 'Warrior/Arms/Fury',
    'Warrior/Fury': 'Warrior/Arms/Fury',
    'Warrior/Protection': 'Warrior/Protection',
  };

  return { aliasMap, wclAliasMap };
}

/** Resolve any WCL / canonical spec descriptor to its official Required Consumables policy. */
export function resolvePolicyForSpec(
  policy: RequiredConsumablesPolicyDocument,
  query: { className: string; specName?: string | null; role?: string | null; standardsKey?: string | null },
): RequiredConsumablesSpecPolicy | null {
  if (query.standardsKey) {
    const key = policy.aliasMap[query.standardsKey.trim().toLowerCase()];
    if (key && policy.specs[key]) return policy.specs[key];
  }

  const cls = query.className.trim();
  const spec = (query.specName ?? '').trim();
  const role = (query.role ?? '').trim();
  const roleNorm = role.toLowerCase();

  // Handle Druid Guardian & Feral role split first
  if (cls.toLowerCase() === 'druid') {
    const specLower = spec.toLowerCase();
    if (specLower === 'guardian') {
      return policy.specs['Druid/Feral Tank'] ?? null;
    }
    if (specLower.startsWith('feral')) {
      if (roleNorm === 'tank' || /tank/i.test(spec)) {
        return policy.specs['Druid/Feral Tank'] ?? null;
      }
      if (roleNorm === 'dps' || /dps|cat/i.test(spec)) {
        return policy.specs['Druid/Feral DPS'] ?? null;
      }
    }
  }

  // Exact WCL alias lookup (case-insensitive)
  const candidates = [
    role ? `${cls}/${spec}/${role}` : '',
    spec ? `${cls}/${spec}` : '',
    `${cls}/All`,
  ].filter(Boolean);

  const wclLower = new Map<string, string>();
  for (const [k, v] of Object.entries(policy.wclAliasMap)) {
    wclLower.set(k.toLowerCase(), v);
  }
  for (const c of candidates) {
    const mapped = wclLower.get(c.toLowerCase());
    if (mapped && policy.specs[mapped]) return policy.specs[mapped];
  }

  // Canonical slug fallback (`class:spec`)
  if (spec) {
    const slug = `${cls.toLowerCase()}:${spec.toLowerCase().replace(/\s+/g, '-')}`;
    const mapped = policy.aliasMap[slug];
    if (mapped && policy.specs[mapped]) return policy.specs[mapped];
  }

  return null;
}

// ---------------------------------------------------------------------------
// Derivation Logic (Sean's 2026-12-22 rules)
// ---------------------------------------------------------------------------

const RESOURCE_RECOVERY_ITEM_RE = /\b(dark rune|demonic rune|thistle tea|healthstone)\b/i;

function isResourceRecoveryRow(row: RawAllConsumablesRow): boolean {
  if (row.section.trim().toLowerCase() === 'resource recovery') return true;
  if (RESOURCE_RECOVERY_ITEM_RE.test(row.item)) return true;
  return false;
}

function isTbdRow(row: RawAllConsumablesRow): boolean {
  if (row.expectation.trim().toLowerCase() === 'tbd') return true;
  if (row.item.includes('?')) return true;
  return false;
}

function normalizePolicySpec(className: string, rawSpec: string, role: string): {
  spec: string;
  policyKey: string;
} {
  const cls = className.trim();
  const sp = rawSpec.trim();
  const rl = role.trim();

  // Rule 1: Druid Feral split by Role into Feral DPS and Feral Tank
  if (cls.toLowerCase() === 'druid' && sp.toLowerCase() === 'feral') {
    const suffix = rl.toLowerCase() === 'tank' ? 'Tank' : 'DPS';
    const spec = `Feral ${suffix}`;
    return { spec, policyKey: `${cls}/${spec}` };
  }

  return { spec: sp, policyKey: `${cls}/${sp}` };
}

function parseRawRows(sheetValues: readonly (readonly unknown[])[]): RawAllConsumablesRow[] {
  if (!Array.isArray(sheetValues) || sheetValues.length === 0) {
    throw new Error(`Source tab "${SOURCE_CONSUMABLES_TAB}" is empty`);
  }

  const headerRow: string[] = (sheetValues[0] ?? []).map((c: unknown) => String(c ?? '').trim());
  const findCol = (predicate: (h: string) => boolean, fallback: number): number => {
    const idx = headerRow.findIndex((h: string) => predicate(h.toLowerCase()));
    return idx >= 0 ? idx : fallback;
  };

  const expIdx = headerRow.findIndex((h: string) => h.toLowerCase() === 'guild expectation');
  if (expIdx < 0) {
    throw new Error(`Source tab "${SOURCE_CONSUMABLES_TAB}" is missing the "Guild Expectation" column`);
  }

  const classIdx = findCol(h => h === 'class', 0);
  const specIdx = findCol(h => h === 'spec', 1);
  const roleIdx = findCol(h => h === 'role', 2);
  const sectionIdx = findCol(h => h === 'section', 3);
  const typeIdx = findCol(h => h.startsWith('type'), 4);
  const itemIdx = findCol(h => h === 'item', 5);
  const tierIdx = findCol(h => h.startsWith('tier'), 6);
  const notesIdx = findCol(h => h.startsWith('notes'), 7);

  const parsed: RawAllConsumablesRow[] = [];
  for (let i = 1; i < sheetValues.length; i++) {
    const row = sheetValues[i];
    if (!Array.isArray(row)) continue;
    const className = String(row[classIdx] ?? '').trim();
    const spec = String(row[specIdx] ?? '').trim();
    const role = String(row[roleIdx] ?? '').trim();
    const section = String(row[sectionIdx] ?? '').trim();
    const typeEffect = String(row[typeIdx] ?? '').trim();
    const item = String(row[itemIdx] ?? '').trim();
    const tier = String(row[tierIdx] ?? '').trim();
    const notes = String(row[notesIdx] ?? '').trim();
    const expectation = String(row[expIdx] ?? '').trim();

    if (!className || !spec || !item) continue;
    parsed.push({
      rowNumber: i + 1,
      className,
      spec,
      role,
      section,
      typeEffect,
      item,
      tier,
      notes,
      expectation,
    });
  }

  return parsed;
}

interface DedupItemBucket {
  item: string;
  tier: string;
  types: string[];
  notes: string[];
}

function addDedupItem(map: Map<string, DedupItemBucket>, row: RawAllConsumablesRow): void {
  const key = row.item.trim().toLowerCase();
  let bucket = map.get(key);
  if (!bucket) {
    bucket = { item: row.item.trim(), tier: row.tier.trim(), types: [], notes: [] };
    map.set(key, bucket);
  } else if (bucket.tier.toLowerCase() !== 'primary' && row.tier.trim().toLowerCase() === 'primary') {
    bucket.tier = row.tier.trim();
  }
  if (row.typeEffect && !bucket.types.includes(row.typeEffect)) {
    bucket.types.push(row.typeEffect);
  }
  if (row.notes && !bucket.notes.includes(row.notes)) {
    bucket.notes.push(row.notes);
  }
}

/**
 * Strip trailing qualifiers like `(Relevant food)`, `/Any food`, `/any food`,
 * `/Any Food`, or `/Any Relevant` from a food item label.
 */
export function cleanBestFoodName(rawItem: string): string {
  return rawItem
    .trim()
    .replace(/\s*\/\s*any\s+(?:relevant\s+)?food\b.*$/i, '')
    .replace(/\s*\/\s*any\s+relevant\b.*$/i, '')
    .replace(/\s*\(\s*relevant\s+food\s*\)\s*$/i, '')
    .trim();
}

function resolveBestFood(map: Map<string, DedupItemBucket>): {
  foodBest: string | null;
  foodDisplay: string | null;
} {
  const buckets = [...map.values()];
  if (buckets.length === 0) return { foodBest: null, foodDisplay: null };
  const chosen = buckets.find(b => b.tier.toLowerCase() === 'primary') ?? buckets[0];
  const foodBest = cleanBestFoodName(chosen.item) || chosen.item.trim();
  return {
    foodBest,
    foodDisplay: `${foodBest} / Any Relevant`,
  };
}

function toPolicyGroup(
  map: Map<string, DedupItemBucket>,
  multiMode: 'all' | 'pick_one',
): PolicyItemGroup | null {
  const buckets = [...map.values()];
  if (buckets.length === 0) return null;
  const items = buckets.map(b => b.item);
  const types = [...new Set(buckets.flatMap(b => b.types))];
  const notes = [...new Set(buckets.flatMap(b => b.notes))];
  return {
    mode: items.length > 1 ? multiMode : 'all',
    items,
    types,
    notes,
  };
}

/**
 * Build Weapon Buff policy group applying Sean's rules:
 *   - Rule 4B: If `Elemental Sharpening Stone` is present for the class/spec, it
 *     must be used and `Dense Weightstone` / `Dense Sharpening Stone` are dropped.
 *   - Stacking/additive weapon buffs (Warlock `Major Spellstone` + `Wizard Oil`,
 *     Rogue dual-wield Poisons + sharpening stone) use `mode: 'all'`.
 *   - Mutually exclusive 1-weapon options (Ret Paladin oils, Feral Tank Mace/Staff
 *     vs Polearm stones) use `mode: 'pick_one'`.
 */
function toWeaponBuffPolicyGroup(map: Map<string, DedupItemBucket>): PolicyItemGroup | null {
  const filtered = new Map<string, DedupItemBucket>(map);
  const hasElementalStone = [...filtered.keys()].some(k => k === 'elemental sharpening stone');
  if (hasElementalStone) {
    filtered.delete('dense weightstone');
    filtered.delete('dense sharpening stone');
  }

  const buckets = [...filtered.values()];
  if (buckets.length === 0) return null;

  const hasAdditiveStack = buckets.some(
    b => /poison|spellstone/i.test(b.item) || b.types.some(t => /poison|spellstone/i.test(t)),
  );
  const multiMode: 'all' | 'pick_one' = hasAdditiveStack ? 'all' : 'pick_one';
  return toPolicyGroup(filtered, multiMode);
}

/**
 * Normalize required Resource Recovery items per spec:
 *   - Collapses any combination of `Dark Rune/Demonic Rune`, `Dark Rune`, and
 *     `Demonic Rune` (when both runes or the combined entry are present) into
 *     a single canonical `"Dark Rune/Demonic Rune"` either/or entry.
 *   - Preserves all other distinct required items (e.g. `Thistle Tea`).
 */
function toResourceRecoveryList(map: Map<string, DedupItemBucket>): string[] {
  const keys = [...map.keys()];
  const hasCombinedRune = keys.some(k => k === 'dark rune/demonic rune');
  const hasDarkRune = keys.some(k => k === 'dark rune');
  const hasDemonicRune = keys.some(k => k === 'demonic rune');
  const collapseRunes = hasCombinedRune || (hasDarkRune && hasDemonicRune);

  const out: string[] = [];
  let emittedRune = false;
  for (const [key, bucket] of map.entries()) {
    if (collapseRunes && (key === 'dark rune/demonic rune' || key === 'dark rune' || key === 'demonic rune')) {
      if (!emittedRune) {
        out.push('Dark Rune/Demonic Rune');
        emittedRune = true;
      }
      continue;
    }
    out.push(bucket.item);
  }
  return out;
}

export interface DerivePolicyMeta {
  policyVersion?: string;
  generatedAt?: string;
  sourceTab?: string;
  workbookTitle?: string;
}

/**
 * Deterministically derive the official Required Consumables policy document
 * from raw rows read off the `All Consumables` Google Sheet tab.
 */
export function deriveRequiredConsumablesPolicy(
  sheetValues: readonly (readonly unknown[])[],
  meta: DerivePolicyMeta = {},
): RequiredConsumablesPolicyDocument {
  const generatedAt = meta.generatedAt ?? new Date().toISOString();
  const policyVersion = meta.policyVersion ?? generatedAt.slice(0, 10);
  const sourceTab = meta.sourceTab ?? SOURCE_CONSUMABLES_TAB;

  const rawRows = parseRawRows(sheetValues);
  const sourceRequiredRowCount = rawRows.filter(
    r => r.expectation.toLowerCase() === 'required',
  ).length;

  interface SpecAccumulator {
    policyKey: string;
    className: string;
    spec: string;
    role: string;
    flask: Map<string, DedupItemBucket>;
    flaskTbdNote?: string;
    elixirs: Map<string, DedupItemBucket>;
    weaponBuff: Map<string, DedupItemBucket>;
    food: Map<string, DedupItemBucket>;
    potions: Map<string, DedupItemBucket>;
    ammo: Map<string, DedupItemBucket>;
    resourceRecovery: Map<string, DedupItemBucket>;
    special: Map<string, DedupItemBucket>;
    tbdItems: Array<{ section: string; item: string; reason: string }>;
  }

  const accMap = new Map<string, SpecAccumulator>();
  const getOrCreateAcc = (row: RawAllConsumablesRow): SpecAccumulator => {
    const { spec, policyKey } = normalizePolicySpec(row.className, row.spec, row.role);
    let acc = accMap.get(policyKey);
    if (!acc) {
      acc = {
        policyKey,
        className: row.className,
        spec,
        role: row.role,
        flask: new Map(),
        elixirs: new Map(),
        weaponBuff: new Map(),
        food: new Map(),
        potions: new Map(),
        ammo: new Map(),
        resourceRecovery: new Map(),
        special: new Map(),
        tbdItems: [],
      };
      accMap.set(policyKey, acc);
    }
    return acc;
  };

  const globalTbdItems: PolicyTbdItem[] = [];

  for (const row of rawRows) {
    // Rule 1: Ignore Rogue Subtlety non-required extras
    if (row.className.toLowerCase() === 'rogue' && row.spec.toLowerCase() === 'subtlety') {
      continue;
    }

    const expLower = row.expectation.toLowerCase();
    const isRequired = expLower === 'required';
    const isExplicitTbd = expLower === 'tbd';
    const isHunter = row.className.toLowerCase() === 'hunter';

    if (!isRequired && !isExplicitTbd) continue;

    // Rule 3: Resource Recovery (runes, teas, healthstones) — include Required rows
    // (also catches runes misfiled under Potions, e.g. Priest Holy/Discipline)
    if (isResourceRecoveryRow(row)) {
      if (isRequired && !isTbdRow(row)) {
        const acc = getOrCreateAcc(row);
        addDedupItem(acc.resourceRecovery, row);
      }
      continue;
    }

    // Rule 7: Exclude TBD rows (explicit TBD expectation or "?" pending-decision item)
    if (isTbdRow(row)) {
      const acc = getOrCreateAcc(row);
      const reason = isExplicitTbd
        ? 'Marked TBD on All Consumables tab (pending officer decision)'
        : 'Pending officer decision ("?" in item text on All Consumables tab)';
      const alreadyTracked = acc.tbdItems.some(
        t => t.section === row.section && t.item.toLowerCase() === row.item.toLowerCase(),
      );
      if (!alreadyTracked) {
        acc.tbdItems.push({ section: row.section, item: row.item, reason });
        globalTbdItems.push({
          policyKey: acc.policyKey,
          class: acc.className,
          spec: acc.spec,
          role: acc.role,
          section: row.section,
          item: row.item,
          reason,
        });
      }
      if (row.section.toLowerCase() === 'flasks') {
        acc.flaskTbdNote = row.item;
      }
      continue;
    }

    // Rule 2: Potion policy — DPS combat potions excluded (except Hunter mana potions);
    // Healers keep mana potions; Tanks keep Greater Stoneshield.
    const sectionLower = row.section.toLowerCase();
    if (sectionLower === 'potions') {
      const roleLower = row.role.toLowerCase();
      if (roleLower === 'dps') {
        if (!(isHunter && /mana potion/i.test(row.item))) {
          continue;
        }
      } else if (roleLower === 'tank' && !/stoneshield/i.test(row.item)) {
        continue;
      } else if (roleLower === 'healer' && !/mana potion/i.test(row.item)) {
        continue;
      }
    }

    const acc = getOrCreateAcc(row);
    if (sectionLower === 'flasks') {
      addDedupItem(acc.flask, row);
    } else if (sectionLower.startsWith('elixir')) {
      addDedupItem(acc.elixirs, row);
    } else if (sectionLower === 'weapon buffs') {
      addDedupItem(acc.weaponBuff, row);
    } else if (sectionLower === 'food') {
      addDedupItem(acc.food, row);
    } else if (sectionLower === 'potions') {
      addDedupItem(acc.potions, row);
    } else if (sectionLower === 'ammo') {
      addDedupItem(acc.ammo, row);
    } else if (sectionLower === 'special') {
      addDedupItem(acc.special, row);
    }
  }

  // Deterministic ordering by (Class, Spec)
  const sortedKeys = [...accMap.keys()].sort((a, b) => {
    const accA = accMap.get(a)!;
    const accB = accMap.get(b)!;
    const cmpClass = accA.className.localeCompare(accB.className);
    if (cmpClass !== 0) return cmpClass;
    return accA.spec.localeCompare(accB.spec);
  });

  const specs: Record<string, RequiredConsumablesSpecPolicy> = {};
  for (const key of sortedKeys) {
    const acc = accMap.get(key)!;
    const flaskGroup = toPolicyGroup(acc.flask, 'pick_one');
    const { foodBest, foodDisplay } = resolveBestFood(acc.food);
    specs[key] = {
      policyKey: acc.policyKey,
      class: acc.className,
      spec: acc.spec,
      role: acc.role,
      flask: flaskGroup,
      ...(acc.flaskTbdNote && !flaskGroup
        ? { flaskStatus: 'tbd' as const, flaskTbdNote: acc.flaskTbdNote }
        : {}),
      elixirs: [...acc.elixirs.values()].map(({ item, types, notes }) => ({ item, types, notes })),
      // Rule 4B + Rule 6 & 8: Elemental Sharpening Stone dominates Dense Weightstone;
      // Rogue poisons + ES stone are additive; Ret oils / Feral Tank stones are pick-one.
      weaponBuff: toWeaponBuffPolicyGroup(acc.weaponBuff),
      foodBest,
      foodDisplay,
      food: [...acc.food.values()].map(b => b.item),
      potions: [...acc.potions.values()].map(b => b.item),
      // Rule 6: Hunter ammo arrows vs shells ("one of: ...")
      ammo: toPolicyGroup(acc.ammo, 'pick_one'),
      resourceRecovery: toResourceRecoveryList(acc.resourceRecovery),
      special: [...acc.special.values()].map(b => b.item),
      tbdItems: acc.tbdItems,
    };
  }

  globalTbdItems.sort((a, b) =>
    a.policyKey.localeCompare(b.policyKey) ||
    a.section.localeCompare(b.section) ||
    a.item.localeCompare(b.item),
  );

  const { aliasMap, wclAliasMap } = buildSpecAliasMaps(new Set(sortedKeys));

  return {
    schemaVersion: POLICY_SCHEMA_VERSION,
    policyVersion,
    generatedAt,
    sourceTab,
    ...(meta.workbookTitle ? { workbookTitle: meta.workbookTitle } : {}),
    sourceRowCount: rawRows.length,
    sourceRequiredRowCount,
    policySpecCount: sortedKeys.length,
    derivationRules: [...DERIVATION_RULES_SUMMARY],
    aliasMap,
    wclAliasMap,
    tbdItems: globalTbdItems,
    specs,
  };
}

// ---------------------------------------------------------------------------
// Sheet Rendering & Dark-Mode Formatting
// ---------------------------------------------------------------------------

function formatPolicyGroup(group: PolicyItemGroup | null, allSeparator = '; '): string {
  if (!group || group.items.length === 0) return '—';
  if (group.items.length === 1) return group.items[0];
  if (group.mode === 'pick_one') {
    return `one of: ${group.items.join(' / ')}`;
  }
  return group.items.join(allSeparator);
}

function parseWeaponBuffCell(raw: string): PolicyItemGroup | null {
  const text = raw.trim();
  if (!text || text === '—') return null;
  if (/^one of:\s*/i.test(text)) {
    const items = text
      .replace(/^one of:\s*/i, '')
      .split(/\s*\/\s*/)
      .map(s => s.trim())
      .filter(Boolean);
    return items.length > 0 ? { mode: items.length > 1 ? 'pick_one' : 'all', items, types: [], notes: [] } : null;
  }
  const items = text
    .split(/\s*(?:\+|;)\s*/)
    .map(s => s.trim())
    .filter(Boolean);
  return items.length > 0 ? { mode: 'all', items, types: [], notes: [] } : null;
}

/**
 * Preserve officer manual edits on an existing `Required Consumables` tab when
 * re-publishing from `All Consumables`:
 *   - If officers split a class's `All` row into narrower specs on the live tab
 *     (e.g. `Hunter / MM/Beast Master` + `Hunter / Survival` superseding `Hunter / All`),
 *     keep those split rows with their officer-curated Elixirs/Weapon Buff/etc.
 *   - If officers added extra elixirs directly on a matching spec row (e.g.
 *     `Warrior / Arms/Fury` adding `Elixir of Greater Strength`), preserve them.
 *   - Newly derived updates from `All Consumables` (e.g. Warlock gaining `Wizard Oil`
 *     alongside `Major Spellstone`) still flow through automatically.
 */
/** True for any label meaning "any 2% crit elixir" (Mongoose/Owl/Sages/etc.). */
function isAny2PctCritElixirItem(item: string): boolean {
  return /any\s*2%\s*crit|mongoose\s*\/\s*any\s*2%/i.test(item);
}

export function mergeExistingRequiredTabEdits(
  derived: RequiredConsumablesPolicyDocument,
  existingSheetRows: readonly (readonly unknown[])[],
): RequiredConsumablesPolicyDocument {
  if (!Array.isArray(existingSheetRows) || existingSheetRows.length < 2) return derived;
  const header = (existingSheetRows[0] ?? []).map((c: unknown) => String(c ?? '').trim().toLowerCase());
  if (header[0] !== 'class' || header[1] !== 'spec' || header[5] !== 'weapon buff') {
    return derived;
  }

  interface ParsedExistingRow {
    policyKey: string;
    className: string;
    spec: string;
    role: string;
    flask: string;
    elixirs: string[];
    weaponBuff: string;
    foodDisplay: string;
    potions: string[];
    resourceRecovery: string[];
    special: string;
  }

  const parsedRows: ParsedExistingRow[] = [];
  for (let i = 1; i < existingSheetRows.length; i++) {
    const r = existingSheetRows[i];
    if (!Array.isArray(r)) continue;
    const className = String(r[0] ?? '').trim();
    const spec = String(r[1] ?? '').trim();
    const role = String(r[2] ?? '').trim();
    if (!className || !spec || /^(policy notes|policy scope|tbd)$/i.test(className)) continue;

    const splitList = (val: unknown, sep: RegExp): string[] => {
      const s = String(val ?? '').trim();
      if (!s || s === '—') return [];
      return s.split(sep).map(x => x.trim()).filter(Boolean);
    };

    parsedRows.push({
      policyKey: `${className}/${spec}`,
      className,
      spec,
      role,
      flask: String(r[3] ?? '').trim(),
      elixirs: splitList(r[4], /\r?\n/),
      weaponBuff: String(r[5] ?? '').trim(),
      foodDisplay: String(r[6] ?? '').trim(),
      potions: splitList(r[7], /\s*;\s*/),
      resourceRecovery: splitList(r[8], /\s*;\s*/),
      special: String(r[9] ?? '').trim(),
    });
  }
  if (parsedRows.length === 0) return derived;

  const mergedSpecs: Record<string, RequiredConsumablesSpecPolicy> = {};
  for (const [k, v] of Object.entries(derived.specs)) {
    mergedSpecs[k] = {
      ...v,
      elixirs: v.elixirs.map(e => ({ ...e, types: [...e.types], notes: [...e.notes] })),
    };
  }

  // Group existing rows by class to detect manual splits of `<Class>/All`
  const existingByClass = new Map<string, ParsedExistingRow[]>();
  for (const row of parsedRows) {
    const list = existingByClass.get(row.className) ?? [];
    list.push(row);
    existingByClass.set(row.className, list);
  }

  for (const [className, rows] of existingByClass.entries()) {
    const allKey = `${className}/All`;
    const derivedAll = mergedSpecs[allKey];
    const hasAllInExisting = rows.some(r => r.policyKey === allKey);

    // If officers replaced `<Class>/All` with narrower specs (e.g. Hunter MM/Beast Master + Survival),
    // inherit shared fields from `derivedAll` and preserve each split spec's overrides.
    if (derivedAll && !hasAllInExisting && rows.length > 0) {
      delete mergedSpecs[allKey];
      for (const row of rows) {
        const elixirs: PolicyElixirEntry[] = row.elixirs.map(item => {
          const match = derivedAll.elixirs.find(e => e.item.toLowerCase() === item.toLowerCase());
          return match
            ? { ...match, item }
            : { item, types: [], notes: ['Officer manual edit on Required Consumables tab'] };
        });
        const foodBest = row.foodDisplay && row.foodDisplay !== '—'
          ? cleanBestFoodName(row.foodDisplay)
          : derivedAll.foodBest;
        mergedSpecs[row.policyKey] = {
          ...derivedAll,
          policyKey: row.policyKey,
          class: row.className,
          spec: row.spec,
          role: row.role || derivedAll.role,
          elixirs,
          weaponBuff: parseWeaponBuffCell(row.weaponBuff) ?? derivedAll.weaponBuff,
          foodBest,
          foodDisplay: foodBest ? `${foodBest} / Any Relevant` : derivedAll.foodDisplay,
          potions: row.potions.length > 0 ? row.potions : derivedAll.potions,
          resourceRecovery: row.resourceRecovery.length > 0 ? row.resourceRecovery : derivedAll.resourceRecovery,
        };
      }
      continue;
    }

    // For matching specs, preserve any officer-added elixirs not yet marked Required on All Consumables
    for (const row of rows) {
      const target = mergedSpecs[row.policyKey];
      if (!target) continue;
      for (const item of row.elixirs) {
        const already = target.elixirs.some(e => e.item.toLowerCase() === item.toLowerCase());
        const duplicateAny2Pct = isAny2PctCritElixirItem(item) && target.elixirs.some(e => isAny2PctCritElixirItem(e.item));
        if (!already && !duplicateAny2Pct) {
          target.elixirs.push({
            item,
            types: [],
            notes: ['Officer manual edit on Required Consumables tab'],
          });
        }
      }
    }
  }

  // Deterministic sort by (Class, Spec) and regenerate alias maps
  const sortedKeys = Object.keys(mergedSpecs).sort((a, b) => {
    const sa = mergedSpecs[a];
    const sb = mergedSpecs[b];
    return sa.class.localeCompare(sb.class) || sa.spec.localeCompare(sb.spec);
  });
  const sortedSpecs: Record<string, RequiredConsumablesSpecPolicy> = {};
  for (const k of sortedKeys) sortedSpecs[k] = mergedSpecs[k];

  const { aliasMap, wclAliasMap } = buildSpecAliasMaps(new Set(sortedKeys));

  return {
    ...derived,
    policySpecCount: sortedKeys.length,
    aliasMap,
    wclAliasMap,
    specs: sortedSpecs,
  };
}

export interface RequiredConsumablesSheetLayout {
  rows: string[][];
  dataRowCount: number;
  tbdCells: Array<{ row: number; col: number }>;
  mutedDashCells: Array<{ row: number; col: number }>;
}

/**
 * Render the `Required Consumables` tab rows: row 1 filterable header +
 * 1 row per policy spec (no footnote/notes block below the table).
 */
export function renderRequiredConsumablesSheetRows(
  policy: RequiredConsumablesPolicyDocument,
): RequiredConsumablesSheetLayout {
  const rows: string[][] = [[...REQUIRED_CONSUMABLES_HEADER]];
  const tbdCells: Array<{ row: number; col: number }> = [];
  const mutedDashCells: Array<{ row: number; col: number }> = [];

  const specList = Object.values(policy.specs);
  for (const sp of specList) {
    const rowIdx = rows.length;

    const flaskCell = sp.flask
      ? formatPolicyGroup(sp.flask)
      : sp.flaskStatus === 'tbd'
        ? 'TBD (pending decision)'
        : '—';

    const elixirsCell = sp.elixirs.length > 0
      ? sp.elixirs.map(e => e.item).join('\n')
      : '—';

    const weaponCell = formatPolicyGroup(sp.weaponBuff, ' + ');
    const foodCell = sp.foodDisplay ?? '—';
    const potionsCell = sp.potions.length > 0 ? sp.potions.join('; ') : '—';
    const resourceRecoveryCell = (sp.resourceRecovery ?? []).length > 0
      ? sp.resourceRecovery.join('; ')
      : '—';

    const specialParts: string[] = [];
    if (sp.ammo && sp.ammo.items.length > 0) {
      specialParts.push(`Ammo — ${formatPolicyGroup(sp.ammo)}`);
    }
    for (const s of sp.special) {
      specialParts.push(s);
    }
    const specialCell = specialParts.length > 0 ? specialParts.join('; ') : '—';

    const rendered = [
      sp.class,
      sp.spec,
      sp.role,
      flaskCell,
      elixirsCell,
      weaponCell,
      foodCell,
      potionsCell,
      resourceRecoveryCell,
      specialCell,
    ];
    rows.push(rendered);

    if (sp.flaskStatus === 'tbd') {
      tbdCells.push({ row: rowIdx, col: 3 });
    }
    for (let col = 3; col < rendered.length; col++) {
      if (rendered[col] === '—') {
        mutedDashCells.push({ row: rowIdx, col });
      }
    }
  }

  return {
    rows,
    dataRowCount: specList.length,
    tbdCells,
    mutedDashCells,
  };
}

const TAB_COLOR_REQUIRED = { red: 0.102, green: 0.7373, blue: 0.6118 }; // #1abc9c teal accent

function gridRange(
  sheetId: number,
  startRowIndex: number,
  endRowIndex: number,
  startColumnIndex: number,
  endColumnIndex: number,
): Record<string, number> {
  return { sheetId, startRowIndex, endRowIndex, startColumnIndex, endColumnIndex };
}

function repeatCellReq(
  range: Record<string, number>,
  userEnteredFormat: Record<string, unknown>,
  fields: string,
): Record<string, unknown> {
  return {
    repeatCell: {
      range,
      cell: { userEnteredFormat },
      fields,
    },
  };
}

/**
 * Build 100% idempotent Sheets API `batchUpdate` requests styling the
 * `Required Consumables` tab in dark mode (matching `DARK_THEME`), with
 * frozen header row + Class/Spec columns, readable widths, TBD amber badges,
 * BasicFilter on the spec policy rows, and a styled footnote block below.
 */
export function buildRequiredConsumablesFormatRequests(
  tab: WorkbookTabInfo,
  layout: RequiredConsumablesSheetLayout,
): Array<Record<string, unknown>> {
  const colCount = REQUIRED_CONSUMABLES_HEADER.length;
  const tableEndRow = layout.dataRowCount + 1;
  const totalRows = layout.rows.length;
  const targetGridRows = Math.max(tab.rowCount, totalRows + 50, 100);
  const targetGridCols = Math.max(tab.columnCount, colCount);

  const baseFont = {
    fontFamily: 'Roboto',
    fontSize: 10,
    foregroundColor: DARK_THEME.textPrimary,
    bold: false,
  };
  const headerBorder = {
    bottom: { style: 'SOLID', width: 2, color: DARK_THEME.borderHeader },
  };
  const subtleRowBorder = {
    bottom: { style: 'SOLID', width: 1, color: DARK_THEME.borderSubtle },
  };

  const reqs: Array<Record<string, unknown>> = [];

  // 1. Tab properties: teal accent, frozen row 1 + columns A-B (Class/Spec)
  reqs.push({
    updateSheetProperties: {
      properties: {
        sheetId: tab.sheetId,
        tabColor: TAB_COLOR_REQUIRED,
        gridProperties: {
          rowCount: targetGridRows,
          columnCount: targetGridCols,
          frozenRowCount: 1,
          frozenColumnCount: 2,
        },
      },
      fields: 'tabColor,gridProperties(rowCount,columnCount,frozenRowCount,frozenColumnCount)',
    },
  });

  // 2. Full-sheet dark canvas
  reqs.push(
    repeatCellReq(
      { sheetId: tab.sheetId },
      {
        backgroundColor: DARK_THEME.bgBase,
        textFormat: baseFont,
        verticalAlignment: 'MIDDLE',
        wrapStrategy: 'WRAP',
      },
      'userEnteredFormat(backgroundColor,textFormat,verticalAlignment,wrapStrategy)',
    ),
  );

  // 3. Header row (row 0)
  reqs.push(
    repeatCellReq(
      gridRange(tab.sheetId, 0, 1, 0, colCount),
      {
        backgroundColor: DARK_THEME.bgHeader,
        textFormat: { ...baseFont, bold: true },
        borders: headerBorder,
      },
      'userEnteredFormat(backgroundColor,textFormat,borders)',
    ),
    {
      updateDimensionProperties: {
        range: { sheetId: tab.sheetId, dimension: 'ROWS', startIndex: 0, endIndex: 1 },
        properties: { pixelSize: 36 },
        fields: 'pixelSize',
      },
    },
  );

  // 4. Data rows: alternating subtle dark zebra rows + column accents
  if (layout.dataRowCount > 0) {
    for (let i = 0; i < layout.dataRowCount; i++) {
      const rowIdx = i + 1;
      const bg = i % 2 === 1 ? DARK_THEME.bgAltRow : DARK_THEME.bgBase;
      reqs.push(
        repeatCellReq(
          gridRange(tab.sheetId, rowIdx, rowIdx + 1, 0, colCount),
          { backgroundColor: bg, borders: subtleRowBorder },
          'userEnteredFormat(backgroundColor,borders)',
        ),
      );
    }

    // Col A (Class) + Col B (Spec) bold, Col C (Role) centered
    reqs.push(
      repeatCellReq(
        gridRange(tab.sheetId, 1, tableEndRow, 0, 2),
        { textFormat: { ...baseFont, bold: true } },
        'userEnteredFormat.textFormat.bold',
      ),
      repeatCellReq(
        gridRange(tab.sheetId, 1, tableEndRow, 2, 3),
        { horizontalAlignment: 'CENTER', textFormat: { ...baseFont, foregroundColor: DARK_THEME.textMuted } },
        'userEnteredFormat(horizontalAlignment,textFormat)',
      ),
      // Col E (Elixirs): explicit text wrapping for newline-separated multi-elixir lists
      repeatCellReq(
        gridRange(tab.sheetId, 1, tableEndRow, 4, 5),
        { wrapStrategy: 'WRAP', verticalAlignment: 'MIDDLE' },
        'userEnteredFormat(wrapStrategy,verticalAlignment)',
      ),
    );

    // Muted dashes ("—")
    for (const cell of layout.mutedDashCells) {
      reqs.push(
        repeatCellReq(
          gridRange(tab.sheetId, cell.row, cell.row + 1, cell.col, cell.col + 1),
          {
            horizontalAlignment: 'CENTER',
            textFormat: { ...baseFont, foregroundColor: DARK_THEME.textMuted },
          },
          'userEnteredFormat(horizontalAlignment,textFormat)',
        ),
      );
    }

    // TBD cells in amber badge
    for (const cell of layout.tbdCells) {
      reqs.push(
        repeatCellReq(
          gridRange(tab.sheetId, cell.row, cell.row + 1, cell.col, cell.col + 1),
          {
            backgroundColor: DARK_THEME.softBg,
            textFormat: { ...baseFont, bold: true, foregroundColor: DARK_THEME.softText },
          },
          'userEnteredFormat(backgroundColor,textFormat)',
        ),
      );
    }
  }

  // 5. Active BasicFilter on header + policy spec rows
  reqs.push({
    setBasicFilter: {
      filter: {
        range: gridRange(tab.sheetId, 0, tableEndRow, 0, colCount),
      },
    },
  });

  // 6. Readable column widths + auto-resize data row heights to fit multiline Elixirs cells:
  //    Class | Spec | Role | Flask | Elixirs | Weapon Buff | Food (pick 1) | Potions | Resource Recovery | Special
  const widthsPx = [95, 145, 75, 200, 340, 260, 290, 230, 190, 250];
  for (let idx = 0; idx < widthsPx.length; idx++) {
    reqs.push({
      updateDimensionProperties: {
        range: {
          sheetId: tab.sheetId,
          dimension: 'COLUMNS',
          startIndex: idx,
          endIndex: idx + 1,
        },
        properties: { pixelSize: widthsPx[idx] },
        fields: 'pixelSize',
      },
    });
  }
  if (layout.dataRowCount > 0) {
    reqs.push({
      autoResizeDimensions: {
        dimensions: {
          sheetId: tab.sheetId,
          dimension: 'ROWS',
          startIndex: 1,
          endIndex: tableEndRow,
        },
      },
    });
  }

  return reqs;
}

// ---------------------------------------------------------------------------
// Live Publisher (read All Consumables -> write Required Consumables + JSON)
// ---------------------------------------------------------------------------

export interface PublishRequiredConsumablesOptions {
  sheets?: GoogleSheetsService;
  adapter?: SheetsAdapter;
  env?: Record<string, string | undefined>;
  sheetId?: string;
  sourceTab?: string;
  targetTab?: string;
  jsonOutputPath?: string;
  policyVersion?: string;
  generatedAt?: string;
  log?: (msg: string) => void;
  logError?: (msg: string) => void;
}

export interface PublishRequiredConsumablesResult {
  ok: boolean;
  workbookTitle?: string;
  sourceTab: string;
  targetTab: string;
  createdTab?: boolean;
  policySpecCount: number;
  totalRowsWritten: number;
  formatted?: boolean;
  jsonOutputPath?: string;
  policy?: RequiredConsumablesPolicyDocument;
  error?: string;
  errorCode?: string;
}

/**
 * End-to-end publisher:
 *   1. Reads live `All Consumables` tab from Google Sheets
 *   2. Derives official policy per Sean's 2026-12-22 rules
 *   3. Creates/updates `Required Consumables` tab in dark mode (without touching other tabs)
 *   4. Writes `src/data/forever-consumables-policy.json` (if `jsonOutputPath` specified)
 */
export async function publishRequiredConsumablesPolicy(
  options: PublishRequiredConsumablesOptions = {},
): Promise<PublishRequiredConsumablesResult> {
  const env = options.env ?? process.env;
  const sourceTab = options.sourceTab?.trim() || SOURCE_CONSUMABLES_TAB;
  const targetTab = options.targetTab?.trim() || REQUIRED_CONSUMABLES_TAB;
  const log = options.log ?? ((m: string) => console.log(m));
  const logError = options.logError ?? ((m: string) => console.error(m));

  const base: PublishRequiredConsumablesResult = {
    ok: false,
    sourceTab,
    targetTab,
    policySpecCount: 0,
    totalRowsWritten: 0,
  };

  const sheets = options.sheets ?? new GoogleSheetsService({
    adapter: options.adapter,
    env,
    sheetId: options.sheetId,
    tabTitle: sourceTab,
  });

  if (!sheets.hasCustomAdapter && !sheetsCredsPresent(env)) {
    const msg = 'Google Sheets credentials not configured (set GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_REFRESH_TOKEN / GOOGLE_SHEET_ID in .env).';
    logError(`[required-consumables] ${msg}`);
    return { ...base, error: msg, errorCode: 'NOT_AUTHENTICATED' };
  }

  const sheetId = sheets.sheetId;
  if (!sheetId || /your_/.test(sheetId)) {
    const msg = 'no Google Sheet ID configured — set GOOGLE_SHEET_ID in .env';
    logError(`[required-consumables] ${msg}`);
    return { ...base, error: msg, errorCode: 'MISSING_SHEET' };
  }

  try {
    const encodedId = encodeURIComponent(sheetId);
    let workbook = await sheets.getWorkbookTabs();

    const srcMeta = workbook.tabs.find(t => t.title.toLowerCase() === sourceTab.toLowerCase());
    if (!srcMeta) {
      throw new GoogleSheetsError(
        'MISSING_SHEET',
        `source tab "${sourceTab}" not found in workbook "${workbook.workbookTitle}"`,
      );
    }

    // 1. Read live All Consumables tab
    const srcRange = encodeURIComponent(`${quoteSheetTab(srcMeta.title)}!A:Z`);
    const srcRes = await sheets.request(
      `/v4/spreadsheets/${encodedId}/values/${srcRange}`,
    ) as { values?: unknown[][] };

    let policy = deriveRequiredConsumablesPolicy(srcRes.values ?? [], {
      policyVersion: options.policyVersion,
      generatedAt: options.generatedAt,
      sourceTab: srcMeta.title,
      workbookTitle: workbook.workbookTitle,
    });

    // 2. Ensure target tab exists (append without reordering existing tabs);
    //    if it already exists, read its current rows to preserve any officer manual edits.
    let targetMeta = workbook.tabs.find(t => t.title.toLowerCase() === targetTab.toLowerCase());
    let createdTab = false;

    if (targetMeta) {
      const existingRange = encodeURIComponent(`${quoteSheetTab(targetMeta.title)}!A:J`);
      try {
        const existingRes = await sheets.request(
          `/v4/spreadsheets/${encodedId}/values/${existingRange}`,
        ) as { values?: unknown[][] };
        if (Array.isArray(existingRes.values) && existingRes.values.length >= 2) {
          policy = mergeExistingRequiredTabEdits(policy, existingRes.values);
        }
      } catch {
        // Ignore read-back errors on stub adapters; fall back to pure derived policy
      }
    }

    const layout = renderRequiredConsumablesSheetRows(policy);

    if (!targetMeta) {
      if (!sheets.hasBatchUpdate) {
        throw new GoogleSheetsError(
          'MISSING_SHEET',
          `target tab "${targetTab}" missing in workbook "${workbook.workbookTitle}" (batchUpdate unavailable to auto-create)`,
        );
      }
      const addResp = await sheets.batchUpdate(
        `/v4/spreadsheets/${encodedId}:batchUpdate`,
        {
          requests: [
            {
              addSheet: {
                properties: {
                  title: targetTab,
                  gridProperties: {
                    rowCount: Math.max(100, layout.rows.length + 50),
                    columnCount: REQUIRED_CONSUMABLES_HEADER.length,
                  },
                },
              },
            },
          ],
        },
      ) as {
        replies?: Array<{
          addSheet?: {
            properties?: {
              sheetId?: number;
              title?: string;
              index?: number;
              gridProperties?: { rowCount?: number; columnCount?: number };
            };
          };
        }>;
      };

      const p = addResp?.replies?.[0]?.addSheet?.properties;
      if (p && typeof p.sheetId === 'number') {
        targetMeta = {
          sheetId: p.sheetId,
          title: p.title ?? targetTab,
          index: typeof p.index === 'number' ? p.index : workbook.tabs.length,
          rowCount: p.gridProperties?.rowCount ?? Math.max(100, layout.rows.length + 50),
          columnCount: p.gridProperties?.columnCount ?? REQUIRED_CONSUMABLES_HEADER.length,
        };
      } else {
        workbook = await sheets.getWorkbookTabs();
        targetMeta = workbook.tabs.find(t => t.title.toLowerCase() === targetTab.toLowerCase());
      }
      createdTab = true;
    }

    if (!targetMeta) {
      throw new GoogleSheetsError(
        'MISSING_SHEET',
        `failed to resolve target tab "${targetTab}" in workbook "${workbook.workbookTitle}"`,
      );
    }

    // 3. Ensure grid has enough rows/columns before writing
    if (
      sheets.hasBatchUpdate &&
      (targetMeta.rowCount < layout.rows.length || targetMeta.columnCount < REQUIRED_CONSUMABLES_HEADER.length)
    ) {
      const grownRows = Math.max(targetMeta.rowCount, layout.rows.length + 50, 100);
      const grownCols = Math.max(targetMeta.columnCount, REQUIRED_CONSUMABLES_HEADER.length);
      await sheets.batchUpdate(
        `/v4/spreadsheets/${encodedId}:batchUpdate`,
        {
          requests: [
            {
              updateSheetProperties: {
                properties: {
                  sheetId: targetMeta.sheetId,
                  gridProperties: { rowCount: grownRows, columnCount: grownCols },
                },
                fields: 'gridProperties(rowCount,columnCount)',
              },
            },
          ],
        },
      );
      targetMeta = { ...targetMeta, rowCount: grownRows, columnCount: grownCols };
    }

    // 4. Clear + write rows
    const clearRange = encodeURIComponent(`${quoteSheetTab(targetMeta.title)}!A:Z`);
    await sheets.clearValues(`/v4/spreadsheets/${encodedId}/values/${clearRange}:clear`);

    const writeRange = encodeURIComponent(`${quoteSheetTab(targetMeta.title)}!A1`);
    await sheets.updateValues(
      `/v4/spreadsheets/${encodedId}/values/${writeRange}?valueInputOption=RAW`,
      {
        range: `${quoteSheetTab(targetMeta.title)}!A1`,
        majorDimension: 'ROWS',
        values: layout.rows,
      },
    );

    // 5. Apply dark-mode formatting, frozen header, BasicFilter, and TBD styling
    let formatted = false;
    if (sheets.hasBatchUpdate) {
      const fmtReqs = buildRequiredConsumablesFormatRequests(targetMeta, layout);
      await sheets.batchUpdate(
        `/v4/spreadsheets/${encodedId}:batchUpdate`,
        { requests: fmtReqs },
      );
      formatted = true;
    }

    // 6. Write machine-readable JSON policy + alias map if requested
    if (options.jsonOutputPath) {
      fs.mkdirSync(path.dirname(options.jsonOutputPath), { recursive: true });
      fs.writeFileSync(options.jsonOutputPath, `${JSON.stringify(policy, null, 2)}\n`, 'utf-8');
    }

    log(
      `[required-consumables] published "${targetMeta.title}" (${policy.policySpecCount} policy specs, ` +
      `${layout.rows.length} total rows, ${policy.tbdItems.length} TBD item(s)) from "${srcMeta.title}" in "${workbook.workbookTitle}"` +
      `${createdTab ? ' [created tab]' : ''}` +
      `${options.jsonOutputPath ? ` -> ${options.jsonOutputPath}` : ''}`,
    );

    return {
      ok: true,
      workbookTitle: workbook.workbookTitle,
      sourceTab: srcMeta.title,
      targetTab: targetMeta.title,
      createdTab,
      policySpecCount: policy.policySpecCount,
      totalRowsWritten: layout.rows.length,
      formatted,
      ...(options.jsonOutputPath ? { jsonOutputPath: options.jsonOutputPath } : {}),
      policy,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const code = err instanceof GoogleSheetsError ? err.code : 'UNKNOWN';
    const hint = err instanceof GoogleSheetsError && err.hint ? ` (${err.hint})` : '';
    logError(`[required-consumables] publish failed [${code}]: ${message}${hint}`);
    return { ...base, error: message, errorCode: code };
  }
}
