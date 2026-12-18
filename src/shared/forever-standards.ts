/**
 * WoW Forever standards catalog + guild enforcement policy loader & validator (T10 / #81).
 *
 * Separates:
 *   1. `src/data/forever-standards.json` — per-class/spec Phase 1 enchants & consumables
 *      research catalog derived from R4 (docs/research/r4-forever-consumable-standards.md),
 *      with §6 provenance/staleness metadata and NO gems key.
 *   2. `src/data/forever-policy.json` — dated guild enforcement policy derived from G3 (#70):
 *      tanks must have a flask (hard), non-tank flask optional, ~50th pct ilvl-average
 *      bracket parse target, and hard-flag vs display-metric separation.
 *
 * Implements R4 §6.5 graceful degradation:
 *   - Missing/unknown class or spec never crashes: returns `flaggedForReview: true` with a
 *     class/role fallback baseline and zero false-positive penalty.
 *   - `checkStandardsFreshness()` checks `today > refreshAfter` and returns the canonical
 *     warning string without failing scoring.
 */
import fs from 'node:fs';
import path from 'node:path';
import * as v from 'valibot';

// ---------------------------------------------------------------------------
// Primitives & shared enums
// ---------------------------------------------------------------------------

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const STANDARDS_VERSION_RE = /^\d{4}-\d{2}-\d{2}(?:\.\d+)?$/;
const SEMVER_RE = /^\d+\.\d+\.\d+$/;

export const roleSchema = v.picklist(['tank', 'healer', 'dps']);
export type Role = v.InferOutput<typeof roleSchema>;

export const archetypeSchema = v.picklist(['tank', 'healer', 'melee', 'ranged', 'caster']);
export type Archetype = v.InferOutput<typeof archetypeSchema>;

export const gearSlotSchema = v.picklist([
  'head',
  'neck',
  'shoulders',
  'back',
  'chest',
  'wrists',
  'hands',
  'legs',
  'feet',
  'weapon',
  'offHand',
  'shield',
  'ranged',
]);
export type GearSlot = v.InferOutput<typeof gearSlotSchema>;

export const neverFlagSlotSchema = v.picklist(['rings', 'waist', 'trinkets', 'relic']);
export type NeverFlagSlot = v.InferOutput<typeof neverFlagSlotSchema>;

export const costTierSchema = v.picklist(['minimum', 'good', 'luxury']);
export type CostTier = v.InferOutput<typeof costTierSchema>;

export const enchantTierSchema = v.picklist(['minimum', 'good', 'bis']);
export type EnchantTier = v.InferOutput<typeof enchantTierSchema>;

export const sourceTypeSchema = v.picklist([
  'method-master',
  'method-spec',
  'wowhead-guide',
  'mobalytics-spec',
  'wcl-live-probe',
  'blizzard-bluepost',
]);
export type SourceType = v.InferOutput<typeof sourceTypeSchema>;

// ---------------------------------------------------------------------------
// Standards catalog schema (strictObject ensures `gems` is never allowed)
// ---------------------------------------------------------------------------

export const standardRefSchema = v.strictObject({
  name: v.pipe(v.string(), v.minLength(1)),
  id: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
  idType: v.optional(v.picklist(['spell', 'item'])),
  note: v.optional(v.string()),
});
export type StandardRef = v.InferOutput<typeof standardRefSchema>;

export const sourceMetadataSchema = v.strictObject({
  url: v.pipe(v.string(), v.minLength(1)),
  title: v.pipe(v.string(), v.minLength(1)),
  fetchedAt: v.pipe(v.string(), v.minLength(1)),
  sourceType: sourceTypeSchema,
});
export type SourceMetadata = v.InferOutput<typeof sourceMetadataSchema>;

