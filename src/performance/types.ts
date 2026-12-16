/**
 * Shared types for the WoW Forever performance-reporting extraction & snapshot
 * pipeline (ADR-0002 / Issue #80 T9).
 *
 * Design boundary (Issue #80 req #5):
 *   This layer extracts raw facts and clearly-labeled factual observations ONLY.
 *   It does NOT hard-code guild thresholds, required slots, or pass/fail verdicts
 *   — those belong to G3 (#70) and the versioned standards/policy layer (R4 §6).
 */
import type { RateLimit, WCLInstance } from '../services/wcl.ts';

export const EXTRACTION_SCHEMA_VERSION = '1.0.0' as const;
export const SNAPSHOT_SCHEMA_VERSION = '1.0.0' as const;

/** Standard 19 WoW equipment slots indexed 0..18 as emitted by WCL CombatantInfo. */
export const GEAR_SLOT_NAMES = [
  'Head',
  'Neck',
  'Shoulder',
  'Shirt',
  'Chest',
  'Waist',
  'Legs',
  'Feet',
  'Wrist',
  'Hands',
  'Finger1',
  'Finger2',
  'Trinket1',
  'Trinket2',
  'Back',
  'MainHand',
  'OffHand',
  'Ranged/Relic',
  'Tabard',
] as const;

export type GearSlotName = (typeof GEAR_SLOT_NAMES)[number];

/** Purely cosmetic slots never considered for enchant observations. */
export const COSMETIC_SLOT_INDICES: ReadonlySet<number> = new Set([3, 18]);

/** Raw gem record if ever present in WCL gear payload (empty in WoW Forever). */
export interface GearGemFact {
  id: number;
  itemLevel: number | null;
}

/** Raw per-slot gear fact extracted from CombatantInfo.gear[]. */
export interface GearSlotFact {
  slotIndex: number;
  slotName: string;
  equipped: boolean;
  itemId: number;
  itemLevel: number;
  permanentEnchant: number | null;
  permanentEnchantName: string | null;
  temporaryEnchant: number | null;
  temporaryEnchantName: string | null;
  onUseEnchant: number | null;
  /** Always [] in WoW Forever (no gem sockets); preserved raw if present. */
  gems: GearGemFact[];
}

/** Raw aura active at pull start from CombatantInfo.auras[]. */
export interface PrePullAuraFact {
  abilityId: number;
  name: string;
  stacks: number | null;
  sourceId: number | null;
}

/** Per-ability friendly cast count aggregated from events(Casts, Friendlies). */
export interface AbilityCastCount {
  abilityId: number;
  name: string;
  count: number;
}

export type ConsumableCategory = 'potion' | 'rune' | 'healthstone' | 'explosive' | 'utility';
export type MatchBasis = 'id' | 'name-heuristic';

/** In-combat consumable cast detected from events(Casts, Friendlies). */
export interface ConsumableCastFact {
  timestamp: number;
  tSec: number;
  abilityId: number;
  name: string;
  category: ConsumableCategory;
  matchedBy: MatchBasis;
}

/** Player death event from events(Deaths). */
export interface DeathFact {
  timestamp: number;
  tSec: number;
  killerId: number | null;
  killerName: string | null;
  killingAbilityId: number | null;
  killingAbilityName: string | null;
  overkill: number | null;
}

/** Fight-level buff/debuff uptime entry from table(Buffs|Debuffs). */
export interface AuraUptimeFact {
  abilityId: number;
  name: string;
  uses: number;
  uptimeMs: number;
  uptimePct: number;
}

/** Per-raider debuff application count from events(Debuffs, Friendlies). */
export interface RaiderDebuffFact {
  abilityId: number;
  name: string;
  applications: number;
}

/** Per-fight parse/ranking record from report.rankings (never characterRankings). */
export interface RaiderParseFact {
  metric: 'dps' | 'hps';
  role: 'tank' | 'healer' | 'dps' | 'unknown';
  className?: string | null;
  specName: string | null;
  amount: number;
  rankPercent: number | null;
  bracketPercent: number | null;
  characterId: number | null;
}

/** Derived observational buff match (not a standards verdict). */
export interface DetectedBuffObservation {
  abilityId: number;
  name: string;
  matchedBy: MatchBasis;
}

/**
 * Clearly-labeled observational derivations from raw fight facts.
 * Contains NO hard-coded guild standards or pass/fail thresholds.
 */
