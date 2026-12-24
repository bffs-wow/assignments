/**
 * Formalized Required-Consumables policy compliance analysis & `Policy Discrepancies`
 * Google Sheet publisher (Issue #117 / T28).
 *
 * Compares per-fight raider snapshots (`RaiderNightSnapshot[]`) against the
 * official guild `Required Consumables` policy (`src/data/forever-consumables-policy.json`),
 * computing per-requirement pull-coverage percentages and tiered severities
 * consistent with T19 (`HARD < 50%`, `SOFT 50–99%`, clean at `100%`).
 *
 * Guardrails:
 *   - Unavailable-items guard: required items with 0 guild-wide occurrences AND
 *     absent from top-100 Forever parse data (`src/data/forever-top-consumables.json`)
 *     are reported separately under `notObservedItems` ("policy item not observed —
 *     verify availability") instead of blaming every raider.
 *   - Undetectable items (Rogue poisons, Warlock Major Spellstone, Hunter Ammo)
 *     are recorded under `skippedUndetectable` with explanatory notes and never
 *     flagged as missing.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  GoogleSheetsError,
  GoogleSheetsService,
  sheetsCredsPresent,
} from '../services/google-sheets.ts';
import type { SheetsAdapter, WorkbookTabInfo } from '../services/google-sheets.ts';
import { ARTIFACTS, artifactPath, saveJson, saveText } from '../state.ts';
import type { RaiderNightSnapshot } from './types.ts';
import {
  classifyCoverageSeverity,
  computeCoverage,
} from './scoring.ts';
import type {
  CoverageMetric,
  RaiderEligibilityConfig,
} from './scoring.ts';
import type { PreparednessCoverageThresholds } from '../shared/forever-standards.ts';
import {
  resolvePolicyForSpec,
} from './required-consumables-policy.ts';
import type {
  RequiredConsumablesPolicyDocument,
  RequiredConsumablesSpecPolicy,
} from './required-consumables-policy.ts';
import {
  DARK_THEME,
  formatRowsAsCsv,
  quoteSheetTab,
  sheetsHyperlinkFormula,
  wclCharacterUrl,
} from './review-sheet-writer.ts';
import type { DryRunFormat } from './review-sheet-writer.ts';

export const POLICY_COMPLIANCE_SCHEMA_VERSION = '1.0.0' as const;
export const DEFAULT_POLICY_DISCREPANCIES_TAB = 'Policy Discrepancies';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_CONSUMABLES_POLICY_PATH = path.resolve(
  __dirname,
  '../data/forever-consumables-policy.json',
);
export const DEFAULT_TOP_CONSUMABLES_PATH = path.resolve(
  __dirname,
  '../data/forever-top-consumables.json',
);

// ---------------------------------------------------------------------------
// Validated Forever Aura / Enchant / Cast Alias Tables (T28)
// ---------------------------------------------------------------------------

/** Composite 2% crit elixir set (any one satisfies "Any 2% crit" policy items). */
export const ANY_2PCT_CRIT_ELIXIRS: readonly string[] = [
  'Elixir of the Mongoose',
  'Elixir of the Owl',
  'Elixir of the Sages',
  'Elixir of the Grizzly',
  'Elixir of the Whale',
];

/** Alcohol stamina specials satisfying "Rumsey Rum Black Label/Any Alcohol". */
export const ALCOHOL_SPECIAL_AURAS: readonly string[] = [
  'Rumsey Rum Black Label',
  'Gordok Green Grog',
  "Kreeg's Stout Beatdown",
  'Rumsey Rum Dark',
];

const FLASK_AURA_ALIASES: Record<string, readonly string[]> = {
  'flask of supreme power': ['Supreme Power', 'Flask of Supreme Power'],
  'flask of distilled wisdom': ['Distilled Wisdom', 'Flask of Distilled Wisdom'],
  'flask of the titans': ['Flask of the Titans'],
};

const ELIXIR_AURA_ALIASES: Record<string, readonly string[]> = {
  'elixir of greater strength': ['Elixir of Greater Strength', 'Greater Strength'],
  'elixir of shadow power': ['Elixir of Shadow Power', 'Shadow Power'],
  'elixir of nature power': ['Elixir of Nature Power', 'Nature Power'],
  'elixir of the mongoose': ['Elixir of the Mongoose'],
  'elixir of the phalanx': ['Elixir of the Phalanx'],
  'gift of arthas': ['Gift of Arthas'],
  'elixir of minor force': ['Elixir of Minor Force', 'Minor Force'],
  "greater cleric's elixir": ["Greater Cleric's Elixir", "Cleric's Elixir"],
  'greater mageblood elixir': ['Greater Mageblood Elixir', 'Mageblood Potion', 'Mageblood Elixir'],
  'elixir of holy power': ['Elixir of Holy Power', 'Holy Power'],
};

const WEAPON_ENCHANT_ALIASES: Record<string, readonly string[]> = {
  'dense weightstone': ['Weighted +8', 'Dense Weightstone'],
  'dense sharpening stone': ['Sharpened +8', 'Sharpened +6', 'Dense Sharpening Stone'],
  'elemental sharpening stone': ['Critical +2%', 'Elemental Sharpening Stone'],
  'wizard oil': ['Wizard Oil', 'Lesser Wizard Oil'],
  'brilliant wizard oil': ['Brilliant Wizard Oil'],
  'lesser mana oil': ['Lesser Mana Oil', 'Brilliant Mana Oil'],
  'frost oil': ['Frost Oil'],
  'shadow oil': ['Shadow Oil'],
};

const UNDETECTABLE_WEAPON_BUFFS: ReadonlySet<string> = new Set([
  'deadly poison iv',
  'instant poison vi',
  'major spellstone',
]);

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type PolicyRequirementCategory =
  | 'Flask'
  | 'Elixir'
  | 'Weapon Buff'
  | 'Food'
  | 'Potion'
  | 'Resource Recovery'
  | 'Special'
  | 'Ammo';

/**
 * Required policy categories tracked informationally in log analysis (usage is
 * situational and not counted as a HARD/SOFT log violation per T29 / Issue #119).
 */
export const INFORMATIONAL_CATEGORIES: ReadonlySet<PolicyRequirementCategory> = new Set([
  'Potion',
  'Resource Recovery',
]);

export const INFORMATIONAL_NOTE =
  'Required policy — informational only: usage is situational and not counted as a log violation';

export function isInformationalCategory(category: PolicyRequirementCategory): boolean {
  return INFORMATIONAL_CATEGORIES.has(category);
}

export type ComplianceSeverity = 'HARD' | 'SOFT' | 'OK' | 'INFORMATIONAL' | 'NOT_OBSERVED';

export interface PolicyRequirementCheck {
  /** Normalized identifier for cross-spec aggregation & unavailable-item detection. */
  requirementKey: string;
  category: PolicyRequirementCategory;
  /** Human-readable requirement label for per-raider rows (e.g. `Baked Salmon / Any Relevant`). */
  label: string;
  /** Optional cross-spec aggregate label (defaults to `label`; e.g. `Well Fed (Relevant Food)` for Food). */
  aggregateLabel?: string;
  /** Canonical item names checked against top-100 availability data. */
  top100LookupNames: string[];
  /** Predicate testing whether one fight snapshot satisfies this requirement. */
  isSatisfied: (snap: RaiderNightSnapshot) => boolean;
}

export interface PolicyDiscrepancyRow {
  raidNight: string;
  raiderName: string;
  characterId: number | null;
  className: string;
  specName: string;
  role: string;
  policyKey: string;
  category: PolicyRequirementCategory;
  requirementKey: string;
  requirement: string;
  coveredPulls: number;
  totalPulls: number;
  coveragePct: number;
  severity: 'HARD' | 'SOFT';
}

export interface RequirementAggregateSummary {
  requirementKey: string;
  category: PolicyRequirementCategory;
  requirement: string;
  specsRequiring: string[];
  raidersChecked: number;
  hardCount: number;
  softCount: number;
  okCount: number;
  guildPullsCovered: number;
  guildPullsTotal: number;
  avgCoveragePct: number;
}

export interface NotObservedPolicyItem {
  requirementKey: string;
  category: PolicyRequirementCategory;
  requirement: string;
  affectedSpecs: string[];
  affectedRaiders: number;
  guildPullsChecked: number;
  guildPullsObserved: number;
  top100Observed: boolean;
  note: string;
}

export interface SkippedUndetectableItem {
  category: PolicyRequirementCategory;
  item: string;
  affectedSpecs: string[];
  reason: string;
}