export const armorKitEntrySchema = v.strictObject({
  name: v.pipe(v.string(), v.minLength(1)),
  id: v.pipe(v.number(), v.integer(), v.minValue(1)),
  idType: v.literal('item'),
  slots: v.pipe(v.array(gearSlotSchema), v.minLength(1)),
  tier: v.picklist(['minimum', 'good']),
  roles: v.pipe(v.array(roleSchema), v.minLength(1)),
  note: v.optional(v.string()),
});
export type ArmorKitEntry = v.InferOutput<typeof armorKitEntrySchema>;

export const slotStandardSchema = v.strictObject({
  requiredAtMinimum: v.boolean(),
  acceptsArmorKit: v.boolean(),
  minimum: v.array(standardRefSchema),
  good: v.optional(v.array(standardRefSchema)),
  bis: v.array(standardRefSchema),
  conditionalOnEquipped: v.optional(v.boolean()),
  note: v.optional(v.string()),
});
export type SlotStandard = v.InferOutput<typeof slotStandardSchema>;

export const tieredConsumableSchema = v.strictObject({
  minimum: v.array(standardRefSchema),
  good: v.array(standardRefSchema),
  luxury: v.array(standardRefSchema),
});
export type TieredConsumable = v.InferOutput<typeof tieredConsumableSchema>;

export const foodConsumableSchema = v.strictObject({
  feastSatisfiesMinimum: v.boolean(),
  minimum: v.array(standardRefSchema),
  good: v.array(standardRefSchema),
  luxury: v.array(standardRefSchema),
});

export const specApplicabilitySchema = v.strictObject({
  weaponBuffApplicable: v.boolean(),
  shieldApplicable: v.boolean(),
  offHandEnchantApplicable: v.boolean(),
  rangedScopeApplicable: v.boolean(),
  ammoApplicable: v.boolean(),
  requiredCoreSlots: v.array(gearSlotSchema),
  exemptAtMinimumSlots: v.array(gearSlotSchema),
});
export type SpecApplicability = v.InferOutput<typeof specApplicabilitySchema>;

export const specStandardSchema = v.strictObject({
  class: v.pipe(v.string(), v.minLength(1)),
  spec: v.pipe(v.string(), v.minLength(1)),
  displayName: v.pipe(v.string(), v.minLength(1)),
  role: roleSchema,
  archetype: archetypeSchema,
  applicability: specApplicabilitySchema,
  enchants: v.record(gearSlotSchema, slotStandardSchema),
  consumables: v.strictObject({
    weaponBuffApplicable: v.boolean(),
    flask: tieredConsumableSchema,
    elixirs: tieredConsumableSchema,
    food: foodConsumableSchema,
    weaponBuff: tieredConsumableSchema,
    potions: tieredConsumableSchema,
    classItems: v.optional(v.array(standardRefSchema)),
  }),
  notes: v.optional(v.string()),
});
export type SpecStandard = v.InferOutput<typeof specStandardSchema>;

export const roleBaselineSchema = v.strictObject({
  role: roleSchema,
  requiredCoreSlots: v.array(gearSlotSchema),
  exemptAtMinimumSlots: v.array(gearSlotSchema),
  weaponBuffApplicable: v.boolean(),
  flasks: v.array(standardRefSchema),
  elixirs: v.array(standardRefSchema),
  food: v.array(standardRefSchema),
  weaponBuff: v.array(standardRefSchema),
});
export type RoleBaseline = v.InferOutput<typeof roleBaselineSchema>;

export const foreverStandardsSchema = v.strictObject({
  schemaVersion: v.pipe(v.string(), v.regex(SEMVER_RE, 'schemaVersion must be SemVer (X.Y.Z)')),
  standardsVersion: v.pipe(v.string(), v.regex(STANDARDS_VERSION_RE, 'standardsVersion must be YYYY-MM-DD[.N]')),
  gamePhase: v.pipe(v.string(), v.minLength(1)),
  gamePatch: v.pipe(v.string(), v.minLength(1)),
  sources: v.pipe(v.array(sourceMetadataSchema), v.minLength(1)),
  reviewedBy: v.pipe(v.string(), v.minLength(1)),
  refreshAfter: v.pipe(v.string(), v.regex(ISO_DATE_RE, 'refreshAfter must be YYYY-MM-DD')),
  neverFlagSlots: v.array(neverFlagSlotSchema),
  armorKits: v.pipe(v.array(armorKitEntrySchema), v.minLength(1)),
  feasts: v.pipe(v.array(standardRefSchema), v.minLength(1)),
  encounterPotions: v.pipe(v.array(standardRefSchema), v.minLength(1)),
  roleBaselines: v.strictObject({
    tank: roleBaselineSchema,
    healer: roleBaselineSchema,
    dps: roleBaselineSchema,
  }),
  specs: v.record(v.string(), specStandardSchema),
});
export type ForeverStandards = v.InferOutput<typeof foreverStandardsSchema>;

