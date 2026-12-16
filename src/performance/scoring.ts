/**
 * Improvement-points scoring module (ADR-0002 / G3 #70 / Issue #82 T11).
 *
 * Consumes immutable T9 RaiderNightSnapshots (`src/performance/types.ts`) +
 * versioned T10 WoW Forever standards & guild enforcement policy
 * (`src/shared/forever-standards.ts`) and produces deterministic per-raider
 * scorecards + actionable fixable improvement points:
 *
 *   - Preparedness (HARD):
 *       * Missing required core-slot enchant per class/spec minimum tier
 *         (Armor Kits accepted; Shoulders & Head exempt at baseline; Neck &
 *         Off-Hand/Shield/Ranged respected per spec applicability; rings/waist/
 *         trinkets/relics never flagged).
 *       * Tank missing flask (HARD G3 rule; non-tank flask optional).
 *       * Missing minimum consumables: food (excluding Well Fed XP Boost),
 *         minimum role elixirs, and weapon oil/stone when applicable to spec.
 *   - Performance (SOFT):
 *       * ilvl-average bracket parse (`metrics.bracketPercent`) vs policy target
 *         (50th percentile). Below target produces a fixable point.
 *   - Mechanics (SOFT):
 *       * Deaths and optional clear avoidable debuffs / low tracked debuff uptime.
 *   - Attendance (DISPLAY ONLY):
 *       * Optional RaidHelper attendance data shown on the Roster roll-up;
 *         never produces a HARD or SOFT violation in v1.
 *   - Graceful degradation (R4 §6.5):
 *       * Unknown/missing class or spec never throws: emits REVIEW (0 penalty)
 *         and falls back to role baseline.
 *       * Stale standards (`now > refreshAfter`) emits a top-level warning
 *         without failing scoring.
 */
import fs from 'node:fs';

import { ARTIFACTS, artifactPath } from '../state.ts';
import type { DiscoverySelection } from './discovery.ts';
import { loadRaiders } from './raiders.ts';
import type {
  GearSlotFact,
  RaiderNightSnapshot,
} from './types.ts';
import {
  checkStandardsFreshness,
  getAcceptedEnchantRefsForSlot,
  getEffectivePolicyContext,
  isFlaskRequiredForRole,
  loadForeverPolicy,
  loadForeverStandards,
  lookupSpecStandard,
} from '../shared/forever-standards.ts';
import type {
  ForeverPolicy,
  ForeverStandards,
  FreshnessResult,
  GearSlot,
  PolicyContext,
  PolicyFlagId,
  Role,
  RoleBaseline,
  SpecStandard,
  StandardRef,
} from '../shared/forever-standards.ts';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ImprovementSeverity = 'HARD' | 'SOFT' | 'REVIEW';
export type ImprovementCategory = 'Preparedness' | 'Performance' | 'Mechanics' | 'Governance';

export interface ImprovementPoint {
  raiderName: string;
  classSpec: string;
  category: ImprovementCategory;
  flagId: PolicyFlagId;
  severity: ImprovementSeverity;
  /** Short scannable issue label (e.g. "No chest enchant", "No flask (tank)"). */
  issue: string;
  /** Concrete fixable action text for the raider. */
  whatToDo: string;
  /** Supporting encounter/slot/numeric context. */
  detail?: string;
  /** Primary WCL report code where this improvement point occurred. */
  reportCode?: string;
  /** All distinct WCL report codes where this improvement point occurred. */
  reportCodes?: string[];
}

export interface ReportMetaInput {
  title?: string | null;
  zoneName?: string | null;
}

export interface ReportSummaryEntry {
  reportCode: string;
  raidNights: string[];
  title: string | null;
  zoneName: string | null;
  encounters: string[];
  kills: number;
  wipes: number;
  raiderCount: number;
}

export interface BossCoverageEntry {
  raidNight: string;
  encounterId: number;
  encounterName: string;
  reportCodes: string[];
  splits: number;
  kills: number;
}

export interface RaiderAttendanceInput {
  attendancePct: number | null;
  raidsAttended?: number;
  raidsTotal?: number;
  label?: string;
}

export interface AvoidableDebuffRule {
  abilityId?: number;
  name?: string;
  /** Maximum tolerated applications per fight before flagging (default: 0). */
  maxApplications?: number;
  advice?: string;
}

export interface TrackedDebuffUptimeCheck {
  raiderName: string;
  debuffName: string;
  uptimePct: number;
  targetPct: number;
  encounterName?: string;
}

export interface RaiderEligibilityConfig {
  /** Eligible raider names (matched case-insensitively). */
  eligibleNames?: Iterable<string>;
  /** Eligible WCL character IDs. */
  eligibleCharacterIds?: Iterable<number>;
  /**
   * When true (default), exclude non-guild / personal-log-only pugs from
   * `report.raiders` and `report.fixList` and record them in `report.excludedPugs`.
   * When false (`--include-pugs`), retain them with `eligible: false` and a REVIEW note.
   */
  excludeIneligible?: boolean;
}

export interface ExcludedPugEntry {
  raiderName: string;
  classSpec: string;
  characterId: number | null;
  reportCodes: string[];
  reason: string;
}

