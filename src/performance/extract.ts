/**
 * Per-fight WCL extraction module (ADR-0002 / Issue #80 T9).
 *
 * Productionizes the T7 extraction contract against WCLService (forever host):
 *   1. Report probe (fights + masterData actors/abilities) — cached 7d by code.
 *   2. events(CombatantInfo) — all raiders' gear, enchants, and pre-pull auras
 *      in a single query (~1 app pt, 0 DB pts). No gem checks in WoW Forever.
 *   3. events(Casts, Friendlies) — per-raider cast counts + in-combat consumable
 *      usage (potions, runes, healthstones, explosives, utility).
 *   4. table(Debuffs, Enemies), table(Buffs, Friendlies), table(Debuffs, Friendlies),
 *      and optional events(Debuffs, Friendlies) — raid debuff/buff uptimes and
 *      per-raider debuff attribution.
 *   5. events(Deaths) — deaths per player with relative timestamp and killer.
 *   6. Batched gameData.enchant lookup — resolves all unique permanent &
 *      temporary enchant IDs in 1 query (~1 app pt, 0 DB pts).
 *   7. Optional report.rankings (kills only, NEVER per-character characterRankings)
 *      — cheap per-fight DPS/parse percentile, cached 1h, gracefully degraded if
 *      empty or unavailable.
 *
 * All raw WCL responses reuse WCLService's disk cache (7d for immutable report
 * data, 1h for rankings), so re-extraction costs 0 API points and 0 network calls.
 *
 * This module extracts RAW FACTS and clearly-labeled factual observations only —
 * it does NOT hard-code guild thresholds or standards (owned by G3 #70 + R4).
 */
import type WCLService from '../services/wcl.ts';
import { WCLServiceError } from '../services/wcl.ts';
import { TalentTreeSpecClassifier } from './talent-tree.ts';
import {
  COSMETIC_SLOT_INDICES,
  EXTRACTION_SCHEMA_VERSION,
  GEAR_SLOT_NAMES,
} from './types.ts';
import type {
  AbilityCastCount,
  AuraUptimeFact,
  ConsumableCastFact,
  ConsumableCategory,
  CostLedgerEntry,
  DeathFact,
  DetectedBuffObservation,
  ExtractedFightMetadata,
  ExtractedRaider,
  ExtractionCostLedger,
  FightExtractionResult,
  GearGemFact,
  GearSlotFact,
  PrePullAuraFact,
  RaiderDebuffFact,
  RaiderDerivedObservations,
  RaiderParseFact,
} from './types.ts';

// ---------------------------------------------------------------------------
// Constants & Known WoW Forever / Classic Spell IDs (observation helpers only)
// ---------------------------------------------------------------------------

const RATE_LIMIT_FIELD =
  'rateLimitData { pointsSpentThisHour limitPerHour pointsResetIn databasePointsSpentThisHour databaseLimitPerHour }';

const SEVEN_DAYS = 7 * 24 * 3600;
const ONE_HOUR = 3600;
const EVENT_PAGE_LIMIT = 10000;
const ENCHANT_BATCH_SIZE = 100;

/**
 * Forever Well Fed XP Boost aura (present on 20/20 raiders in T7 probe whenever
 * any food is active, and also standalone). Excluded from combat food detection
 * so XP-only buffs are never mistaken for stat food.
 */
export const WELL_FED_XP_BOOST_SPELL_ID = 1243969;

/** Known Classic + WoW Forever Flask aura spell IDs (non-exhaustive; name fallback catches new patch flasks). */
export const KNOWN_FLASK_AURA_IDS: ReadonlySet<number> = new Set([
  17624, // Flask of Petrification
  17626, // Flask of the Titans
  17627, // Flask of Distilled Wisdom
  17628, // Flask of Supreme Power
  17629, // Flask of Chromatic Resistance
]);

/** Known Forever combat Well Fed aura spell IDs observed in T7 live probe. */
export const KNOWN_COMBAT_FOOD_AURA_IDS: ReadonlySet<number> = new Set([
  1248406,
  1248420,
  1248422,
  1249520,
  1249523,
  1249927,
  18192, // Grilled Squid / Classic Well Fed
  18194, // Nightfin Soup
  22730, // Runn Tum Tuber Surprise
  24799, // Smoked Desert Dumplings / Well Fed
  25661, // Dirge's Kickin' Chimaerok Chops
]);

/** Known Classic + Forever elixir/alcohol/world-buff-adjacent pre-pull consumable aura IDs. */
export const KNOWN_ELIXIR_AURA_IDS: ReadonlySet<number> = new Set([
  11334, // Elixir of Greater Agility
  11348, // Elixir of Superior Defense
  11371, // Gift of Arthas
  11390, // Arcane Elixir
  11405, // Elixir of the Giants / Greater Strength
  11474, // Elixir of Shadow Power
  17038, // Winterfall Firewater
  17535, // Elixir of the Sages
  17537, // Elixir of Brute Force
  17538, // Elixir of the Mongoose
  17539, // Greater Arcane Elixir
  21920, // Elixir of Frost Power
  22790, // Kreeg's Stout Beatdown
  22789, // Gordok Green Grog
  24363, // Mageblood Potion/Elixir
  25804, // Rumsey Rum Black Label
  26276, // Elixir of Greater Firepower
  16323, // Juju Power
  16329, // Juju Might
  16326, // Juju Ember
]);

/** Known in-combat consumable cast spell IDs (T7 Forever probe + Classic staples). */
export const KNOWN_COMBAT_CONSUMABLE_CASTS: Readonly<Record<number, { category: ConsumableCategory; fallbackName: string }>> = {
  // WoW Forever burst potions (verified in T7 live probe + R4)
  1251931: { category: 'potion', fallbackName: 'Superior Spellblasting Potion' },
  1251932: { category: 'potion', fallbackName: 'Major Spellblasting Potion' },
  1251940: { category: 'potion', fallbackName: 'Major Frenzy Potion' },
  1251946: { category: 'potion', fallbackName: "Major Mender's Potion" },
  // Classic / Forever shared combat potions
  3169: { category: 'potion', fallbackName: 'Limited Invulnerability Potion' },
  4941: { category: 'potion', fallbackName: 'Stoneshield Potion' },
  6615: { category: 'potion', fallbackName: 'Free Action Potion' },
  17528: { category: 'potion', fallbackName: 'Mighty Rage Potion' },
  17531: { category: 'potion', fallbackName: 'Major Mana Potion' },
  17534: { category: 'potion', fallbackName: 'Major Healing Potion' },
  17540: { category: 'potion', fallbackName: 'Greater Stoneshield Potion' },
  17543: { category: 'potion', fallbackName: 'Greater Fire Protection Potion' },
  17544: { category: 'potion', fallbackName: 'Greater Frost Protection Potion' },
  17546: { category: 'potion', fallbackName: 'Greater Nature Protection Potion' },
  17548: { category: 'potion', fallbackName: 'Greater Shadow Protection Potion' },
  17549: { category: 'potion', fallbackName: 'Greater Arcane Protection Potion' },
  22729: { category: 'potion', fallbackName: 'Major Rejuvenation Potion' },
  24364: { category: 'potion', fallbackName: 'Living Action Potion' },
  // Mana runes
  16666: { category: 'rune', fallbackName: 'Demonic Rune' },
  27869: { category: 'rune', fallbackName: 'Dark Rune' },
  // Healthstones
  11729: { category: 'healthstone', fallbackName: 'Major Healthstone' },
  11730: { category: 'healthstone', fallbackName: 'Major Healthstone' },
  11732: { category: 'healthstone', fallbackName: 'Major Healthstone' },
  // Explosives
  4064: { category: 'explosive', fallbackName: 'Rough Copper Bomb' },
  13241: { category: 'explosive', fallbackName: 'Goblin Sapper Charge' },
  23063: { category: 'explosive', fallbackName: 'Dense Dynamite' },
  // Utility
  9512: { category: 'utility', fallbackName: 'Thistle Tea' },
};

// ---------------------------------------------------------------------------
// GraphQL Queries
// ---------------------------------------------------------------------------

const EXTRACT_REPORT_PROBE_QUERY = /* GraphQL */ `
  query ExtractReportProbe($code: String!) {
    reportData {
      report(code: $code) {
        code
        title
        startTime
        endTime
        zone { id name }
        rankedCharacters { id name server { slug region { slug } } }
        fights {
          id name startTime endTime encounterID kill difficulty size
          bossPercentage fightPercentage lastPhase
        }
        masterData {
          actors { id gameID name type subType server petOwner }
          abilities { gameID name }
        }
      }
    }
    ${RATE_LIMIT_FIELD}
  }
`;

const EXTRACT_EVENTS_QUERY = /* GraphQL */ `
  query ExtractEvents(
    $code: String!,
    $fightId: Int!,
    $dataType: EventDataType!,
    $start: Float!,
    $end: Float!,
    $hostility: HostilityType,
    $limit: Int!
  ) {
    reportData {
      report(code: $code) {
        events(
          fightIDs: [$fightId],
          dataType: $dataType,
          startTime: $start,
          endTime: $end,
          hostilityType: $hostility,
          limit: $limit
        ) {
          data
          nextPageTimestamp
        }
      }
    }
    ${RATE_LIMIT_FIELD}
  }
`;

const EXTRACT_TABLE_QUERY = /* GraphQL */ `
  query ExtractTable(
    $code: String!,
    $fightId: Int!,
    $dataType: TableDataType!,
    $start: Float!,
    $end: Float!,
    $hostility: HostilityType
  ) {
    reportData {
      report(code: $code) {
        table(
          fightIDs: [$fightId],
          dataType: $dataType,
          startTime: $start,
          endTime: $end,
          hostilityType: $hostility
        )
      }
    }
    ${RATE_LIMIT_FIELD}
  }
`;

const EXTRACT_RANKINGS_QUERY = /* GraphQL */ `
  query ExtractReportRankings($code: String!, $fightId: Int!, $playerMetric: ReportRankingMetricType) {
    reportData {
      report(code: $code) {
        rankings(fightIDs: [$fightId], playerMetric: $playerMetric)
      }
    }
    ${RATE_LIMIT_FIELD}
  }
`;