// ---------------------------------------------------------------------------
// Guild enforcement policy schema (G3 / #70 + R4 §6.6)
// ---------------------------------------------------------------------------

export const policyContextSchema = v.strictObject({
  description: v.pipe(v.string(), v.minLength(1)),
  enchantTier: enchantTierSchema,
  consumableTier: costTierSchema,
  armorKitsAccepted: v.boolean(),
  exemptSlots: v.array(gearSlotSchema),
  headLegArcanumExempt: v.boolean(),
  flaskPolicy: v.strictObject({
    requiredRoles: v.array(roleSchema),
    optionalRoles: v.array(roleSchema),
  }),
  consumableRequirements: v.strictObject({
    minElixirs: v.pipe(v.number(), v.integer(), v.minValue(0)),
    foodRequired: v.boolean(),
    feastSatisfiesFood: v.boolean(),
    weaponBuffRequiredWhenApplicable: v.boolean(),
    encounterPotionsRequired: v.boolean(),
  }),
});
export type PolicyContext = v.InferOutput<typeof policyContextSchema>;

export const policyFlagIdSchema = v.picklist([
  'MISSING_CORE_ENCHANT',
  'TANK_MISSING_FLASK',
  'MISSING_FOOD',
  'MISSING_ELIXIR',
  'MISSING_WEAPON_BUFF',
  'BELOW_ILVL_PARSE_TARGET',
  'MECHANICS_DEATHS_OR_AVOIDABLE',
  'MECHANICS_DEBUFF_UPTIME',
  'ATTENDANCE_TREND',
  'FLAGGED_FOR_REVIEW',
  'STANDARDS_STALE',
]);
export type PolicyFlagId = v.InferOutput<typeof policyFlagIdSchema>;

export const policyFlagDefinitionSchema = v.strictObject({
  id: policyFlagIdSchema,
  dimension: v.picklist(['preparedness', 'performance', 'mechanics', 'attendance', 'governance']),
  severity: v.picklist(['hard', 'fixable', 'display', 'review']),
  countsAsViolation: v.boolean(),
  description: v.pipe(v.string(), v.minLength(1)),
  fixTemplate: v.pipe(v.string(), v.minLength(1)),
});
export type PolicyFlagDefinition = v.InferOutput<typeof policyFlagDefinitionSchema>;

const dimensionSpecSchema = v.strictObject({
  enforcement: v.picklist(['hard_flag', 'fixable_point', 'display_and_fixable', 'display_only']),
  description: v.pipe(v.string(), v.minLength(1)),
});

export const preparednessCoverageSchema = v.pipe(
  v.strictObject({
    hardBelowPct: v.pipe(v.number(), v.minValue(0), v.maxValue(100)),
    cleanAtPct: v.pipe(v.number(), v.minValue(1), v.maxValue(100)),
    description: v.optional(v.pipe(v.string(), v.minLength(1))),
  }),
  v.check(
    (c) => c.hardBelowPct <= c.cleanAtPct,
    'preparednessCoverage.hardBelowPct must be <= cleanAtPct',
  ),
);
export type PreparednessCoverageThresholds = {
  hardBelowPct: number;
  cleanAtPct: number;
};

export const DEFAULT_PREPAREDNESS_COVERAGE_THRESHOLDS: Readonly<PreparednessCoverageThresholds> = {
  hardBelowPct: 50,
  cleanAtPct: 100,
};