export interface RaiderDerivedObservations {
  avgItemLevel: number | null;
  equippedSlotCount: number;
  permanentEnchantCount: number;
  temporaryEnchantCount: number;
  /** Equipped non-cosmetic slots where permanentEnchant is null. */
  unenchantedEquippedSlots: string[];
  /** Temporary weapon/item enchants (oils, stones, poisons) observed on gear. */
  weaponTemporaryEnchants: Array<{
    slotIndex: number;
    slotName: string;
    enchantId: number;
    enchantName: string | null;
  }>;
  detectedFlaskAuras: DetectedBuffObservation[];
  detectedElixirAuras: DetectedBuffObservation[];
  /** Real combat food auras only — excludes 1243969 Well Fed XP Boost. */
  detectedFoodAuras: DetectedBuffObservation[];
  /** True when 1243969 Well Fed XP Boost is present without a combat food aura. */
  hasWellFedXpBoostOnly: boolean;
  /**
   * Purely factual observation codes (NOT guild policy violations).
   * G3 (#70) maps these + raw facts against versioned standards/policy.
   */
  rawFlags: string[];
}

export interface RaiderFacts {
  gear: GearSlotFact[];
  prePullAuras: PrePullAuraFact[];
  totalCasts: number;
  castCounts: AbilityCastCount[];
  consumableCasts: ConsumableCastFact[];
  deaths: DeathFact[];
  debuffsTaken: RaiderDebuffFact[];
}

export interface ExtractedRaider {
  sourceID: number;
  name: string;
  className: string;
  specName: string | null;
  role?: 'tank' | 'healer' | 'dps' | null;
  characterId: number | null;
  facts: RaiderFacts;
  derived: RaiderDerivedObservations;
  parse: {
    dps: RaiderParseFact | null;
    hps: RaiderParseFact | null;
  };
}

export interface CostLedgerEntry {
  label: string;
  cached: boolean;
  durationMs: number;
  appPointsDelta: number | null;
  dbPointsDelta: number | null;
  appPointsAfter: number | null;
  dbPointsAfter: number | null;
}

export interface ExtractionCostLedger {
  entries: CostLedgerEntry[];
  totalQueries: number;
  liveQueries: number;
  cacheHits: number;
  totalAppPointsDelta: number;
  totalDbPointsDelta: number;
  appPointsStart: number | null;
  appPointsEnd: number | null;
  dbPointsStart: number | null;
  dbPointsEnd: number | null;
  rateLimitAfter: RateLimit | null;
}

export interface ExtractedFightMetadata {
  reportCode: string;
  reportTitle: string | null;
  reportStartTime: number;
  zoneId: number | null;
  zoneName: string | null;
  fightId: number;
  encounterId: number;
  encounterName: string;
  kill: boolean;
  size: number | null;
  difficulty: number | null;
  startTime: number;
  endTime: number;
  durationMs: number;
  durationSec: number;
  bossPercentage: number | null;
  fightPercentage: number | null;
  lastPhase: number | null;
}

export interface FightExtractionResult {
  schemaVersion: typeof EXTRACTION_SCHEMA_VERSION;
  extractedAt: string;
  instance: WCLInstance;
  raidNight: string;
  fight: ExtractedFightMetadata;
  raiders: ExtractedRaider[];
  bossDebuffs: AuraUptimeFact[];
  friendlyBuffs: AuraUptimeFact[];
  friendlyDebuffs: AuraUptimeFact[];
  /** Resolved enchantId -> name catalog from batched gameData.enchant lookup. */
  enchantCatalog: Record<number, string>;
  rankingsAvailable: boolean;
  rankingsNote: string;
  costLedger: ExtractionCostLedger;
}

/** Numeric summary metrics stored on each immutable (raidNight, raider) snapshot. */
export interface RaiderSnapshotMetrics {
  avgItemLevel: number | null;
  equippedSlotCount: number;
  permanentEnchantCount: number;
  temporaryEnchantCount: number;
  totalCasts: number;
  consumableCastCount: number;
  deathCount: number;
  dps: number | null;
  hps: number | null;
  rankPercent: number | null;
  bracketPercent: number | null;
}

/**
 * Append-only snapshot record for one (raidNight, raider, reportCode, fightId).
 * Immutable once written; prior entries are never overwritten.
 */
export interface RaiderNightSnapshot {
  schemaVersion: typeof SNAPSHOT_SCHEMA_VERSION;
  snapshotId: string;
  revision: number;
  raidNight: string;
  extractedAt: string;
  reportCode: string;
  fightId: number;
  encounterId: number;
  encounterName: string;
  kill: boolean;
  durationSec: number;
  raider: {
    sourceID: number;
    name: string;
    className: string;
    specName: string | null;
    role?: 'tank' | 'healer' | 'dps' | null;
    characterId: number | null;
  };
  /** Placeholder until G3 (#70) / R4 standards scoring evaluates this snapshot. */
  standardsVersion: string | null;
  /** Placeholder per R4 §6.6 guild policy separation. */
  policyVersion: string | null;
  metrics: RaiderSnapshotMetrics;
  rawFlags: string[];
  facts: RaiderFacts;
  derived: RaiderDerivedObservations;
  extractionMeta: {
    instance: WCLInstance;
    costLedgerSummary: {
      totalQueries: number;
      liveQueries: number;
      cacheHits: number;
      totalAppPointsDelta: number;
      totalDbPointsDelta: number;
    };
  };
}
