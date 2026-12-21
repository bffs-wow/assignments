/**
 * Empirical Top-100 WCL consumable usage analyzer per class/spec (Issue #107 / T23).
 *
 * Data pipeline (verified live on `forever.warcraftlogs.com`):
 *   1. `worldData.encounter(id).characterRankings(className, specName, metric, page: 1)`
 *      for all 28 WoW Forever spec-role combos (batched 7 per query; ~1 app pt + 1 DB pt
 *      per spec, persisted to disk so re-runs spend 0 DB pts).
 *   2. Greedy multi-spec deduplication across `(reportCode, fightID)` so top-guild kills
 *      containing multiple top-100 specs are fetched ONCE (3 app pts, 0 DB pts per unique
 *      report-fight via combined `masterData + events(CombatantInfo) + events(Casts)`).
 *   3. Reuses `src/performance/extract.ts` parsers (`classifyPrePullAuras`, `parseGearSlots`,
 *      `classifyConsumableCast`, `buildBatchEnchantQuery`) plus WoW Forever aura/item
 *      canonicalization (e.g. `Supreme Power` -> `Flask of Supreme Power`, Blasted Lands,
 *      Forever raid flasks, scrolls) and cross-references every item against T21's
 *      Wowhead Forever consumables reference (`Primary` / `Alternative` / `Not on Wowhead`).
 *   4. Quota-aware & resumable: checkpoints extracted `(reportCode, fightID)` payloads to
 *      disk after every batch and stops cleanly before exhausting the 1000 app pts/hr
 *      WCL budget so subsequent runs resume with 0 wasted queries.
 */
import fs from 'node:fs';
import path from 'node:path';

import type WCLService from '../services/wcl.ts';
import type { RateLimit } from '../services/wcl.ts';
import {
  buildBatchEnchantQuery,
  classifyConsumableCast,
  classifyPrePullAuras,
  parseGearSlots,
} from './extract.ts';
import { loadForeverStandards } from '../shared/forever-standards.ts';
import type { ForeverStandards } from '../shared/forever-standards.ts';

// ---------------------------------------------------------------------------
// 28 WoW Forever Spec-Role Definitions (aligned with T10 & T21)
// ---------------------------------------------------------------------------

export interface ForeverSpecDef {
  className: string;
  specName: string;
  /** Spec slug passed to WCL `characterRankings(specName: ...)`. */
  wclSpecName: string;
  role: 'Tank' | 'Healer' | 'DPS';
  metric: 'dps' | 'hps';
  /** Key in `forever-standards.json`. */
  standardsKey: string;
}

export const FOREVER_28_SPECS: readonly ForeverSpecDef[] = [
  { className: 'Druid', specName: 'Balance', wclSpecName: 'Balance', role: 'DPS', metric: 'dps', standardsKey: 'druid:balance' },
  { className: 'Druid', specName: 'Feral', wclSpecName: 'Feral', role: 'DPS', metric: 'dps', standardsKey: 'druid:feral-dps' },
  { className: 'Druid', specName: 'Feral', wclSpecName: 'Guardian', role: 'Tank', metric: 'dps', standardsKey: 'druid:feral-tank' },
  { className: 'Druid', specName: 'Restoration', wclSpecName: 'Restoration', role: 'Healer', metric: 'hps', standardsKey: 'druid:restoration' },
  { className: 'Hunter', specName: 'Beast Mastery', wclSpecName: 'BeastMastery', role: 'DPS', metric: 'dps', standardsKey: 'hunter:beast-mastery' },
  { className: 'Hunter', specName: 'Marksmanship', wclSpecName: 'Marksmanship', role: 'DPS', metric: 'dps', standardsKey: 'hunter:marksmanship' },
  { className: 'Hunter', specName: 'Survival', wclSpecName: 'Survival', role: 'DPS', metric: 'dps', standardsKey: 'hunter:survival' },
  { className: 'Mage', specName: 'Arcane', wclSpecName: 'Arcane', role: 'DPS', metric: 'dps', standardsKey: 'mage:arcane' },
  { className: 'Mage', specName: 'Fire', wclSpecName: 'Fire', role: 'DPS', metric: 'dps', standardsKey: 'mage:fire' },
  { className: 'Mage', specName: 'Frost', wclSpecName: 'Frost', role: 'DPS', metric: 'dps', standardsKey: 'mage:frost' },
  { className: 'Paladin', specName: 'Holy', wclSpecName: 'Holy', role: 'Healer', metric: 'hps', standardsKey: 'paladin:holy' },
  { className: 'Paladin', specName: 'Protection', wclSpecName: 'Protection', role: 'Tank', metric: 'dps', standardsKey: 'paladin:protection' },
  { className: 'Paladin', specName: 'Retribution', wclSpecName: 'Retribution', role: 'DPS', metric: 'dps', standardsKey: 'paladin:retribution' },
  { className: 'Priest', specName: 'Discipline', wclSpecName: 'Discipline', role: 'Healer', metric: 'hps', standardsKey: 'priest:discipline' },
  { className: 'Priest', specName: 'Holy', wclSpecName: 'Holy', role: 'Healer', metric: 'hps', standardsKey: 'priest:holy' },
  { className: 'Priest', specName: 'Shadow', wclSpecName: 'Shadow', role: 'DPS', metric: 'dps', standardsKey: 'priest:shadow' },
  { className: 'Rogue', specName: 'Assassination', wclSpecName: 'Assassination', role: 'DPS', metric: 'dps', standardsKey: 'rogue:assassination' },
  { className: 'Rogue', specName: 'Combat', wclSpecName: 'Combat', role: 'DPS', metric: 'dps', standardsKey: 'rogue:combat' },
  { className: 'Rogue', specName: 'Subtlety', wclSpecName: 'Subtlety', role: 'DPS', metric: 'dps', standardsKey: 'rogue:subtlety' },
  { className: 'Shaman', specName: 'Elemental', wclSpecName: 'Elemental', role: 'DPS', metric: 'dps', standardsKey: 'shaman:elemental' },
  { className: 'Shaman', specName: 'Enhancement', wclSpecName: 'Enhancement', role: 'DPS', metric: 'dps', standardsKey: 'shaman:enhancement' },
  { className: 'Shaman', specName: 'Restoration', wclSpecName: 'Restoration', role: 'Healer', metric: 'hps', standardsKey: 'shaman:restoration' },
  { className: 'Warlock', specName: 'Affliction', wclSpecName: 'Affliction', role: 'DPS', metric: 'dps', standardsKey: 'warlock:affliction' },
  { className: 'Warlock', specName: 'Demonology', wclSpecName: 'Demonology', role: 'DPS', metric: 'dps', standardsKey: 'warlock:demonology' },
  { className: 'Warlock', specName: 'Destruction', wclSpecName: 'Destruction', role: 'DPS', metric: 'dps', standardsKey: 'warlock:destruction' },
  { className: 'Warrior', specName: 'Arms', wclSpecName: 'Arms', role: 'DPS', metric: 'dps', standardsKey: 'warrior:arms' },
  { className: 'Warrior', specName: 'Fury', wclSpecName: 'Fury', role: 'DPS', metric: 'dps', standardsKey: 'warrior:fury' },
  { className: 'Warrior', specName: 'Protection', wclSpecName: 'Protection', role: 'Tank', metric: 'dps', standardsKey: 'warrior:protection' },
];