export const foreverPolicySchema = v.pipe(
  v.strictObject({
    schemaVersion: v.pipe(v.string(), v.regex(SEMVER_RE, 'schemaVersion must be SemVer (X.Y.Z)')),
    policyVersion: v.pipe(v.string(), v.regex(STANDARDS_VERSION_RE, 'policyVersion must be YYYY-MM-DD[.N]')),
    effectiveFrom: v.pipe(v.string(), v.regex(ISO_DATE_RE, 'effectiveFrom must be YYYY-MM-DD')),
    approvedBy: v.pipe(v.string(), v.minLength(1)),
    standardsVersionRef: v.pipe(v.string(), v.regex(STANDARDS_VERSION_RE)),
    decisionRef: v.pipe(v.string(), v.minLength(1)),
    defaultContext: v.pipe(v.string(), v.minLength(1)),
    contexts: v.record(v.string(), policyContextSchema),
    performance: v.strictObject({
      parseMetric: v.literal('ilvl-average-bracket'),
      parseTargetPercentile: v.pipe(v.number(), v.minValue(1), v.maxValue(99)),
      description: v.pipe(v.string(), v.minLength(1)),
    }),
    preparednessCoverage: v.optional(preparednessCoverageSchema),
    dimensions: v.strictObject({
      preparedness: dimensionSpecSchema,
      performance: dimensionSpecSchema,
      mechanics: dimensionSpecSchema,
      attendance: dimensionSpecSchema,
    }),
    flags: v.pipe(v.array(policyFlagDefinitionSchema), v.minLength(1)),
    degradation: v.strictObject({
      unknownEnchantPenalty: v.literal(0),
      unknownConsumablePenalty: v.literal(0),
      unknownSpecFallback: v.literal('class-or-role-baseline'),
      staleStandardsBehavior: v.literal('warn-and-continue'),
    }),
  }),
  v.check(
    (p) => p.defaultContext in p.contexts,
    'defaultContext must reference a key in contexts',
  ),
);
export type ForeverPolicy = v.InferOutput<typeof foreverPolicySchema>;

// ---------------------------------------------------------------------------
// Typed error
// ---------------------------------------------------------------------------

export type StandardsErrorCode = 'INVALID_STANDARDS' | 'INVALID_POLICY' | 'LOAD_ERROR';

export class StandardsError extends Error {
  readonly code: StandardsErrorCode;
  readonly issues: string[];

  constructor(code: StandardsErrorCode, message: string, issues: string[] = []) {
    super(message);
    this.name = 'StandardsError';
    this.code = code;
    this.issues = issues;
    Object.setPrototypeOf(this, StandardsError.prototype);
  }
}

function formatValibotIssues(issues: readonly v.BaseIssue<unknown>[]): string[] {
  return issues.map((issue) => {
    const dotPath = issue.path?.map((p) => String(p.key)).join('.') || '<root>';
    return `${dotPath}: ${issue.message}`;
  });
}

// ---------------------------------------------------------------------------
// Loaders & parsers
// ---------------------------------------------------------------------------

const DEFAULT_STANDARDS_PATH = path.join(import.meta.dirname, '..', 'data', 'forever-standards.json');
const DEFAULT_POLICY_PATH = path.join(import.meta.dirname, '..', 'data', 'forever-policy.json');

export function parseForeverStandards(raw: unknown): ForeverStandards {
  const result = v.safeParse(foreverStandardsSchema, raw);
  if (!result.success) {
    const formatted = formatValibotIssues(result.issues);
    throw new StandardsError(
      'INVALID_STANDARDS',
      `forever-standards.json failed schema validation (${formatted.length} issue(s)): ${formatted[0]}`,
      formatted,
    );
  }
  return result.output;
}

export function loadForeverStandards(filePath: string = DEFAULT_STANDARDS_PATH): ForeverStandards {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new StandardsError('LOAD_ERROR', `could not load standards from ${filePath}: ${msg}`);
  }
  return parseForeverStandards(raw);
}