/** Build a deterministic aliased GraphQL query to resolve many enchant IDs in 1 call. */
export function buildBatchEnchantQuery(ids: number[]): string {
  const uniqueSorted = [...new Set(ids.filter(id => Number.isInteger(id) && id > 0))].sort((a, b) => a - b);
  const fields = uniqueSorted.map(id => `e_${id}: enchant(id: ${id}) { id name }`).join('\n      ');
  return /* GraphQL */ `
  query BatchEnchants {
    gameData {
      ${fields}
    }
    ${RATE_LIMIT_FIELD}
  }
`;
}

/**
 * Build a deterministic batched GraphQL query fetching ilvl-bracket encounter
 * rankings (`byBracket: true`) for multiple character IDs in a single call.
 *
 * Measured live on forever.warcraftlogs.com (2026-12-16, Kathris #3346):
 *   - Unbatched (N=1): 3 app pts, 3 DB pts.
 *   - Batched (N=3):   5.01 app pts, 5 DB pts (~2 + N DB pts per call;
 *     batching 20 raiders in 1 query costs ~22 DB pts vs 60 unbatched).
 *   - Re-runs hit WCLService disk cache (1h TTL) for 0 DB pts.
 *   - Note: `zoneRankings(byBracket: true)` costs 1 DB pt/char but returns
 *     zone-wide best/median rather than per-(reportCode, fightId) parses.
 */
export function buildBatchEncounterBracketQuery(
  characterIds: number[],
  encounterId: number,
  metric: 'dps' | 'hps',
): string {
  const uniqueSorted = [...new Set(characterIds.filter(id => Number.isInteger(id) && id > 0))].sort((a, b) => a - b);
  const fields = uniqueSorted
    .map(id => `c_${id}: character(id: ${id}) { id name encounterRankings(encounterID: ${encounterId}, byBracket: true, metric: ${metric}) }`)
    .join('\n      ');
  return /* GraphQL */ `
  query BatchEncounterBracketRankings {
    characterData {
      ${fields}
    }
    ${RATE_LIMIT_FIELD}
  }
`;
}

export interface CharacterByNameTarget {
  name: string;
  serverSlug: string;
  serverRegion: string;
}

/**
 * Build a deterministic batched GraphQL query looking up ilvl-bracket encounter
 * rankings (`byBracket: true`) by `(name, serverSlug, serverRegion)` for players
 * absent from `report.rankings` and `rankedCharacters` (Issue #96 / T17).
 *
 * Uses GraphQL variables so names with spaces or punctuation (e.g.
 * `"Ragorog Deathweaver"`) require no manual string escaping.
 */
export function buildBatchEncounterBracketByNameQuery(
  targets: ReadonlyArray<CharacterByNameTarget>,
  encounterId: number,
  metric: 'dps' | 'hps',
): { query: string; variables: Record<string, string>; aliasMap: Array<{ alias: string; target: CharacterByNameTarget }> } {
  const sorted = [...targets].sort((a, b) =>
    a.name.toLowerCase().localeCompare(b.name.toLowerCase()) ||
    a.serverSlug.localeCompare(b.serverSlug),
  );
  const varDecls: string[] = [];
  const fields: string[] = [];
  const variables: Record<string, string> = {};
  const aliasMap: Array<{ alias: string; target: CharacterByNameTarget }> = [];

  sorted.forEach((target, idx) => {
    const alias = `cn_${idx}`;
    varDecls.push(`$n${idx}: String!`, `$s${idx}: String!`, `$r${idx}: String!`);
    variables[`n${idx}`] = target.name;
    variables[`s${idx}`] = target.serverSlug;
    variables[`r${idx}`] = target.serverRegion;
    fields.push(
      `${alias}: character(name: $n${idx}, serverSlug: $s${idx}, serverRegion: $r${idx}) { id name encounterRankings(encounterID: ${encounterId}, byBracket: true, metric: ${metric}) }`,
    );
    aliasMap.push({ alias, target });
  });

  const query = /* GraphQL */ `
  query BatchEncounterBracketRankingsByName(${varDecls.join(', ')}) {
    characterData {
      ${fields.join('\n      ')}
    }
    ${RATE_LIMIT_FIELD}
  }
`;
  return { query, variables, aliasMap };
}

export interface SummaryPlayerInfo {
  actorId: number | null;
  gameId: number | null;
  name: string;
  className: string | null;
  specName: string | null;
  role: 'tank' | 'healer' | 'dps' | null;
  server: string | null;
  region: string | null;
  talentTree: unknown;
}

/**
 * Parse WCL `table(Summary)` JSON scalar (`data.composition` + `data.playerDetails`)
 * into per-player spec/role/server metadata (0 DB pts, covers unranked players
 * and wipes where `report.rankings` omits players; Issue #96 / T17).
 */
export function parseSummaryTableSpecs(tableData: unknown): {
  byName: Map<string, SummaryPlayerInfo>;
  byActorId: Map<number, SummaryPlayerInfo>;
} {
  const byName = new Map<string, SummaryPlayerInfo>();
  const byActorId = new Map<number, SummaryPlayerInfo>();
  const root = (tableData ?? {}) as Record<string, any>;
  const dataObj = (root.data ?? root) as Record<string, any>;

  const upsert = (incoming: SummaryPlayerInfo) => {
    const key = normalizeRankingName(incoming.name);
    const prev = (incoming.actorId !== null ? byActorId.get(incoming.actorId) : undefined) ?? byName.get(key);
    const merged: SummaryPlayerInfo = {
      actorId: incoming.actorId ?? prev?.actorId ?? null,
      gameId: incoming.gameId ?? prev?.gameId ?? null,
      name: incoming.name || prev?.name || '',
      className: incoming.className ?? prev?.className ?? null,
      specName: incoming.specName ?? prev?.specName ?? null,
      role: incoming.role ?? prev?.role ?? null,
      server: incoming.server ?? prev?.server ?? null,
      region: incoming.region ?? prev?.region ?? null,
      talentTree: incoming.talentTree ?? prev?.talentTree ?? null,
    };
    if (key) byName.set(key, merged);
    if (merged.actorId !== null) byActorId.set(merged.actorId, merged);
  };

  if (Array.isArray(dataObj.composition)) {
    for (const c of dataObj.composition) {
      if (!c || typeof c !== 'object' || typeof c.name !== 'string' || !c.name.trim()) continue;
      const firstSpec = Array.isArray(c.specs) && c.specs.length > 0 ? c.specs[0] : null;
      const specName = extractSpecString(firstSpec?.spec ?? firstSpec);
      const rawRole = normalizeRankingRole(firstSpec?.role);
      upsert({
        actorId: typeof c.id === 'number' ? c.id : null,
        gameId: toOptionalPositiveInt(c.guid),
        name: c.name.trim(),
        className: resolveWclClassName(c.type),
        specName,
        role: rawRole === 'unknown' ? null : rawRole,
        server: null,
        region: null,
        talentTree: null,
      });
    }
  }

  const pd = dataObj.playerDetails;
  if (pd && typeof pd === 'object') {
    const buckets: Array<[string, 'tank' | 'healer' | 'dps']> = [
      ['tanks', 'tank'],
      ['healers', 'healer'],
      ['dps', 'dps'],
    ];
    for (const [bucketKey, roleLabel] of buckets) {
      const list = Array.isArray(pd[bucketKey]) ? pd[bucketKey] : [];
      for (const p of list) {
        if (!p || typeof p !== 'object' || typeof p.name !== 'string' || !p.name.trim()) continue;
        let specName = Array.isArray(p.specs) && p.specs.length > 0 ? extractSpecString(p.specs[0]) : null;
        if (!specName && typeof p.icon === 'string' && p.icon.includes('-')) {
          specName = extractSpecString(p.icon.split('-').slice(1).join('-'));
        }
        upsert({
          actorId: typeof p.id === 'number' ? p.id : null,
          gameId: toOptionalPositiveInt(p.guid),
          name: p.name.trim(),
          className: resolveWclClassName(p.type),
          specName,
          role: roleLabel,
          server: typeof p.server === 'string' && p.server.trim() ? p.server.trim() : null,
          region: typeof p.region === 'string' && p.region.trim() ? p.region.trim() : null,
          talentTree: Array.isArray(p.combatantInfo?.talentTree) ? p.combatantInfo.talentTree : null,
        });
      }
    }
  }

  return { byName, byActorId };
}

export interface MatchedBracketRank {
  bracketPercent: number;
  specName: string | null;
  amount: number | null;
  matchedBy: 'exact-fight' | 'mirror-timestamp';
}

const DEFAULT_MIRROR_TOLERANCE_MS = 60_000;

/**
 * Match the exact kill's ilvl-bracket percentile from a character's
 * `encounterRankings(encounterID, byBracket: true)` JSON payload.
 *
 * Preference order:
 *   1. Exact `(report.code, report.fightID)` match.
 *   2. Mirror-report fallback: same kill within `mirrorToleranceMs` (default 60s)
 *      of `fightStartEpochMs` (handles multi-logger raid nights where WCL
 *      indexed a character's kill rank under a mirror report code).
 *   3. Otherwise null (never attaches a different week's kill parse).
 */
export function matchFightBracketRank(
  encounterRankings: unknown,
  ctx: {
    reportCode: string;
    fightId: number;
    fightStartEpochMs: number;
    mirrorToleranceMs?: number;
  },
): MatchedBracketRank | null {
  const root = (encounterRankings ?? {}) as Record<string, any>;
  const ranks = Array.isArray(root.ranks) ? root.ranks : [];
  if (ranks.length === 0) return null;

  const extractPct = (r: Record<string, any>): number | null => {
    if (typeof r.rankPercent === 'number' && !Number.isNaN(r.rankPercent)) return round1(r.rankPercent);
    if (typeof r.historicalPercent === 'number' && !Number.isNaN(r.historicalPercent)) return round1(r.historicalPercent);
    return null;
  };

  // 1. Exact (reportCode, fightID) match
  for (const r of ranks) {
    if (!r || typeof r !== 'object') continue;
    if (r.report?.code === ctx.reportCode && Number(r.report?.fightID) === Number(ctx.fightId)) {
      const pct = extractPct(r);
      if (pct === null) continue;
      return {
        bracketPercent: pct,
        specName: typeof r.spec === 'string' && r.spec.length > 0 ? r.spec : null,
        amount: typeof r.amount === 'number' && !Number.isNaN(r.amount) ? round1(r.amount) : null,
        matchedBy: 'exact-fight',
      };
    }
  }

  // 2. Mirror-report fallback by absolute fight start timestamp
  const tolerance = ctx.mirrorToleranceMs ?? DEFAULT_MIRROR_TOLERANCE_MS;
  if (ctx.fightStartEpochMs > 0 && tolerance > 0) {
    let best: { rank: Record<string, any>; pct: number; delta: number } | null = null;
    for (const r of ranks) {
      if (!r || typeof r !== 'object' || typeof r.startTime !== 'number') continue;
      const delta = Math.abs(r.startTime - ctx.fightStartEpochMs);
      if (delta > tolerance) continue;
      const pct = extractPct(r);
      if (pct === null) continue;
      if (!best || delta < best.delta) {
        best = { rank: r, pct, delta };
      }
    }
    if (best) {
      return {
        bracketPercent: best.pct,
        specName: typeof best.rank.spec === 'string' && best.rank.spec.length > 0 ? best.rank.spec : null,
        amount: typeof best.rank.amount === 'number' && !Number.isNaN(best.rank.amount) ? round1(best.rank.amount) : null,
        matchedBy: 'mirror-timestamp',
      };
    }
  }

  return null;
}