export interface InformationalObservationRow {
  raidNight: string;
  raiderName: string;
  characterId: number | null;
  className: string;
  specName: string;
  role: string;
  policyKey: string;
  category: PolicyRequirementCategory;
  requirementKey: string;
  requirement: string;
  coveredPulls: number;
  totalPulls: number;
  coveragePct: number;
  enforced: false;
  note: string;
}

export interface InformationalAggregateSummary {
  requirementKey: string;
  category: PolicyRequirementCategory;
  requirement: string;
  specsTracked: string[];
  raidersObserved: number;
  guildPullsCovered: number;
  guildPullsTotal: number;
  avgCoveragePct: number;
  enforced: false;
  note: string;
}

export interface RaiderComplianceSummary {
  raidNight: string;
  raiderName: string;
  characterId: number | null;
  className: string;
  specName: string;
  role: string;
  policyKey: string;
  totalPulls: number;
  /** Enforced detectable checks only (excludes informational & not-observed). */
  checkedRequirements: number;
  hardCount: number;
  softCount: number;
  okCount: number;
  informationalCount: number;
  notObservedCount: number;
}

export interface PolicyComplianceReport {
  schemaVersion: typeof POLICY_COMPLIANCE_SCHEMA_VERSION;
  generatedAt: string;
  policyVersion: string;
  raidNights: string[];
  reportCodes: string[];
  snapshotCount: number;
  raiderNightsEvaluated: number;
  thresholds: PreparednessCoverageThresholds;
  counts: {
    hard: number;
    soft: number;
    ok: number;
    informational: number;
    notObservedItems: number;
    skippedUndetectable: number;
    excludedPugs: number;
    unmappedRaiders: number;
  };
  /** Enforced requirements aggregate compliance (excludes informational Potion & Resource Recovery). */
  requirementSummary: RequirementAggregateSummary[];
  /** Enforced HARD/SOFT discrepancies only (excludes informational Potion & Resource Recovery). */
  discrepancies: PolicyDiscrepancyRow[];
  /** Situational/informational aggregate usage summary (Potion & Resource Recovery; not enforced). */
  informationalSummary: InformationalAggregateSummary[];
  /** Per-(raider, night, requirement) informational coverage context (not enforced). */
  informational: InformationalObservationRow[];
  raiderSummaries: RaiderComplianceSummary[];
  notObservedItems: NotObservedPolicyItem[];
  skippedUndetectable: SkippedUndetectableItem[];
  unmappedRaiders: Array<{ raidNight: string; raiderName: string; className: string; specName: string | null }>;
  excludedPugs: string[];
}

// ---------------------------------------------------------------------------
// Loaders
// ---------------------------------------------------------------------------

export function loadRequiredConsumablesPolicy(
  filePath: string = DEFAULT_CONSUMABLES_POLICY_PATH,
): RequiredConsumablesPolicyDocument {
  const raw = fs.readFileSync(filePath, 'utf-8');
  const parsed = JSON.parse(raw) as RequiredConsumablesPolicyDocument;
  if (!parsed || typeof parsed.specs !== 'object' || !parsed.aliasMap) {
    throw new Error(`Invalid consumables policy JSON at ${filePath}`);
  }
  return parsed;
}

/**
 * Load the set of all lowercase consumable item names observed in T23 top-100
 * Forever parse data (`src/data/forever-top-consumables.json`).
 * Returns an empty set if the file does not exist (graceful fallback).
 */
export function loadTop100ObservedItems(
  filePath: string = DEFAULT_TOP_CONSUMABLES_PATH,
): Set<string> {
  const names = new Set<string>();
  if (!fs.existsSync(filePath)) return names;
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as {
      specs?: Array<{
        itemsByCategory?: Record<string, Array<{ name?: string }>>;
      }>;
    };
    for (const sp of raw.specs ?? []) {
      for (const items of Object.values(sp.itemsByCategory ?? {})) {
        for (const item of items) {
          if (item?.name) names.add(item.name.trim().toLowerCase());
        }
      }
    }
  } catch {
    // Graceful degradation on corrupt/missing top-100 cache
  }
  return names;
}

// ---------------------------------------------------------------------------
// Per-Pull Fact Matching Helpers
// ---------------------------------------------------------------------------

function normalizeNameKey(name: string): string {
  return name.trim().toLowerCase();
}

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : (a > b ? 1 : 0);
}

function snapshotAuraNameSet(snap: RaiderNightSnapshot): Set<string> {
  const set = new Set<string>();
  for (const a of snap.derived.detectedFlaskAuras ?? []) set.add(normalizeNameKey(a.name));
  for (const a of snap.derived.detectedElixirAuras ?? []) set.add(normalizeNameKey(a.name));
  for (const a of snap.facts.prePullAuras ?? []) set.add(normalizeNameKey(a.name));
  return set;
}

function snapshotWeaponEnchantNameSet(snap: RaiderNightSnapshot): Set<string> {
  const set = new Set<string>();
  for (const w of snap.derived.weaponTemporaryEnchants ?? []) {
    if (w.enchantName) set.add(normalizeNameKey(w.enchantName));
  }
  for (const g of snap.facts.gear ?? []) {
    if (g.temporaryEnchantName) set.add(normalizeNameKey(g.temporaryEnchantName));
  }
  return set;
}

function snapshotHasAnyWeaponTempBuff(snap: RaiderNightSnapshot): boolean {
  if ((snap.derived.weaponTemporaryEnchants ?? []).length > 0) return true;
  if ((snap.derived.temporaryEnchantCount ?? 0) > 0) return true;
  return (snap.facts.gear ?? []).some(
    g => (g.slotIndex === 15 || g.slotIndex === 16) && g.temporaryEnchant !== null && g.temporaryEnchant !== 0,
  );
}

function snapshotCastNameSet(snap: RaiderNightSnapshot): Set<string> {
  const set = new Set<string>();
  for (const c of snap.facts.consumableCasts ?? []) set.add(normalizeNameKey(c.name));
  for (const c of snap.facts.castCounts ?? []) {
    if (c.count > 0) set.add(normalizeNameKey(c.name));
  }
  return set;
}

function matchesAnyAlias(observed: ReadonlySet<string>, aliases: readonly string[]): boolean {
  for (const alias of aliases) {
    if (observed.has(alias.toLowerCase())) return true;
  }
  return false;
}

function isAny2PctCritElixirLabel(item: string): boolean {
  const lower = item.toLowerCase();
  return (
    /any\s+2%/.test(lower) ||
    /cheapest\s+2%\s+crit/.test(lower) ||
    lower.includes('mongoose/elixir of sages') ||
    lower.includes('mongoose/any 2%')
  );
}

function getElixirAliases(item: string): readonly string[] {
  const lower = item.trim().toLowerCase();
  if (isAny2PctCritElixirLabel(item)) return ANY_2PCT_CRIT_ELIXIRS;
  if (lower in ELIXIR_AURA_ALIASES) return ELIXIR_AURA_ALIASES[lower];
  const stripped = item.replace(/^elixir of (?:the )?/i, '').trim();
  return stripped && stripped.toLowerCase() !== lower ? [item.trim(), stripped] : [item.trim()];
}

function getFlaskAliases(item: string): readonly string[] {
  const lower = item.trim().toLowerCase();
  if (lower in FLASK_AURA_ALIASES) return FLASK_AURA_ALIASES[lower];
  const stripped = item.replace(/^flask of (?:the )?/i, '').trim();
  return stripped && stripped.toLowerCase() !== lower ? [item.trim(), stripped] : [item.trim()];
}

function getWeaponEnchantAliases(item: string): readonly string[] {
  const lower = item.trim().toLowerCase();
  if (lower in WEAPON_ENCHANT_ALIASES) return WEAPON_ENCHANT_ALIASES[lower];
  return [item.trim()];
}

/**
 * Compile one spec's `RequiredConsumablesSpecPolicy` into executable,
 * detectable per-pull requirement checks plus any undetectable skipped items.
 */