export function parseForeverPolicy(raw: unknown): ForeverPolicy {
  const result = v.safeParse(foreverPolicySchema, raw);
  if (!result.success) {
    const formatted = formatValibotIssues(result.issues);
    throw new StandardsError(
      'INVALID_POLICY',
      `forever-policy.json failed schema validation (${formatted.length} issue(s)): ${formatted[0]}`,
      formatted,
    );
  }
  return result.output;
}

export function loadForeverPolicy(filePath: string = DEFAULT_POLICY_PATH): ForeverPolicy {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new StandardsError('LOAD_ERROR', `could not load policy from ${filePath}: ${msg}`);
  }
  return parseForeverPolicy(raw);
}

// ---------------------------------------------------------------------------
// Normalization & graceful lookup (R4 §6.5: flag unknown specs, never crash)
// ---------------------------------------------------------------------------

const CLASS_ALIASES: Record<string, string> = {
  warr: 'warrior',
  warrior: 'warrior',
  pala: 'paladin',
  pally: 'paladin',
  paladin: 'paladin',
  druid: 'druid',
  drood: 'druid',
  rogue: 'rogue',
  hunt: 'hunter',
  hunter: 'hunter',
  priest: 'priest',
  pst: 'priest',
  mage: 'mage',
  lock: 'warlock',
  warlock: 'warlock',
  sham: 'shaman',
  shaman: 'shaman',
};

const SPEC_ALIASES: Record<string, string> = {
  prot: 'protection',
  protection: 'protection',
  justicar: 'protection',
  fury: 'fury',
  arms: 'arms',
  holy: 'holy',
  ret: 'retribution',
  retribution: 'retribution',
  feraltank: 'feral-tank',
  bear: 'feral-tank',
  guardian: 'feral-tank',
  warden: 'feral-tank',
  feraldps: 'feral-dps',
  cat: 'feral-dps',
  balance: 'balance',
  boomie: 'balance',
  boomkin: 'balance',
  resto: 'restoration',
  restoration: 'restoration',
  assassination: 'assassination',
  mut: 'assassination',
  combat: 'combat',
  sub: 'subtlety',
  subtlety: 'subtlety',
  bm: 'beast-mastery',
  beastmastery: 'beast-mastery',
  mm: 'marksmanship',
  marksmanship: 'marksmanship',
  surv: 'survival',
  survival: 'survival',
  disc: 'discipline',
  discipline: 'discipline',
  shadow: 'shadow',
  spriest: 'shadow',
  arcane: 'arcane',
  fire: 'fire',
  frost: 'frost',
  aff: 'affliction',
  affliction: 'affliction',
  demo: 'demonology',
  demonology: 'demonology',
  destro: 'destruction',
  destruction: 'destruction',
  ele: 'elemental',
  elemental: 'elemental',
  enh: 'enhancement',
  enhance: 'enhancement',
  enhancement: 'enhancement',
};

const CLASS_DEFAULT_ROLE: Record<string, Role> = {
  warrior: 'dps',
  paladin: 'healer',
  druid: 'dps',
  rogue: 'dps',
  hunter: 'dps',
  priest: 'healer',
  mage: 'dps',
  warlock: 'dps',
  shaman: 'healer',
};

export function normalizeClassSlug(raw: string | null | undefined): string {
  const cleaned = String(raw ?? '').toLowerCase().replace(/[^a-z]/g, '');
  return CLASS_ALIASES[cleaned] ?? cleaned;
}

export function normalizeRoleHint(raw: string | null | undefined): Role | undefined {
  const cleaned = String(raw ?? '').toLowerCase().replace(/[^a-z]/g, '');
  if (cleaned === 'tank' || cleaned === 'tanks') return 'tank';
  if (cleaned === 'heal' || cleaned === 'healer' || cleaned === 'healers' || cleaned === 'healing') return 'healer';
  if (cleaned === 'dps' || cleaned === 'melee' || cleaned === 'ranged' || cleaned === 'damage' || cleaned === 'caster') return 'dps';
  return undefined;
}