export interface ScoreSnapshotsOptions {
  standards?: ForeverStandards;
  policy?: ForeverPolicy;
  /** Policy context key in `forever-policy.json` (defaults to `policy.defaultContext` = 'baseline'). */
  policyContext?: string;
  /** Optional RaidHelper attendance map keyed by raider name (case-insensitive). Display only. */
  attendance?: Record<string, RaiderAttendanceInput>;
  /** Optional clear avoidable-debuff rules checked against snapshot `facts.debuffsTaken`. */
  avoidableDebuffs?: AvoidableDebuffRule[];
  /** Optional tracked debuff uptime checks (e.g., Sunder / Faerie Fire / Curse uptime). */
  debuffUptimeChecks?: TrackedDebuffUptimeCheck[];
  /** Optional guild raider eligibility filter (T16 / Issue #94). When omitted/null, all snapshot raiders are eligible. */
  eligibility?: RaiderEligibilityConfig | null;
  /** Optional report metadata keyed by reportCode (e.g., from discovery.json) for Summary tab titles/zones. */
  reportMeta?: Record<string, ReportMetaInput>;
  /** Reference date for `checkStandardsFreshness` (defaults to `new Date()`). */
  now?: Date | string;
}

export interface RaiderScorecard {
  raiderName: string;
  /** WCL character ID when observed in snapshots (used for character hyperlinks). */
  characterId: number | null;
  className: string;
  specName: string | null;
  classSpec: string;
  role: Role | 'unknown';
  /** False only when `--include-pugs` retains a non-guild personal-log participant (T16). */
  eligible: boolean;
  flaggedForReview: boolean;
  fightsEvaluated: number;
  raidNights: string[];
  avgItemLevel: number | null;
  attendancePct: number | null;
  attendanceDisplay: string;
  hardFlags: ImprovementPoint[];
  softPoints: ImprovementPoint[];
  reviewPoints: ImprovementPoint[];
  preparednessSummary: string;
  ilvlAvgParse: number | null;
  parseTarget: number;
  parseDisplay: string;
  /** True when the raider was absent from WCL rankings on evaluated kill(s) (T17). */
  unranked: boolean;
  deaths: number;
  topFix: string;
}

export interface ImprovementReport {
  schemaVersion: '1.0.0';
  standardsVersion: string;
  policyVersion: string;
  policyContext: string;
  parseTargetPercentile: number;
  freshness: FreshnessResult;
  warnings: string[];
  raidNights: string[];
  reportCodes: string[];
  /** Per-report summary metadata (nights, title/zone, bosses, kills/wipes, raider count). */
  reports: ReportSummaryEntry[];
  /** Per-(raidNight, boss) coverage summary across splits. */
  bosses: BossCoverageEntry[];
  snapshotCount: number;
  raiders: RaiderScorecard[];
  fixList: ImprovementPoint[];
  /** Non-guild pug players excluded from `raiders` and `fixList` by the T16 eligibility filter. */
  excludedPugs: ExcludedPugEntry[];
}

// ---------------------------------------------------------------------------
// Slot mapping (T9 GearSlotFact.slotIndex <-> T10 GearSlot)
// ---------------------------------------------------------------------------

const SLOT_INDEX_TO_GEAR_SLOT: Readonly<Record<number, GearSlot>> = {
  0: 'head',
  1: 'neck',
  2: 'shoulders',
  4: 'chest',
  6: 'legs',
  7: 'feet',
  8: 'wrists',
  9: 'hands',
  14: 'back',
  15: 'weapon',
  17: 'ranged',
};

const SLOT_DISPLAY_LABEL: Record<GearSlot, string> = {
  head: 'head',
  neck: 'neck',
  shoulders: 'shoulder',
  back: 'back',
  chest: 'chest',
  wrists: 'wrist',
  hands: 'hands',
  legs: 'legs',
  feet: 'feet',
  weapon: 'weapon',
  offHand: 'off-hand',
  shield: 'shield',
  ranged: 'ranged',
};

const FLAG_PRIORITY: Record<PolicyFlagId, number> = {
  TANK_MISSING_FLASK: 1,
  MISSING_CORE_ENCHANT: 2,
  MISSING_FOOD: 3,
  MISSING_ELIXIR: 4,
  MISSING_WEAPON_BUFF: 5,
  MECHANICS_DEATHS_OR_AVOIDABLE: 6,
  MECHANICS_DEBUFF_UPTIME: 7,
  BELOW_ILVL_PARSE_TARGET: 8,
  FLAGGED_FOR_REVIEW: 9,
  ATTENDANCE_TREND: 10,
  STANDARDS_STALE: 11,
};

const SEVERITY_ORDER: Record<ImprovementSeverity, number> = {
  HARD: 0,
  SOFT: 1,
  REVIEW: 2,
};

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeNameKey(name: string): string {
  return name.trim().toLowerCase();
}

function formatExamples(refs: readonly StandardRef[], max = 2): string {
  const names = refs.slice(0, max).map(r => r.name);
  return names.length > 0 ? names.join(' / ') : 'minimum tier';
}

function formatAttendance(entry?: RaiderAttendanceInput): { pct: number | null; display: string } {
  if (!entry) return { pct: null, display: '—' };
  if (entry.label) return { pct: entry.attendancePct, display: entry.label };
  if (entry.attendancePct === null || Number.isNaN(entry.attendancePct)) return { pct: null, display: '—' };
  const rounded = Math.round(entry.attendancePct);
  if (typeof entry.raidsAttended === 'number' && typeof entry.raidsTotal === 'number') {
    return { pct: entry.attendancePct, display: `${rounded}% (${entry.raidsAttended}/${entry.raidsTotal})` };
  }
  return { pct: entry.attendancePct, display: `${rounded}%` };
}