export function buildSpecRequirementChecks(
  specPolicy: RequiredConsumablesSpecPolicy,
): {
  checks: PolicyRequirementCheck[];
  skipped: Array<{ category: PolicyRequirementCategory; item: string; reason: string }>;
} {
  const checks: PolicyRequirementCheck[] = [];
  const skipped: Array<{ category: PolicyRequirementCategory; item: string; reason: string }> = [];

  // 1. Flask
  if (specPolicy.flask && specPolicy.flask.items.length > 0) {
    const items = specPolicy.flask.items;
    if (specPolicy.flask.mode === 'pick_one' && items.length > 1) {
      const allAliases = items.flatMap(it => [...getFlaskAliases(it)]);
      checks.push({
        requirementKey: `flask:${items.map(normalizeNameKey).sort().join('|')}`,
        category: 'Flask',
        label: `one of: ${items.join(' / ')}`,
        top100LookupNames: items,
        isSatisfied: snap => matchesAnyAlias(snapshotAuraNameSet(snap), allAliases),
      });
    } else {
      for (const item of items) {
        const aliases = getFlaskAliases(item);
        checks.push({
          requirementKey: `flask:${normalizeNameKey(item)}`,
          category: 'Flask',
          label: item,
          top100LookupNames: [item, ...aliases],
          isSatisfied: snap => matchesAnyAlias(snapshotAuraNameSet(snap), aliases),
        });
      }
    }
  }

  // 2. Elixirs (each required elixir checked individually)
  for (const elx of specPolicy.elixirs) {
    const item = elx.item.trim();
    if (isAny2PctCritElixirLabel(item)) {
      checks.push({
        requirementKey: 'elixir:any-2pct-crit',
        category: 'Elixir',
        label: 'Any 2% Crit Elixir (Mongoose / Owl / Sages / Grizzly / Whale)',
        top100LookupNames: [...ANY_2PCT_CRIT_ELIXIRS],
        isSatisfied: snap => matchesAnyAlias(snapshotAuraNameSet(snap), ANY_2PCT_CRIT_ELIXIRS),
      });
    } else {
      const aliases = getElixirAliases(item);
      checks.push({
        requirementKey: `elixir:${normalizeNameKey(item)}`,
        category: 'Elixir',
        label: item,
        top100LookupNames: [item, ...aliases],
        isSatisfied: snap => matchesAnyAlias(snapshotAuraNameSet(snap), aliases),
      });
    }
  }

  // 3. Weapon Buffs
  if (specPolicy.weaponBuff && specPolicy.weaponBuff.items.length > 0) {
    const detectableItems: string[] = [];
    for (const item of specPolicy.weaponBuff.items) {
      const lower = normalizeNameKey(item);
      if (UNDETECTABLE_WEAPON_BUFFS.has(lower)) {
        skipped.push({
          category: 'Weapon Buff',
          item,
          reason: 'Not reliably exposed as a weapon temporary enchant in WCL CombatantInfo',
        });
      } else {
        detectableItems.push(item);
      }
    }

    if (detectableItems.length > 0) {
      if (specPolicy.weaponBuff.mode === 'pick_one' && detectableItems.length > 1) {
        const allAliases = detectableItems.flatMap(it => [...getWeaponEnchantAliases(it)]);
        checks.push({
          requirementKey: `weapon:${detectableItems.map(normalizeNameKey).sort().join('|')}`,
          category: 'Weapon Buff',
          label: `one of: ${detectableItems.join(' / ')}`,
          top100LookupNames: [...detectableItems, ...allAliases],
          isSatisfied: snap => matchesAnyAlias(snapshotWeaponEnchantNameSet(snap), allAliases),
        });
      } else {
        for (const item of detectableItems) {
          if (/whatever is bis/i.test(item)) {
            checks.push({
              requirementKey: 'weapon:any-weapon-temp-buff',
              category: 'Weapon Buff',
              label: 'Any Weapon Buff (Shadow Oil / Stone)',
              top100LookupNames: ['Shadow Oil', 'Elemental Sharpening Stone', 'Dense Weightstone', 'Wizard Oil'],
              isSatisfied: snap => snapshotHasAnyWeaponTempBuff(snap),
            });
          } else {
            const aliases = getWeaponEnchantAliases(item);
            checks.push({
              requirementKey: `weapon:${normalizeNameKey(item)}`,
              category: 'Weapon Buff',
              label: item,
              top100LookupNames: [item, ...aliases],
              isSatisfied: snap => matchesAnyAlias(snapshotWeaponEnchantNameSet(snap), aliases),
            });
          }
        }
      }
    }
  }

  // 4. Food (any real Well Fed combat food buff, excluding XP boost)
  if (specPolicy.foodDisplay || specPolicy.food.length > 0) {
    checks.push({
      requirementKey: 'food:well-fed',
      category: 'Food',
      label: specPolicy.foodDisplay ?? 'Well Fed (Relevant Food)',
      aggregateLabel: 'Well Fed (Relevant Food)',
      top100LookupNames: ['Well Fed'],
      isSatisfied: snap =>
        (snap.derived.detectedFoodAuras ?? []).length > 0 && !snap.derived.hasWellFedXpBoostOnly,
    });
  }

  // 5. Potions (collapse multi-tier mana potions into single Restore Mana check; Stoneshield checks casts + pre-pull aura)
  let addedManaPotion = false;
  for (const pot of specPolicy.potions) {
    if (/mana potion/i.test(pot)) {
      if (!addedManaPotion) {
        addedManaPotion = true;
        checks.push({
          requirementKey: 'potion:mana-potion',
          category: 'Potion',
          label: 'Mana Potion (Major / Superior / Greater)',
          top100LookupNames: ['Restore Mana', 'Major Mana Potion', 'Superior Mana Potion', 'Greater Mana Potion'],
          isSatisfied: snap => matchesAnyAlias(snapshotCastNameSet(snap), ['Restore Mana']),
        });
      }
    } else if (/stoneshield/i.test(pot)) {
      checks.push({
        requirementKey: 'potion:greater-stoneshield',
        category: 'Potion',
        label: 'Greater Stoneshield Potion',
        top100LookupNames: ['Greater Stoneshield Potion', 'Greater Stoneshield', 'Stoneshield'],
        isSatisfied: snap =>
          matchesAnyAlias(snapshotCastNameSet(snap), ['Greater Stoneshield', 'Stoneshield']) ||
          matchesAnyAlias(snapshotAuraNameSet(snap), ['Greater Stoneshield', 'Stoneshield']),
      });
    } else {
      checks.push({
        requirementKey: `potion:${normalizeNameKey(pot)}`,
        category: 'Potion',
        label: pot,
        top100LookupNames: [pot],
        isSatisfied: snap => matchesAnyAlias(snapshotCastNameSet(snap), [pot]),
      });
    }
  }

  // 6. Resource Recovery
  for (const rr of specPolicy.resourceRecovery ?? []) {
    if (/dark rune|demonic rune/i.test(rr)) {
      checks.push({
        requirementKey: 'resource:dark-or-demonic-rune',
        category: 'Resource Recovery',
        label: 'Dark Rune/Demonic Rune',
        top100LookupNames: ['Dark Rune', 'Demonic Rune'],
        isSatisfied: snap => matchesAnyAlias(snapshotCastNameSet(snap), ['Dark Rune', 'Demonic Rune']),
      });
    } else if (/thistle tea/i.test(rr)) {
      checks.push({
        requirementKey: 'resource:thistle-tea',
        category: 'Resource Recovery',
        label: 'Thistle Tea',
        top100LookupNames: ['Thistle Tea', 'Restore Energy'],
        isSatisfied: snap => matchesAnyAlias(snapshotCastNameSet(snap), ['Restore Energy', 'Thistle Tea']),
      });
    } else {
      checks.push({
        requirementKey: `resource:${normalizeNameKey(rr)}`,
        category: 'Resource Recovery',
        label: rr,
        top100LookupNames: [rr],
        isSatisfied: snap => matchesAnyAlias(snapshotCastNameSet(snap), [rr]),
      });
    }
  }

  // 7. Special (alcohol specials)
  for (const sp of specPolicy.special ?? []) {
    if (/rumsey|alcohol/i.test(sp)) {
      checks.push({
        requirementKey: 'special:alcohol-stamina',
        category: 'Special',
        label: 'Rumsey Rum Black Label / Any Alcohol',
        top100LookupNames: [...ALCOHOL_SPECIAL_AURAS],
        isSatisfied: snap => matchesAnyAlias(snapshotAuraNameSet(snap), ALCOHOL_SPECIAL_AURAS),
      });
    } else {
      checks.push({
        requirementKey: `special:${normalizeNameKey(sp)}`,
        category: 'Special',
        label: sp,
        top100LookupNames: [sp],
        isSatisfied: snap => matchesAnyAlias(snapshotAuraNameSet(snap), [sp]),
      });
    }
  }

  // 8. Ammo (undetectable in WCL)
  if (specPolicy.ammo && specPolicy.ammo.items.length > 0) {
    skipped.push({
      category: 'Ammo',
      item: `one of: ${specPolicy.ammo.items.join(' / ')}`,
      reason: 'Equipped ammo is not exposed in WCL CombatantInfo logs',
    });
  }

  return { checks, skipped };
}

// ---------------------------------------------------------------------------
// Core Policy Compliance Analyzer
// ---------------------------------------------------------------------------

