/**
 * Report discovery + night/split selection module (ADR-0002 / Issue #79 T8,
 * hardened by Issue #94 T16).
 *
 * Productionizes the T7 prototype contract (`docs/prototype/t7-discovery-extract.md`):
 *   1. Polls `characterData.character(id).recentReports` for each known raider
 *      in `raiders.json` via `WCLService` (defaulting to the `forever` host).
 *   2. Raid-only filtering (T16): excludes dungeon logs by default — skips zone
 *      `3000` ("Dungeons") during `recentReports` polling, and filters out dungeon
 *      encounter IDs (`10000–19999`, e.g. Stratholme 10329, LBRS/UBRS 10250/10255,
 *      RFD 10129) and 5-man fights unless `--include-dungeons` is set. Official
 *      Forever raid zones are Onyxia's Lair (3001/3004), Hyjal Summit (3002/3005),
 *      Barrow Deeps (3003/3006), and Complete Raids (3500–3503).
 *   3. Unions discovered report codes and fetches lightweight per-report
 *      summaries (`fights`, `rankedCharacters`, metadata) — cached 7d on disk
 *      by WCLService so already-cached reports spend 0 API points.
 *   4. Groups fights by raid night (date) and per-fight `encounterID` — NEVER
 *      `report.zone`, because multi-zone raid nights mislabel all fights under
 *      the first zone entered (T7 finding).
 *   5. Clusters duplicate mirror logs per `(night, encounterID)` using roster
 *      Jaccard similarity >= 0.65 AND wall-clock fight overlap, so same-split
 *      mirrors deduplicate while parallel 20m/10m splits both survive.
 *   6. Picks the most-complete report per split (max pulls for that boss, then
 *      kills, then total report boss fights/kills — allowing guild-less personal
 *      logs to win when they beat guild-tagged coverage).
 *   7. Raider eligibility (T16): computes `eligibleRaiders` from characters that
 *      appear in at least one guild-tagged raid report (default guild ID `835626`
 *      — Best Friends Forever) plus known raiders in `raiders.json`, so downstream
 *      scoring excludes non-guild pug players from personal logs on the review sheet.
 *   8. Supports `--report <code>` manual override bypassing character polling
 *      and split selection while emitting the exact same deterministic JSON
 *      contract to `<stateDir>/discovery.json`.
 */
import type WCLService from '../services/wcl.ts';
import type { RateLimit, WCLInstance } from '../services/wcl.ts';
import { ARTIFACTS, saveJson } from '../state.ts';
import { loadRaiders, sortRaiders } from './raiders.ts';
import type { KnownRaider } from './raiders.ts';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const ONE_HOUR = 3600;
const SEVEN_DAYS = 7 * 24 * 3600;

export const DEFAULT_JACCARD_THRESHOLD = 0.65;
export const DEFAULT_CLOCK_SKEW_MS = 15 * 60 * 1000; // 15 minutes
export const DEFAULT_TZ_OFFSET_HOURS = -5; // US Eastern standard raid-night boundary
export const DEFAULT_RECENT_REPORTS_LIMIT = 20;
/** Canonical WCL guild ID for Best Friends Forever on WoW Forever (Issue #94 / T16). */
export const DEFAULT_GUILD_ID = 835626;

/** Allowed WoW Forever raid zone IDs (Onyxia 3001/3004, Hyjal 3002/3005, Barrow Deeps 3003/3006, Complete Raids 3500–3503). */
export const FOREVER_RAID_ZONE_IDS: ReadonlySet<number> = new Set([
  3001, 3002, 3003, 3004, 3005, 3006,
  3500, 3501, 3502, 3503,
]);

/** Explicitly excluded WoW Forever dungeon zone IDs (`3000` = Dungeons). */
export const FOREVER_DUNGEON_ZONE_IDS: ReadonlySet<number> = new Set([3000]);

/** Known WoW Forever Phase 1 raid encounterID -> zone name mapping (fallback when report.zone is multi-zone). */
const FOREVER_ENCOUNTER_ZONES: Record<number, string> = {
  251084: "Onyxia's Lair",
  3337: 'Hyjal Summit',
  3338: 'Hyjal Summit',
  3339: 'Hyjal Summit',
  3340: 'Hyjal Summit',
  3341: 'Hyjal Summit',
  3342: 'Hyjal Summit',
  3343: 'Hyjal Summit',
  3344: 'Hyjal Summit',
  3345: 'Hyjal Summit',
  3346: 'Hyjal Summit',
  3484: 'Barrow Deeps',
  3489: 'Barrow Deeps',
};