export function normalizeSpecSlug(
  classSlug: string,
  rawSpec: string | null | undefined,
  roleHint?: string | null,
): string {
  const cleaned = String(rawSpec ?? '').toLowerCase().replace(/[^a-z]/g, '');
  if (!cleaned) return '';
  if (classSlug === 'druid' && (cleaned === 'feral' || cleaned === 'feralcombat')) {
    return normalizeRoleHint(roleHint) === 'tank' ? 'feral-tank' : 'feral-dps';
  }
  if (cleaned === 'tank') {
    if (classSlug === 'druid') return 'feral-tank';
    if (classSlug === 'warrior' || classSlug === 'paladin') return 'protection';
  }
  return SPEC_ALIASES[cleaned] ?? cleaned;
}

export interface SpecLookupQuery {
  className: string;
  specName?: string | null;
  role?: string | null;
}

export type SpecLookupResult =
  | {
      found: true;
      specKey: string;
      standard: SpecStandard;
      flaggedForReview: false;
    }
  | {
      found: false;
      specKey: string;
      standard: null;
      flaggedForReview: true;
      flag: 'FLAGGED_FOR_REVIEW';
      reason: string;
      fallback: RoleBaseline | null;
    };

/**
 * Look up a class/spec standard in `forever-standards.json`.
 *
 * Per R4 §6.5, an unknown or missing class/spec never throws — it returns
 * `found: false`, `flaggedForReview: true`, `flag: 'FLAGGED_FOR_REVIEW'`, and
 * the closest role baseline fallback (if a role can be inferred).
 */
export function lookupSpecStandard(
  standards: ForeverStandards,
  query: SpecLookupQuery,
): SpecLookupResult {
  const classSlug = normalizeClassSlug(query.className);
  const specSlug = normalizeSpecSlug(classSlug, query.specName, query.role);
  const specKey = specSlug ? `${classSlug}:${specSlug}` : classSlug;

  if (specSlug && specKey in standards.specs) {
    return {
      found: true,
      specKey,
      standard: standards.specs[specKey],
      flaggedForReview: false,
    };
  }

  const inferredRole = normalizeRoleHint(query.role) ?? CLASS_DEFAULT_ROLE[classSlug];
  const fallback = inferredRole ? standards.roleBaselines[inferredRole] : null;
  const reason = !classSlug
    ? 'missing class name'
    : !specSlug
      ? `missing spec for class "${query.className}"`
      : `unknown class/spec "${query.className}/${query.specName}"`;

  return {
    found: false,
    specKey,
    standard: null,
    flaggedForReview: true,
    flag: 'FLAGGED_FOR_REVIEW',
    reason,
    fallback,
  };
}

export function listSpecsByRole(standards: ForeverStandards, role: Role): SpecStandard[] {
  return Object.values(standards.specs).filter((s) => s.role === role);
}

/**
 * Resolve all accepted enchant/armor-kit entries for a `(spec, slot)` pair at
 * or above the configured target tier.
 */