export interface EvaluatePolicyComplianceOptions {
  policy?: RequiredConsumablesPolicyDocument;
  /** Lowercase item names observed in top-100 Forever parses (defaults to `src/data/forever-top-consumables.json`). */
  top100ObservedItems?: ReadonlySet<string>;
  /** Coverage thresholds matching T19 (defaults: HARD < 50%, clean at 100%). */
  thresholds?: PreparednessCoverageThresholds;
  /** Optional T16 guild eligibility filter. */
  eligibility?: RaiderEligibilityConfig | null;
  /** Override generatedAt timestamp for deterministic tests. */
  now?: string;
}

/**
 * Evaluate per-(raider, night) compliance against the official Required Consumables
 * policy, applying the unavailable-items guard (0 guild observations AND absent from
 * top-100 Forever data -> separated into `notObservedItems`).
 */
export function evaluatePolicyCompliance(
  snapshots: readonly RaiderNightSnapshot[],
  options: EvaluatePolicyComplianceOptions = {},
): PolicyComplianceReport {
  const policy = options.policy ?? loadRequiredConsumablesPolicy();
  const top100Items = options.top100ObservedItems ?? loadTop100ObservedItems();
  const thresholds: PreparednessCoverageThresholds = options.thresholds ?? {
    hardBelowPct: 50,
    cleanAtPct: 100,
  };
  const generatedAt = options.now ?? new Date().toISOString();

  // Deterministic input ordering
  const sortedSnaps = [...snapshots].sort(
    (a, b) =>
      compareAscii(a.raidNight, b.raidNight) ||
      compareAscii(a.reportCode, b.reportCode) ||
      (a.fightId - b.fightId) ||
      compareAscii(a.raider.name, b.raider.name),
  );

  // Eligibility lookup (T16)
  const eligibility = options.eligibility ?? null;
  const eligibleNames = new Set<string>(
    eligibility?.eligibleNames ? [...eligibility.eligibleNames].map(normalizeNameKey) : [],
  );
  const eligibleIds = new Set<number>(eligibility?.eligibleCharacterIds ?? []);
  const excludeIneligible = eligibility ? (eligibility.excludeIneligible ?? true) : false;

  const isSnapRaiderEligible = (raiderName: string, characterId: number | null): boolean => {
    if (!eligibility) return true;
    if (eligibleNames.has(normalizeNameKey(raiderName))) return true;
    if (characterId !== null && eligibleIds.has(characterId)) return true;
    return false;
  };

  // Pre-scan known (className, specName, role, characterId) per raider across all pulls (T15 spec carry-forward)
  const knownRaiderInfo = new Map<string, {
    displayName: string;
    className: string;
    specName: string | null;
    role: string | null;
    characterId: number | null;
  }>();
  for (const snap of sortedSnaps) {
    const key = normalizeNameKey(snap.raider.name);
    const prev = knownRaiderInfo.get(key);
    const specName = snap.raider.specName?.trim() || prev?.specName || null;
    const role = snap.raider.role ?? prev?.role ?? null;
    const characterId = snap.raider.characterId ?? prev?.characterId ?? null;
    knownRaiderInfo.set(key, {
      displayName: prev?.displayName ?? snap.raider.name,
      className: snap.raider.className || prev?.className || 'Unknown',
      specName,
      role,
      characterId,
    });
  }

  // Group snapshots by (raidNight, raiderKey)
  const byRaiderNight = new Map<string, RaiderNightSnapshot[]>();
  const allNights = new Set<string>();
  const allReports = new Set<string>();
  for (const snap of sortedSnaps) {
    allNights.add(snap.raidNight);
    allReports.add(snap.reportCode);
    const key = `${snap.raidNight}::${normalizeNameKey(snap.raider.name)}`;
    const list = byRaiderNight.get(key) ?? [];
    list.push(snap);
    byRaiderNight.set(key, list);
  }

  // Pass 1: Evaluate all detectable requirement checks per (raider, night) and track guild-wide observations
  interface RawEvaluation {
    raidNight: string;
    raiderName: string;
    characterId: number | null;
    className: string;
    specName: string;
    role: string;
    policyKey: string;
    check: PolicyRequirementCheck;
    coverage: CoverageMetric;
  }

  const rawEvals: RawEvaluation[] = [];
  const excludedPugSet = new Set<string>();
  const unmappedRaiders: Array<{ raidNight: string; raiderName: string; className: string; specName: string | null }> = [];
  const skippedMap = new Map<string, { category: PolicyRequirementCategory; item: string; specs: Set<string>; reason: string }>();

  // Track guild-wide pull counts & specs per requirementKey
  const globalReqStats = new Map<string, {
    check: PolicyRequirementCheck;
    specs: Set<string>;
    raiders: Set<string>;
    coveredPulls: number;
    totalPulls: number;
  }>();

  let evaluatedRaiderNights = 0;

  for (const [rnKey, snaps] of [...byRaiderNight.entries()].sort((a, b) => compareAscii(a[0], b[0]))) {
    const raidNight = rnKey.split('::')[0];
    const raiderKey = normalizeNameKey(snaps[0].raider.name);
    const info = knownRaiderInfo.get(raiderKey)!;
    const raiderName = info.displayName;
    const characterId = snaps.find(s => s.raider.characterId !== null)?.raider.characterId ?? info.characterId;

    if (excludeIneligible && !isSnapRaiderEligible(raiderName, characterId)) {
      excludedPugSet.add(raiderName);
      continue;
    }

    const specName = snaps.find(s => s.raider.specName)?.raider.specName ?? info.specName;
    const role = snaps.find(s => s.raider.role)?.raider.role ?? info.role;
    const specPolicy = resolvePolicyForSpec(policy, {
      className: info.className,
      specName,
      role,
    });

    if (!specPolicy) {
      unmappedRaiders.push({ raidNight, raiderName, className: info.className, specName });
      continue;
    }

    evaluatedRaiderNights++;
    const { checks, skipped } = buildSpecRequirementChecks(specPolicy);

    for (const sk of skipped) {
      const skKey = `${sk.category}|${normalizeNameKey(sk.item)}`;
      let entry = skippedMap.get(skKey);
      if (!entry) {
        entry = { category: sk.category, item: sk.item, specs: new Set(), reason: sk.reason };
        skippedMap.set(skKey, entry);
      }
      entry.specs.add(specPolicy.policyKey);
    }

    for (const check of checks) {
      let covered = 0;
      for (const snap of snaps) {
        if (check.isSatisfied(snap)) covered++;
      }
      const coverage = computeCoverage(covered, snaps.length);

      rawEvals.push({
        raidNight,
        raiderName,
        characterId,
        className: specPolicy.class,
        specName: specName?.trim() || specPolicy.spec,
        role: specPolicy.role,
        policyKey: specPolicy.policyKey,
        check,
        coverage,
      });

      let gStat = globalReqStats.get(check.requirementKey);
      if (!gStat) {
        gStat = {
          check,
          specs: new Set(),
          raiders: new Set(),
          coveredPulls: 0,
          totalPulls: 0,
        };
        globalReqStats.set(check.requirementKey, gStat);
      }
      gStat.specs.add(specPolicy.policyKey);
      gStat.raiders.add(`${raidNight}::${raiderKey}`);
      gStat.coveredPulls += coverage.covered;
      gStat.totalPulls += coverage.total;
    }
  }

  // Pass 2: Unavailable-items guard (0 guild observations AND absent from top-100 data -> NOT_OBSERVED)
  const notObservedKeys = new Set<string>();
  const notObservedItems: NotObservedPolicyItem[] = [];

  for (const [reqKey, stat] of [...globalReqStats.entries()].sort((a, b) => compareAscii(a[0], b[0]))) {
    const observedInTop100 = stat.check.top100LookupNames.some(name =>
      top100Items.has(normalizeNameKey(name)),
    );
    // Also never treat Food ('Well Fed') as unavailable even if top100 file is empty
    const isAlwaysAvailable = stat.check.category === 'Food';
    if (stat.coveredPulls === 0 && !observedInTop100 && !isAlwaysAvailable) {
      notObservedKeys.add(reqKey);
      notObservedItems.push({
        requirementKey: reqKey,
        category: stat.check.category,
        requirement: stat.check.label,
        affectedSpecs: [...stat.specs].sort(compareAscii),
        affectedRaiders: stat.raiders.size,
        guildPullsChecked: stat.totalPulls,
        guildPullsObserved: 0,
        top100Observed: false,
        note: 'Policy item not observed in guild logs or top-100 Forever parses — verify availability in game/phase',
      });
    }
  }

  // Pass 3: Build enforced discrepancies + summaries vs informational observations (T29)
  const discrepancies: PolicyDiscrepancyRow[] = [];
  const informational: InformationalObservationRow[] = [];
  const reqAgg = new Map<string, {
    category: PolicyRequirementCategory;
    requirement: string;
    specs: Set<string>;
    raidersChecked: number;
    hardCount: number;
    softCount: number;
    okCount: number;
    guildPullsCovered: number;
    guildPullsTotal: number;
    pctSum: number;
  }>();
  const infoAgg = new Map<string, {
    category: PolicyRequirementCategory;
    requirement: string;
    specs: Set<string>;
    raidersObserved: number;
    guildPullsCovered: number;
    guildPullsTotal: number;
    pctSum: number;
  }>();
  const raiderSummaryMap = new Map<string, RaiderComplianceSummary>();

  let hardTotal = 0;
  let softTotal = 0;
  let okTotal = 0;

  for (const ev of rawEvals) {
    const rnKey = `${ev.raidNight}::${normalizeNameKey(ev.raiderName)}`;
    let rs = raiderSummaryMap.get(rnKey);
    if (!rs) {
      rs = {
        raidNight: ev.raidNight,
        raiderName: ev.raiderName,
        characterId: ev.characterId,
        className: ev.className,
        specName: ev.specName,
        role: ev.role,
        policyKey: ev.policyKey,
        totalPulls: ev.coverage.total,
        checkedRequirements: 0,
        hardCount: 0,
        softCount: 0,
        okCount: 0,
        informationalCount: 0,
        notObservedCount: 0,
      };
      raiderSummaryMap.set(rnKey, rs);
    }

    if (notObservedKeys.has(ev.check.requirementKey)) {
      rs.notObservedCount++;
      continue;
    }

    // T29: Potion & Resource Recovery are informational (situational), never HARD/SOFT
    if (isInformationalCategory(ev.check.category)) {
      rs.informationalCount++;
      informational.push({
        raidNight: ev.raidNight,
        raiderName: ev.raiderName,
        characterId: ev.characterId,
        className: ev.className,
        specName: ev.specName,
        role: ev.role,
        policyKey: ev.policyKey,
        category: ev.check.category,
        requirementKey: ev.check.requirementKey,
        requirement: ev.check.label,
        coveredPulls: ev.coverage.covered,
        totalPulls: ev.coverage.total,
        coveragePct: ev.coverage.pct,
        enforced: false,
        note: INFORMATIONAL_NOTE,
      });

      let ia = infoAgg.get(ev.check.requirementKey);
      if (!ia) {
        ia = {
          category: ev.check.category,
          requirement: ev.check.aggregateLabel ?? ev.check.label,
          specs: new Set(),
          raidersObserved: 0,
          guildPullsCovered: 0,
          guildPullsTotal: 0,
          pctSum: 0,
        };
        infoAgg.set(ev.check.requirementKey, ia);
      }
      ia.specs.add(ev.policyKey);
      ia.raidersObserved++;
      ia.guildPullsCovered += ev.coverage.covered;
      ia.guildPullsTotal += ev.coverage.total;
      ia.pctSum += ev.coverage.pct;
      continue;
    }

    rs.checkedRequirements++;
    const sev = classifyCoverageSeverity(ev.coverage, thresholds);

    let agg = reqAgg.get(ev.check.requirementKey);
    if (!agg) {
      agg = {
        category: ev.check.category,
        requirement: ev.check.aggregateLabel ?? ev.check.label,
        specs: new Set(),
        raidersChecked: 0,
        hardCount: 0,
        softCount: 0,
        okCount: 0,
        guildPullsCovered: 0,
        guildPullsTotal: 0,
        pctSum: 0,
      };
      reqAgg.set(ev.check.requirementKey, agg);
    }
    agg.specs.add(ev.policyKey);
    agg.raidersChecked++;
    agg.guildPullsCovered += ev.coverage.covered;
    agg.guildPullsTotal += ev.coverage.total;
    agg.pctSum += ev.coverage.pct;

    if (sev === 'HARD') {
      hardTotal++;
      rs.hardCount++;
      agg.hardCount++;
      discrepancies.push({
        raidNight: ev.raidNight,
        raiderName: ev.raiderName,
        characterId: ev.characterId,
        className: ev.className,
        specName: ev.specName,
        role: ev.role,
        policyKey: ev.policyKey,
        category: ev.check.category,
        requirementKey: ev.check.requirementKey,
        requirement: ev.check.label,
        coveredPulls: ev.coverage.covered,
        totalPulls: ev.coverage.total,
        coveragePct: ev.coverage.pct,
        severity: 'HARD',
      });
    } else if (sev === 'SOFT') {
      softTotal++;
      rs.softCount++;
      agg.softCount++;
      discrepancies.push({
        raidNight: ev.raidNight,
        raiderName: ev.raiderName,
        characterId: ev.characterId,
        className: ev.className,
        specName: ev.specName,
        role: ev.role,
        policyKey: ev.policyKey,
        category: ev.check.category,
        requirementKey: ev.check.requirementKey,
        requirement: ev.check.label,
        coveredPulls: ev.coverage.covered,
        totalPulls: ev.coverage.total,
        coveragePct: ev.coverage.pct,
        severity: 'SOFT',
      });
    } else {
      okTotal++;
      rs.okCount++;
      agg.okCount++;
    }
  }

  // Deterministic sorts
  const CATEGORY_ORDER: Record<PolicyRequirementCategory, number> = {
    Flask: 0,
    Elixir: 1,
    'Weapon Buff': 2,
    Food: 3,
    Potion: 4,
    'Resource Recovery': 5,
    Special: 6,
    Ammo: 7,
  };

  discrepancies.sort((a, b) =>
    compareAscii(b.raidNight, a.raidNight) || // newest night first
    (a.severity === b.severity ? 0 : (a.severity === 'HARD' ? -1 : 1)) ||
    compareAscii(a.raiderName, b.raiderName) ||
    (CATEGORY_ORDER[a.category] - CATEGORY_ORDER[b.category]) ||
    compareAscii(a.requirement, b.requirement),
  );

  const requirementSummary: RequirementAggregateSummary[] = [...reqAgg.entries()]
    .map(([requirementKey, a]) => ({
      requirementKey,
      category: a.category,
      requirement: a.requirement,
      specsRequiring: [...a.specs].sort(compareAscii),
      raidersChecked: a.raidersChecked,
      hardCount: a.hardCount,
      softCount: a.softCount,
      okCount: a.okCount,
      guildPullsCovered: a.guildPullsCovered,
      guildPullsTotal: a.guildPullsTotal,
      avgCoveragePct: a.raidersChecked > 0 ? Math.round(a.pctSum / a.raidersChecked) : 0,
    }))
    .sort((a, b) =>
      (b.hardCount - a.hardCount) ||
      (b.softCount - a.softCount) ||
      (CATEGORY_ORDER[a.category] - CATEGORY_ORDER[b.category]) ||
      compareAscii(a.requirement, b.requirement),
    );

  informational.sort((a, b) =>
    compareAscii(b.raidNight, a.raidNight) ||
    (CATEGORY_ORDER[a.category] - CATEGORY_ORDER[b.category]) ||
    compareAscii(a.requirement, b.requirement) ||
    compareAscii(a.raiderName, b.raiderName),
  );

  const informationalSummary: InformationalAggregateSummary[] = [...infoAgg.entries()]
    .map(([requirementKey, a]) => ({
      requirementKey,
      category: a.category,
      requirement: a.requirement,
      specsTracked: [...a.specs].sort(compareAscii),
      raidersObserved: a.raidersObserved,
      guildPullsCovered: a.guildPullsCovered,
      guildPullsTotal: a.guildPullsTotal,
      avgCoveragePct: a.raidersObserved > 0 ? Math.round(a.pctSum / a.raidersObserved) : 0,
      enforced: false as const,
      note: INFORMATIONAL_NOTE,
    }))
    .sort((a, b) =>
      (CATEGORY_ORDER[a.category] - CATEGORY_ORDER[b.category]) ||
      compareAscii(a.requirement, b.requirement),
    );

  const raiderSummaries = [...raiderSummaryMap.values()].sort((a, b) =>
    compareAscii(b.raidNight, a.raidNight) ||
    (b.hardCount - a.hardCount) ||
    (b.softCount - a.softCount) ||
    compareAscii(a.raiderName, b.raiderName),
  );

  const skippedUndetectable: SkippedUndetectableItem[] = [...skippedMap.values()]
    .map(s => ({
      category: s.category,
      item: s.item,
      affectedSpecs: [...s.specs].sort(compareAscii),
      reason: s.reason,
    }))
    .sort((a, b) =>
      (CATEGORY_ORDER[a.category] - CATEGORY_ORDER[b.category]) ||
      compareAscii(a.item, b.item),
    );

  notObservedItems.sort((a, b) =>
    (CATEGORY_ORDER[a.category] - CATEGORY_ORDER[b.category]) ||
    compareAscii(a.requirement, b.requirement),
  );

  return {
    schemaVersion: POLICY_COMPLIANCE_SCHEMA_VERSION,
    generatedAt,
    policyVersion: policy.policyVersion,
    raidNights: [...allNights].sort(compareAscii),
    reportCodes: [...allReports].sort(compareAscii),
    snapshotCount: sortedSnaps.length,
    raiderNightsEvaluated: evaluatedRaiderNights,
    thresholds,
    counts: {
      hard: hardTotal,
      soft: softTotal,
      ok: okTotal,
      informational: informational.length,
      notObservedItems: notObservedItems.length,
      skippedUndetectable: skippedUndetectable.length,
      excludedPugs: excludedPugSet.size,
      unmappedRaiders: unmappedRaiders.length,
    },
    requirementSummary,
    discrepancies,
    informationalSummary,
    informational,
    raiderSummaries,
    notObservedItems,
    skippedUndetectable,
    unmappedRaiders,
    excludedPugs: [...excludedPugSet].sort(compareAscii),
  };
}