const BRACKET_BATCH_SIZE = 20;

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

export interface ExtractFightOptions {
  /** Override raid night date (YYYY-MM-DD), e.g., provided by T8 discovery. */
  raidNight?: string;
  /** IANA timezone for deriving raidNight from report+fight timestamps (default: America/New_York). */
  timeZone?: string;
  /** Max pages for paginated Casts / Debuffs event streams (default: 4). */
  maxPages?: number;
  /** Whether to read/write WCLService disk cache (default: true). */
  useCache?: boolean;
  /** Fetch per-raider debuff attribution via events(Debuffs, Friendlies) (default: true). */
  includeFriendlyDebuffEvents?: boolean;
  /**
   * Fetch cheap per-fight rankings via report.rankings (kills only; skipped on wipes).
   * Default: true. Never uses per-character characterRankings(includeCombatantInfo).
   */
  includeRankings?: boolean;
  /** Also fetch healer HPS rankings in a second report.rankings call (default: false). */
  includeHealerRankings?: boolean;
  /**
   * Populate ilvl-bracket parse percentiles (`bracketPercent`) via batched
   * `character.encounterRankings(encounterID, byBracket: true)` when `report.rankings`
   * omits `bracketPercent` (live WCL Forever behavior). Kills only; default: true.
   */
  includeBracketParses?: boolean;
  /** Max characters per batched `encounterRankings(byBracket: true)` query (default: 20). */
  bracketBatchSize?: number;
  /**
   * Fetch `table(Summary)` (1 app pt, 0 DB pts) when any player lacks a spec
   * from `report.rankings` (e.g. unranked players like Ragorog or wipe fights).
   * Default: true.
   */
  includeSummaryFallback?: boolean;
  /**
   * Optional shared `TalentTreeSpecClassifier` for cross-fight calibration of
   * `CombatantInfo.talentTree` nodeIDs (Issue #96 / T17).
   */
  talentTreeClassifier?: TalentTreeSpecClassifier;
  /** Resolve permanent/temporary enchant IDs via batched gameData.enchant (default: true). */
  resolveEnchantNames?: boolean;
  /** Override extraction timestamp (ISO-8601) for deterministic tests. */
  now?: () => string;
}

// ---------------------------------------------------------------------------
// Pure Helpers (exported for direct unit testing)
// ---------------------------------------------------------------------------

/** Derive YYYY-MM-DD raid night in the given timezone from epoch ms. */
export function deriveRaidNight(epochMs: number, timeZone = 'America/New_York'): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(epochMs));
  const year = parts.find(p => p.type === 'year')?.value ?? '1970';
  const month = parts.find(p => p.type === 'month')?.value ?? '01';
  const day = parts.find(p => p.type === 'day')?.value ?? '01';
  return `${year}-${month}-${day}`;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function toOptionalPositiveInt(v: unknown): number | null {
  const n = typeof v === 'string' ? Number(v) : (typeof v === 'number' ? v : NaN);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** Parse raw CombatantInfo.gear[] into normalized 19-slot GearSlotFact[]. */
export function parseGearSlots(
  rawGear: unknown,
  enchantCatalog: Readonly<Record<number, string>> = {},
): GearSlotFact[] {
  const arr = Array.isArray(rawGear) ? rawGear : [];
  const slotCount = Math.max(GEAR_SLOT_NAMES.length, arr.length);
  const slots: GearSlotFact[] = [];

  for (let idx = 0; idx < slotCount; idx++) {
    const raw = (arr[idx] ?? {}) as Record<string, any>;
    const itemId = toOptionalPositiveInt(raw.id) ?? 0;
    const equipped = itemId > 0;
    const itemLevel = equipped && typeof raw.itemLevel === 'number'
      ? raw.itemLevel
      : (equipped && typeof raw.itemLevel === 'string' && !Number.isNaN(Number(raw.itemLevel)) ? Number(raw.itemLevel) : 0);
    const permanentEnchant = equipped ? toOptionalPositiveInt(raw.permanentEnchant) : null;
    const temporaryEnchant = equipped ? toOptionalPositiveInt(raw.temporaryEnchant) : null;
    const onUseEnchant = equipped ? toOptionalPositiveInt(raw.onUseEnchant) : null;

    const rawGems = Array.isArray(raw.gems) ? raw.gems : [];
    const gems: GearGemFact[] = rawGems
      .map((g: Record<string, any>) => ({
        id: toOptionalPositiveInt(g?.id) ?? 0,
        itemLevel: typeof g?.itemLevel === 'number'
          ? g.itemLevel
          : (typeof g?.itemLevel === 'string' && !Number.isNaN(Number(g.itemLevel)) ? Number(g.itemLevel) : null),
      }))
      .filter((g: GearGemFact) => g.id > 0);

    slots.push({
      slotIndex: idx,
      slotName: GEAR_SLOT_NAMES[idx] ?? `Slot${idx}`,
      equipped,
      itemId,
      itemLevel,
      permanentEnchant,
      permanentEnchantName: permanentEnchant !== null ? (enchantCatalog[permanentEnchant] ?? null) : null,
      temporaryEnchant,
      temporaryEnchantName: temporaryEnchant !== null ? (enchantCatalog[temporaryEnchant] ?? null) : null,
      onUseEnchant,
      gems,
    });
  }

  return slots;
}

/** Classify pre-pull CombatantInfo auras into observational flask/elixir/food buckets. */
export function classifyPrePullAuras(auras: PrePullAuraFact[]): {
  detectedFlaskAuras: DetectedBuffObservation[];
  detectedElixirAuras: DetectedBuffObservation[];
  detectedFoodAuras: DetectedBuffObservation[];
  hasWellFedXpBoostOnly: boolean;
} {
  const flasks: DetectedBuffObservation[] = [];
  const elixirs: DetectedBuffObservation[] = [];
  const foods: DetectedBuffObservation[] = [];
  let sawXpBoost = false;

  for (const aura of auras) {
    const id = aura.abilityId;
    const name = aura.name;
    const lower = name.toLowerCase();

    if (id === WELL_FED_XP_BOOST_SPELL_ID || /well fed xp boost/i.test(name)) {
      sawXpBoost = true;
      continue;
    }

    if (KNOWN_FLASK_AURA_IDS.has(id)) {
      flasks.push({ abilityId: id, name, matchedBy: 'id' });
      continue;
    }
    if (/\bflask\b/i.test(lower) || /^(supreme power|distilled wisdom|chromatic resistance)$/i.test(name.trim())) {
      flasks.push({ abilityId: id, name, matchedBy: 'name-heuristic' });
      continue;
    }

    if (KNOWN_COMBAT_FOOD_AURA_IDS.has(id)) {
      foods.push({ abilityId: id, name, matchedBy: 'id' });
      continue;
    }
    if (/\bwell fed\b/i.test(lower) || /increased (stamina|spirit|strength|agility|intellect|spell|healing|attack power)/i.test(lower)) {
      foods.push({ abilityId: id, name, matchedBy: 'name-heuristic' });
      continue;
    }

    if (KNOWN_ELIXIR_AURA_IDS.has(id)) {
      elixirs.push({ abilityId: id, name, matchedBy: 'id' });
      continue;
    }
    if (
      /\belixir\b/i.test(lower)
      || /\bfirewater\b/i.test(lower)
      || /\bjuju\b/i.test(lower)
      || /\brumsey rum\b/i.test(lower)
      || /\bgordok green grog\b/i.test(lower)
      || /\bkreeg'?s stout\b/i.test(lower)
      || /\bmageblood\b/i.test(lower)
      || /\bgift of arthas\b/i.test(lower)
      || /\b(greater arcane|shadow power|nature power|holy power|firepower|greater strength|greater agility|greater defense|greater fortitude)\b/i.test(lower)
    ) {
      elixirs.push({ abilityId: id, name, matchedBy: 'name-heuristic' });
    }
  }

  return {
    detectedFlaskAuras: flasks,
    detectedElixirAuras: elixirs,
    detectedFoodAuras: foods,
    hasWellFedXpBoostOnly: sawXpBoost && foods.length === 0,
  };
}

/** Detect whether a friendly cast event represents an in-combat consumable. */
export function classifyConsumableCast(
  abilityId: number,
  abilityName: string,
): { category: ConsumableCategory; matchedBy: 'id' | 'name-heuristic' } | null {
  const known = KNOWN_COMBAT_CONSUMABLE_CASTS[abilityId];
  if (known) {
    return { category: known.category, matchedBy: 'id' };
  }
  const lower = abilityName.toLowerCase();
  if (/\b(demonic|dark) rune\b/.test(lower)) {
    return { category: 'rune', matchedBy: 'name-heuristic' };
  }
  if (/\bhealthstone\b/.test(lower)) {
    return { category: 'healthstone', matchedBy: 'name-heuristic' };
  }
  if (/\b(sapper charge|dynamite|bomb)\b/.test(lower)) {
    return { category: 'explosive', matchedBy: 'name-heuristic' };
  }
  if (/\b(potion|tonic)\b/.test(lower) && !/poison/.test(lower)) {
    return { category: 'potion', matchedBy: 'name-heuristic' };
  }
  if (/\bthistle tea\b/.test(lower)) {
    return { category: 'utility', matchedBy: 'name-heuristic' };
  }
  return null;
}

/** Parse a WCL table(Buffs|Debuffs) JSON scalar into normalized AuraUptimeFact[]. */
export function parseAuraTable(tableData: unknown, fightDurationMs: number): AuraUptimeFact[] {
  const root = (tableData ?? {}) as Record<string, any>;
  const dataObj = (root.data ?? root) as Record<string, any>;
  const auras = Array.isArray(dataObj.auras)
    ? dataObj.auras
    : (Array.isArray(dataObj.entries) ? dataObj.entries : []);

  const out: AuraUptimeFact[] = [];
  for (const entry of auras) {
    if (!entry || typeof entry !== 'object') continue;
    const abilityId = toOptionalPositiveInt(entry.guid ?? entry.abilityGameID ?? entry.id);
    if (abilityId === null) continue;
    const name = typeof entry.name === 'string' && entry.name.length > 0
      ? entry.name
      : `Aura ${abilityId}`;
    const uses = typeof entry.totalUses === 'number'
      ? entry.totalUses
      : (typeof entry.uses === 'number' ? entry.uses : 0);
    const uptimeMs = typeof entry.totalUptime === 'number'
      ? entry.totalUptime
      : (typeof entry.uptime === 'number' ? entry.uptime : 0);
    const uptimePct = fightDurationMs > 0
      ? round1(Math.min(100, (uptimeMs / fightDurationMs) * 100))
      : 0;
    out.push({ abilityId, name, uses, uptimeMs, uptimePct });
  }

  out.sort((a, b) => (b.uptimePct - a.uptimePct) || (a.abilityId - b.abilityId));
  return out;
}

/**
 * WCL v2 Classic/Forever numeric classID -> canonical class name.
 * Verified against live forever.warcraftlogs.com T7 seedChars (4 = Mage, 6 = Paladin).
 */
export const WCL_CLASS_ID_TO_NAME: Readonly<Record<number, string>> = {
  1: 'DeathKnight',
  2: 'Druid',
  3: 'Hunter',
  4: 'Mage',
  5: 'Monk',
  6: 'Paladin',
  7: 'Priest',
  8: 'Rogue',
  9: 'Shaman',
  10: 'Warlock',
  11: 'Warrior',
};

/** Ordered Classic/Forever 3-tree talent names for CombatantInfo.talents fallback. */
const CLASSIC_TALENT_TREES: Readonly<Record<string, readonly [string, string, string]>> = {
  warrior: ['Arms', 'Fury', 'Protection'],
  paladin: ['Holy', 'Protection', 'Retribution'],
  hunter: ['Beast Mastery', 'Marksmanship', 'Survival'],
  rogue: ['Assassination', 'Combat', 'Subtlety'],
  priest: ['Discipline', 'Holy', 'Shadow'],
  shaman: ['Elemental', 'Enhancement', 'Restoration'],
  mage: ['Arcane', 'Fire', 'Frost'],
  warlock: ['Affliction', 'Demonology', 'Destruction'],
  druid: ['Balance', 'Feral', 'Restoration'],
};

const NON_CLASS_LABELS = new Set(['unknown', 'player', 'npc', 'pet', 'boss', 'environment']);

/** Resolve a WCL class string, object (`{ name, id }`), or numeric classID to a class name. */
export function resolveWclClassName(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    return WCL_CLASS_ID_TO_NAME[raw] ?? null;
  }
  if (typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    return resolveWclClassName(obj.name) ?? resolveWclClassName(obj.id);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^\d+$/.test(trimmed)) {
      return WCL_CLASS_ID_TO_NAME[Number(trimmed)] ?? null;
    }
    if (NON_CLASS_LABELS.has(trimmed.toLowerCase())) return null;
    return trimmed;
  }
  return null;
}