export function getAcceptedEnchantRefsForSlot(
  standards: ForeverStandards,
  spec: SpecStandard,
  slot: GearSlot,
  options: { tier?: EnchantTier; armorKitsAccepted?: boolean } = {},
): {
  refs: StandardRef[];
  ids: number[];
  requiredAtMinimum: boolean;
  acceptsArmorKit: boolean;
  conditionalOnEquipped: boolean;
} {
  const tier = options.tier ?? 'minimum';
  const armorKitsAccepted = options.armorKitsAccepted ?? true;
  const entry = spec.enchants[slot];
  if (!entry) {
    return { refs: [], ids: [], requiredAtMinimum: false, acceptsArmorKit: false, conditionalOnEquipped: false };
  }

  const refs: StandardRef[] = [];
  if (tier === 'minimum') {
    refs.push(...entry.minimum, ...(entry.good ?? []), ...entry.bis);
  } else if (tier === 'good') {
    refs.push(...(entry.good ?? []), ...entry.bis);
  } else {
    refs.push(...entry.bis);
  }

  if (armorKitsAccepted && entry.acceptsArmorKit && tier !== 'bis') {
    for (const kit of standards.armorKits) {
      if (kit.slots.includes(slot) && kit.roles.includes(spec.role)) {
        if (tier === 'minimum' || kit.tier === 'good') {
          refs.push({ name: kit.name, id: kit.id, idType: kit.idType, ...(kit.note ? { note: kit.note } : {}) });
        }
      }
    }
  }

  // Deduplicate by (id, name) while preserving order
  const seen = new Set<string>();
  const deduped: StandardRef[] = [];
  const idSet = new Set<number>();
  for (const r of refs) {
    const key = r.id !== undefined ? `id:${r.id}` : `name:${r.name.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(r);
    if (r.id !== undefined) idSet.add(r.id);
  }

  return {
    refs: deduped,
    ids: Array.from(idSet),
    requiredAtMinimum: entry.requiredAtMinimum,
    acceptsArmorKit: entry.acceptsArmorKit,
    conditionalOnEquipped: Boolean(entry.conditionalOnEquipped),
  };
}

// ---------------------------------------------------------------------------
// Policy & staleness helpers
// ---------------------------------------------------------------------------

export function getEffectivePolicyContext(
  policy: ForeverPolicy,
  contextName?: string,
): PolicyContext {
  const key = contextName ?? policy.defaultContext;
  const ctx = policy.contexts[key];
  if (!ctx) {
    throw new StandardsError(
      'INVALID_POLICY',
      `unknown policy context "${key}" (available: ${Object.keys(policy.contexts).join(', ')})`,
    );
  }
  return ctx;
}

export function isFlaskRequiredForRole(
  policy: ForeverPolicy,
  role: Role,
  contextName?: string,
): boolean {
  const ctx = getEffectivePolicyContext(policy, contextName);
  return ctx.flaskPolicy.requiredRoles.includes(role);
}

/**
 * Resolve preparedness pull-coverage severity thresholds from `forever-policy.json`,
 * falling back to `{ hardBelowPct: 50, cleanAtPct: 100 }` (T19 / Issue #100).
 */
export function getPreparednessCoverageThresholds(
  policy: ForeverPolicy,
): PreparednessCoverageThresholds {
  return {
    hardBelowPct: policy.preparednessCoverage?.hardBelowPct
      ?? DEFAULT_PREPAREDNESS_COVERAGE_THRESHOLDS.hardBelowPct,
    cleanAtPct: policy.preparednessCoverage?.cleanAtPct
      ?? DEFAULT_PREPAREDNESS_COVERAGE_THRESHOLDS.cleanAtPct,
  };
}

export function getPolicyFlag(
  policy: ForeverPolicy,
  flagId: PolicyFlagId,
): PolicyFlagDefinition | undefined {
  return policy.flags.find((f) => f.id === flagId);
}

export interface FreshnessResult {
  stale: boolean;
  standardsVersion: string;
  refreshAfter: string;
  evaluatedAt: string;
  warning?: string;
}

/**
 * R4 §6.5 staleness check: compares `now` (UTC date YYYY-MM-DD) against
 * `standards.refreshAfter`. Never throws; returns a warning string when stale.
 */
export function checkStandardsFreshness(
  standards: ForeverStandards,
  now: Date | string = new Date(),
): FreshnessResult {
  const evaluatedAt = typeof now === 'string'
    ? now.slice(0, 10)
    : now.toISOString().slice(0, 10);
  const stale = evaluatedAt > standards.refreshAfter;
  return {
    stale,
    standardsVersion: standards.standardsVersion,
    refreshAfter: standards.refreshAfter,
    evaluatedAt,
    ...(stale
      ? { warning: `standards stale (v${standards.standardsVersion}, refreshAfter ${standards.refreshAfter}): re-verify` }
      : {}),
  };
}