// ---------------------------------------------------------------------------
// Sheet Rendering, CSV Dry-Run & Dark-Mode Google Sheets Writer
// ---------------------------------------------------------------------------

export const POLICY_DISCREPANCIES_DETAIL_HEADER: readonly string[] = [
  'Night',
  'Raider',
  'Spec',
  'Role',
  'Category',
  'Requirement',
  'Covered / Total',
  'Coverage %',
  'Severity',
];

export interface PolicyDiscrepanciesSheetLayout {
  rows: string[][];
  sectionHeaderRows: number[];
  subHeaderRows: number[];
  detailHeaderRow: number;
  detailStartRow: number;
  detailEndRow: number;
  linkCells: Array<{ row: number; col: number }>;
  severityCells: Array<{ row: number; col: number; severity: 'HARD' | 'SOFT' | 'REVIEW' }>;
}

/**
 * Render the `Policy Discrepancies` tab rows:
 *   - Title banner + overview counts
 *   - Aggregate Misses by Requirement table
 *   - Discrepancy Detail table (one row per `(raider, night, requirement)` < 100%)
 *   - Policy Items Not Observed (Verify Availability) table
 *   - Undetectable Items (Skipped) notes
 */
export function buildPolicyDiscrepanciesLayout(
  report: PolicyComplianceReport,
  options: { hyperlinks?: boolean } = {},
): PolicyDiscrepanciesSheetLayout {
  const hyperlinks = options.hyperlinks ?? false;
  const cols = POLICY_DISCREPANCIES_DETAIL_HEADER.length; // 9 columns
  const pad = (cells: string[]): string[] => {
    const out = cells.slice(0, cols);
    while (out.length < cols) out.push('');
    return out;
  };

  const rows: string[][] = [];
  const sectionHeaderRows: number[] = [];
  const subHeaderRows: number[] = [];
  const linkCells: Array<{ row: number; col: number }> = [];
  const severityCells: Array<{ row: number; col: number; severity: 'HARD' | 'SOFT' | 'REVIEW' }> = [];

  // Banner + Overview
  rows.push(pad([
    'Policy Discrepancies — Required Consumables vs Raid Logs',
    `Policy v${report.policyVersion}`,
    `Nights: ${report.raidNights.join(', ') || '—'}`,
    `Generated: ${report.generatedAt}`,
  ]));
  rows.push(pad([
    'Summary',
    `Raider-Nights: ${report.raiderNightsEvaluated}`,
    `HARD (<${report.thresholds.hardBelowPct}%): ${report.counts.hard}`,
    `SOFT (${report.thresholds.hardBelowPct}-99%): ${report.counts.soft}`,
    `Clean (100%): ${report.counts.ok}`,
    `Required (Informational): ${report.counts.informational}`,
    `Not Observed: ${report.counts.notObservedItems}`,
    `Undetectable: ${report.counts.skippedUndetectable}`,
  ]));
  if (report.counts.hard > 0) severityCells.push({ row: 1, col: 2, severity: 'HARD' });
  if (report.counts.soft > 0) severityCells.push({ row: 1, col: 3, severity: 'SOFT' });
  if (report.counts.informational > 0) severityCells.push({ row: 1, col: 5, severity: 'REVIEW' });
  if (report.counts.notObservedItems > 0) severityCells.push({ row: 1, col: 6, severity: 'REVIEW' });

  // Section 1: Aggregate Misses by Requirement (Enforced Only)
  rows.push(pad([]));
  sectionHeaderRows.push(rows.length);
  rows.push(pad(['Aggregate Compliance by Requirement (Enforced)']));
  subHeaderRows.push(rows.length);
  rows.push(pad([
    'Category',
    'Requirement',
    'Raiders Checked',
    'HARD (<50%)',
    'SOFT (50-99%)',
    'Clean (100%)',
    'Avg Coverage',
    'Guild Pulls',
    'Policy Specs',
  ]));

  for (const agg of report.requirementSummary) {
    const rIdx = rows.length;
    rows.push(pad([
      agg.category,
      agg.requirement,
      String(agg.raidersChecked),
      String(agg.hardCount),
      String(agg.softCount),
      String(agg.okCount),
      `${agg.avgCoveragePct}%`,
      `${agg.guildPullsCovered}/${agg.guildPullsTotal}`,
      agg.specsRequiring.join(', '),
    ]));
    if (agg.hardCount > 0) severityCells.push({ row: rIdx, col: 3, severity: 'HARD' });
    if (agg.softCount > 0) severityCells.push({ row: rIdx, col: 4, severity: 'SOFT' });
  }

  // Section 2: Per-(Raider, Night, Requirement) Discrepancies (Enforced Only)
  rows.push(pad([]));
  sectionHeaderRows.push(rows.length);
  rows.push(pad([`Discrepancy Detail — Enforced Only (${report.discrepancies.length} miss(es))`]));
  const detailHeaderRow = rows.length;
  subHeaderRows.push(detailHeaderRow);
  rows.push([...POLICY_DISCREPANCIES_DETAIL_HEADER]);
  const detailStartRow = rows.length;

  for (const d of report.discrepancies) {
    const rIdx = rows.length;
    const raiderCell = hyperlinks
      ? sheetsHyperlinkFormula(wclCharacterUrl(d.characterId, d.raiderName), d.raiderName)
      : d.raiderName;
    rows.push([
      d.raidNight,
      raiderCell,
      `${d.className} / ${d.specName}`,
      d.role,
      d.category,
      d.requirement,
      `${d.coveredPulls}/${d.totalPulls}`,
      `${d.coveragePct}%`,
      d.severity,
    ]);
    linkCells.push({ row: rIdx, col: 1 });
    severityCells.push({ row: rIdx, col: 8, severity: d.severity });
  }
  const detailEndRow = rows.length;

  // Section 3: Required Policy — Informational Only (Situational): Potion / Resource Recovery
  if (report.informationalSummary.length > 0) {
    rows.push(pad([]));
    sectionHeaderRows.push(rows.length);
    rows.push(pad([
      `Required Policy — Informational Only (Situational): Potion / Resource Recovery (${report.counts.informational} observation(s))`,
    ]));
    subHeaderRows.push(rows.length);
    rows.push(pad([
      'Category',
      'Requirement',
      'Raiders Observed',
      'Avg Coverage',
      'Guild Pulls',
      'Log Violation?',
      'Policy Status',
      'Policy Specs',
    ]));
    for (const info of report.informationalSummary) {
      const rIdx = rows.length;
      rows.push(pad([
        info.category,
        info.requirement,
        String(info.raidersObserved),
        `${info.avgCoveragePct}%`,
        `${info.guildPullsCovered}/${info.guildPullsTotal}`,
        'No (situational)',
        info.note,
        info.specsTracked.join(', '),
      ]));
      severityCells.push({ row: rIdx, col: 5, severity: 'REVIEW' });
    }
  }

  // Section 4: Policy Items Not Observed (Unavailable-Items Guard)
  rows.push(pad([]));
  sectionHeaderRows.push(rows.length);
  rows.push(pad([`Policy Items Not Observed — Verify Availability (${report.notObservedItems.length})`]));
  subHeaderRows.push(rows.length);
  rows.push(pad([
    'Category',
    'Requirement',
    'Affected Specs',
    'Raider-Nights',
    'Guild Pulls',
    'Top-100 Forever',
    'Status',
  ]));

  if (report.notObservedItems.length === 0) {
    rows.push(pad(['—', 'All required detectable policy items were observed in guild logs or top-100 Forever data.']));
  } else {
    for (const item of report.notObservedItems) {
      const rIdx = rows.length;
      rows.push(pad([
        item.category,
        item.requirement,
        item.affectedSpecs.join(', '),
        String(item.affectedRaiders),
        `0/${item.guildPullsChecked}`,
        'Not observed (0)',
        item.note,
      ]));
      severityCells.push({ row: rIdx, col: 5, severity: 'REVIEW' });
    }
  }

  // Section 4: Undetectable Items (Skipped)
  if (report.skippedUndetectable.length > 0) {
    rows.push(pad([]));
    sectionHeaderRows.push(rows.length);
    rows.push(pad([`Undetectable Items Skipped (${report.skippedUndetectable.length})`]));
    subHeaderRows.push(rows.length);
    rows.push(pad(['Category', 'Item', 'Affected Specs', 'Reason']));
    for (const sk of report.skippedUndetectable) {
      rows.push(pad([sk.category, sk.item, sk.affectedSpecs.join(', '), sk.reason]));
    }
  }

  return {
    rows,
    sectionHeaderRows,
    subHeaderRows,
    detailHeaderRow,
    detailStartRow,
    detailEndRow,
    linkCells,
    severityCells,
  };
}