function resolveGearSlotForFact(fact: GearSlotFact, spec: SpecStandard | null): GearSlot | null {
  if (fact.slotIndex === 16) {
    if (spec) {
      if (spec.applicability.shieldApplicable) return 'shield';
      if (spec.applicability.offHandEnchantApplicable) return 'offHand';
      return null;
    }
    return null;
  }
  return SLOT_INDEX_TO_GEAR_SLOT[fact.slotIndex] ?? null;
}

function isSlotRequired(
  slot: GearSlot,
  spec: SpecStandard | null,
  fallback: RoleBaseline | null,
  ctx: PolicyContext,
): boolean {
  if (ctx.exemptSlots.includes(slot)) return false;
  if (spec) {
    if (slot === 'ranged' && !spec.applicability.rangedScopeApplicable) return false;
    if (slot === 'shield' && !spec.applicability.shieldApplicable) return false;
    if (slot === 'offHand' && !spec.applicability.offHandEnchantApplicable) return false;
    const slotStd = spec.enchants[slot];
    if (!slotStd) return false;
    if (ctx.enchantTier === 'minimum') {
      return slotStd.requiredAtMinimum && spec.applicability.requiredCoreSlots.includes(slot);
    }
    return spec.applicability.requiredCoreSlots.includes(slot) || slotStd.requiredAtMinimum;
  }
  if (fallback) {
    return fallback.requiredCoreSlots.includes(slot);
  }
  return false;
}

function getSlotEnchantAdvice(
  standards: ForeverStandards,
  spec: SpecStandard | null,
  slot: GearSlot,
  ctx: PolicyContext,
): string {
  const label = SLOT_DISPLAY_LABEL[slot];
  if (spec) {
    const accepted = getAcceptedEnchantRefsForSlot(standards, spec, slot, {
      tier: ctx.enchantTier,
      armorKitsAccepted: ctx.armorKitsAccepted,
    });
    const examples = formatExamples(accepted.refs, 2);
    const kitNote = accepted.acceptsArmorKit && ctx.armorKitsAccepted ? ' (or Armor Kit)' : '';
    return `Enchant ${label} (minimum: ${examples}${kitNote})`;
  }
  return `Apply a minimum-tier ${label} enchant`;
}

function formatClassSpec(
  className: string,
  specName: string | null,
  spec: SpecStandard | null,
): string {
  if (spec) return `${capitalize(spec.class)} / ${spec.displayName.replace(new RegExp(`\\s+${spec.class}$`, 'i'), '')}`;
  if (specName) return `${className} / ${specName}`;
  return className || 'Unknown';
}