export function specKeyOf(spec: Pick<ForeverSpecDef, 'className' | 'specName' | 'role'>): string {
  return `${spec.className}|${spec.specName}|${spec.role}`;
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type TopConsumableCategory =
  | 'Flask'
  | 'Elixir'
  | 'Food'
  | 'Weapon Buff'
  | 'Potion'
  | 'Rune'
  | 'Explosive'
  | 'Utility'
  | 'Healthstone';

export const CATEGORY_ORDER: readonly TopConsumableCategory[] = [
  'Flask',
  'Elixir',
  'Food',
  'Weapon Buff',
  'Potion',
  'Rune',
  'Explosive',
  'Utility',
  'Healthstone',
];

export type WowheadTierMatch =
  | 'Primary'
  | 'Alternative'
  | 'Not on Wowhead'
  | 'Standards: Minimum'
  | 'Standards: Good'
  | 'Standards: Luxury';

export interface TopConsumableItemEntry {
  name: string;
  abilityIds: number[];
  count: number;
  pct: number;
  vsWowheadTier: WowheadTierMatch;
}

export interface SpecTopConsumables {
  className: string;
  specName: string;
  wclSpecName: string;
  role: 'Tank' | 'Healer' | 'DPS';
  metric: 'dps' | 'hps';
  encounters: Array<{ id: number; name: string }>;
  parsesAvailable: number;
  parsesSampled: number;
  /** Percentage of sampled parses having >=1 consumable in each category. */
  categoryCoverage: Record<TopConsumableCategory, { count: number; pct: number }>;
  /** Ranked usage per item grouped by category. */
  itemsByCategory: Partial<Record<TopConsumableCategory, TopConsumableItemEntry[]>>;
}

export interface TopConsumablesCostLedger {
  rankingsQueries: number;
  reportFightQueries: number;
  enchantBatchQueries: number;
  appPointsSpent: number;
  dbPointsSpent: number;
  rateLimitAfter: RateLimit | null;
}

export interface TopConsumablesDataset {
  schemaVersion: '1.0.0';
  generatedAt: string;
  instance: 'forever';
  encounters: Array<{ id: number; name: string; zone: string }>;
  totalSpecs: number;
  totalParsesSampled: number;
  uniqueReportFightsQueried: number;
  wowheadReferenceSource: string;
  costLedger: TopConsumablesCostLedger;
  specs: SpecTopConsumables[];
}

export interface RankingEntry {
  name: string;
  class: string;
  spec: string;
  amount: number;
  bracketData?: number;
  report?: { code: string; fightID: number; startTime?: number };
  guild?: { id?: number; name?: string } | null;
  server?: { name?: string; region?: string } | null;
}

export interface SpecRankingsCache {
  encounterId: number;
  encounterName: string;
  fetchedAt: string;
  specs: Record<string, {
    className: string;
    specName: string;
    wclSpecName: string;
    role: 'Tank' | 'Healer' | 'DPS';
    metric: 'dps' | 'hps';
    count: number;
    hasMorePages: boolean;
    rankings: RankingEntry[];
  }>;
}

export interface ExtractedPlayerConsumables {
  name: string;
  className: string;
  auras: Array<{ id: number; name: string }>;
  weaponTempEnchantIds: number[];
  consumableCasts: Array<{ id: number; name: string; category: TopConsumableCategory }>;
}

export interface TopConsumablesCheckpoint {
  version: 1;
  encounterId: number;
  updatedAt: string;
  /** Keyed by `${reportCode}:${fightID}`. */
  reportFights: Record<string, {
    reportCode: string;
    fightId: number;
    fetchedAt: string;
    players: Record<string, ExtractedPlayerConsumables>;
  }>;
  enchantCatalog: Record<number, string>;
  costLedger: TopConsumablesCostLedger;
}

/** Shape of T21 `forever-consumables-reference.json` (optional external reference). */
export interface WowheadReferenceFile {
  generatedAt?: string;
  specs: Array<{
    class: string;
    spec: string;
    role: string;
    sections: Array<{
      section: string;
      types: Array<{
        type: string;
        primary: string[];
        alternatives: string[];
      }>;
    }>;
  }>;
}

// ---------------------------------------------------------------------------
// Canonical WCL Aura / Spell / Enchant Normalization (WoW Forever)
// ---------------------------------------------------------------------------

const RATE_LIMIT_FIELD =
  'rateLimitData { pointsSpentThisHour limitPerHour pointsResetIn databasePointsSpentThisHour databaseLimitPerHour }';

const ONE_HOUR = 3600;
const SEVEN_DAYS = 7 * 24 * 3600;

/** Known WCL aura/spell ID -> canonical consumable name + category overrides for Classic/Forever. */
const CANONICAL_AURA_OVERRIDES: Readonly<Record<number, { category: TopConsumableCategory; name: string }>> = {
  // Classic + Forever Flasks
  17624: { category: 'Flask', name: 'Flask of Petrification' },
  17626: { category: 'Flask', name: 'Flask of the Titans' },
  17627: { category: 'Flask', name: 'Flask of Distilled Wisdom' },
  17628: { category: 'Flask', name: 'Flask of Supreme Power' },
  17629: { category: 'Flask', name: 'Flask of Chromatic Resistance' },
  // Classic Elixirs whose WCL aura omits "Elixir of "
  3593: { category: 'Elixir', name: 'Elixir of Fortitude' },
  7844: { category: 'Elixir', name: 'Elixir of Fire Power' },
  11334: { category: 'Elixir', name: 'Elixir of Greater Agility' },
  11348: { category: 'Elixir', name: 'Elixir of Superior Defense' },
  11371: { category: 'Elixir', name: 'Gift of Arthas' },
  11390: { category: 'Elixir', name: 'Arcane Elixir' },
  11396: { category: 'Elixir', name: 'Elixir of Greater Intellect' },
  11405: { category: 'Elixir', name: 'Elixir of Greater Strength' },
  11474: { category: 'Elixir', name: 'Elixir of Shadow Power' },
  17038: { category: 'Elixir', name: 'Winterfall Firewater' },
  17535: { category: 'Elixir', name: 'Elixir of the Sages' },
  17537: { category: 'Elixir', name: 'Elixir of Brute Force' },
  17538: { category: 'Elixir', name: 'Elixir of the Mongoose' },
  17539: { category: 'Elixir', name: 'Greater Arcane Elixir' },
  21920: { category: 'Elixir', name: 'Elixir of Frost Power' },
  24363: { category: 'Elixir', name: 'Mageblood Elixir' },
  26276: { category: 'Elixir', name: 'Elixir of Greater Firepower' },
  // Juju / Blasted Lands / Zanza / Alcohol / Scrolls
  16323: { category: 'Elixir', name: 'Juju Power' },
  16329: { category: 'Elixir', name: 'Juju Might' },
  16326: { category: 'Elixir', name: 'Juju Ember' },
  16325: { category: 'Elixir', name: 'Juju Chill' },
  16327: { category: 'Elixir', name: 'Juju Guile' },
  10667: { category: 'Elixir', name: 'R.O.I.D.S.' },
  10668: { category: 'Elixir', name: 'Lung Juice Cocktail' },
  10669: { category: 'Elixir', name: 'Ground Scorpok Assay' },
  10692: { category: 'Elixir', name: 'Cerebral Cortex Compound' },
  10693: { category: 'Elixir', name: 'Gizzard Gum' },
  24382: { category: 'Elixir', name: 'Spirit of Zanza' },
  24383: { category: 'Elixir', name: 'Swiftness of Zanza' },
  24417: { category: 'Elixir', name: 'Sheen of Zanza' },
  25804: { category: 'Elixir', name: 'Rumsey Rum Black Label' },
  22789: { category: 'Elixir', name: 'Gordok Green Grog' },
  22790: { category: 'Elixir', name: "Kreeg's Stout Beatdown" },
  8117: { category: 'Elixir', name: 'Scroll of Agility III' },
  12174: { category: 'Elixir', name: 'Scroll of Agility IV' },
  8120: { category: 'Elixir', name: 'Scroll of Strength III' },
  12179: { category: 'Elixir', name: 'Scroll of Strength IV' },
  12175: { category: 'Elixir', name: 'Scroll of Protection IV' },
  12176: { category: 'Elixir', name: 'Scroll of Intellect IV' },
  12177: { category: 'Elixir', name: 'Scroll of Spirit IV' },
  12178: { category: 'Elixir', name: 'Scroll of Stamina IV' },
  // Pre-potted potions visible in CombatantInfo auras
  17540: { category: 'Potion', name: 'Greater Stoneshield Potion' },
  4941: { category: 'Potion', name: 'Stoneshield Potion' },
  // Chili / Bogling Root
  15852: { category: 'Utility', name: 'Dragonbreath Chili' },
  5665: { category: 'Utility', name: 'Bogling Root' },
};

/** Known WoW Forever combat food aura IDs (non-XP Well Fed buffs). */
const CANONICAL_FOOD_BY_ID: Readonly<Record<number, string>> = {
  18192: 'Grilled Squid',
  18194: 'Nightfin Soup',
  22730: 'Runn Tum Tuber Surprise',
  24799: 'Smoked Desert Dumplings',
  25661: "Dirge's Kickin' Chimaerok Chops",
  18141: 'Blessed Sunfruit Juice',
  18222: 'Blessed Sunfruit',
  18229: 'Blessed Sunfruit Juice',
};

/** Canonical cast spell ID -> Wowhead item name overrides (WCL logs "Restore Mana" for Major Mana Potion, etc.). */
const CANONICAL_CAST_OVERRIDES: Readonly<Record<number, { category: TopConsumableCategory; name: string }>> = {
  3169: { category: 'Potion', name: 'Limited Invulnerability Potion' },
  4042: { category: 'Potion', name: 'Superior Healing Potion' },
  4941: { category: 'Potion', name: 'Stoneshield Potion' },
  6615: { category: 'Potion', name: 'Free Action Potion' },
  9512: { category: 'Utility', name: 'Thistle Tea' },
  11729: { category: 'Healthstone', name: 'Major Healthstone' },
  11730: { category: 'Healthstone', name: 'Major Healthstone' },
  11732: { category: 'Healthstone', name: 'Major Healthstone' },
  16666: { category: 'Rune', name: 'Demonic Rune' },
  17528: { category: 'Potion', name: 'Mighty Rage Potion' },
  17531: { category: 'Potion', name: 'Major Mana Potion' },
  17534: { category: 'Potion', name: 'Major Healing Potion' },
  17540: { category: 'Potion', name: 'Greater Stoneshield Potion' },
  17543: { category: 'Potion', name: 'Greater Fire Protection Potion' },
  17544: { category: 'Potion', name: 'Greater Frost Protection Potion' },
  17546: { category: 'Potion', name: 'Greater Nature Protection Potion' },
  17548: { category: 'Potion', name: 'Greater Shadow Protection Potion' },
  17549: { category: 'Potion', name: 'Greater Arcane Protection Potion' },
  22729: { category: 'Potion', name: 'Major Rejuvenation Potion' },
  24364: { category: 'Potion', name: 'Living Action Potion' },
  27869: { category: 'Rune', name: 'Dark Rune' },
};

/** Canonical weapon temporaryEnchant ID -> Wowhead item name (WCL logs "Sharpened +8" for Dense Sharpening Stone, etc.). */
export const CANONICAL_WEAPON_BUFF_BY_ENCHANT_ID: Readonly<Record<number, string>> = {
  25: 'Shadow Oil',
  26: 'Frost Oil',
  483: 'Solid Sharpening Stone',
  484: 'Solid Weightstone',
  1643: 'Dense Sharpening Stone',
  1703: 'Dense Weightstone',
  2506: 'Elemental Sharpening Stone',
  2624: 'Minor Mana Oil',
  2625: 'Lesser Mana Oil',
  2626: 'Lesser Wizard Oil',
  2627: 'Wizard Oil',
  2628: 'Brilliant Wizard Oil',
  2629: 'Brilliant Mana Oil',
  2630: 'Consecrated Sharpening Stone',
};

/** Normalize known WCL aura/spell names to canonical consumable names. */
export function classifyTopParserAura(
  abilityId: number,
  rawName: string,
): { category: TopConsumableCategory; name: string } | null {
  const override = CANONICAL_AURA_OVERRIDES[abilityId];
  if (override) return override;

  const foodById = CANONICAL_FOOD_BY_ID[abilityId];
  if (foodById) return { category: 'Food', name: foodById };

  const trimmed = rawName.trim();
  const lower = trimmed.toLowerCase();

  // Forever raid-zone flasks (Natural Accuracy / Aggression / Swiftness, etc.)
  if (/^flask of /i.test(trimmed) || /^natural (accuracy|aggression|swiftness|fortitude|wisdom|power)\b/i.test(trimmed)) {
    const name = /^flask of /i.test(trimmed) ? trimmed : `Flask of ${trimmed}`;
    return { category: 'Flask', name };
  }

  // Scrolls (Scroll of Agility / Strength / Spirit / Intellect / Protection)
  if (/^scroll of /i.test(trimmed)) {
    return { category: 'Elixir', name: trimmed };
  }

  // Blasted Lands aura names if ID differs on Forever
  if (lower === 'rage of ages') return { category: 'Elixir', name: 'R.O.I.D.S.' };
  if (lower === 'strike of the scorpok') return { category: 'Elixir', name: 'Ground Scorpok Assay' };
  if (lower === 'spirit of boar') return { category: 'Elixir', name: 'Lung Juice Cocktail' };
  if (lower === 'infallible mind') return { category: 'Elixir', name: 'Cerebral Cortex Compound' };
  if (lower === 'spiritual domination') return { category: 'Elixir', name: 'Gizzard Gum' };

  // Reuse extract.ts pre-pull aura classifier (handles Well Fed XP Boost exclusion!)
  const buckets = classifyPrePullAuras([{ abilityId, name: trimmed, stacks: null, sourceId: null }]);
  if (buckets.detectedFlaskAuras.length > 0) {
    const name = /^flask of /i.test(trimmed) ? trimmed : `Flask of ${trimmed}`;
    return { category: 'Flask', name };
  }
  if (buckets.detectedFoodAuras.length > 0) {
    // Distinguish specific Forever Well Fed spell IDs if generic "Well Fed"
    const name = lower === 'well fed' ? 'Well Fed (Stat Food / Feast)' : trimmed;
    return { category: 'Food', name };
  }
  if (buckets.detectedElixirAuras.length > 0) {
    return { category: 'Elixir', name: trimmed };
  }

  return null;
}

const CAST_CAT_MAP: Record<string, TopConsumableCategory> = {
  potion: 'Potion',
  rune: 'Rune',
  healthstone: 'Healthstone',
  explosive: 'Explosive',
  utility: 'Utility',
};

/** Classify an in-combat friendly cast event into a TopConsumableCategory (reusing extract.ts). */
export function classifyTopParserCast(
  abilityId: number,
  rawName: string,
): { category: TopConsumableCategory; name: string } | null {
  const override = CANONICAL_CAST_OVERRIDES[abilityId];
  if (override) return override;

  const trimmed = rawName.trim();
  const matched = classifyConsumableCast(abilityId, trimmed);
  if (matched) {
    return { category: CAST_CAT_MAP[matched.category] ?? 'Utility', name: trimmed };
  }
  const lower = trimmed.toLowerCase();
  if (/\b(whipper root|night dragon'?s breath)\b/.test(lower)) {
    return { category: 'Utility', name: trimmed };
  }
  if (/\b(target dummy|arcanite dragonling|battle chicken|gnomish battle chicken|thorium grenade|iron grenade)\b/.test(lower)) {
    return { category: 'Explosive', name: trimmed };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Wowhead T21 / Standards Cross-Reference
// ---------------------------------------------------------------------------

function normItemKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/\([^)]*\)/g, '') // strip parenthetical suffixes like "(Stat Food / Feast)"
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export interface WowheadSpecIndex {
  primary: Set<string>;
  alternatives: Set<string>;
  allPrimaryRaw: string[];
  allAlternativesRaw: string[];
}

/** Known Wowhead-vs-Classic naming aliases (normalized keys). */
const ITEM_KEY_ALIASES: Readonly<Record<string, readonly string[]>> = {
  'elixir of the sages': ['elixir of sages'],
  'elixir of sages': ['elixir of the sages'],
  'elixir of greater strength': ['elixir of the giants'],
  'elixir of the giants': ['elixir of greater strength'],
  'elixir of fire power': ['elixir of firepower'],
  'elixir of firepower': ['elixir of fire power'],
  'mageblood elixir': ['mageblood potion'],
  'mageblood potion': ['mageblood elixir'],
  'cheapest 2 crit elixir': [
    'elixir of the owl',
    'elixir of the sages',
    'elixir of sages',
    'elixir of the whale',
    'elixir of the mongoose',
    'elixir of the grizzly',
  ],
};

function expandAliases(rawItem: string): string[] {
  const k = normItemKey(rawItem);
  if (!k) return [];
  const out = [k];
  const aliases = ITEM_KEY_ALIASES[k];
  if (aliases) out.push(...aliases);
  return out;
}

export function buildWowheadLookup(
  ref: WowheadReferenceFile | null,
): Map<string, WowheadSpecIndex> {
  const map = new Map<string, WowheadSpecIndex>();
  if (!ref || !Array.isArray(ref.specs)) return map;

  for (const s of ref.specs) {
    const key = `${s.class}|${s.spec}|${s.role}`;
    const primary = new Set<string>();
    const alternatives = new Set<string>();
    const allPrimaryRaw: string[] = [];
    const allAlternativesRaw: string[] = [];

    for (const sec of s.sections ?? []) {
      for (const t of sec.types ?? []) {
        for (const item of t.primary ?? []) {
          for (const k of expandAliases(item)) primary.add(k);
          allPrimaryRaw.push(item);
        }
        for (const item of t.alternatives ?? []) {
          for (const k of expandAliases(item)) alternatives.add(k);
          allAlternativesRaw.push(item);
        }
      }
    }
    map.set(key, { primary, alternatives, allPrimaryRaw, allAlternativesRaw });
  }
  return map;
}

/** Match an observed top-parser consumable against T21 Wowhead reference (or standards fallback). */
export function matchWowheadTier(
  spec: Pick<ForeverSpecDef, 'className' | 'specName' | 'role' | 'standardsKey'>,
  category: TopConsumableCategory,
  itemName: string,
  wowheadLookup: Map<string, WowheadSpecIndex>,
  standards?: ForeverStandards,
): WowheadTierMatch {
  const key = specKeyOf(spec);
  const idx = wowheadLookup.get(key);
  const norm = normItemKey(itemName);

  if (idx) {
    if (idx.primary.has(norm)) return 'Primary';
    if (idx.alternatives.has(norm)) return 'Alternative';

    // Handle generic "Well Fed (Stat Food / Feast)" -> matches any Wowhead Primary stat food/feast
    if (category === 'Food' && norm === 'well fed') {
      return 'Primary';
    }
    return 'Not on Wowhead';
  }

  // Fallback to forever-standards.json when T21 Wowhead JSON is not present
  if (standards) {
    const std = standards.specs[spec.standardsKey];
    if (std) {
      const checkList = (refs: ReadonlyArray<{ name: string }> | undefined) =>
        (refs ?? []).some(r => normItemKey(r.name) === norm);
      const cons = std.consumables;
      const buckets = [cons.flask, cons.elixirs, cons.weaponBuff, cons.potions];
      for (const b of buckets) {
        if (checkList(b.minimum)) return 'Standards: Minimum';
        if (checkList(b.good)) return 'Standards: Good';
        if (checkList(b.luxury)) return 'Standards: Luxury';
      }
      if (category === 'Food') {
        if (norm === 'well fed' || checkList(cons.food.minimum)) return 'Standards: Minimum';
        if (checkList(cons.food.good)) return 'Standards: Good';
        if (checkList(cons.food.luxury)) return 'Standards: Luxury';
      }
    }
  }

  return 'Not on Wowhead';
}

// ---------------------------------------------------------------------------
// Multi-Spec Deduplicated Scheduler (maximizes parses per app point)
// ---------------------------------------------------------------------------

export interface ScheduledReportFight {
  rfKey: string;
  reportCode: string;
  fightId: number;
  targets: Array<{ specKey: string; rank: number; name: string }>;
}

/**
 * Greedily select `(reportCode, fightID)` pairs from top-100 rankings to reach
 * `targetPerSpec` parses across every selected spec in the minimum number of
 * WCL report queries (deduplicating kills that contain multiple top-100 specs).
 */
export function selectReportFightsGreedy(
  rankingsBySpec: SpecRankingsCache['specs'],
  options: {
    specKeys?: string[];
    targetPerSpec?: number;
    maxReportFights?: number;
    alreadyExtracted?: ReadonlySet<string>;
  } = {},
): {
  schedule: ScheduledReportFight[];
  expectedCountsBySpec: Record<string, number>;
} {
  const specKeys = options.specKeys ?? Object.keys(rankingsBySpec);
  const targetPerSpec = options.targetPerSpec ?? 25;
  const maxReportFights = options.maxReportFights ?? Infinity;
  const already = options.alreadyExtracted ?? new Set<string>();

  const byRF = new Map<string, ScheduledReportFight>();
  const counts: Record<string, number> = {};
  for (const k of specKeys) counts[k] = 0;

  for (const specKey of specKeys) {
    const specData = rankingsBySpec[specKey];
    if (!specData) continue;
    specData.rankings.forEach((r, idx) => {
      if (!r.report?.code || !r.report?.fightID) return;
      const rfKey = `${r.report.code}:${r.report.fightID}`;
      let entry = byRF.get(rfKey);
      if (!entry) {
        entry = { rfKey, reportCode: r.report.code, fightId: r.report.fightID, targets: [] };
        byRF.set(rfKey, entry);
      }
      // Avoid duplicate (specKey, name) on the exact same fight
      if (!entry.targets.some(t => t.specKey === specKey && t.name.toLowerCase() === r.name.toLowerCase())) {
        entry.targets.push({ specKey, rank: idx + 1, name: r.name });
      }
    });
  }

  // First credit already-extracted report-fights (0 API cost!)
  const schedule: ScheduledReportFight[] = [];
  for (const [rfKey, entry] of [...byRF.entries()]) {
    if (already.has(rfKey)) {
      schedule.push(entry);
      for (const t of entry.targets) {
        counts[t.specKey] = (counts[t.specKey] ?? 0) + 1;
      }
      byRF.delete(rfKey);
    }
  }

  // Greedily pick remaining report-fights maximizing coverage of under-sampled specs
  let addedNew = 0;
  while (addedNew < maxReportFights && byRF.size > 0) {
    let bestKey: string | null = null;
    let bestScore = -1;
    let bestRankSum = Infinity;

    for (const [rfKey, entry] of byRF.entries()) {
      let score = 0;
      let rankSum = 0;
      for (const t of entry.targets) {
        const cur = counts[t.specKey] ?? 0;
        if (cur < targetPerSpec) {
          score += (targetPerSpec - cur) * 100 + (101 - Math.min(100, t.rank));
          rankSum += t.rank;
        }
      }
      if (score > bestScore || (score === bestScore && rankSum < bestRankSum)) {
        bestScore = score;
        bestRankSum = rankSum;
        bestKey = rfKey;
      }
    }

    if (!bestKey || bestScore <= 0) break;
    const chosen = byRF.get(bestKey)!;
    byRF.delete(bestKey);
    schedule.push(chosen);
    addedNew += 1;
    for (const t of chosen.targets) {
      counts[t.specKey] = (counts[t.specKey] ?? 0) + 1;
    }
  }

  return { schedule, expectedCountsBySpec: counts };
}

// ---------------------------------------------------------------------------
// GraphQL Queries & Parsers
// ---------------------------------------------------------------------------

const COMBINED_REPORT_CONSUMABLES_QUERY = /* GraphQL */ `
  query TopConsumablesReportFight($code: String!, $fid: Int!) {
    reportData {
      report(code: $code) {
        masterData {
          actors(type: "Player") { id name subType }
          abilities { gameID name }
        }
        ci: events(fightIDs: [$fid], dataType: CombatantInfo, limit: 100) { data }
        casts: events(fightIDs: [$fid], dataType: Casts, hostilityType: Friendlies, limit: 10000) { data nextPageTimestamp }
      }
    }
    ${RATE_LIMIT_FIELD}
  }
`;

export function parseReportConsumablesPayload(
  reportObj: Record<string, any>,
): Record<string, ExtractedPlayerConsumables> {
  const actorsById = new Map<number, { name: string; className: string }>();
  for (const a of (reportObj?.masterData?.actors ?? []) as Array<Record<string, any>>) {
    if (typeof a.id === 'number' && typeof a.name === 'string') {
      actorsById.set(a.id, { name: a.name, className: String(a.subType ?? 'Unknown') });
    }
  }
  const abilitiesById = new Map<number, string>();
  for (const ab of (reportObj?.masterData?.abilities ?? []) as Array<Record<string, any>>) {
    if (typeof ab.gameID === 'number' && typeof ab.name === 'string') {
      abilitiesById.set(ab.gameID, ab.name);
    }
  }

  // Group combat consumable casts by sourceID
  const castsBySource = new Map<number, Map<number, { id: number; name: string; category: TopConsumableCategory }>>();
  for (const ev of (reportObj?.casts?.data ?? []) as Array<Record<string, any>>) {
    if (!ev || ev.type !== 'cast') continue;
    const src = typeof ev.sourceID === 'number' ? ev.sourceID : null;
    const abId = typeof ev.abilityGameID === 'number' ? ev.abilityGameID : null;
    if (src === null || abId === null) continue;
    const abName = abilitiesById.get(abId) ?? `Ability ${abId}`;
    const classified = classifyTopParserCast(abId, abName);
    if (!classified) continue;
    let map = castsBySource.get(src);
    if (!map) {
      map = new Map();
      castsBySource.set(src, map);
    }
    if (!map.has(abId)) {
      map.set(abId, { id: abId, name: classified.name, category: classified.category });
    }
  }

  const players: Record<string, ExtractedPlayerConsumables> = {};
  for (const ci of (reportObj?.ci?.data ?? []) as Array<Record<string, any>>) {
    const src = typeof ci?.sourceID === 'number' ? ci.sourceID : null;
    if (src === null) continue;
    const actor = actorsById.get(src);
    const name = actor?.name ?? (typeof ci.sourceName === 'string' ? ci.sourceName : null);
    if (!name) continue;

    const auras: Array<{ id: number; name: string }> = [];
    for (const a of (Array.isArray(ci.auras) ? ci.auras : []) as Array<Record<string, any>>) {
      const id = typeof a?.ability === 'number' ? a.ability : (typeof a?.abilityGameID === 'number' ? a.abilityGameID : null);
      if (id === null || id <= 0) continue;
      const auraName = typeof a.name === 'string' && a.name.trim()
        ? a.name.trim()
        : (abilitiesById.get(id) ?? `Aura ${id}`);
      auras.push({ id, name: auraName });
    }

    const gear = parseGearSlots(ci.gear);
    const weaponTempEnchantIds = [...new Set(
      gear
        .filter(g => g.equipped && g.temporaryEnchant !== null && g.temporaryEnchant > 0)
        .map(g => g.temporaryEnchant as number),
    )];

    const consumableCasts = [...(castsBySource.get(src)?.values() ?? [])];
    players[name.toLowerCase()] = {
      name,
      className: actor?.className ?? 'Unknown',
      auras,
      weaponTempEnchantIds,
      consumableCasts,
    };
  }

  return players;
}

// ---------------------------------------------------------------------------
// Aggregation (Pure, Deterministic)
// ---------------------------------------------------------------------------

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function aggregateTopConsumables(params: {
  rankingsCache: SpecRankingsCache;
  checkpoint: TopConsumablesCheckpoint;
  encounterZone: string;
  wowheadRef?: WowheadReferenceFile | null;
  wowheadReferenceSource?: string;
  standards?: ForeverStandards;
  generatedAt?: string;
}): TopConsumablesDataset {
  const {
    rankingsCache,
    checkpoint,
    encounterZone,
    wowheadRef = null,
    wowheadReferenceSource = wowheadRef ? 'wowhead-forever (T21)' : 'forever-standards.json',
    standards = loadForeverStandards(),
    generatedAt = new Date().toISOString(),
  } = params;

  const wowheadLookup = buildWowheadLookup(wowheadRef);
  const enchantCatalog = checkpoint.enchantCatalog ?? {};
  const specsOut: SpecTopConsumables[] = [];
  let totalParsesSampled = 0;

  for (const specDef of FOREVER_28_SPECS) {
    const sKey = specKeyOf(specDef);
    const rankObj = rankingsCache.specs[sKey];
    const rankings = rankObj?.rankings ?? [];

    // Collect every sampled parse for this spec present in checkpoint
    const sampledPlayers: ExtractedPlayerConsumables[] = [];
    const seenPlayerFight = new Set<string>();

    for (const r of rankings) {
      if (!r.report?.code || !r.report?.fightID) continue;
      const rfKey = `${r.report.code}:${r.report.fightID}`;
      const rfData = checkpoint.reportFights[rfKey];
      if (!rfData) continue;
      const lowerName = r.name.trim().toLowerCase();
      const dedup = `${rfKey}|${lowerName}`;
      if (seenPlayerFight.has(dedup)) continue;

      const player = rfData.players[lowerName]
        ?? Object.values(rfData.players).find(p => p.name.toLowerCase().split('-')[0] === lowerName.split('-')[0]);
      if (!player) continue;
      seenPlayerFight.add(dedup);
      sampledPlayers.push(player);
    }

    const n = sampledPlayers.length;
    totalParsesSampled += n;

    // Count per-category coverage and per-(category, canonicalItemName) usage
    const catHits: Record<TopConsumableCategory, number> = {
      Flask: 0,
      Elixir: 0,
      Food: 0,
      'Weapon Buff': 0,
      Potion: 0,
      Rune: 0,
      Explosive: 0,
      Utility: 0,
      Healthstone: 0,
    };

    const itemCounts = new Map<string, { category: TopConsumableCategory; name: string; abilityIds: Set<number>; count: number }>();

    for (const p of sampledPlayers) {
      const seenCats = new Set<TopConsumableCategory>();
      const seenItems = new Set<string>();

      const recordItem = (category: TopConsumableCategory, name: string, abilityId: number) => {
        seenCats.add(category);
        const itemKey = `${category}::${name.toLowerCase()}`;
        if (seenItems.has(itemKey)) return;
        seenItems.add(itemKey);
        let entry = itemCounts.get(itemKey);
        if (!entry) {
          entry = { category, name, abilityIds: new Set<number>(), count: 0 };
          itemCounts.set(itemKey, entry);
        }
        entry.count += 1;
        if (abilityId > 0) entry.abilityIds.add(abilityId);
      };

      // Pre-pull auras
      for (const aura of p.auras) {
        const cls = classifyTopParserAura(aura.id, aura.name);
        if (cls) recordItem(cls.category, cls.name, aura.id);
      }

      // Weapon temporary enchants (oils / sharpening stones / weightstones / poisons)
      for (const enchId of p.weaponTempEnchantIds) {
        const enchName = CANONICAL_WEAPON_BUFF_BY_ENCHANT_ID[enchId]
          ?? enchantCatalog[enchId]
          ?? `Weapon Enchant #${enchId}`;
        recordItem('Weapon Buff', enchName, enchId);
      }

      // In-combat consumable casts (re-canonicalize via classifyTopParserCast so cached checkpoints benefit from updated overrides)
      for (const cast of p.consumableCasts) {
        const canonical = classifyTopParserCast(cast.id, cast.name);
        recordItem(canonical?.category ?? cast.category, canonical?.name ?? cast.name, cast.id);
      }

      for (const c of seenCats) catHits[c] += 1;
    }

    const categoryCoverage = {} as Record<TopConsumableCategory, { count: number; pct: number }>;
    for (const c of CATEGORY_ORDER) {
      categoryCoverage[c] = {
        count: catHits[c],
        pct: n > 0 ? round1((catHits[c] / n) * 100) : 0,
      };
    }

    const itemsByCategory: Partial<Record<TopConsumableCategory, TopConsumableItemEntry[]>> = {};
    for (const c of CATEGORY_ORDER) {
      const list = [...itemCounts.values()]
        .filter(e => e.category === c)
        .map(e => ({
          name: e.name,
          abilityIds: [...e.abilityIds].sort((a, b) => a - b),
          count: e.count,
          pct: n > 0 ? round1((e.count / n) * 100) : 0,
          vsWowheadTier: matchWowheadTier(specDef, c, e.name, wowheadLookup, standards),
        }))
        .sort((a, b) => (b.pct - a.pct) || (b.count - a.count) || compareAscii(a.name, b.name));
      if (list.length > 0) itemsByCategory[c] = list;
    }

    specsOut.push({
      className: specDef.className,
      specName: specDef.specName,
      wclSpecName: specDef.wclSpecName,
      role: specDef.role,
      metric: specDef.metric,
      encounters: [{ id: rankingsCache.encounterId, name: rankingsCache.encounterName }],
      parsesAvailable: rankings.length,
      parsesSampled: n,
      categoryCoverage,
      itemsByCategory,
    });
  }

  return {
    schemaVersion: '1.0.0',
    generatedAt,
    instance: 'forever',
    encounters: [{
      id: rankingsCache.encounterId,
      name: rankingsCache.encounterName,
      zone: encounterZone,
    }],
    totalSpecs: specsOut.length,
    totalParsesSampled,
    uniqueReportFightsQueried: Object.keys(checkpoint.reportFights).length,
    wowheadReferenceSource,
    costLedger: checkpoint.costLedger,
    specs: specsOut,
  };
}

// ---------------------------------------------------------------------------
// Quota-Aware Resumable Runner
// ---------------------------------------------------------------------------

export interface RunTopConsumablesOptions {
  encounterId: number;
  encounterName: string;
  encounterZone: string;
  stateDir: string;
  /** Optional pre-fetched rankings file path (skips DB-point rankings queries). */
  rankingsPath?: string;
  /** Optional T21 Wowhead reference JSON path for cross-referencing. */
  wowheadRefPath?: string;
  /** Restrict to specific spec keys (default: all 28 specs). */
  specKeys?: string[];
  /** Target sampled parses per spec (default: 25). */
  targetPerSpec?: number;
  /** Max new `(reportCode, fightID)` queries to run in this invocation (default: 300). */
  maxNewReportFights?: number;
  /** Stop cleanly when WCL app points reach this ceiling (default: 940 of 1000). */
  appPointCeiling?: number;
  /** Delay between WCL queries in ms (default: 150). */
  delayMs?: number;
  /** Save checkpoint every N reports (default: 5). */
  checkpointEvery?: number;
  /** Optional progress logger. */
  log?: (msg: string) => void;
}

export async function runTopConsumablesAnalysis(
  wcl: WCLService,
  options: RunTopConsumablesOptions,
): Promise<{ dataset: TopConsumablesDataset; checkpointPath: string; stoppedForQuota: boolean }> {
  const {
    encounterId,
    encounterName,
    encounterZone,
    stateDir,
    rankingsPath = path.join(stateDir, `top-consumables-rankings-${encounterId}.json`),
    wowheadRefPath,
    specKeys,
    targetPerSpec = 25,
    maxNewReportFights = 300,
    appPointCeiling = 940,
    delayMs = 150,
    checkpointEvery = 5,
    log = (m) => console.log(m),
  } = options;

  fs.mkdirSync(stateDir, { recursive: true });
  const checkpointPath = path.join(stateDir, `top-consumables-checkpoint-${encounterId}.json`);

  // 1. Load or fetch top-100 rankings for all 28 specs
  let rankingsCache: SpecRankingsCache;
  let rankingsQueries = 0;

  if (fs.existsSync(rankingsPath)) {
    rankingsCache = JSON.parse(fs.readFileSync(rankingsPath, 'utf8')) as SpecRankingsCache;
    log(`[top-consumables] loaded cached rankings from ${rankingsPath} (${Object.keys(rankingsCache.specs).length} specs)`);
  } else {
    const specsMap: SpecRankingsCache['specs'] = {};
    for (let i = 0; i < FOREVER_28_SPECS.length; i += 7) {
      const chunk = FOREVER_28_SPECS.slice(i, i + 7);
      const fields = chunk
        .map((s, idx) => `s${idx}: characterRankings(className: "${s.className}", specName: "${s.wclSpecName}", metric: ${s.metric}, page: 1)`)
        .join('\n      ');
      const query = `query TopConsumablesRankings { worldData { encounter(id: ${encounterId}) { ${fields} } } ${RATE_LIMIT_FIELD} }`;
      const res = await wcl.executeQuery(query, {}, { useCache: true, cacheTtlSeconds: ONE_HOUR });
      rankingsQueries += 1;
      const enc = res?.worldData?.encounter ?? {};
      chunk.forEach((s, idx) => {
        const r = enc[`s${idx}`];
        specsMap[specKeyOf(s)] = {
          className: s.className,
          specName: s.specName,
          wclSpecName: s.wclSpecName,
          role: s.role,
          metric: s.metric,
          count: r?.count ?? r?.rankings?.length ?? 0,
          hasMorePages: Boolean(r?.hasMorePages),
          rankings: Array.isArray(r?.rankings) ? r.rankings : [],
        };
      });
    }
    rankingsCache = {
      encounterId,
      encounterName,
      fetchedAt: new Date().toISOString(),
      specs: specsMap,
    };
    fs.writeFileSync(rankingsPath, JSON.stringify(rankingsCache, null, 2));
    log(`[top-consumables] fetched & saved rankings for ${Object.keys(specsMap).length} specs -> ${rankingsPath}`);
  }

  // 2. Load or initialize checkpoint
  let checkpoint: TopConsumablesCheckpoint;
  if (fs.existsSync(checkpointPath)) {
    checkpoint = JSON.parse(fs.readFileSync(checkpointPath, 'utf8')) as TopConsumablesCheckpoint;
    log(`[top-consumables] resumed checkpoint with ${Object.keys(checkpoint.reportFights).length} cached report-fight(s)`);
  } else {
    checkpoint = {
      version: 1,
      encounterId,
      updatedAt: new Date().toISOString(),
      reportFights: {},
      enchantCatalog: {},
      costLedger: {
        rankingsQueries,
        reportFightQueries: 0,
        enchantBatchQueries: 0,
        appPointsSpent: 0,
        dbPointsSpent: 0,
        rateLimitAfter: wcl.getRateLimit(),
      },
    };
  }

  const saveCheckpoint = () => {
    checkpoint.updatedAt = new Date().toISOString();
    checkpoint.costLedger.rateLimitAfter = wcl.getRateLimit();
    fs.writeFileSync(checkpointPath, JSON.stringify(checkpoint, null, 2));
  };

  // 3. Plan deduplicated report-fight schedule
  const alreadyExtracted = new Set(Object.keys(checkpoint.reportFights));
  const { schedule } = selectReportFightsGreedy(rankingsCache.specs, {
    specKeys,
    targetPerSpec,
    maxReportFights: maxNewReportFights,
    alreadyExtracted,
  });

  const pending = schedule.filter(item => !alreadyExtracted.has(item.rfKey));
  log(`[top-consumables] schedule: ${schedule.length} total report-fight(s) (${alreadyExtracted.size} cached, ${pending.length} pending)`);

  let stoppedForQuota = false;
  let fetchedThisRun = 0;

  for (let i = 0; i < pending.length; i++) {
    const rl = wcl.getRateLimit();
    if (rl && rl.pointsSpent >= appPointCeiling) {
      stoppedForQuota = true;
      log(`[top-consumables] quota guard reached (${rl.pointsSpent}/${rl.limit} app pts >= ceiling ${appPointCeiling}); checkpointing & stopping cleanly.`);
      break;
    }

    const item = pending[i];
    try {
      const data = await wcl.executeQuery(
        COMBINED_REPORT_CONSUMABLES_QUERY,
        { code: item.reportCode, fid: item.fightId },
        { useCache: false },
      );
      const rep = data?.reportData?.report;
      const meta = wcl.getLastRequestMeta();
      checkpoint.costLedger.reportFightQueries += 1;
      if (meta?.appPointsDelta && meta.appPointsDelta > 0) {
        checkpoint.costLedger.appPointsSpent = round1(checkpoint.costLedger.appPointsSpent + meta.appPointsDelta);
      }
      if (meta?.dbPointsDelta && meta.dbPointsDelta > 0) {
        checkpoint.costLedger.dbPointsSpent = round1(checkpoint.costLedger.dbPointsSpent + meta.dbPointsDelta);
      }

      if (rep) {
        const players = parseReportConsumablesPayload(rep);
        checkpoint.reportFights[item.rfKey] = {
          reportCode: item.reportCode,
          fightId: item.fightId,
          fetchedAt: new Date().toISOString(),
          players,
        };
      }
      fetchedThisRun += 1;

      if (fetchedThisRun % checkpointEvery === 0 || i === pending.length - 1) {
        saveCheckpoint();
        const curRl = wcl.getRateLimit();
        log(
          `[top-consumables] progress ${i + 1}/${pending.length} (${item.rfKey}, ${item.targets.length} spec target(s)) ` +
          `| app ${curRl?.pointsSpent ?? '?'}/${curRl?.limit ?? 1000}, DB ${curRl?.databasePointsSpent ?? '?'}/${curRl?.databaseLimit ?? 250}`,
        );
      }

      if (delayMs > 0 && i < pending.length - 1) {
        await new Promise(resolve => setTimeout(resolve, delayMs));
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      log(`[top-consumables] WARN ${item.rfKey}: ${msg}`);
      saveCheckpoint();
      if (/rate.?limit|429|quota/i.test(msg)) {
        stoppedForQuota = true;
        break;
      }
    }
  }

  // 4. Resolve all unresolved weapon temporaryEnchant IDs via batched gameData.enchant
  const unresolvedEnchantIds = new Set<number>();
  for (const rf of Object.values(checkpoint.reportFights)) {
    for (const p of Object.values(rf.players)) {
      for (const id of p.weaponTempEnchantIds) {
        if (!checkpoint.enchantCatalog[id]) unresolvedEnchantIds.add(id);
      }
    }
  }
  const sortedEnchIds = [...unresolvedEnchantIds].sort((a, b) => a - b);
  for (let i = 0; i < sortedEnchIds.length; i += 80) {
    const chunk = sortedEnchIds.slice(i, i + 80);
    const rl = wcl.getRateLimit();
    if (rl && rl.pointsSpent >= appPointCeiling + 20) break;
    const query = buildBatchEnchantQuery(chunk);
    const data = await wcl.executeQuery(query, {}, { useCache: true, cacheTtlSeconds: SEVEN_DAYS });
    checkpoint.costLedger.enchantBatchQueries += 1;
    const gd = data?.gameData ?? {};
    for (const id of chunk) {
      const entry = gd[`e_${id}`];
      if (entry && typeof entry.name === 'string' && entry.name.trim()) {
        checkpoint.enchantCatalog[id] = entry.name.trim();
      }
    }
  }
  saveCheckpoint();

  // 5. Load optional T21 Wowhead reference & aggregate
  let wowheadRef: WowheadReferenceFile | null = null;
  if (wowheadRefPath && fs.existsSync(wowheadRefPath)) {
    wowheadRef = JSON.parse(fs.readFileSync(wowheadRefPath, 'utf8')) as WowheadReferenceFile;
  }

  const dataset = aggregateTopConsumables({
    rankingsCache,
    checkpoint,
    encounterZone,
    wowheadRef,
    wowheadReferenceSource: wowheadRef ? `wowhead-forever (${wowheadRef.generatedAt ?? 'T21'})` : 'forever-standards.json',
  });

  return { dataset, checkpointPath, stoppedForQuota };
}