/** Render flat CSV rows of per-(raider, night, requirement) discrepancies for --dry-run CSV output. */
export function renderPolicyDiscrepanciesCsvRows(report: PolicyComplianceReport): string[][] {
  return [
    [...POLICY_DISCREPANCIES_DETAIL_HEADER],
    ...report.discrepancies.map(d => [
      d.raidNight,
      d.raiderName,
      `${d.className} / ${d.specName}`,
      d.role,
      d.category,
      d.requirement,
      `${d.coveredPulls}/${d.totalPulls}`,
      `${d.coveragePct}%`,
      d.severity,
    ]),
  ];
}

export interface PolicyComplianceDryRunArtifacts {
  jsonPath?: string;
  csvPath?: string;
  discrepanciesCsv: string;
}

/** Write deterministic JSON and/or CSV preview artifacts for `policy-check --dry-run`. */
export function writePolicyComplianceDryRunArtifacts(
  stateDir: string,
  report: PolicyComplianceReport,
  format: DryRunFormat = 'both',
): PolicyComplianceDryRunArtifacts {
  const discrepanciesCsv = formatRowsAsCsv(renderPolicyDiscrepanciesCsvRows(report));
  const out: PolicyComplianceDryRunArtifacts = { discrepanciesCsv };

  if (format === 'json' || format === 'both') {
    saveJson(stateDir, ARTIFACTS.policyComplianceReport, report);
    out.jsonPath = artifactPath(stateDir, ARTIFACTS.policyComplianceReport);
  }
  if (format === 'csv' || format === 'both') {
    saveText(stateDir, ARTIFACTS.policyDiscrepanciesCsv, discrepanciesCsv);
    out.csvPath = artifactPath(stateDir, ARTIFACTS.policyDiscrepanciesCsv);
  }
  return out;
}