function capitalize(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

// ---------------------------------------------------------------------------
// Raider eligibility loader (T16 / Issue #94)
// ---------------------------------------------------------------------------

/**
 * Load guild raider eligibility from `<stateDir>/discovery.json` (`eligibleRaiders`)
 * unioned with `<stateDir>/raiders.json` (if present).
 *
 * Returns `null` when `discovery.json` does not exist or predates T16 (lacks
 * `eligibleRaiders`), preserving standalone snapshot scoring without surprise
 * exclusions.
 */
export function buildEligibilityFromState(
  stateDir: string,
  options: { excludeIneligible?: boolean } = {},
): RaiderEligibilityConfig | null {
  const discoveryFile = artifactPath(stateDir, ARTIFACTS.discovery);
  if (!fs.existsSync(discoveryFile)) return null;

  let selection: Partial<DiscoverySelection>;
  try {
    selection = JSON.parse(fs.readFileSync(discoveryFile, 'utf8')) as Partial<DiscoverySelection>;
  } catch {
    return null;
  }

  if (!Array.isArray(selection.eligibleRaiders)) return null;

  const eligibleNames = new Set<string>();
  const eligibleCharacterIds = new Set<number>();

  for (const entry of selection.eligibleRaiders) {
    if (entry.name) eligibleNames.add(normalizeNameKey(entry.name));
    if (typeof entry.id === 'number' && Number.isFinite(entry.id)) {
      eligibleCharacterIds.add(entry.id);
    }
  }

  const raidersFile = artifactPath(stateDir, ARTIFACTS.raiders);
  if (fs.existsSync(raidersFile)) {
    for (const r of loadRaiders(stateDir, { persistSeed: false })) {
      if (r.name) eligibleNames.add(normalizeNameKey(r.name));
      if (typeof r.id === 'number' && Number.isFinite(r.id)) {
        eligibleCharacterIds.add(r.id);
      }
    }
  }

  return {
    eligibleNames,
    eligibleCharacterIds,
    excludeIneligible: options.excludeIneligible ?? true,
  };
}

// ---------------------------------------------------------------------------
// Core Scoring Function
// ---------------------------------------------------------------------------

/**
 * Score a collection of T9 RaiderNightSnapshots against versioned Forever
 * standards and guild enforcement policy (G3).
 *
 * Supports scoring a single boss fight or aggregating across an entire raid
 * night / report: one `RaiderScorecard` per unique raider, plus a flat
 * deterministically ordered `fixList`.
 */
export function scoreSnapshots(
  snapshots: readonly RaiderNightSnapshot[],
  options: ScoreSnapshotsOptions = {},
): ImprovementReport {
  const standards = options.standards ?? loadForeverStandards();
  const policy = options.policy ?? loadForeverPolicy();
  const contextName = options.policyContext ?? policy.defaultContext;
  const ctx = getEffectivePolicyContext(policy, contextName);
  const freshness = checkStandardsFreshness(standards, options.now);
  const warnings: string[] = [];
  if (freshness.stale && freshness.warning) {
    warnings.push(freshness.warning);
  }

  const attendanceMap = new Map<string, RaiderAttendanceInput>();
  for (const [name, info] of Object.entries(options.attendance ?? {})) {
    attendanceMap.set(normalizeNameKey(name), info);
  }

  const debuffChecksByRaider = new Map<string, TrackedDebuffUptimeCheck[]>();
  for (const chk of options.debuffUptimeChecks ?? []) {
    const key = normalizeNameKey(chk.raiderName);
    const list = debuffChecksByRaider.get(key) ?? [];
    list.push(chk);
    debuffChecksByRaider.set(key, list);
  }

  // Group snapshots per raider (case-insensitive name key) in deterministic order.
  const byRaider = new Map<string, RaiderNightSnapshot[]>();
  const allNights = new Set<string>();
  const allReports = new Set<string>();

  const sortedSnaps = [...snapshots].sort((a, b) =>
    compareAscii(a.raidNight, b.raidNight) ||
    compareAscii(a.reportCode, b.reportCode) ||
    (a.fightId - b.fightId) ||
    compareAscii(a.raider.name, b.raider.name),
  );

  for (const snap of sortedSnaps) {
    allNights.add(snap.raidNight);
    allReports.add(snap.reportCode);
    const key = normalizeNameKey(snap.raider.name);
    const list = byRaider.get(key) ?? [];
    list.push(snap);
    byRaider.set(key, list);
  }

  const parseTarget = policy.performance.parseTargetPercentile;
  const scorecards: RaiderScorecard[] = [];
  const allFixList: ImprovementPoint[] = [];
  const excludedPugs: ExcludedPugEntry[] = [];

  // Pre-normalize T16 eligibility sets once per scoring run.
  const eligibilityCfg = options.eligibility ?? null;
  const eligibleNameSet = eligibilityCfg
    ? new Set(Array.from(eligibilityCfg.eligibleNames ?? [], normalizeNameKey).filter(Boolean))
    : null;
  const eligibleIdSet = eligibilityCfg
    ? new Set(Array.from(eligibilityCfg.eligibleCharacterIds ?? []).filter(id => typeof id === 'number' && Number.isFinite(id)))
    : null;
  const excludeIneligible = eligibilityCfg ? (eligibilityCfg.excludeIneligible ?? true) : false;

  for (const [raiderKey, raiderSnaps] of byRaider.entries()) {
    const latest = raiderSnaps[raiderSnaps.length - 1];
    const raiderName = latest.raider.name;
    let className = latest.raider.className;
    let specName: string | null = latest.raider.specName;
    let roleHint: 'tank' | 'healer' | 'dps' | null = latest.raider.role ?? null;
    let characterId: number | null = latest.raider.characterId ?? null;

    // Prefer the latest snapshot carrying a known className/specName/role/characterId so
    // a trailing wipe (where rankings were skipped) never blanks out a known spec.
    for (let i = raiderSnaps.length - 1; i >= 0; i--) {
      const r = raiderSnaps[i].raider;
      if ((!className || className === 'Unknown') && r.className && r.className !== 'Unknown') {
        className = r.className;
      }
      if (!specName && r.specName) {
        specName = r.specName;
      }
      if (!roleHint && r.role) {
        roleHint = r.role;
      }
      if (characterId === null && typeof r.characterId === 'number') {
        characterId = r.characterId;
      }
    }

    const lookup = lookupSpecStandard(standards, { className, specName, role: roleHint });
    const spec = lookup.found ? lookup.standard : null;
    const fallback = lookup.found ? null : lookup.fallback;
    const role: Role | 'unknown' = spec ? spec.role : (fallback ? fallback.role : 'unknown');
    const classSpec = formatClassSpec(className, specName, spec);

    // T16 Raider eligibility check: eligible iff in guild-tagged report or raiders.json
    const isEligible = !eligibilityCfg
      ? true
      : (eligibleNameSet!.has(raiderKey) ||
         (characterId !== null && eligibleIdSet!.has(characterId)));

    if (!isEligible && excludeIneligible) {
      excludedPugs.push({
        raiderName,
        classSpec,
        characterId,
        reportCodes: [...new Set(raiderSnaps.map(s => s.reportCode))].sort(compareAscii),
        reason: 'Not in any guild-tagged report or raiders.json (personal-log pug)',
      });
      continue;
    }

    const raiderReportCodes = [...new Set(raiderSnaps.map(s => s.reportCode))].sort(compareAscii);
    const hardFlags: ImprovementPoint[] = [];
    const softPoints: ImprovementPoint[] = [];
    const reviewPoints: ImprovementPoint[] = [];

    if (!isEligible) {
      reviewPoints.push({
        raiderName,
        classSpec,
        category: 'Governance',
        flagId: 'FLAGGED_FOR_REVIEW',
        severity: 'REVIEW',
        issue: 'Non-guild participant (personal-log only)',
        whatToDo: `Confirm whether ${raiderName} is a guild member (add via \`raiders add\`) or a pug; included only because --include-pugs is set`,
        reportCode: raiderReportCodes[0],
        reportCodes: raiderReportCodes,
      });
    }

    if (!lookup.found) {
      reviewPoints.push({
        raiderName,
        classSpec,
        category: 'Governance',
        flagId: 'FLAGGED_FOR_REVIEW',
        severity: 'REVIEW',
        issue: `Unrecognized spec (${lookup.reason})`,
        whatToDo: `Verify class/spec mapping for ${raiderName}; scored against ${fallback ? `${fallback.role} role baseline` : 'no baseline'} with 0 spec penalty`,
        reportCode: raiderReportCodes[0],
        reportCodes: raiderReportCodes,
      });
    }

    // -----------------------------------------------------------------------
    // 1. Preparedness (HARD flags) — check across evaluated fights, deduped per issue
    // -----------------------------------------------------------------------

    // 1a. Missing required core-slot enchants (deduped by GearSlot)
    const missingSlotEncounters = new Map<GearSlot, string[]>();
    const missingSlotReports = new Map<GearSlot, Set<string>>();
    for (const snap of raiderSnaps) {
      for (const gearFact of snap.facts.gear) {
        if (!gearFact.equipped) continue;
        const slot = resolveGearSlotForFact(gearFact, spec);
        if (!slot) continue;
        if (!isSlotRequired(slot, spec, fallback, ctx)) continue;
        if (gearFact.permanentEnchant === null || gearFact.permanentEnchant === 0) {
          const encs = missingSlotEncounters.get(slot) ?? [];
          if (!encs.includes(snap.encounterName)) encs.push(snap.encounterName);
          missingSlotEncounters.set(slot, encs);
          const reps = missingSlotReports.get(slot) ?? new Set<string>();
          reps.add(snap.reportCode);
          missingSlotReports.set(slot, reps);
        }
      }
    }

    for (const slot of [...missingSlotEncounters.keys()].sort(compareAscii)) {
      const label = SLOT_DISPLAY_LABEL[slot];
      const encs = missingSlotEncounters.get(slot)!;
      const codes = [...(missingSlotReports.get(slot) ?? [])].sort(compareAscii);
      hardFlags.push({
        raiderName,
        classSpec,
        category: 'Preparedness',
        flagId: 'MISSING_CORE_ENCHANT',
        severity: 'HARD',
        issue: `No ${label} enchant`,
        whatToDo: getSlotEnchantAdvice(standards, spec, slot, ctx),
        detail: encs.join(', '),
        reportCode: codes[0],
        reportCodes: codes,
      });
    }

    // 1b. Tank missing flask (HARD G3 requirement; non-tank flask optional)
    const flaskRequired = role !== 'unknown' && isFlaskRequiredForRole(policy, role, contextName);
    if (flaskRequired) {
      const missingFlaskSnaps = raiderSnaps.filter(s => s.derived.detectedFlaskAuras.length === 0);
      if (missingFlaskSnaps.length > 0) {
        const flaskRefs = spec ? spec.consumables.flask[ctx.consumableTier] : (fallback?.flasks ?? []);
        const examples = formatExamples(flaskRefs.length ? flaskRefs : (spec?.consumables.flask.good ?? []), 2);
        const codes = [...new Set(missingFlaskSnaps.map(s => s.reportCode))].sort(compareAscii);
        hardFlags.push({
          raiderName,
          classSpec,
          category: 'Preparedness',
          flagId: 'TANK_MISSING_FLASK',
          severity: 'HARD',
          issue: 'No flask (tank)',
          whatToDo: `Use a tank flask before pull (${examples})`,
          detail: [...new Set(missingFlaskSnaps.map(s => s.encounterName))].join(', '),
          reportCode: codes[0],
          reportCodes: codes,
        });
      }
    }

    // 1c. Missing minimum food (excludes Well Fed XP Boost)
    if (ctx.consumableRequirements.foodRequired) {
      const missingFoodSnaps = raiderSnaps.filter(s => s.derived.detectedFoodAuras.length === 0);
      if (missingFoodSnaps.length > 0) {
        const xpOnly = missingFoodSnaps.some(s => s.derived.hasWellFedXpBoostOnly);
        const foodRefs = spec ? spec.consumables.food[ctx.consumableTier] : (fallback?.food ?? []);
        const examples = formatExamples(foodRefs, 2);
        const feastLead = ctx.consumableRequirements.feastSatisfiesFood ? 'Eat guild Feast or ' : 'Eat ';
        const codes = [...new Set(missingFoodSnaps.map(s => s.reportCode))].sort(compareAscii);
        hardFlags.push({
          raiderName,
          classSpec,
          category: 'Preparedness',
          flagId: 'MISSING_FOOD',
          severity: 'HARD',
          issue: xpOnly ? 'No food buff (XP boost only)' : 'No food buff',
          whatToDo: `${feastLead}${examples} before pull`,
          detail: [...new Set(missingFoodSnaps.map(s => s.encounterName))].join(', '),
          reportCode: codes[0],
          reportCodes: codes,
        });
      }
    }

    // 1d. Missing minimum role elixirs
    const minElixirs = ctx.consumableRequirements.minElixirs;
    if (minElixirs > 0) {
      const missingElixirSnaps = raiderSnaps.filter(s => s.derived.detectedElixirAuras.length < minElixirs);
      if (missingElixirSnaps.length > 0) {
        const elixirRefs = spec ? spec.consumables.elixirs[ctx.consumableTier] : (fallback?.elixirs ?? []);
        const examples = formatExamples(elixirRefs, 2);
        const minObserved = Math.min(...missingElixirSnaps.map(s => s.derived.detectedElixirAuras.length));
        const codes = [...new Set(missingElixirSnaps.map(s => s.reportCode))].sort(compareAscii);
        hardFlags.push({
          raiderName,
          classSpec,
          category: 'Preparedness',
          flagId: 'MISSING_ELIXIR',
          severity: 'HARD',
          issue: minElixirs > 1 ? `Missing elixirs (${minObserved}/${minElixirs})` : 'No elixir',
          whatToDo: `Pop at least ${minElixirs} role elixir(s) (${examples})`,
          detail: [...new Set(missingElixirSnaps.map(s => s.encounterName))].join(', '),
          reportCode: codes[0],
          reportCodes: codes,
        });
      }
    }

    // 1e. Missing weapon oil/stone (only when applicable to spec)
    const weaponBuffApplicable = spec
      ? spec.applicability.weaponBuffApplicable
      : (fallback ? fallback.weaponBuffApplicable : false);
    if (ctx.consumableRequirements.weaponBuffRequiredWhenApplicable && weaponBuffApplicable) {
      const missingWeaponBuffSnaps = raiderSnaps.filter(s => s.derived.weaponTemporaryEnchants.length === 0);
      if (missingWeaponBuffSnaps.length > 0) {
        const wbRefs = spec ? spec.consumables.weaponBuff[ctx.consumableTier] : (fallback?.weaponBuff ?? []);
        const examples = formatExamples(wbRefs, 2);
        const codes = [...new Set(missingWeaponBuffSnaps.map(s => s.reportCode))].sort(compareAscii);
        hardFlags.push({
          raiderName,
          classSpec,
          category: 'Preparedness',
          flagId: 'MISSING_WEAPON_BUFF',
          severity: 'HARD',
          issue: 'No weapon oil/stone',
          whatToDo: `Apply weapon buff before pull (${examples})`,
          detail: [...new Set(missingWeaponBuffSnaps.map(s => s.encounterName))].join(', '),
          reportCode: codes[0],
          reportCodes: codes,
        });
      }
    }

    // -----------------------------------------------------------------------
    // 2. Performance (SOFT fixable point): ilvl-average bracket parse vs 50% target
    // -----------------------------------------------------------------------
    const parsedSnaps = raiderSnaps.filter(
      s => typeof s.metrics.bracketPercent === 'number' && !Number.isNaN(s.metrics.bracketPercent),
    );
    const bracketParses = parsedSnaps.map(s => s.metrics.bracketPercent as number);
    const ilvlAvgParse = bracketParses.length > 0
      ? Number((bracketParses.reduce((sum, p) => sum + p, 0) / bracketParses.length).toFixed(1))
      : null;

    const hasUnrankedKill = raiderSnaps.some(
      s => s.kill && (s.rawFlags.includes('UNRANKED_PLAYER') || s.derived.rawFlags.includes('UNRANKED_PLAYER')),
    );
    const unranked = ilvlAvgParse === null && hasUnrankedKill;
    let parseDisplay = unranked ? '— (unranked)' : '—';
    if (ilvlAvgParse !== null) {
      const delta = Number((ilvlAvgParse - parseTarget).toFixed(1));
      const sign = delta >= 0 ? `+${delta}` : `${delta}`;
      parseDisplay = `${ilvlAvgParse}% (${sign} vs ${parseTarget}%)`;
      if (ilvlAvgParse < parseTarget) {
        const codes = [...new Set(parsedSnaps.map(s => s.reportCode))].sort(compareAscii);
        softPoints.push({
          raiderName,
          classSpec,
          category: 'Performance',
          flagId: 'BELOW_ILVL_PARSE_TARGET',
          severity: 'SOFT',
          issue: `ilvl-avg parse ${ilvlAvgParse}% (< ${parseTarget}% target)`,
          whatToDo: `Review rotation, cast uptime, and cooldown alignment to reach ${parseTarget}%+ ilvl-bracket parse (currently ${ilvlAvgParse}%)`,
          detail: `${bracketParses.length} parsed fight(s)`,
          reportCode: codes[0],
          reportCodes: codes,
        });
      }
    }

    // -----------------------------------------------------------------------
    // 3. Mechanics (SOFT fixable points): deaths, clear avoidable debuffs, debuff uptime
    // -----------------------------------------------------------------------
    let totalDeaths = 0;
    const deathCauses: string[] = [];
    const deathReportCodes = new Set<string>();
    for (const snap of raiderSnaps) {
      if (snap.metrics.deathCount > 0) deathReportCodes.add(snap.reportCode);
      totalDeaths += snap.metrics.deathCount;
      for (const d of snap.facts.deaths) {
        const cause = d.killingAbilityName
          ? `${d.killingAbilityName} (${snap.encounterName})`
          : snap.encounterName;
        if (!deathCauses.includes(cause)) deathCauses.push(cause);
      }
    }
    if (totalDeaths > 0) {
      const causeText = deathCauses.length > 0 ? deathCauses.join(', ') : 'raid encounter';
      const codes = [...deathReportCodes].sort(compareAscii);
      softPoints.push({
        raiderName,
        classSpec,
        category: 'Mechanics',
        flagId: 'MECHANICS_DEATHS_OR_AVOIDABLE',
        severity: 'SOFT',
        issue: `${totalDeaths} death${totalDeaths === 1 ? '' : 's'} (${causeText})`,
        whatToDo: `Avoid lethal damage from ${causeText}; pre-use defensives or Healthstone`,
        detail: `${totalDeaths} death(s) across ${raiderSnaps.length} fight(s)`,
        reportCode: codes[0],
        reportCodes: codes,
      });
    }

    // Optional clear avoidable debuff rules
    for (const rule of options.avoidableDebuffs ?? []) {
      const maxAllowed = rule.maxApplications ?? 0;
      let totalApps = 0;
      let matchedName = rule.name ?? (rule.abilityId ? `#${rule.abilityId}` : 'avoidable debuff');
      const matchedEncs: string[] = [];
      const matchedCodes = new Set<string>();
      for (const snap of raiderSnaps) {
        for (const deb of snap.facts.debuffsTaken) {
          const idMatch = rule.abilityId !== undefined && deb.abilityId === rule.abilityId;
          const nameMatch = rule.name !== undefined && deb.name.toLowerCase() === rule.name.toLowerCase();
          if (idMatch || nameMatch) {
            totalApps += deb.applications;
            matchedName = deb.name;
            if (!matchedEncs.includes(snap.encounterName)) matchedEncs.push(snap.encounterName);
            matchedCodes.add(snap.reportCode);
          }
        }
      }
      if (totalApps > maxAllowed) {
        const codes = [...matchedCodes].sort(compareAscii);
        softPoints.push({
          raiderName,
          classSpec,
          category: 'Mechanics',
          flagId: 'MECHANICS_DEATHS_OR_AVOIDABLE',
          severity: 'SOFT',
          issue: `Avoidable ${matchedName} (${totalApps}x)`,
          whatToDo: rule.advice ?? `Dodge/cleanse ${matchedName} on ${matchedEncs.join(', ')}`,
          detail: matchedEncs.join(', '),
          reportCode: codes[0],
          reportCodes: codes,
        });
      }
    }

    // Optional tracked debuff uptime checks (promoted to fixable where clearly below target)
    for (const chk of debuffChecksByRaider.get(raiderKey) ?? []) {
      if (chk.uptimePct < chk.targetPct) {
        softPoints.push({
          raiderName,
          classSpec,
          category: 'Mechanics',
          flagId: 'MECHANICS_DEBUFF_UPTIME',
          severity: 'SOFT',
          issue: `Low ${chk.debuffName} uptime (${chk.uptimePct}% < ${chk.targetPct}%)`,
          whatToDo: `Keep ${chk.debuffName} above ${chk.targetPct}% uptime${chk.encounterName ? ` on ${chk.encounterName}` : ''}`,
          detail: chk.encounterName,
          reportCode: raiderReportCodes[0],
          reportCodes: raiderReportCodes,
        });
      }
    }

    // -----------------------------------------------------------------------
    // 4. Attendance (DISPLAY ONLY — never emits a HARD/SOFT flag)
    // -----------------------------------------------------------------------
    const attendance = formatAttendance(attendanceMap.get(raiderKey));

    // Deterministic intra-raider ordering
    const sortPoints = (pts: ImprovementPoint[]) =>
      [...pts].sort((a, b) =>
        (FLAG_PRIORITY[a.flagId] - FLAG_PRIORITY[b.flagId]) ||
        compareAscii(a.issue, b.issue),
      );
    const orderedHard = sortPoints(hardFlags);
    const orderedSoft = sortPoints(softPoints);
    const orderedReview = sortPoints(reviewPoints);

    const ilvls = raiderSnaps
      .map(s => s.metrics.avgItemLevel)
      .filter((n): n is number => typeof n === 'number' && !Number.isNaN(n));
    const avgItemLevel = ilvls.length > 0
      ? Number((ilvls.reduce((s, n) => s + n, 0) / ilvls.length).toFixed(1))
      : null;

    const preparednessSummary = orderedHard.length === 0
      ? 'OK'
      : `${orderedHard.length} HARD: ${orderedHard.map(p => p.issue).join('; ')}`;

    const topFix = orderedHard[0]
      ? `[HARD] ${orderedHard[0].issue} — ${orderedHard[0].whatToDo}`
      : orderedSoft[0]
        ? `[SOFT] ${orderedSoft[0].issue} — ${orderedSoft[0].whatToDo}`
        : orderedReview[0]
          ? `[REVIEW] ${orderedReview[0].issue}`
          : '—';

    scorecards.push({
      raiderName,
      characterId,
      className,
      specName,
      classSpec,
      role,
      eligible: isEligible,
      flaggedForReview: !lookup.found || !isEligible,
      fightsEvaluated: raiderSnaps.length,
      raidNights: [...new Set(raiderSnaps.map(s => s.raidNight))].sort(compareAscii),
      avgItemLevel,
      attendancePct: attendance.pct,
      attendanceDisplay: attendance.display,
      hardFlags: orderedHard,
      softPoints: orderedSoft,
      reviewPoints: orderedReview,
      preparednessSummary,
      ilvlAvgParse,
      parseTarget,
      parseDisplay,
      unranked,
      deaths: totalDeaths,
      topFix,
    });

    allFixList.push(...orderedHard, ...orderedSoft, ...orderedReview);
  }

  // Deterministic roster order: most HARD flags -> most SOFT points -> most deaths -> raiderName asc
  scorecards.sort((a, b) =>
    (b.hardFlags.length - a.hardFlags.length) ||
    (b.softPoints.length - a.softPoints.length) ||
    (b.deaths - a.deaths) ||
    compareAscii(a.raiderName, b.raiderName),
  );

  // Deterministic Fix list order: HARD -> SOFT -> REVIEW, then raiderName asc, priority, issue asc
  allFixList.sort((a, b) =>
    (SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]) ||
    compareAscii(a.raiderName, b.raiderName) ||
    (FLAG_PRIORITY[a.flagId] - FLAG_PRIORITY[b.flagId]) ||
    compareAscii(a.issue, b.issue),
  );

  excludedPugs.sort((a, b) => compareAscii(a.raiderName, b.raiderName));

  // Build per-report & per-boss coverage summaries for the Summary tab.
  const reportMetaMap = options.reportMeta ?? {};
  const reportAgg = new Map<string, {
    nights: Set<string>;
    encounters: Set<string>;
    fights: Map<number, boolean>;
    raiders: Set<string>;
  }>();
  const bossAgg = new Map<string, {
    raidNight: string;
    encounterId: number;
    encounterName: string;
    reports: Set<string>;
    killFights: Set<string>;
  }>();

  for (const snap of sortedSnaps) {
    let r = reportAgg.get(snap.reportCode);
    if (!r) {
      r = { nights: new Set(), encounters: new Set(), fights: new Map(), raiders: new Set() };
      reportAgg.set(snap.reportCode, r);
    }
    r.nights.add(snap.raidNight);
    r.encounters.add(snap.encounterName);
    r.fights.set(snap.fightId, snap.kill);
    r.raiders.add(normalizeNameKey(snap.raider.name));

    const bKey = `${snap.raidNight}|${snap.encounterId}|${snap.encounterName}`;
    let b = bossAgg.get(bKey);
    if (!b) {
      b = {
        raidNight: snap.raidNight,
        encounterId: snap.encounterId,
        encounterName: snap.encounterName,
        reports: new Set(),
        killFights: new Set(),
      };
      bossAgg.set(bKey, b);
    }
    b.reports.add(snap.reportCode);
    if (snap.kill) b.killFights.add(`${snap.reportCode}#${snap.fightId}`);
  }

  const reports: ReportSummaryEntry[] = [...reportAgg.entries()]
    .map(([code, agg]) => {
      let kills = 0;
      let wipes = 0;
      for (const isKill of agg.fights.values()) {
        if (isKill) kills += 1;
        else wipes += 1;
      }
      const meta = reportMetaMap[code];
      return {
        reportCode: code,
        raidNights: [...agg.nights].sort(compareAscii),
        title: meta?.title ?? null,
        zoneName: meta?.zoneName ?? null,
        encounters: [...agg.encounters].sort(compareAscii),
        kills,
        wipes,
        raiderCount: agg.raiders.size,
      };
    })
    .sort((a, b) =>
      compareAscii(a.raidNights[0] ?? '', b.raidNights[0] ?? '') ||
      compareAscii(a.reportCode, b.reportCode),
    );

  const bosses: BossCoverageEntry[] = [...bossAgg.values()]
    .map(b => {
      const codes = [...b.reports].sort(compareAscii);
      return {
        raidNight: b.raidNight,
        encounterId: b.encounterId,
        encounterName: b.encounterName,
        reportCodes: codes,
        splits: codes.length,
        kills: b.killFights.size,
      };
    })
    .sort((a, b) =>
      compareAscii(a.raidNight, b.raidNight) ||
      compareAscii(a.encounterName, b.encounterName),
    );

  return {
    schemaVersion: '1.0.0',
    standardsVersion: standards.standardsVersion,
    policyVersion: policy.policyVersion,
    policyContext: contextName,
    parseTargetPercentile: parseTarget,
    freshness,
    warnings,
    raidNights: [...allNights].sort(compareAscii),
    reportCodes: [...allReports].sort(compareAscii),
    reports,
    bosses,
    snapshotCount: sortedSnaps.length,
    raiders: scorecards,
    fixList: allFixList,
    excludedPugs,
  };
}

/**
 * Load optional report title/zone metadata from `<stateDir>/discovery.json`
 * so `scoreSnapshots` can enrich the Summary tab with human-readable titles/zones.
 */
export function loadReportMetaFromState(stateDir: string): Record<string, ReportMetaInput> {
  const file = artifactPath(stateDir, ARTIFACTS.discovery);
  if (!fs.existsSync(file)) return {};
  try {
    const discovery = JSON.parse(fs.readFileSync(file, 'utf8')) as DiscoverySelection;
    const out: Record<string, ReportMetaInput> = {};
    for (const night of discovery.nights ?? []) {
      for (const boss of night.bosses ?? []) {
        for (const split of boss.splits ?? []) {
          if (!split.reportCode) continue;
          const prev = out[split.reportCode];
          out[split.reportCode] = {
            title: split.reportTitle ?? prev?.title ?? null,
            zoneName: boss.zoneName ?? prev?.zoneName ?? null,
          };
        }
      }
    }
    return out;
  } catch {
    return {};
  }
}