function extractSpecString(raw: unknown): string | null {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.toLowerCase() === 'unknown') return null;
    return trimmed;
  }
  if (raw && typeof raw === 'object') {
    return extractSpecString((raw as Record<string, unknown>).name);
  }
  return null;
}

/**
 * Fallback spec resolution from a CombatantInfo event when report.rankings
 * does not carry the player (e.g. wipes or unranked fights).
 *
 * Resolution order:
 *   1. Direct `specName` / `spec` string on CombatantInfo.
 *   2. Legacy Classic 3-tree talent counts (`talents: [{ id: pts1 }, { id: pts2 }, { id: pts3 }]`).
 *   3. WoW Forever `talentTree: [{ id, rank, nodeID }]` classified via calibrated
 *      ranked-peer profiles + static Forever seed (`TalentTreeSpecClassifier`; Issue #96 / T17).
 */
export function resolveCombatantSpecName(
  ci: Record<string, any> | null | undefined,
  className: string | null | undefined,
  options: {
    talentTreeClassifier?: TalentTreeSpecClassifier;
    useTalentTreeSeed?: boolean;
  } = {},
): string | null {
  if (!ci || typeof ci !== 'object') return null;
  const direct = extractSpecString(ci.specName ?? ci.spec);
  if (direct) return direct;

  if (Array.isArray(ci.talents) && ci.talents.length === 3 && className) {
    const trees = CLASSIC_TALENT_TREES[className.toLowerCase().replace(/[^a-z]/g, '')];
    if (trees) {
      const pts = ci.talents.map((t: any) => (typeof t === 'number' ? t : (typeof t?.id === 'number' ? t.id : NaN)));
      if (pts.every((n: number) => Number.isInteger(n) && n >= 0 && n <= 71)) {
        const total = pts[0] + pts[1] + pts[2];
        const maxPts = Math.max(pts[0], pts[1], pts[2]);
        if (total > 0 && maxPts > 0) {
          const winners = pts.filter((n: number) => n === maxPts);
          if (winners.length === 1) {
            return trees[pts.indexOf(maxPts)];
          }
        }
      }
    }
  }

  if (Array.isArray(ci.talentTree) && ci.talentTree.length > 0 && className) {
    const classifier = options.talentTreeClassifier
      ?? new TalentTreeSpecClassifier({ useSeed: options.useTalentTreeSeed ?? true });
    const match = classifier.classify(className, ci.talentTree);
    if (match) return match.specName;
  }
  return null;
}

function normalizeRankingName(name: string): string {
  return name.trim().toLowerCase();
}

function stripRealmSuffix(name: string): string {
  const idx = name.indexOf('-');
  return (idx > 0 ? name.slice(0, idx) : name).trim().toLowerCase();
}

function flattenCharacterList(raw: unknown): Array<Record<string, any>> {
  if (!Array.isArray(raw)) return [];
  const out: Array<Record<string, any>> = [];
  for (const item of raw) {
    if (Array.isArray(item)) {
      for (const nested of item) {
        if (nested && typeof nested === 'object') out.push(nested as Record<string, any>);
      }
    } else if (item && typeof item === 'object') {
      out.push(item as Record<string, any>);
    }
  }
  return out;
}

function normalizeRankingRole(raw: unknown): RaiderParseFact['role'] {
  const s = String(raw ?? '').toLowerCase();
  if (s === 'tank' || s === 'tanks') return 'tank';
  if (s === 'healer' || s === 'healers' || s === 'healing') return 'healer';
  if (s === 'dps' || s === 'damage' || s === 'melee' || s === 'ranged') return 'dps';
  return 'unknown';
}

function mergeParseFact(
  prev: RaiderParseFact | undefined,
  next: RaiderParseFact,
): RaiderParseFact {
  if (!prev) return next;
  const rolePriority: Record<RaiderParseFact['role'], number> = {
    tank: 3,
    healer: 2,
    dps: 1,
    unknown: 0,
  };
  const role = rolePriority[prev.role] >= rolePriority[next.role] ? prev.role : next.role;
  return {
    metric: next.metric,
    role,
    className: next.className ?? prev.className ?? null,
    specName: next.specName ?? prev.specName ?? null,
    amount: next.amount || prev.amount,
    rankPercent: next.rankPercent ?? prev.rankPercent,
    bracketPercent: next.bracketPercent ?? prev.bracketPercent,
    characterId: next.characterId ?? prev.characterId,
  };
}

/** Look up a raider's parse entry by exact name, realm-stripped name, or characterId. */
export function lookupRankingEntry(
  rankings: Map<string, RaiderParseFact>,
  name: string,
  characterId?: number | null,
): RaiderParseFact | null {
  const exact = rankings.get(normalizeRankingName(name));
  if (exact) return exact;

  const base = stripRealmSuffix(name);
  const byBase = rankings.get(base);
  if (byBase) return byBase;

  for (const [key, fact] of rankings.entries()) {
    if (characterId && fact.characterId === characterId) return fact;
    if (stripRealmSuffix(key) === base) return fact;
  }
  return null;
}

/** Parse WCL report.rankings JSON scalar into a Map keyed by normalized player name. */
export function parseReportRankings(
  rankingsData: unknown,
  metric: 'dps' | 'hps',
): Map<string, RaiderParseFact> {
  const byName = new Map<string, RaiderParseFact>();
  const rawRoot = (rankingsData ?? {}) as Record<string, any>;
  const root = (rawRoot.rankings && typeof rawRoot.rankings === 'object' ? rawRoot.rankings : rawRoot) as Record<string, any>;
  const entries = Array.isArray(root.data) ? root.data : (Array.isArray(rankingsData) ? rankingsData : []);

  const roleMap: Array<[string, RaiderParseFact['role']]> = [
    ['tanks', 'tank'],
    ['healers', 'healer'],
    ['dps', 'dps'],
  ];

  const recordChar = (ch: Record<string, any>, fallbackRole: RaiderParseFact['role']) => {
    if (!ch || typeof ch.name !== 'string' || !ch.name.trim()) return;
    const key = normalizeRankingName(ch.name);
    const amount = typeof ch.amount === 'number' ? round1(ch.amount) : 0;
    const rankPercent = typeof ch.rankPercent === 'number' ? round1(ch.rankPercent) : null;
    const bracketPercent = typeof ch.bracketPercent === 'number' ? round1(ch.bracketPercent) : null;
    const className = resolveWclClassName(ch.class ?? ch.className ?? ch.classID);
    const specName = extractSpecString(ch.spec ?? ch.specName);
    const characterId = toOptionalPositiveInt(ch.id ?? ch.characterID);
    const role = fallbackRole !== 'unknown' ? fallbackRole : normalizeRankingRole(ch.role);
    const next: RaiderParseFact = {
      metric,
      role,
      className,
      specName,
      amount,
      rankPercent,
      bracketPercent,
      characterId,
    };
    byName.set(key, mergeParseFact(byName.get(key), next));
  };

  for (const fightEntry of entries) {
    if (!fightEntry || typeof fightEntry !== 'object') continue;
    const roles = (fightEntry.roles ?? {}) as Record<string, any>;
    let sawRoleBucket = false;
    for (const [roleKey, roleLabel] of roleMap) {
      const chars = flattenCharacterList(roles[roleKey]?.characters);
      if (chars.length > 0) sawRoleBucket = true;
      for (const ch of chars) {
        recordChar(ch, roleLabel);
      }
    }
    if (!sawRoleBucket && Array.isArray(fightEntry.characters)) {
      for (const ch of flattenCharacterList(fightEntry.characters)) {
        recordChar(ch, 'unknown');
      }
    }
  }

  return byName;
}