/** Whether a WCL zone header identifies dungeon content (`3000` / "Dungeons"). */
export function isDungeonZone(zone?: { id?: number | null; name?: string | null } | null): boolean {
  if (!zone) return false;
  if (typeof zone.id === 'number' && FOREVER_DUNGEON_ZONE_IDS.has(zone.id)) return true;
  if (typeof zone.name === 'string' && /^\s*dungeons\s*$/i.test(zone.name)) return true;
  return false;
}

/** Whether an encounterID is a known WoW Forever raid boss encounter. */
export function isKnownForeverRaidEncounter(
  encounterID: number,
  customMap?: Record<number, string>,
): boolean {
  if (customMap && encounterID in customMap) return true;
  if (encounterID in FOREVER_ENCOUNTER_ZONES) return true;
  if (encounterID >= 3330 && encounterID <= 3360) return true; // Hyjal Summit band
  if (encounterID >= 3480 && encounterID <= 3510) return true; // Barrow Deeps band
  return false;
}

/**
 * Determine whether a fight is a dungeon encounter that should be excluded from
 * raid-only discovery & extraction (T16 / Issue #94).
 */
export function isDungeonFight(
  encounterID: number,
  options: {
    reportZone?: { id?: number | null; name?: string | null } | null;
    fightSize?: number | null;
    customEncounterZones?: Record<number, string>;
  } = {},
): boolean {
  if (encounterID <= 0) return false;
  if (isKnownForeverRaidEncounter(encounterID, options.customEncounterZones)) return false;
  if (encounterID >= 10000 && encounterID < 20000) return true;
  if (options.fightSize === 5) return true;
  if (isDungeonZone(options.reportZone)) return true;
  if (typeof options.reportZone?.id === 'number' && !FOREVER_RAID_ZONE_IDS.has(options.reportZone.id)) {
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// GraphQL Queries (reuse WCLService rateLimitData + disk cache)
// ---------------------------------------------------------------------------

const RATE_LIMIT_FIELD = 'rateLimitData { pointsSpentThisHour limitPerHour pointsResetIn databasePointsSpentThisHour databaseLimitPerHour }';

export const CHARACTER_RECENT_REPORTS_QUERY = /* GraphQL */ `
  query CharacterRecentReports($id: Int!, $limit: Int!) {
    characterData {
      character(id: $id) {
        id
        name
        classID
        server { id name slug }
        recentReports(limit: $limit) {
          data {
            code
            title
            startTime
            endTime
            zone { id name }
            guild { id name }
            owner { name }
          }
        }
      }
    }
    ${RATE_LIMIT_FIELD}
  }
`;

export const REPORT_SUMMARY_QUERY = /* GraphQL */ `
  query ReportDiscoverySummary($code: String!) {
    reportData {
      report(code: $code) {
        code
        title
        startTime
        endTime
        zone { id name }
        guild { id name }
        owner { name }
        rankedCharacters { id name classID }
        fights(killType: All) {
          id
          name
          encounterID
          kill
          difficulty
          size
          startTime
          endTime
          bossPercentage
          fightPercentage
        }
      }
    }
    ${RATE_LIMIT_FIELD}
  }
`;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface RawReportFight {
  id: number;
  name: string;
  encounterID: number;
  kill: boolean;
  difficulty?: number | null;
  size?: number | null;
  startTime: number;
  endTime: number;
  bossPercentage?: number | null;
  fightPercentage?: number | null;
}

export interface RawReportSummary {
  code: string;
  title: string;
  startTime: number;
  endTime: number;
  zone?: { id?: number; name?: string } | null;
  guild?: { id?: number; name?: string } | null;
  owner?: { name?: string } | null;
  rankedCharacters?: Array<{ id: number; name?: string; classID?: number }> | null;
  fights?: RawReportFight[] | null;
}

export interface ReportMeta {
  code: string;
  title: string;
  night: string;
  startTime: number;
  endTime: number;
  reportZoneId: number | null;
  reportZone: string | null;
  owner: string | null;
  guildId: number | null;
  guild: string | null;
  isGuildReport: boolean;
  characterCount: number;
  bossFightCount: number;
  bossKillCount: number;
  discoveredBy: number[];
}

export interface EligibleRaiderEntry {
  id: number | null;
  name: string;
  source: 'seed' | 'guild-report' | 'both';
}

export interface CompletenessScore {
  /** Number of pulls for this encounter in this report (primary ranker). */
  pulls: number;
  /** Number of kills for this encounter in this report (secondary ranker). */
  kills: number;
  /** Total boss fights across the whole report (tie-breaker for fuller logs). */
  reportBossFights: number;
  /** Total boss kills across the whole report (tie-breaker — lets personal logs beat incomplete guild logs). */
  reportBossKills: number;
  /** Whether the report is guild-tagged (late tie-breaker only). */
  isGuildReport: boolean;
  /** Composite numeric score preserving the exact ranking order. */
  score: number;
}

export interface BossCandidateSummary {
  reportCode: string;
  owner: string | null;
  guild: string | null;
  fightIds: number[];
  killFightIds: number[];
  completeness: CompletenessScore;
}

export interface BossSplitSelection {
  splitIndex: number;
  reportCode: string;
  reportTitle: string;
  owner: string | null;
  guild: string | null;
  fightIds: number[];
  killFightIds: number[];
  bestBossPercentage: number | null;
  wallStartTime: number;
  wallEndTime: number;
  completeness: CompletenessScore;
  duplicateCount: number;
  candidates: BossCandidateSummary[];
}

export interface BossSelection {
  encounterID: number;
  bossName: string;
  zoneName: string;
  splitCount: number;
  splits: BossSplitSelection[];
}

export interface NightSelection {
  night: string;
  bossCount: number;
  bosses: BossSelection[];
}

export interface DiscoverySelection {
  version: 1;
  mode: 'union' | 'manual';
  instance: WCLInstance;
  overrideReportCode?: string;
  nightFilter?: string;
  includeDungeons: boolean;
  guildId: number | null;
  seedRaiders: KnownRaider[];
  eligibleRaiders: EligibleRaiderEntry[];
  excludedDungeonReports: string[];
  discoveredReportCodes: string[];
  reports: Record<string, ReportMeta>;
  nights: NightSelection[];
  rateLimit: RateLimit | null;
}

export interface SelectionOptions {
  /** Minimum roster Jaccard similarity to treat two reports on the same boss/night as mirrors (default 0.65). */
  jaccardThreshold?: number;
  /** Maximum start-time skew (ms) when wall-clock intervals do not directly overlap (default 15m). */
  maxClockSkewMs?: number;
  /** Raid-night timezone offset in hours from UTC (default -5 = US Eastern). */
  tzOffsetHours?: number;
  /** Optional filter to restrict output to a single raid night (`YYYY-MM-DD`). */
  night?: string;
  /** Include dungeon logs/encounters (default false: raid-only per Issue #94 T16). */
  includeDungeons?: boolean;
  /** Target WCL guild ID for raider eligibility (e.g. 835626; null = any guild-tagged report). */
  guildId?: number | null;
  /** Optional encounterID -> zone name overrides. */
  encounterZones?: Record<number, string>;
  /** Optional map of reportCode -> raider IDs who discovered it. */
  discoveredByMap?: Record<string, number[]>;
  /** Report codes already skipped as dungeons before fetching summaries. */
  preExcludedDungeonReports?: string[];
  /** Mode marker ('union' or 'manual'). */
  mode?: 'union' | 'manual';
  /** WCL instance label recorded in the artifact. */
  instance?: WCLInstance;
  /** Manual override report code if mode === 'manual'. */
  overrideReportCode?: string;
  /** Seed raiders recorded in the artifact. */
  seedRaiders?: KnownRaider[];
  /** Last observed WCL rate limit snapshot. */
  rateLimit?: RateLimit | null;
}

export interface DiscoverReportsOptions {
  /** State directory where `raiders.json` is read and `discovery.json` is written. */
  stateDir?: string;
  /** Explicit raiders list (overrides reading `raiders.json`). */
  raiders?: KnownRaider[];
  /** Manual override: target a single report code, bypassing character polling & selection. */
  reportCode?: string;
  /** Optional raid night filter (`YYYY-MM-DD`). */
  night?: string;
  /** Include dungeon logs/encounters (default false: raid-only per Issue #94 T16). */
  includeDungeons?: boolean;
  /** Target guild ID for raider eligibility (default: env WCL_GUILD_ID or 835626; pass null for any guild). */
  guildId?: number | null;
  /** Max `recentReports` per character (default 20). */
  recentReportsLimit?: number;
  /** Roster Jaccard threshold for split clustering (default 0.65). */
  jaccardThreshold?: number;
  /** Raid-night timezone offset hours from UTC (default -5). */
  tzOffsetHours?: number;
  /** Persist selection artifact to `<stateDir>/discovery.json` (default true when stateDir is set). */
  save?: boolean;
  /** Force fresh WCL queries bypassing disk cache (default false). */
  useCache?: boolean;
}

// ---------------------------------------------------------------------------
// Pure Helpers (deterministic, unit-tested without network)
// ---------------------------------------------------------------------------

/**
 * Map a UTC epoch timestamp (ms) to a raid-night date string (`YYYY-MM-DD`).
 * Local times before 06:00 belong to the previous evening's raid night so a
 * raid crossing midnight stays in one bucket.
 */
export function toRaidNight(epochMs: number, tzOffsetHours = DEFAULT_TZ_OFFSET_HOURS): string {
  const shifted = new Date(epochMs + tzOffsetHours * 3600 * 1000);
  if (shifted.getUTCHours() < 6) {
    shifted.setUTCDate(shifted.getUTCDate() - 1);
  }
  return shifted.toISOString().slice(0, 10);
}

/** Jaccard similarity |A ∩ B| / |A ∪ B| of two character ID sets. */
export function rosterJaccard(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 && b.length === 0) return 0;
  const setA = new Set(a);
  const setB = new Set(b);
  let intersection = 0;
  for (const id of setA) {
    if (setB.has(id)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

interface BossReportEntry {
  reportCode: string;
  reportTitle: string;
  owner: string | null;
  guild: string | null;
  characterIds: number[];
  encounterID: number;
  bossName: string;
  zoneName: string;
  fightIds: number[];
  killFightIds: number[];
  bestBossPercentage: number | null;
  wallIntervals: Array<{ start: number; end: number }>;
  wallStartTime: number;
  wallEndTime: number;
  completeness: CompletenessScore;
}

/**
 * Determine whether two entries for the same `(night, encounterID)` overlap in
 * wall-clock time (either any individual pull intervals overlap, or their boss
 * pull blocks overlap / start within `maxClockSkewMs`).
 */
export function wallClockOverlap(
  a: Pick<BossReportEntry, 'wallStartTime' | 'wallEndTime' | 'wallIntervals'>,
  b: Pick<BossReportEntry, 'wallStartTime' | 'wallEndTime' | 'wallIntervals'>,
  maxClockSkewMs = DEFAULT_CLOCK_SKEW_MS,
): boolean {
  for (const ia of a.wallIntervals) {
    for (const ib of b.wallIntervals) {
      if (Math.min(ia.end, ib.end) >= Math.max(ia.start, ib.start)) return true;
    }
  }
  const blockOverlap = Math.min(a.wallEndTime, b.wallEndTime) >= Math.max(a.wallStartTime, b.wallStartTime);
  if (blockOverlap) return true;
  return Math.abs(a.wallStartTime - b.wallStartTime) <= maxClockSkewMs;
}

/**
 * Compute a structured completeness score for a candidate report on one boss.
 * Ordering priority:
 *   1. pulls for this boss (higher wins)
 *   2. kills for this boss (higher wins)
 *   3. total boss fights in the report (higher wins — lets fuller personal logs beat guild logs)
 *   4. total boss kills in the report (higher wins)
 *   5. guild-tagged report (tie-breaker only when all coverage counts match)
 */
export function computeCompleteness(params: {
  pulls: number;
  kills: number;
  reportBossFights: number;
  reportBossKills: number;
  isGuildReport: boolean;
}): CompletenessScore {
  const { pulls, kills, reportBossFights, reportBossKills, isGuildReport } = params;
  // Monotonic composite score matching compareCompleteness lexicographic order
  // (safe for realistic raid counts < 1000 fights/report).
  const score =
    pulls * 1_000_000_000 +
    kills * 10_000_000 +
    reportBossFights * 10_000 +
    reportBossKills * 10 +
    (isGuildReport ? 1 : 0);
  return { pulls, kills, reportBossFights, reportBossKills, isGuildReport, score };
}

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareEntries(a: BossReportEntry, b: BossReportEntry): number {
  const ca = a.completeness;
  const cb = b.completeness;
  if (cb.pulls !== ca.pulls) return cb.pulls - ca.pulls;
  if (cb.kills !== ca.kills) return cb.kills - ca.kills;
  if (cb.reportBossFights !== ca.reportBossFights) return cb.reportBossFights - ca.reportBossFights;
  if (cb.reportBossKills !== ca.reportBossKills) return cb.reportBossKills - ca.reportBossKills;
  if (cb.isGuildReport !== ca.isGuildReport) return cb.isGuildReport ? 1 : -1;
  return compareAscii(a.reportCode, b.reportCode);
}

function inferZoneName(
  encounterID: number,
  reportZoneName: string | null,
  customMap?: Record<number, string>,
): string {
  if (customMap && customMap[encounterID]) return customMap[encounterID];
  if (FOREVER_ENCOUNTER_ZONES[encounterID]) return FOREVER_ENCOUNTER_ZONES[encounterID];
  if (encounterID >= 3330 && encounterID <= 3360) return 'Hyjal Summit';
  if (encounterID >= 3480 && encounterID <= 3510) return 'Barrow Deeps';
  return reportZoneName || 'Unknown';
}

/**
 * Pure, deterministic discovery selection engine.
 *
 * Takes raw report summaries (from WCL or unit-test fixtures) and produces the
 * canonical `DiscoverySelection` grouped by raid night -> per-fight encounterID
 * -> split clusters -> winning most-complete report per split.
 */
export function buildDiscoverySelection(
  rawReports: readonly RawReportSummary[],
  options: SelectionOptions = {},
): DiscoverySelection {
  const jaccardThreshold = options.jaccardThreshold ?? DEFAULT_JACCARD_THRESHOLD;
  const maxClockSkewMs = options.maxClockSkewMs ?? DEFAULT_CLOCK_SKEW_MS;
  const tzOffsetHours = options.tzOffsetHours ?? DEFAULT_TZ_OFFSET_HOURS;
  const includeDungeons = options.includeDungeons ?? false;
  const guildIdFilter = options.guildId ?? null;
  const mode = options.mode ?? 'union';
  const instance = options.instance ?? 'forever';
  const discoveredByMap = options.discoveredByMap ?? {};
  const excludedDungeonSet = new Set<string>(options.preExcludedDungeonReports ?? []);

  // Deduplicate input reports by code deterministically.
  const uniqueByCode = new Map<string, RawReportSummary>();
  for (const rep of rawReports) {
    if (rep && rep.code && !uniqueByCode.has(rep.code)) {
      uniqueByCode.set(rep.code, rep);
    }
  }
  const sortedReports = [...uniqueByCode.values()].sort((a, b) => compareAscii(a.code, b.code));

  const reportsMeta: Record<string, ReportMeta> = {};
  const includedCodes: string[] = [];
  const eligibleByKey = new Map<string, EligibleRaiderEntry>();
  const registerEligible = (id: number | null, name: string | undefined, src: 'seed' | 'guild-report') => {
    const cleanName = (name ?? '').trim();
    if (!cleanName && id === null) return;
    const key = cleanName ? cleanName.toLowerCase() : `id:${id}`;
    const prev = eligibleByKey.get(key);
    if (!prev) {
      eligibleByKey.set(key, { id, name: cleanName || `Char${id}`, source: src });
    } else {
      eligibleByKey.set(key, {
        id: prev.id ?? id,
        name: prev.name || cleanName,
        source: prev.source === src ? src : 'both',
      });
    }
  };
  for (const r of options.seedRaiders ?? []) {
    registerEligible(r.id ?? null, r.name, 'seed');
  }

  // Key: `${night}::${encounterID}`
  const grouped = new Map<string, { night: string; encounterID: number; bossName: string; zoneName: string; entries: BossReportEntry[] }>();

  for (const rep of sortedReports) {
    const night = toRaidNight(rep.startTime, tzOffsetHours);
    const allFights = rep.fights ?? [];
    const allBossFights = allFights.filter(f => f.encounterID > 0);
    const bossFights = includeDungeons
      ? allBossFights
      : allBossFights.filter(f => !isDungeonFight(f.encounterID, {
        reportZone: rep.zone,
        fightSize: f.size,
        customEncounterZones: options.encounterZones,
      }));

    if (!includeDungeons && (
      (allBossFights.length > 0 && bossFights.length === 0) ||
      (allBossFights.length === 0 && isDungeonZone(rep.zone))
    )) {
      excludedDungeonSet.add(rep.code);
      continue;
    }

    const bossKills = bossFights.filter(f => f.kill);
    const charIds = Array.from(new Set((rep.rankedCharacters ?? []).map(c => c.id))).sort((a, b) => a - b);
    const reportZoneId = typeof rep.zone?.id === 'number' ? rep.zone.id : null;
    const reportZone = rep.zone?.name ?? null;
    const owner = rep.owner?.name ?? null;
    const repGuildId = typeof rep.guild?.id === 'number' ? rep.guild.id : null;
    const guild = rep.guild?.name ?? null;
    const isTargetGuildReport = guildIdFilter !== null
      ? repGuildId === guildIdFilter
      : Boolean(repGuildId !== null || guild);

    if (isTargetGuildReport && bossFights.length > 0) {
      for (const ch of rep.rankedCharacters ?? []) {
        registerEligible(ch.id, ch.name, 'guild-report');
      }
    }

    includedCodes.push(rep.code);
    reportsMeta[rep.code] = {
      code: rep.code,
      title: rep.title,
      night,
      startTime: rep.startTime,
      endTime: rep.endTime,
      reportZoneId,
      reportZone,
      owner,
      guildId: repGuildId,
      guild,
      isGuildReport: isTargetGuildReport,
      characterCount: charIds.length,
      bossFightCount: bossFights.length,
      bossKillCount: bossKills.length,
      discoveredBy: [...(discoveredByMap[rep.code] ?? [])].sort((a, b) => a - b),
    };

    if (options.night && night !== options.night) continue;

    // Group fights inside this report strictly by per-fight encounterID (NEVER report.zone).
    const perBoss = new Map<number, RawReportFight[]>();
    for (const f of bossFights) {
      const list = perBoss.get(f.encounterID);
      if (list) list.push(f);
      else perBoss.set(f.encounterID, [f]);
    }

    for (const [encounterID, fights] of perBoss) {
      const sortedFights = [...fights].sort((a, b) => a.id - b.id);
      const fightIds = sortedFights.map(f => f.id);
      const killFightIds = sortedFights.filter(f => f.kill).map(f => f.id);
      const wallIntervals = sortedFights.map(f => ({
        start: rep.startTime + f.startTime,
        end: rep.startTime + f.endTime,
      }));
      const wallStartTime = Math.min(...wallIntervals.map(w => w.start));
      const wallEndTime = Math.max(...wallIntervals.map(w => w.end));

      let bestBossPercentage: number | null = null;
      if (killFightIds.length > 0) {
        bestBossPercentage = 0;
      } else {
        for (const f of sortedFights) {
          if (typeof f.bossPercentage === 'number') {
            bestBossPercentage = bestBossPercentage === null
              ? f.bossPercentage
              : Math.min(bestBossPercentage, f.bossPercentage);
          }
        }
      }

      const bossName = sortedFights[0].name;
      const zoneName = inferZoneName(encounterID, reportZone, options.encounterZones);
      const completeness = computeCompleteness({
        pulls: sortedFights.length,
        kills: killFightIds.length,
        reportBossFights: bossFights.length,
        reportBossKills: bossKills.length,
        isGuildReport: isTargetGuildReport,
      });

      const entry: BossReportEntry = {
        reportCode: rep.code,
        reportTitle: rep.title,
        owner,
        guild,
        characterIds: charIds,
        encounterID,
        bossName,
        zoneName,
        fightIds,
        killFightIds,
        bestBossPercentage,
        wallIntervals,
        wallStartTime,
        wallEndTime,
        completeness,
      };

      const key = `${night}::${encounterID}`;
      let bucket = grouped.get(key);
      if (!bucket) {
        bucket = { night, encounterID, bossName, zoneName, entries: [] };
        grouped.set(key, bucket);
      }
      bucket.entries.push(entry);
    }
  }

  // Build per-night -> per-boss -> per-split selections.
  const nightsMap = new Map<string, BossSelection[]>();

  for (const bucket of grouped.values()) {
    // Deterministic pre-sort before clustering so cluster assignment is invariant to input order.
    const entries = [...bucket.entries].sort((a, b) =>
      (a.wallStartTime - b.wallStartTime) || compareAscii(a.reportCode, b.reportCode),
    );

    const clusters: BossReportEntry[][] = [];
    for (const entry of entries) {
      let assigned: BossReportEntry[] | null = null;
      for (const cluster of clusters) {
        const matchesCluster = cluster.some(member => {
          const overlap = wallClockOverlap(entry, member, maxClockSkewMs);
          if (!overlap) return false;
          // If both reports have rankedCharacters, require roster Jaccard >= threshold.
          if (entry.characterIds.length > 0 && member.characterIds.length > 0) {
            return rosterJaccard(entry.characterIds, member.characterIds) >= jaccardThreshold;
          }
          return false;
        });
        if (matchesCluster) {
          assigned = cluster;
          break;
        }
      }
      if (assigned) assigned.push(entry);
      else clusters.push([entry]);
    }

    // Rank candidates inside each split cluster and sort splits deterministically.
    const splitSelections: BossSplitSelection[] = clusters
      .map(cluster => {
        const ranked = [...cluster].sort(compareEntries);
        const winner = ranked[0];
        return {
          splitIndex: 0, // assigned after sorting splits
          reportCode: winner.reportCode,
          reportTitle: winner.reportTitle,
          owner: winner.owner,
          guild: winner.guild,
          fightIds: winner.fightIds,
          killFightIds: winner.killFightIds,
          bestBossPercentage: winner.bestBossPercentage,
          wallStartTime: winner.wallStartTime,
          wallEndTime: winner.wallEndTime,
          completeness: winner.completeness,
          duplicateCount: ranked.length,
          candidates: ranked.map(c => ({
            reportCode: c.reportCode,
            owner: c.owner,
            guild: c.guild,
            fightIds: c.fightIds,
            killFightIds: c.killFightIds,
            completeness: c.completeness,
          })),
        };
      })
      .sort((a, b) => (a.wallStartTime - b.wallStartTime) || compareAscii(a.reportCode, b.reportCode))
      .map((split, idx) => ({ ...split, splitIndex: idx + 1 }));

    const bossSelection: BossSelection = {
      encounterID: bucket.encounterID,
      bossName: bucket.bossName,
      zoneName: bucket.zoneName,
      splitCount: splitSelections.length,
      splits: splitSelections,
    };

    const nightBosses = nightsMap.get(bucket.night);
    if (nightBosses) nightBosses.push(bossSelection);
    else nightsMap.set(bucket.night, [bossSelection]);
  }

  const nights: NightSelection[] = [...nightsMap.entries()]
    .sort((a, b) => compareAscii(b[0], a[0])) // newest raid night first
    .map(([night, bosses]) => {
      const sortedBosses = [...bosses].sort((a, b) => a.encounterID - b.encounterID);
      return { night, bossCount: sortedBosses.length, bosses: sortedBosses };
    });

  const eligibleRaiders = [...eligibleByKey.values()].sort((a, b) =>
    compareAscii(a.name.toLowerCase(), b.name.toLowerCase()) || ((a.id ?? 0) - (b.id ?? 0)),
  );

  const selection: DiscoverySelection = {
    version: 1,
    mode,
    instance,
    ...(options.overrideReportCode ? { overrideReportCode: options.overrideReportCode } : {}),
    ...(options.night ? { nightFilter: options.night } : {}),
    includeDungeons,
    guildId: guildIdFilter,
    seedRaiders: sortRaiders(options.seedRaiders ?? []),
    eligibleRaiders,
    excludedDungeonReports: [...excludedDungeonSet].sort(compareAscii),
    discoveredReportCodes: includedCodes.sort(compareAscii),
    reports: reportsMeta,
    nights,
    rateLimit: options.rateLimit ?? null,
  };

  return selection;
}

// ---------------------------------------------------------------------------
// Async WCL Orchestrator (reuses WCLService cache & DB-point rate limiting)
// ---------------------------------------------------------------------------

/**
 * Run report discovery + night/split selection using an existing `WCLService`.
 *
 * - Normal mode (`mode: 'union'`): loads known raiders from `<stateDir>/raiders.json`
 *   (or `options.raiders`), polls `character.recentReports` for each (cached 1h),
 *   unions all report codes, fetches per-report summaries (cached 7d), and runs
 *   deterministic night/encounter/split selection.
 * - Manual override (`options.reportCode`): skips `character.recentReports`
 *   entirely (0 DB points), fetches only the specified report summary, and emits
 *   the same `DiscoverySelection` contract with `mode: 'manual'`.
 */
export async function discoverReports(
  wcl: WCLService,
  options: DiscoverReportsOptions = {},
): Promise<DiscoverySelection> {
  const useCache = options.useCache ?? true;
  const includeDungeons = options.includeDungeons ?? false;
  const recentLimit = options.recentReportsLimit ?? DEFAULT_RECENT_REPORTS_LIMIT;
  const shouldSave = options.save ?? Boolean(options.stateDir);
  const instance = wcl.getInstance();

  let guildId: number | null;
  if (options.guildId !== undefined) {
    guildId = options.guildId;
  } else if (process.env.WCL_GUILD_ID && /^\d+$/.test(process.env.WCL_GUILD_ID.trim())) {
    guildId = Number(process.env.WCL_GUILD_ID.trim());
  } else {
    guildId = DEFAULT_GUILD_ID;
  }

  const discoveredByMap: Record<string, number[]> = {};
  const reportCodes = new Set<string>();
  const preExcludedDungeonReports = new Set<string>();
  let seedRaiders: KnownRaider[] = [];
  let mode: 'union' | 'manual' = 'union';

  if (options.reportCode) {
    mode = 'manual';
    const code = options.reportCode.trim();
    if (!code) throw new Error('--report code must be non-empty');
    reportCodes.add(code);
    if (options.raiders) {
      seedRaiders = sortRaiders(options.raiders);
    } else if (options.stateDir) {
      seedRaiders = loadRaiders(options.stateDir, { persistSeed: false });
    }
  } else {
    seedRaiders = options.raiders
      ? sortRaiders(options.raiders)
      : (options.stateDir ? loadRaiders(options.stateDir, { persistSeed: true }) : []);

    const pollableRaiders = seedRaiders.filter(
      (r): r is KnownRaider & { id: number } => typeof r.id === 'number' && Number.isInteger(r.id) && r.id > 0,
    );

    if (pollableRaiders.length === 0) {
      throw new Error('no known raiders with a WCL character id configured — add one with `raiders add --id <id> --name <name>` or pass `--report <code>`');
    }

    for (const raider of pollableRaiders) {
      const data = await wcl.executeQuery(
        CHARACTER_RECENT_REPORTS_QUERY,
        { id: raider.id, limit: recentLimit },
        { useCache, cacheTtlSeconds: ONE_HOUR },
      );
      const recent: Array<{ code?: string; zone?: { id?: number; name?: string } | null }> =
        data?.characterData?.character?.recentReports?.data ?? [];
      for (const r of recent) {
        if (!r?.code) continue;
        // Skip pure dungeon reports (zone 3000 / "Dungeons") before spending summary API points.
        if (!includeDungeons && isDungeonZone(r.zone)) {
          preExcludedDungeonReports.add(r.code);
          continue;
        }
        reportCodes.add(r.code);
        const list = discoveredByMap[r.code] ?? [];
        if (!list.includes(raider.id)) list.push(raider.id);
        discoveredByMap[r.code] = list;
      }
    }
  }

  const sortedCodes = [...reportCodes].sort(compareAscii);
  const summaries: RawReportSummary[] = [];

  for (const code of sortedCodes) {
    const data = await wcl.executeQuery(
      REPORT_SUMMARY_QUERY,
      { code },
      { useCache, cacheTtlSeconds: SEVEN_DAYS },
    );
    const rep = data?.reportData?.report as RawReportSummary | null | undefined;
    if (rep && rep.code) {
      summaries.push(rep);
    } else if (mode === 'manual') {
      throw new Error(`report ${code} not found on ${wcl.getHost()}`);
    }
  }

  const selection = buildDiscoverySelection(summaries, {
    mode,
    instance,
    includeDungeons,
    guildId,
    preExcludedDungeonReports: [...preExcludedDungeonReports],
    overrideReportCode: options.reportCode?.trim() || undefined,
    night: options.night,
    jaccardThreshold: options.jaccardThreshold,
    tzOffsetHours: options.tzOffsetHours,
    discoveredByMap,
    seedRaiders,
    rateLimit: wcl.getRateLimit(),
  });

  if (shouldSave && options.stateDir) {
    saveJson(options.stateDir, ARTIFACTS.discovery, selection);
  }

  return selection;
}