const TAB_COLOR_DISCREPANCIES = { red: 0.9176, green: 0.5255, blue: 0.2157 }; // #ea8637 warm amber accent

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

function severityStyle(sev: 'HARD' | 'SOFT' | 'REVIEW'): { fg: unknown; bg: unknown } {
  if (sev === 'HARD') return { fg: DARK_THEME.hardText, bg: DARK_THEME.hardBg };
  if (sev === 'SOFT') return { fg: DARK_THEME.softText, bg: DARK_THEME.softBg };
  return { fg: DARK_THEME.reviewText, bg: DARK_THEME.reviewBg };
}

/**
 * Build 100% idempotent Sheets API `batchUpdate` requests styling the
 * `Policy Discrepancies` tab in dark mode (matching `DARK_THEME`).
 */
export function buildPolicyDiscrepanciesFormatRequests(
  tab: WorkbookTabInfo,
  layout: PolicyDiscrepanciesSheetLayout,
): Array<Record<string, unknown>> {
  const colCount = POLICY_DISCREPANCIES_DETAIL_HEADER.length;
  const totalRows = layout.rows.length;
  const targetGridRows = Math.max(tab.rowCount, totalRows + 100, 300);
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

  // 1. Tab properties: amber accent, frozen title row
  reqs.push({
    updateSheetProperties: {
      properties: {
        sheetId: tab.sheetId,
        tabColor: TAB_COLOR_DISCREPANCIES,
        gridProperties: {
          rowCount: targetGridRows,
          columnCount: targetGridCols,
          frozenRowCount: 1,
          frozenColumnCount: 0,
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

  // 3. Title banner (row 0) + Overview row (row 1)
  reqs.push(
    repeatCellReq(
      gridRange(tab.sheetId, 0, 1, 0, colCount),
      {
        backgroundColor: DARK_THEME.bgHeader,
        textFormat: { ...baseFont, fontSize: 12, bold: true },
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
    repeatCellReq(
      gridRange(tab.sheetId, 1, 2, 0, colCount),
      {
        backgroundColor: DARK_THEME.bgSection,
        textFormat: { ...baseFont, bold: true },
        borders: subtleRowBorder,
      },
      'userEnteredFormat(backgroundColor,textFormat,borders)',
    ),
  );

  // 4. Section headers
  for (const rowIdx of layout.sectionHeaderRows) {
    reqs.push(
      repeatCellReq(
        gridRange(tab.sheetId, rowIdx, rowIdx + 1, 0, colCount),
        {
          backgroundColor: DARK_THEME.bgHeader,
          textFormat: { ...baseFont, fontSize: 11, bold: true },
          borders: headerBorder,
        },
        'userEnteredFormat(backgroundColor,textFormat,borders)',
      ),
      {
        updateDimensionProperties: {
          range: { sheetId: tab.sheetId, dimension: 'ROWS', startIndex: rowIdx, endIndex: rowIdx + 1 },
          properties: { pixelSize: 30 },
          fields: 'pixelSize',
        },
      },
    );
  }

  // 5. Sub-table column headers
  for (const rowIdx of layout.subHeaderRows) {
    reqs.push(
      repeatCellReq(
        gridRange(tab.sheetId, rowIdx, rowIdx + 1, 0, colCount),
        {
          backgroundColor: DARK_THEME.bgSection,
          textFormat: { ...baseFont, bold: true, foregroundColor: DARK_THEME.textMuted },
          borders: subtleRowBorder,
        },
        'userEnteredFormat(backgroundColor,textFormat,borders)',
      ),
    );
  }

  // 6. Discrepancy detail zebra rows & dividers
  if (layout.detailEndRow > layout.detailStartRow) {
    reqs.push(
      repeatCellReq(
        gridRange(tab.sheetId, layout.detailStartRow, layout.detailEndRow, 0, colCount),
        { borders: subtleRowBorder },
        'userEnteredFormat.borders',
      ),
    );
    for (let r = layout.detailStartRow; r < layout.detailEndRow; r++) {
      if ((r - layout.detailStartRow) % 2 === 1) {
        reqs.push(
          repeatCellReq(
            gridRange(tab.sheetId, r, r + 1, 0, colCount),
            { backgroundColor: DARK_THEME.bgAltRow },
            'userEnteredFormat.backgroundColor',
          ),
        );
      }
    }
    // Center Night (col 0), Role (col 3), Covered/Total (col 6), Coverage % (col 7)
    reqs.push(
      repeatCellReq(
        gridRange(tab.sheetId, layout.detailStartRow, layout.detailEndRow, 0, 1),
        { horizontalAlignment: 'CENTER' },
        'userEnteredFormat.horizontalAlignment',
      ),
      repeatCellReq(
        gridRange(tab.sheetId, layout.detailStartRow, layout.detailEndRow, 3, 4),
        { horizontalAlignment: 'CENTER' },
        'userEnteredFormat.horizontalAlignment',
      ),
      repeatCellReq(
        gridRange(tab.sheetId, layout.detailStartRow, layout.detailEndRow, 6, 8),
        { horizontalAlignment: 'CENTER' },
        'userEnteredFormat.horizontalAlignment',
      ),
    );
  }

  // 7. Clickable WCL character hyperlinks
  for (const cell of layout.linkCells) {
    reqs.push(
      repeatCellReq(
        gridRange(tab.sheetId, cell.row, cell.row + 1, cell.col, cell.col + 1),
        { textFormat: { ...baseFont, bold: true, foregroundColor: DARK_THEME.textLink } },
        'userEnteredFormat.textFormat',
      ),
    );
  }

  // 8. Severity badges (HARD coral, SOFT amber, REVIEW grey)
  for (const cell of layout.severityCells) {
    const st = severityStyle(cell.severity);
    reqs.push(
      repeatCellReq(
        gridRange(tab.sheetId, cell.row, cell.row + 1, cell.col, cell.col + 1),
        {
          backgroundColor: st.bg,
          horizontalAlignment: 'CENTER',
          textFormat: { ...baseFont, bold: true, foregroundColor: st.fg },
        },
        'userEnteredFormat(backgroundColor,horizontalAlignment,textFormat)',
      ),
    );
  }

  // 9. Readable explicit column widths:
  //    Night | Raider | Spec | Role | Category | Requirement | Covered/Total | Coverage % | Severity
  const widthsPx = [110, 175, 195, 90, 145, 310, 120, 105, 195];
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

  return reqs;
}

export interface PolicyDiscrepanciesSheetWriterOptions {
  sheets?: GoogleSheetsService;
  adapter?: SheetsAdapter;
  env?: Record<string, string | undefined>;
  sheetId?: string;
  tabTitle?: string;
  log?: (msg: string) => void;
  logError?: (msg: string) => void;
}

export interface PolicyDiscrepanciesPushResult {
  ok: boolean;
  skipped?: boolean;
  workbookTitle?: string;
  tabTitle: string;
  createdTab?: boolean;
  totalRowsWritten: number;
  discrepancyRowsWritten: number;
  notObservedCount: number;
  formatted?: boolean;
  error?: string;
  errorCode?: string;
}

export class PolicyDiscrepanciesSheetWriter {
  readonly tabTitle: string;
  private readonly sheets: GoogleSheetsService;
  private readonly env: Record<string, string | undefined>;
  private readonly log: (msg: string) => void;
  private readonly logError: (msg: string) => void;

  constructor(options: PolicyDiscrepanciesSheetWriterOptions = {}) {
    this.env = options.env ?? process.env;
    this.tabTitle = options.tabTitle?.trim() || DEFAULT_POLICY_DISCREPANCIES_TAB;
    this.sheets = options.sheets ?? new GoogleSheetsService({
      adapter: options.adapter,
      env: this.env,
      sheetId: options.sheetId,
      tabTitle: this.tabTitle,
    });
    this.log = options.log ?? ((m: string) => console.log(m));
    this.logError = options.logError ?? ((m: string) => console.error(m));
  }

  async push(report: PolicyComplianceReport): Promise<PolicyDiscrepanciesPushResult> {
    const base: PolicyDiscrepanciesPushResult = {
      ok: false,
      tabTitle: this.tabTitle,
      totalRowsWritten: 0,
      discrepancyRowsWritten: 0,
      notObservedCount: report.notObservedItems.length,
    };

    if (!this.sheets.hasCustomAdapter && !sheetsCredsPresent(this.env)) {
      const msg = 'Google Sheets credentials not configured (set GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_REFRESH_TOKEN / GOOGLE_SHEET_ID in .env) — skipping sheet push.';
      this.logError(`[policy-discrepancies] ${msg}`);
      return { ...base, skipped: true, error: msg };
    }

    const sheetId = this.sheets.sheetId;
    if (!sheetId || /your_/.test(sheetId)) {
      const msg = 'no Google Sheet ID configured — set GOOGLE_SHEET_ID in .env';
      this.logError(`[policy-discrepancies] ${msg}`);
      return { ...base, skipped: true, error: msg, errorCode: 'MISSING_SHEET' };
    }

    try {
      const encodedId = encodeURIComponent(sheetId);
      const layout = buildPolicyDiscrepanciesLayout(report, { hyperlinks: true });

      let workbook = await this.sheets.getWorkbookTabs();
      const findTab = (): WorkbookTabInfo | undefined =>
        workbook.tabs.find(t => t.title.toLowerCase() === this.tabTitle.toLowerCase());

      let tabMeta = findTab();
      let createdTab = false;

      if (!tabMeta) {
        if (!this.sheets.hasBatchUpdate) {
          throw new GoogleSheetsError(
            'MISSING_SHEET',
            `missing tab "${this.tabTitle}" in workbook "${workbook.workbookTitle}" (batchUpdate unavailable to auto-create)`,
          );
        }
        const addResp = await this.sheets.batchUpdate(
          `/v4/spreadsheets/${encodedId}:batchUpdate`,
          {
            requests: [
              {
                addSheet: {
                  properties: {
                    title: this.tabTitle,
                    gridProperties: {
                      rowCount: Math.max(300, layout.rows.length + 100),
                      columnCount: POLICY_DISCREPANCIES_DETAIL_HEADER.length,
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
          tabMeta = {
            sheetId: p.sheetId,
            title: p.title ?? this.tabTitle,
            index: typeof p.index === 'number' ? p.index : workbook.tabs.length,
            rowCount: p.gridProperties?.rowCount ?? Math.max(300, layout.rows.length + 100),
            columnCount: p.gridProperties?.columnCount ?? POLICY_DISCREPANCIES_DETAIL_HEADER.length,
          };
        } else {
          workbook = await this.sheets.getWorkbookTabs();
          tabMeta = findTab();
        }
        createdTab = true;
      }

      if (!tabMeta) {
        throw new GoogleSheetsError(
          'MISSING_SHEET',
          `failed to resolve tab "${this.tabTitle}" in workbook "${workbook.workbookTitle}"`,
        );
      }

      if (
        this.sheets.hasBatchUpdate &&
        (tabMeta.rowCount < layout.rows.length || tabMeta.columnCount < POLICY_DISCREPANCIES_DETAIL_HEADER.length)
      ) {
        const grownRows = Math.max(tabMeta.rowCount, layout.rows.length + 100, 300);
        const grownCols = Math.max(tabMeta.columnCount, POLICY_DISCREPANCIES_DETAIL_HEADER.length);
        await this.sheets.batchUpdate(
          `/v4/spreadsheets/${encodedId}:batchUpdate`,
          {
            requests: [
              {
                updateSheetProperties: {
                  properties: {
                    sheetId: tabMeta.sheetId,
                    gridProperties: { rowCount: grownRows, columnCount: grownCols },
                  },
                  fields: 'gridProperties(rowCount,columnCount)',
                },
              },
            ],
          },
        );
        tabMeta = { ...tabMeta, rowCount: grownRows, columnCount: grownCols };
      }

      const clearRange = encodeURIComponent(`${quoteSheetTab(tabMeta.title)}!A:Z`);
      await this.sheets.clearValues(`/v4/spreadsheets/${encodedId}/values/${clearRange}:clear`);

      const writeRange = encodeURIComponent(`${quoteSheetTab(tabMeta.title)}!A1`);
      await this.sheets.updateValues(
        `/v4/spreadsheets/${encodedId}/values/${writeRange}?valueInputOption=USER_ENTERED`,
        {
          range: `${quoteSheetTab(tabMeta.title)}!A1`,
          majorDimension: 'ROWS',
          values: layout.rows,
        },
      );

      let formatted = false;
      if (this.sheets.hasBatchUpdate) {
        const fmtReqs = buildPolicyDiscrepanciesFormatRequests(tabMeta, layout);
        await this.sheets.batchUpdate(
          `/v4/spreadsheets/${encodedId}:batchUpdate`,
          { requests: fmtReqs },
        );
        formatted = true;
      }

      this.log(
        `[policy-discrepancies] wrote "${tabMeta.title}" (${report.discrepancies.length} discrepancy row(s), ` +
        `${report.notObservedItems.length} not-observed item(s), ${layout.rows.length} total rows) in "${workbook.workbookTitle}"` +
        `${createdTab ? ' [created tab]' : ''}`,
      );

      return {
        ok: true,
        workbookTitle: workbook.workbookTitle,
        tabTitle: tabMeta.title,
        createdTab,
        totalRowsWritten: layout.rows.length,
        discrepancyRowsWritten: report.discrepancies.length,
        notObservedCount: report.notObservedItems.length,
        formatted,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const code = err instanceof GoogleSheetsError ? err.code : 'UNKNOWN';
      const hint = err instanceof GoogleSheetsError && err.hint ? ` (${err.hint})` : '';
      this.logError(`[policy-discrepancies] push failed [${code}]: ${message}${hint}`);
      return { ...base, error: message, errorCode: code };
    }
  }
}