/** Compute purely factual derived observations from raw gear, auras, and deaths. */
export function deriveRaiderObservations(
  gear: GearSlotFact[],
  prePullAuras: PrePullAuraFact[],
  deaths: DeathFact[],
): RaiderDerivedObservations {
  const nonCosmeticEquipped = gear.filter(s => s.equipped && !COSMETIC_SLOT_INDICES.has(s.slotIndex));
  const ilvlItems = nonCosmeticEquipped.filter(s => s.itemLevel > 0);
  const avgItemLevel = ilvlItems.length > 0
    ? round1(ilvlItems.reduce((sum, s) => sum + s.itemLevel, 0) / ilvlItems.length)
    : null;

  const permanentEnchantCount = nonCosmeticEquipped.filter(s => s.permanentEnchant !== null).length;
  const temporaryEnchantCount = nonCosmeticEquipped.filter(s => s.temporaryEnchant !== null).length;

  const unenchantedEquippedSlots = nonCosmeticEquipped
    .filter(s => s.permanentEnchant === null)
    .map(s => s.slotName);

  const weaponTemporaryEnchants = nonCosmeticEquipped
    .filter(s => s.temporaryEnchant !== null)
    .map(s => ({
      slotIndex: s.slotIndex,
      slotName: s.slotName,
      enchantId: s.temporaryEnchant as number,
      enchantName: s.temporaryEnchantName,
    }));

  const auraBuckets = classifyPrePullAuras(prePullAuras);

  const rawFlags: string[] = [];
  if (unenchantedEquippedSlots.length > 0) rawFlags.push('UNENCHANTED_SLOTS_PRESENT');
  if (weaponTemporaryEnchants.length === 0) rawFlags.push('NO_WEAPON_TEMP_ENCHANT');
  if (auraBuckets.detectedFlaskAuras.length === 0) rawFlags.push('NO_FLASK_AURA');
  if (auraBuckets.detectedFoodAuras.length === 0) rawFlags.push('NO_FOOD_AURA');
  if (auraBuckets.hasWellFedXpBoostOnly) rawFlags.push('WELL_FED_XP_BOOST_ONLY');
  if (deaths.length > 0) rawFlags.push('HAD_DEATH');

  return {
    avgItemLevel,
    equippedSlotCount: nonCosmeticEquipped.length,
    permanentEnchantCount,
    temporaryEnchantCount,
    unenchantedEquippedSlots,
    weaponTemporaryEnchants,
    detectedFlaskAuras: auraBuckets.detectedFlaskAuras,
    detectedElixirAuras: auraBuckets.detectedElixirAuras,
    detectedFoodAuras: auraBuckets.detectedFoodAuras,
    hasWellFedXpBoostOnly: auraBuckets.hasWellFedXpBoostOnly,
    rawFlags,
  };
}

// ---------------------------------------------------------------------------
// Cost Ledger Helper
// ---------------------------------------------------------------------------

class CostLedgerTracker {
  private readonly entries: CostLedgerEntry[] = [];
  private appPointsStart: number | null = null;
  private dbPointsStart: number | null = null;

  async run<T>(
    wcl: WCLService,
    label: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const rlBefore = wcl.getRateLimit();
    if (this.appPointsStart === null && rlBefore) {
      this.appPointsStart = rlBefore.pointsSpent;
      this.dbPointsStart = rlBefore.databasePointsSpent;
    }

    const result = await fn();
    const meta = wcl.getLastRequestMeta();
    const rlAfter = wcl.getRateLimit();

    if (this.appPointsStart === null && meta?.appPointsBefore !== null && meta?.appPointsBefore !== undefined) {
      this.appPointsStart = meta.appPointsBefore;
    }
    if (this.dbPointsStart === null && meta?.dbPointsBefore !== null && meta?.dbPointsBefore !== undefined) {
      this.dbPointsStart = meta.dbPointsBefore;
    }

    this.entries.push({
      label,
      cached: meta?.cached ?? false,
      durationMs: meta?.durationMs ?? 0,
      appPointsDelta: meta?.appPointsDelta ?? null,
      dbPointsDelta: meta?.dbPointsDelta ?? null,
      appPointsAfter: meta?.appPointsAfter ?? (rlAfter ? rlAfter.pointsSpent : null),
      dbPointsAfter: meta?.dbPointsAfter ?? (rlAfter ? rlAfter.databasePointsSpent : null),
    });

    return result;
  }

  summarize(wcl: WCLService): ExtractionCostLedger {
    const rlAfter = wcl.getRateLimit();
    const appPointsEnd = rlAfter ? rlAfter.pointsSpent : null;
    const dbPointsEnd = rlAfter ? rlAfter.databasePointsSpent : null;

    let liveQueries = 0;
    let cacheHits = 0;
    let sumAppDelta = 0;
    let sumDbDelta = 0;
    for (const e of this.entries) {
      if (e.cached) cacheHits += 1;
      else liveQueries += 1;
      if (e.appPointsDelta !== null) sumAppDelta += e.appPointsDelta;
      if (e.dbPointsDelta !== null) sumDbDelta += e.dbPointsDelta;
    }

    const totalAppPointsDelta = (this.appPointsStart !== null && appPointsEnd !== null && appPointsEnd >= this.appPointsStart)
      ? round2(appPointsEnd - this.appPointsStart)
      : round2(sumAppDelta);
    const totalDbPointsDelta = (this.dbPointsStart !== null && dbPointsEnd !== null && dbPointsEnd >= this.dbPointsStart)
      ? round2(dbPointsEnd - this.dbPointsStart)
      : round2(sumDbDelta);

    return {
      entries: [...this.entries],
      totalQueries: this.entries.length,
      liveQueries,
      cacheHits,
      totalAppPointsDelta,
      totalDbPointsDelta,
      appPointsStart: this.appPointsStart,
      appPointsEnd,
      dbPointsStart: this.dbPointsStart,
      dbPointsEnd,
      rateLimitAfter: rlAfter,
    };
  }
}

// ---------------------------------------------------------------------------
// Internal Paginated Event Helper
// ---------------------------------------------------------------------------

async function fetchPaginatedEvents(
  wcl: WCLService,
  ledger: CostLedgerTracker,
  reportCode: string,
  fightId: number,
  params: {
    dataType: string;
    start: number;
    end: number;
    hostility?: string;
    maxPages: number;
    useCache: boolean;
  },
): Promise<{ events: Array<Record<string, any>>; pages: number; truncated: boolean }> {
  const events: Array<Record<string, any>> = [];
  let cursor = params.start;
  let pages = 0;
  let nextPageTimestamp: number | null = null;

  while (pages < params.maxPages) {
    const label = pages === 0
      ? `events(${params.dataType}${params.hostility ? `,${params.hostility}` : ''})`
      : `events(${params.dataType}${params.hostility ? `,${params.hostility}` : ''},p${pages + 1})`;
    const data = await ledger.run(wcl, label, () =>
      wcl.executeQuery(EXTRACT_EVENTS_QUERY, {
        code: reportCode,
        fightId,
        dataType: params.dataType,
        start: cursor,
        end: params.end,
        limit: EVENT_PAGE_LIMIT,
        ...(params.hostility !== undefined ? { hostility: params.hostility } : {}),
      }, { useCache: params.useCache, cacheTtlSeconds: SEVEN_DAYS }),
    );

    const page = data?.reportData?.report?.events;
    if (!page) {
      throw new WCLServiceError('NOT_FOUND', `no ${params.dataType} events returned for fight ${fightId} in report ${reportCode}`);
    }
    if (Array.isArray(page.data)) {
      events.push(...page.data);
    }
    pages += 1;
    nextPageTimestamp = typeof page.nextPageTimestamp === 'number' ? page.nextPageTimestamp : null;
    if (nextPageTimestamp === null) break;
    cursor = nextPageTimestamp;
  }

  return { events, pages, truncated: nextPageTimestamp !== null };
}

// ---------------------------------------------------------------------------
// Public Extraction Entry Point
// ---------------------------------------------------------------------------

/**
 * Extract all per-fight facts for a selected (reportCode, fightId) using
 * WCLService (configured for `forever` by default).
 */
export async function extractFight(
  wcl: WCLService,
  reportCode: string,
  fightId: number,
  options: ExtractFightOptions = {},
): Promise<FightExtractionResult> {
  const {
    timeZone = 'America/New_York',
    maxPages = 4,
    useCache = true,
    includeFriendlyDebuffEvents = true,
    includeRankings = true,
    includeHealerRankings = false,
    includeBracketParses = true,
    bracketBatchSize = BRACKET_BATCH_SIZE,
    includeSummaryFallback = true,
    talentTreeClassifier,
    resolveEnchantNames = true,
    now = () => new Date().toISOString(),
  } = options;

  const classifier = talentTreeClassifier ?? new TalentTreeSpecClassifier();
  const ledger = new CostLedgerTracker();

  // 1. Report probe (fights + masterData) — cached 7d keyed on code alone.
  const probeData = await ledger.run(wcl, 'report.probe(fights+masterData)', () =>
    wcl.executeQuery(EXTRACT_REPORT_PROBE_QUERY, { code: reportCode }, { useCache, cacheTtlSeconds: SEVEN_DAYS }),
  );
  const report = probeData?.reportData?.report;
  if (!report) {
    throw new WCLServiceError('NOT_FOUND', `report ${reportCode} not found`);
  }

  const rawFight = (report.fights ?? []).find((f: { id: number }) => Number(f.id) === Number(fightId));
  if (!rawFight) {
    throw new WCLServiceError('NOT_FOUND', `fight ${fightId} not found in report ${reportCode}`);
  }

  const startTime = Number(rawFight.startTime);
  const endTime = Number(rawFight.endTime);
  const durationMs = Math.max(0, endTime - startTime);
  const reportStartTime = Number(report.startTime ?? 0);
  const raidNight = options.raidNight ?? deriveRaidNight(reportStartTime + startTime, timeZone);

  const fightMeta: ExtractedFightMetadata = {
    reportCode,
    reportTitle: typeof report.title === 'string' ? report.title : null,
    reportStartTime,
    zoneId: toOptionalPositiveInt(report.zone?.id),
    zoneName: typeof report.zone?.name === 'string' ? report.zone.name : null,
    fightId: Number(rawFight.id),
    encounterId: Number(rawFight.encounterID ?? 0),
    encounterName: String(rawFight.name ?? `Encounter ${rawFight.encounterID ?? 0}`),
    kill: Boolean(rawFight.kill),
    size: typeof rawFight.size === 'number' ? rawFight.size : null,
    difficulty: typeof rawFight.difficulty === 'number' ? rawFight.difficulty : null,
    startTime,
    endTime,
    durationMs,
    durationSec: round1(durationMs / 1000),
    bossPercentage: typeof rawFight.bossPercentage === 'number' ? rawFight.bossPercentage : null,
    fightPercentage: typeof rawFight.fightPercentage === 'number' ? rawFight.fightPercentage : null,
    lastPhase: typeof rawFight.lastPhase === 'number' ? rawFight.lastPhase : null,
  };

  // Master data lookup maps
  const actorMap = new Map<number, {
    id: number;
    gameId: number | null;
    name: string;
    type: string;
    subType: string;
    server: string | null;
  }>();
  for (const a of (report.masterData?.actors ?? []) as Array<Record<string, any>>) {
    if (typeof a.id !== 'number') continue;
    actorMap.set(a.id, {
      id: a.id,
      gameId: toOptionalPositiveInt(a.gameID),
      name: String(a.name ?? `Actor ${a.id}`),
      type: String(a.type ?? ''),
      subType: String(a.subType ?? 'Unknown'),
      server: typeof a.server === 'string' && a.server.trim() ? a.server.trim() : null,
    });
  }
  const abilityMap = new Map<number, string>();
  for (const ab of (report.masterData?.abilities ?? []) as Array<Record<string, any>>) {
    if (typeof ab.gameID === 'number' && typeof ab.name === 'string') {
      abilityMap.set(ab.gameID, ab.name);
    }
  }
  const rankedCharIdByName = new Map<string, number>();
  let defaultServerSlug: string | null = null;
  let defaultServerRegion: string | null = null;
  for (const rc of (report.rankedCharacters ?? []) as Array<Record<string, any>>) {
    const cid = toOptionalPositiveInt(rc?.id);
    if (cid !== null && typeof rc?.name === 'string' && rc.name.length > 0) {
      rankedCharIdByName.set(rc.name.toLowerCase(), cid);
    }
    if (!defaultServerSlug && typeof rc?.server?.slug === 'string' && rc.server.slug.trim()) {
      defaultServerSlug = rc.server.slug.trim().toLowerCase();
    }
    if (!defaultServerRegion && typeof rc?.server?.region?.slug === 'string' && rc.server.region.slug.trim()) {
      defaultServerRegion = rc.server.region.slug.trim().toUpperCase();
    }
  }

  // 2. CombatantInfo — all raiders' gear, enchants, and pre-pull auras in 1 call.
  const ciRes = await fetchPaginatedEvents(wcl, ledger, reportCode, fightMeta.fightId, {
    dataType: 'CombatantInfo',
    start: startTime,
    end: endTime,
    maxPages: 2,
    useCache,
  });
  const combatantEvents = ciRes.events.filter(e => e && (e.type === 'combatantinfo' || Array.isArray(e.gear)));

  // Collect all unique permanent + temporary enchant IDs for a single batched lookup.
  const enchantCatalog: Record<number, string> = {};
  if (resolveEnchantNames) {
    const uniqueEnchantIds = new Set<number>();
    for (const ci of combatantEvents) {
      if (!Array.isArray(ci.gear)) continue;
      for (const slot of ci.gear) {
        const perm = toOptionalPositiveInt(slot?.permanentEnchant);
        const temp = toOptionalPositiveInt(slot?.temporaryEnchant);
        if (perm !== null) uniqueEnchantIds.add(perm);
        if (temp !== null) uniqueEnchantIds.add(temp);
      }
    }
    const sortedIds = [...uniqueEnchantIds].sort((a, b) => a - b);
    for (let i = 0; i < sortedIds.length; i += ENCHANT_BATCH_SIZE) {
      const chunk = sortedIds.slice(i, i + ENCHANT_BATCH_SIZE);
      const query = buildBatchEnchantQuery(chunk);
      const batchData = await ledger.run(wcl, `gameData.enchant(batched:${chunk.length})`, () =>
        wcl.executeQuery(query, {}, { useCache, cacheTtlSeconds: SEVEN_DAYS }),
      );
      const gd = batchData?.gameData ?? {};
      for (const id of chunk) {
        const entry = gd[`e_${id}`];
        if (entry && typeof entry.name === 'string' && entry.name.length > 0) {
          enchantCatalog[id] = entry.name;
        }
      }
    }
  }

  // 3. Friendly Casts — cast counts + in-combat consumable usage.
  const castsRes = await fetchPaginatedEvents(wcl, ledger, reportCode, fightMeta.fightId, {
    dataType: 'Casts',
    start: startTime,
    end: endTime,
    hostility: 'Friendlies',
    maxPages,
    useCache,
  });

  const castCountsBySource = new Map<number, Map<number, { name: string; count: number }>>();
  const totalCastsBySource = new Map<number, number>();
  const consumableCastsBySource = new Map<number, ConsumableCastFact[]>();

  for (const ev of castsRes.events) {
    if (!ev || ev.type !== 'cast') continue;
    const sourceId = typeof ev.sourceID === 'number' ? ev.sourceID : null;
    const abilityId = typeof ev.abilityGameID === 'number' ? ev.abilityGameID : null;
    if (sourceId === null || abilityId === null) continue;

    const abilityName = abilityMap.get(abilityId)
      ?? KNOWN_COMBAT_CONSUMABLE_CASTS[abilityId]?.fallbackName
      ?? `Ability ${abilityId}`;

    totalCastsBySource.set(sourceId, (totalCastsBySource.get(sourceId) ?? 0) + 1);
    let perAbility = castCountsBySource.get(sourceId);
    if (!perAbility) {
      perAbility = new Map();
      castCountsBySource.set(sourceId, perAbility);
    }
    const prev = perAbility.get(abilityId);
    if (prev) prev.count += 1;
    else perAbility.set(abilityId, { name: abilityName, count: 1 });

    const matched = classifyConsumableCast(abilityId, abilityName);
    if (matched) {
      const ts = typeof ev.timestamp === 'number' ? ev.timestamp : startTime;
      const list = consumableCastsBySource.get(sourceId) ?? [];
      list.push({
        timestamp: ts,
        tSec: round1(Math.max(0, ts - startTime) / 1000),
        abilityId,
        name: abilityName,
        category: matched.category,
        matchedBy: matched.matchedBy,
      });
      consumableCastsBySource.set(sourceId, list);
    }
  }

  // 4. Buffs & Debuffs tables (1 app pt each, 0 DB pts) + optional friendly debuff events.
  const enemyDebuffTableData = await ledger.run(wcl, 'table(Debuffs,Enemies)', () =>
    wcl.executeQuery(EXTRACT_TABLE_QUERY, {
      code: reportCode,
      fightId: fightMeta.fightId,
      dataType: 'Debuffs',
      start: startTime,
      end: endTime,
      hostility: 'Enemies',
    }, { useCache, cacheTtlSeconds: SEVEN_DAYS }),
  );
  const bossDebuffs = parseAuraTable(enemyDebuffTableData?.reportData?.report?.table, durationMs);

  const friendlyBuffTableData = await ledger.run(wcl, 'table(Buffs,Friendlies)', () =>
    wcl.executeQuery(EXTRACT_TABLE_QUERY, {
      code: reportCode,
      fightId: fightMeta.fightId,
      dataType: 'Buffs',
      start: startTime,
      end: endTime,
      hostility: 'Friendlies',
    }, { useCache, cacheTtlSeconds: SEVEN_DAYS }),
  );
  const friendlyBuffs = parseAuraTable(friendlyBuffTableData?.reportData?.report?.table, durationMs);

  const friendlyDebuffTableData = await ledger.run(wcl, 'table(Debuffs,Friendlies)', () =>
    wcl.executeQuery(EXTRACT_TABLE_QUERY, {
      code: reportCode,
      fightId: fightMeta.fightId,
      dataType: 'Debuffs',
      start: startTime,
      end: endTime,
      hostility: 'Friendlies',
    }, { useCache, cacheTtlSeconds: SEVEN_DAYS }),
  );
  const friendlyDebuffs = parseAuraTable(friendlyDebuffTableData?.reportData?.report?.table, durationMs);

  const debuffsTakenByTarget = new Map<number, Map<number, { name: string; applications: number }>>();
  if (includeFriendlyDebuffEvents) {
    const debuffEvRes = await fetchPaginatedEvents(wcl, ledger, reportCode, fightMeta.fightId, {
      dataType: 'Debuffs',
      start: startTime,
      end: endTime,
      hostility: 'Friendlies',
      maxPages,
      useCache,
    });
    for (const ev of debuffEvRes.events) {
      if (!ev || (ev.type !== 'applydebuff' && ev.type !== 'applydebuffstack')) continue;
      const targetId = typeof ev.targetID === 'number' ? ev.targetID : null;
      const abilityId = typeof ev.abilityGameID === 'number' ? ev.abilityGameID : null;
      if (targetId === null || abilityId === null) continue;
      const name = abilityMap.get(abilityId) ?? `Debuff ${abilityId}`;
      let map = debuffsTakenByTarget.get(targetId);
      if (!map) {
        map = new Map();
        debuffsTakenByTarget.set(targetId, map);
      }
      const prev = map.get(abilityId);
      if (prev) prev.applications += 1;
      else map.set(abilityId, { name, applications: 1 });
    }
  }

  // 5. Deaths
  const deathsRes = await fetchPaginatedEvents(wcl, ledger, reportCode, fightMeta.fightId, {
    dataType: 'Deaths',
    start: startTime,
    end: endTime,
    maxPages: 2,
    useCache,
  });
  const deathsByTarget = new Map<number, DeathFact[]>();
  for (const ev of deathsRes.events) {
    if (!ev || ev.type !== 'death') continue;
    const targetId = typeof ev.targetID === 'number' ? ev.targetID : null;
    if (targetId === null) continue;
    const ts = typeof ev.timestamp === 'number' ? ev.timestamp : startTime;
    const killerId = typeof ev.killerID === 'number' ? ev.killerID : null;
    const killingAbilityId = typeof ev.killingAbilityGameID === 'number' ? ev.killingAbilityGameID : null;
    const list = deathsByTarget.get(targetId) ?? [];
    list.push({
      timestamp: ts,
      tSec: round1(Math.max(0, ts - startTime) / 1000),
      killerId,
      killerName: killerId !== null ? (actorMap.get(killerId)?.name ?? `Actor ${killerId}`) : null,
      killingAbilityId,
      killingAbilityName: killingAbilityId !== null ? (abilityMap.get(killingAbilityId) ?? `Ability ${killingAbilityId}`) : null,
      overkill: typeof ev.overkill === 'number' ? ev.overkill : null,
    });
    deathsByTarget.set(targetId, list);
  }

  // 6. Optional cheap per-fight report.rankings (kills only; never per-character characterRankings).
  let dpsRankings = new Map<string, RaiderParseFact>();
  let hpsRankings = new Map<string, RaiderParseFact>();
  let rankingsAvailable = false;
  let rankingsNote = 'Skipped by option (includeRankings=false).';
  const summaryByName = new Map<string, SummaryPlayerInfo>();
  const summaryByActorId = new Map<number, SummaryPlayerInfo>();
  let summaryFetched = false;

  if (includeRankings && !fightMeta.kill) {
    rankingsNote = 'Skipped on wipe (WCL report.rankings only populates for kills; 0 API points spent).';
  } else if (includeRankings && fightMeta.kill) {
    try {
      const rankData = await ledger.run(wcl, 'report.rankings(dps)', () =>
        wcl.executeQuery(EXTRACT_RANKINGS_QUERY, {
          code: reportCode,
          fightId: fightMeta.fightId,
          playerMetric: 'dps',
        }, { useCache, cacheTtlSeconds: ONE_HOUR }),
      );
      dpsRankings = parseReportRankings(rankData?.reportData?.report?.rankings, 'dps');

      if (includeHealerRankings) {
        const hpsData = await ledger.run(wcl, 'report.rankings(hps)', () =>
          wcl.executeQuery(EXTRACT_RANKINGS_QUERY, {
            code: reportCode,
            fightId: fightMeta.fightId,
            playerMetric: 'hps',
          }, { useCache, cacheTtlSeconds: ONE_HOUR }),
        );
        hpsRankings = parseReportRankings(hpsData?.reportData?.report?.rankings, 'hps');
      }

      rankingsAvailable = dpsRankings.size > 0 || hpsRankings.size > 0;

      // 6a. Calibrate talentTree classifier from ranked players in this fight, and
      // lazily fetch table(Summary) (1 app pt, 0 DB pts) if any player lacks a spec.
      let anyMissingSpecAfterRankings = false;
      for (const ci of combatantEvents) {
        const sourceID = typeof ci.sourceID === 'number' ? ci.sourceID : null;
        if (sourceID === null) continue;
        const actor = actorMap.get(sourceID);
        const rName = actor?.name ?? (typeof ci.sourceName === 'string' ? ci.sourceName : null);
        if (!rName) continue;
        const rankedCid = rankedCharIdByName.get(rName.toLowerCase()) ?? null;
        const dpsEntry = lookupRankingEntry(dpsRankings, rName, rankedCid);
        const hpsEntry = lookupRankingEntry(hpsRankings, rName, rankedCid);
        const knownSpec = dpsEntry?.specName ?? hpsEntry?.specName ?? null;
        const knownClass = dpsEntry?.className ?? hpsEntry?.className ?? resolveWclClassName(actor?.subType) ?? resolveWclClassName(ci.className ?? ci.class ?? ci.classID);
        if (knownSpec && knownClass && Array.isArray(ci.talentTree) && ci.talentTree.length > 0) {
          classifier.observe(knownClass, knownSpec, ci.talentTree);
        } else if (!knownSpec) {
          anyMissingSpecAfterRankings = true;
        }
      }

      // 6b. Populate ilvl-bracket parses via batched character.encounterRankings(byBracket:true)
      // when report.rankings does not provide bracketPercent (live Forever behavior),
      // including by-name fallback for unranked players absent from rankedCharacters (T17).
      let bracketMatchedCount = 0;
      let bracketAttemptedCount = 0;
      let bracketErrorNote = '';

      // Fetch table(Summary) before by-name bracket lookup when needed so we also
      // know unranked players' server/region/role (0 DB pts, 1 app pt, cached 7d).
      if (anyMissingSpecAfterRankings && includeSummaryFallback) {
        try {
          const summaryData = await ledger.run(wcl, 'table(Summary)', () =>
            wcl.executeQuery(EXTRACT_TABLE_QUERY, {
              code: reportCode,
              fightId: fightMeta.fightId,
              dataType: 'Summary',
              start: startTime,
              end: endTime,
            }, { useCache, cacheTtlSeconds: SEVEN_DAYS }),
          );
          const parsed = parseSummaryTableSpecs(summaryData?.reportData?.report?.table);
          for (const info of parsed.byName.values()) {
            summaryByName.set(normalizeRankingName(info.name), info);
            if (info.actorId !== null) summaryByActorId.set(info.actorId, info);
            if (info.className && info.specName && Array.isArray(info.talentTree) && info.talentTree.length > 0) {
              classifier.observe(info.className, info.specName, info.talentTree);
            }
          }
          summaryFetched = true;
        } catch {
          // Graceful degradation: talentTree classifier still resolves specs offline.
        }
      }

      if (includeBracketParses && fightMeta.encounterId > 0) {
        const dpsNeedBracket = new Map<number, string>(); // charId -> lowerName
        const hpsNeedBracket = new Map<number, string>(); // charId -> lowerName
        const dpsNeedByName = new Map<string, CharacterByNameTarget>(); // lowerName -> target
        const hpsNeedByName = new Map<string, CharacterByNameTarget>(); // lowerName -> target

        const toServerSlug = (raw: string | null | undefined): string | null => {
          if (!raw) return null;
          const slug = raw.trim().toLowerCase().replace(/['’]/g, '').replace(/\s+/g, '-');
          return slug || null;
        };

        for (const ci of combatantEvents) {
          const sourceID = typeof ci.sourceID === 'number' ? ci.sourceID : null;
          if (sourceID === null) continue;
          const actor = actorMap.get(sourceID);
          const rName = actor?.name ?? (typeof ci.sourceName === 'string' ? ci.sourceName : null);
          if (!rName) continue;
          const lower = rName.toLowerCase();
          const rankedCid = rankedCharIdByName.get(lower) ?? null;
          const dpsEntry = lookupRankingEntry(dpsRankings, rName, rankedCid);
          const hpsEntry = lookupRankingEntry(hpsRankings, rName, rankedCid);
          const charId = dpsEntry?.characterId ?? hpsEntry?.characterId ?? rankedCid;
          const summaryInfo = summaryByActorId.get(sourceID) ?? summaryByName.get(lower) ?? null;
          const isHealer = dpsEntry?.role === 'healer' || hpsEntry?.role === 'healer' || summaryInfo?.role === 'healer';

          if (charId !== null) {
            if (isHealer) {
              if ((hpsEntry?.bracketPercent ?? null) === null) {
                hpsNeedBracket.set(charId, lower);
              }
            } else if ((dpsEntry?.bracketPercent ?? null) === null) {
              dpsNeedBracket.set(charId, lower);
            }
          } else {
            // T17: Unranked player absent from both report.rankings and rankedCharacters —
            // attempt character(name, serverSlug, serverRegion).encounterRankings(byBracket:true)
            // when server + region are known.
            const serverSlug = toServerSlug(summaryInfo?.server ?? actor?.server) ?? defaultServerSlug;
            const serverRegion = (summaryInfo?.region ?? defaultServerRegion)?.toUpperCase() ?? null;
            if (serverSlug && serverRegion) {
              const target: CharacterByNameTarget = { name: rName, serverSlug, serverRegion };
              if (isHealer) {
                if ((hpsEntry?.bracketPercent ?? null) === null) {
                  hpsNeedByName.set(lower, target);
                }
              } else if ((dpsEntry?.bracketPercent ?? null) === null) {
                dpsNeedByName.set(lower, target);
              }
            }
          }
        }

        const recordMatchedBracket = (
          lowerName: string,
          cid: number | null,
          metric: 'dps' | 'hps',
          matched: MatchedBracketRank,
        ) => {
          const targetMap = metric === 'hps' ? hpsRankings : dpsRankings;
          const existing = targetMap.get(lowerName);
          if (existing) {
            targetMap.set(lowerName, {
              ...existing,
              bracketPercent: matched.bracketPercent,
              specName: existing.specName ?? matched.specName,
              amount: existing.amount > 0 ? existing.amount : (matched.amount ?? existing.amount),
              characterId: existing.characterId ?? cid,
            });
          } else {
            const dpsPeer = dpsRankings.get(lowerName);
            targetMap.set(lowerName, {
              metric,
              role: metric === 'hps' ? 'healer' : (dpsPeer?.role ?? 'unknown'),
              className: dpsPeer?.className ?? null,
              specName: matched.specName ?? dpsPeer?.specName ?? null,
              amount: matched.amount ?? 0,
              rankPercent: null,
              bracketPercent: matched.bracketPercent,
              characterId: cid,
            });
          }
        };

        const runBracketBatches = async (
          targets: Map<number, string>,
          metric: 'dps' | 'hps',
        ) => {
          const sortedIds = [...targets.keys()].sort((a, b) => a - b);
          const chunkSize = Math.max(1, bracketBatchSize);
          for (let i = 0; i < sortedIds.length; i += chunkSize) {
            const chunk = sortedIds.slice(i, i + chunkSize);
            bracketAttemptedCount += chunk.length;
            const query = buildBatchEncounterBracketQuery(chunk, fightMeta.encounterId, metric);
            const batchData = await ledger.run(
              wcl,
              `character.encounterRankings(byBracket:${metric},batched:${chunk.length})`,
              () => wcl.executeQuery(query, {}, { useCache, cacheTtlSeconds: ONE_HOUR }),
            );
            const cd = batchData?.characterData ?? {};
            for (const cid of chunk) {
              const lowerName = targets.get(cid);
              if (!lowerName) continue;
              const charNode = cd[`c_${cid}`];
              const matched = matchFightBracketRank(charNode?.encounterRankings, {
                reportCode,
                fightId: fightMeta.fightId,
                fightStartEpochMs: reportStartTime + startTime,
              });
              if (!matched) continue;
              bracketMatchedCount += 1;
              recordMatchedBracket(lowerName, cid, metric, matched);
            }
          }
        };

        const runBracketByNameBatches = async (
          targets: Map<string, CharacterByNameTarget>,
          metric: 'dps' | 'hps',
        ) => {
          const entries = [...targets.values()];
          const chunkSize = Math.max(1, bracketBatchSize);
          for (let i = 0; i < entries.length; i += chunkSize) {
            const chunk = entries.slice(i, i + chunkSize);
            bracketAttemptedCount += chunk.length;
            const built = buildBatchEncounterBracketByNameQuery(chunk, fightMeta.encounterId, metric);
            const batchData = await ledger.run(
              wcl,
              `character.encounterRankings(byBracket:${metric},byName:${chunk.length})`,
              () => wcl.executeQuery(built.query, built.variables, { useCache, cacheTtlSeconds: ONE_HOUR }),
            );
            const cd = batchData?.characterData ?? {};
            for (const { alias, target } of built.aliasMap) {
              const charNode = cd[alias];
              if (!charNode) continue;
              const resolvedCid = toOptionalPositiveInt(charNode.id);
              const lowerName = target.name.toLowerCase();
              if (resolvedCid !== null && !rankedCharIdByName.has(lowerName)) {
                rankedCharIdByName.set(lowerName, resolvedCid);
              }
              const matched = matchFightBracketRank(charNode.encounterRankings, {
                reportCode,
                fightId: fightMeta.fightId,
                fightStartEpochMs: reportStartTime + startTime,
              });
              if (!matched) continue;
              bracketMatchedCount += 1;
              recordMatchedBracket(lowerName, resolvedCid, metric, matched);
            }
          }
        };

        try {
          if (dpsNeedBracket.size > 0) await runBracketBatches(dpsNeedBracket, 'dps');
          if (hpsNeedBracket.size > 0) await runBracketBatches(hpsNeedBracket, 'hps');
          if (dpsNeedByName.size > 0) await runBracketByNameBatches(dpsNeedByName, 'dps');
          if (hpsNeedByName.size > 0) await runBracketByNameBatches(hpsNeedByName, 'hps');
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          bracketErrorNote = ` bracket lookup degraded cleanly (${msg})`;
        }

        rankingsAvailable = rankingsAvailable || bracketMatchedCount > 0;
      }

      const bracketSummary = bracketAttemptedCount > 0
        ? `; byBracket matched ${bracketMatchedCount}/${bracketAttemptedCount} via batched character.encounterRankings(byBracket:true)`
        : (includeBracketParses ? '; bracketPercent already populated or no characterIds' : '; byBracket skipped');
      rankingsNote = rankingsAvailable
        ? `Fetched via single per-fight report.rankings query (${dpsRankings.size} dps / ${hpsRankings.size} hps entries${bracketSummary}${bracketErrorNote}).`
        : `report.rankings returned no character entries for this kill (unranked or pending WCL processing${bracketErrorNote}).`;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      rankingsNote = `report.rankings unavailable (${msg}); degraded cleanly with parse=null.`;
    }
  }

  // Wipe fallback (or rankings-disabled fallback): fetch table(Summary) if any
  // player still lacks a spec so wipes also get authoritative WCL specs + roles.
  if (!summaryFetched && includeSummaryFallback && combatantEvents.length > 0 && (!includeRankings || !fightMeta.kill)) {
    const anyNeedsSpec = combatantEvents.some(ci => !extractSpecString(ci.specName ?? ci.spec));
    if (anyNeedsSpec) {
      try {
        const summaryData = await ledger.run(wcl, 'table(Summary)', () =>
          wcl.executeQuery(EXTRACT_TABLE_QUERY, {
            code: reportCode,
            fightId: fightMeta.fightId,
            dataType: 'Summary',
            start: startTime,
            end: endTime,
          }, { useCache, cacheTtlSeconds: SEVEN_DAYS }),
        );
        const parsed = parseSummaryTableSpecs(summaryData?.reportData?.report?.table);
        for (const info of parsed.byName.values()) {
          summaryByName.set(normalizeRankingName(info.name), info);
          if (info.actorId !== null) summaryByActorId.set(info.actorId, info);
          if (info.className && info.specName && Array.isArray(info.talentTree) && info.talentTree.length > 0) {
            classifier.observe(info.className, info.specName, info.talentTree);
          }
        }
      } catch {
        // Graceful degradation: talentTree classifier still resolves specs offline.
      }
    }
  }

  // 7. Assemble per-raider extracted records (deterministic order by sourceID).
  const raiders: ExtractedRaider[] = [];
  const seenSources = new Set<number>();

  for (const ci of combatantEvents) {
    const sourceID = typeof ci.sourceID === 'number' ? ci.sourceID : null;
    if (sourceID === null || seenSources.has(sourceID)) continue;
    seenSources.add(sourceID);

    const actor = actorMap.get(sourceID);
    const name = actor?.name ?? (typeof ci.sourceName === 'string' ? ci.sourceName : `Actor ${sourceID}`);
    const ciCharId = toOptionalPositiveInt(ci.characterID ?? ci.characterId);
    const dpsParse = lookupRankingEntry(dpsRankings, name, ciCharId);
    const hpsParse = lookupRankingEntry(hpsRankings, name, ciCharId);
    const summaryInfo = summaryByActorId.get(sourceID) ?? summaryByName.get(normalizeRankingName(name)) ?? null;

    const rankingClass = dpsParse?.className ?? hpsParse?.className ?? null;
    const actorClass = resolveWclClassName(actor?.subType);
    const ciClass = resolveWclClassName(ci.className ?? ci.class ?? ci.classID);
    const className = rankingClass ?? actorClass ?? summaryInfo?.className ?? ciClass ?? 'Unknown';

    const gear = parseGearSlots(ci.gear, enchantCatalog);

    const rawAuras = Array.isArray(ci.auras) ? ci.auras : [];
    const prePullAuras: PrePullAuraFact[] = [];
    for (const a of rawAuras) {
      if (!a || typeof a !== 'object') continue;
      const abilityId = toOptionalPositiveInt(a.ability ?? a.abilityGameID);
      if (abilityId === null) continue;
      prePullAuras.push({
        abilityId,
        name: typeof a.name === 'string' && a.name.length > 0
          ? a.name
          : (abilityMap.get(abilityId) ?? `Aura ${abilityId}`),
        stacks: typeof a.stacks === 'number' ? a.stacks : null,
        sourceId: typeof a.source === 'number' ? a.source : null,
      });
    }

    const castMap = castCountsBySource.get(sourceID);
    const castCounts: AbilityCastCount[] = castMap
      ? [...castMap.entries()]
          .map(([abilityId, v]) => ({ abilityId, name: v.name, count: v.count }))
          .sort((a, b) => (b.count - a.count) || (a.abilityId - b.abilityId))
      : [];

    const consumableCasts = [...(consumableCastsBySource.get(sourceID) ?? [])]
      .sort((a, b) => (a.timestamp - b.timestamp) || (a.abilityId - b.abilityId));

    const deaths = [...(deathsByTarget.get(sourceID) ?? [])]
      .sort((a, b) => a.timestamp - b.timestamp);

    const debuffMap = debuffsTakenByTarget.get(sourceID);
    const debuffsTaken: RaiderDebuffFact[] = debuffMap
      ? [...debuffMap.entries()]
          .map(([abilityId, v]) => ({ abilityId, name: v.name, applications: v.applications }))
          .sort((a, b) => (b.applications - a.applications) || (a.abilityId - b.abilityId))
      : [];

    const derived = deriveRaiderObservations(gear, prePullAuras, deaths);
    if (includeRankings && fightMeta.kill && rankingsAvailable && !dpsParse && !hpsParse) {
      derived.rawFlags.push('UNRANKED_PLAYER');
    }
    const role: 'tank' | 'healer' | 'dps' | null =
      (dpsParse?.role && dpsParse.role !== 'unknown' ? dpsParse.role : null)
      ?? (hpsParse?.role && hpsParse.role !== 'unknown' ? hpsParse.role : null)
      ?? summaryInfo?.role
      ?? null;
    const specName = dpsParse?.specName
      ?? hpsParse?.specName
      ?? summaryInfo?.specName
      ?? resolveCombatantSpecName(ci, className, { talentTreeClassifier: classifier });
    const characterId = dpsParse?.characterId
      ?? hpsParse?.characterId
      ?? rankedCharIdByName.get(name.toLowerCase())
      ?? ciCharId
      ?? null;

    raiders.push({
      sourceID,
      name,
      className,
      specName,
      ...(role ? { role } : {}),
      characterId,
      facts: {
        gear,
        prePullAuras,
        totalCasts: totalCastsBySource.get(sourceID) ?? 0,
        castCounts,
        consumableCasts,
        deaths,
        debuffsTaken,
      },
      derived,
      parse: {
        dps: dpsParse,
        hps: hpsParse,
      },
    });
  }

  raiders.sort((a, b) => (a.sourceID - b.sourceID) || a.name.localeCompare(b.name));

  return {
    schemaVersion: EXTRACTION_SCHEMA_VERSION,
    extractedAt: now(),
    instance: wcl.getInstance(),
    raidNight,
    fight: fightMeta,
    raiders,
    bossDebuffs,
    friendlyBuffs,
    friendlyDebuffs,
    enchantCatalog,
    rankingsAvailable,
    rankingsNote,
    costLedger: ledger.summarize(wcl),
  };
}
