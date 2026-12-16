/**
 * Batch extraction runner: `discovery.json` -> `extractFight` -> append-only
 * `snapshot-store` (ADR-0002 / Issue #89 T13).
 *
 * Connects T8 (`discover` -> `discovery.json`) to T9 (`extractFight` +
 * `appendSnapshots`) so the full ADR-0002 pipeline runs end-to-end from CLI:
 *   `discover` -> `extract` -> `improve`
 *
 * Key properties:
 *   - Reads `<stateDir>/discovery.json` (or resolves a single `--report <code>`
 *     via `discoverReports` if `discovery.json` is absent/doesn't contain it).
 *   - Idempotent at two layers:
 *       1. Pre-flight check against `readSnapshots` skips already-extracted
 *          `(raidNight, reportCode, fightId)` fights with 0 WCL calls unless
 *          `force: true`.
 *       2. `appendSnapshots` skips any existing deterministic `snapshotId`.
 *   - Supports `--night`, `--report`, `--fight`, `--boss`, `--all-pulls`, and
 *     `--dry-run` (prints planned targets without hitting WCL extract queries).
 *   - Reports per-fight progress and cumulative WCL app/DB point costs.
 */
import fs from 'node:fs';

import type WCLService from '../services/wcl.ts';
import type { RateLimit } from '../services/wcl.ts';
import { ARTIFACTS, artifactPath } from '../state.ts';
import { discoverReports, isDungeonFight, isDungeonZone } from './discovery.ts';
import type { DiscoverySelection } from './discovery.ts';
import { extractFight } from './extract.ts';
import { TalentTreeSpecClassifier } from './talent-tree.ts';
import {
  appendSnapshots,
  buildSnapshotsFromExtraction,
  readSnapshots,
} from './snapshot-store.ts';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ExtractionTarget {
  raidNight: string;
  encounterId: number;
  bossName: string;
  zoneName: string;
  splitIndex: number;
  reportCode: string;
  fightId: number;
  isKill: boolean;
}

export interface PlanExtractionOptions {
  night?: string;
  reportCode?: string;
  fightId?: number;
  boss?: string;
  /** Extract every pull in `split.fightIds` (default false: kill fight(s), or last pull when 0 kills). */
  allPulls?: boolean;
  /** Include dungeon fights (zone 3000 / dungeon encounter IDs); default false (raid-only per T16 / Issue #94). */
  includeDungeons?: boolean;
}

export interface RunExtractionOptions extends PlanExtractionOptions {
  stateDir: string;
  /** Optional pre-loaded discovery selection (overrides reading `<stateDir>/discovery.json`). */
  selection?: DiscoverySelection;
  /** Preview targets without calling `extractFight` or appending snapshots. */
  dryRun?: boolean;
  /** Re-run extraction even when snapshots already exist for `(night, reportCode, fightId)`. */
  force?: boolean;
  /** Use WCLService disk cache (default true). */
  useCache?: boolean;
  /** Include per-fight report.rankings for kills (default true). */
  includeRankings?: boolean;
  /** Populate ilvl-bracket parses via batched character.encounterRankings(byBracket:true) on kills (default true). */
  includeBracketParses?: boolean;
  /** Optional logger (defaults to console.log). */
  log?: (msg: string) => void;
}

export interface FightRunOutcome {
  target: ExtractionTarget;
  status: 'extracted' | 'skipped' | 'dry-run';
  raiderCount: number;
  snapshotsWritten: number;
  snapshotsSkipped: number;
  appPointsDelta: number;
  dbPointsDelta: number;
}

export interface ExtractionRunSummary {
  dryRun: boolean;
  targets: ExtractionTarget[];
  outcomes: FightRunOutcome[];
  extractedFights: number;
  skippedFights: number;
  snapshotsWritten: number;
  snapshotsSkipped: number;
  totalAppPointsDelta: number;
  totalDbPointsDelta: number;
  rateLimit: RateLimit | null;
}

// ---------------------------------------------------------------------------
// Pure target planner
// ---------------------------------------------------------------------------

function matchesBossFilter(bossName: string, encounterId: number, bossFilter?: string): boolean {
  if (!bossFilter) return true;
  const trimmed = bossFilter.trim();
  if (!trimmed) return true;
  if (/^\d+$/.test(trimmed)) {
    return encounterId === Number(trimmed);
  }
  return bossName.toLowerCase().includes(trimmed.toLowerCase());
}

/**
 * Expand a `DiscoverySelection` into an ordered, deduplicated list of
 * `(raidNight, reportCode, fightId)` extraction targets.
 *
 * By default (`allPulls: false`), selects each split's kill fight(s) when
 * kills exist, or the final pull when a progression boss has 0 kills.
 */
export function planExtractionTargets(
  selection: DiscoverySelection,
  options: PlanExtractionOptions = {},
): ExtractionTarget[] {
  const { night, reportCode, fightId, boss, allPulls = false, includeDungeons = false } = options;
  const targets: ExtractionTarget[] = [];
  const seen = new Set<string>();

  for (const nightEntry of selection.nights) {
    if (night && nightEntry.night !== night) continue;
    for (const bossEntry of nightEntry.bosses) {
      if (
        !includeDungeons &&
        (isDungeonZone({ name: bossEntry.zoneName }) ||
          isDungeonFight(bossEntry.encounterID, { reportZone: { name: bossEntry.zoneName } }))
      ) {
        continue;
      }
      if (!matchesBossFilter(bossEntry.bossName, bossEntry.encounterID, boss)) continue;
      for (const split of bossEntry.splits) {
        if (reportCode && split.reportCode !== reportCode) continue;

        let chosenFightIds: number[];
        if (fightId !== undefined) {
          chosenFightIds = split.fightIds.includes(fightId) ? [fightId] : [];
        } else if (allPulls) {
          chosenFightIds = [...split.fightIds];
        } else if (split.killFightIds.length > 0) {
          chosenFightIds = [...split.killFightIds];
        } else if (split.fightIds.length > 0) {
          // Wipe-only progression boss: extract the final pull for gear/consumables/deaths.
          chosenFightIds = [split.fightIds[split.fightIds.length - 1]];
        } else {
          chosenFightIds = [];
        }

        const killSet = new Set(split.killFightIds);
        for (const fid of chosenFightIds) {
          const dedupKey = `${nightEntry.night}|${split.reportCode}|${fid}`;
          if (seen.has(dedupKey)) continue;
          seen.add(dedupKey);
          targets.push({
            raidNight: nightEntry.night,
            encounterId: bossEntry.encounterID,
            bossName: bossEntry.bossName,
            zoneName: bossEntry.zoneName,
            splitIndex: split.splitIndex,
            reportCode: split.reportCode,
            fightId: fid,
            isKill: killSet.has(fid),
          });
        }
      }
    }
  }

  return targets;
}

// ---------------------------------------------------------------------------
// Orchestrator
// ---------------------------------------------------------------------------

function loadDiscoveryArtifact(stateDir: string): DiscoverySelection | null {
  const file = artifactPath(stateDir, ARTIFACTS.discovery);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8')) as DiscoverySelection;
}

/**
 * Execute `discovery.json` -> `extractFight` -> `appendSnapshots` for all
 * matching fights, reporting progress and WCL rate-limit usage.
 */
export async function runExtractionFromDiscovery(
  wcl: WCLService,
  options: RunExtractionOptions,
): Promise<ExtractionRunSummary> {
  const {
    stateDir,
    night,
    reportCode,
    fightId,
    boss,
    allPulls = false,
    includeDungeons = false,
    dryRun = false,
    force = false,
    useCache = true,
    includeRankings = true,
    includeBracketParses = true,
    log = (msg) => console.log(msg),
  } = options;

  let selection = options.selection ?? loadDiscoveryArtifact(stateDir);

  // If --report <code> is passed and either discovery.json is missing or does
  // not include that report, run single-report manual discovery (0 DB pts).
  if (reportCode && (!selection || !selection.discoveredReportCodes.includes(reportCode))) {
    selection = await discoverReports(wcl, {
      reportCode,
      night,
      includeDungeons,
      useCache,
      save: false,
    });
  }

  if (!selection) {
    throw new Error(
      `missing ${ARTIFACTS.discovery} in ${stateDir} — run \`discover\` first or pass \`--report <code>\``,
    );
  }

  const targets = planExtractionTargets(selection, {
    night,
    reportCode,
    fightId,
    boss,
    allPulls,
    includeDungeons,
  });

  if (targets.length === 0) {
    log('[extract] no matching fights to extract.');
    return {
      dryRun,
      targets: [],
      outcomes: [],
      extractedFights: 0,
      skippedFights: 0,
      snapshotsWritten: 0,
      snapshotsSkipped: 0,
      totalAppPointsDelta: 0,
      totalDbPointsDelta: 0,
      rateLimit: wcl.getRateLimit(),
    };
  }

  const outcomes: FightRunOutcome[] = [];
  let extractedFights = 0;
  let skippedFights = 0;
  let snapshotsWritten = 0;
  let snapshotsSkipped = 0;
  let totalAppPointsDelta = 0;
  let totalDbPointsDelta = 0;

  // Track known per-(raidNight, raider) class/spec/role/characterId across the night
  // so wipe fights (where report.rankings is skipped) still receive class+spec from
  // kill fights on the same night. Seed from any existing snapshots in stateDir.
  interface RaiderIdentity {
    className: string | null;
    specName: string | null;
    role: 'tank' | 'healer' | 'dps' | null;
    characterId: number | null;
  }
  const identityByNightRaider = new Map<string, RaiderIdentity>();
  const recordIdentity = (
    raidNightKey: string,
    raider: { name: string; className?: string | null; specName?: string | null; role?: 'tank' | 'healer' | 'dps' | null; characterId?: number | null },
  ) => {
    const key = `${raidNightKey}|${raider.name.trim().toLowerCase()}`;
    const prev = identityByNightRaider.get(key);
    const validClass = raider.className && raider.className !== 'Unknown' ? raider.className : null;
    identityByNightRaider.set(key, {
      className: validClass ?? prev?.className ?? null,
      specName: raider.specName ?? prev?.specName ?? null,
      role: raider.role ?? prev?.role ?? null,
      characterId: raider.characterId ?? prev?.characterId ?? null,
    });
  };

  for (const nightKey of new Set(targets.map(t => t.raidNight))) {
    for (const snap of readSnapshots(stateDir, { raidNight: nightKey })) {
      recordIdentity(nightKey, snap.raider);
    }
  }

  // Extract kills before wipes so kill-fight report.rankings populate class/spec
  // and calibrate the shared talentTree classifier before wipe fights are written.
  const executionTargets = [...targets].sort((a, b) => Number(b.isKill) - Number(a.isKill));
  const sharedTalentClassifier = new TalentTreeSpecClassifier();

  for (let i = 0; i < executionTargets.length; i++) {
    const target = executionTargets[i];
    const progress = `[${i + 1}/${executionTargets.length}]`;
    const tag = `${target.raidNight} ${target.bossName} (S${target.splitIndex} ${target.reportCode}#${target.fightId} ${target.isKill ? 'kill' : 'wipe'})`;

    const existing = readSnapshots(stateDir, {
      raidNight: target.raidNight,
      reportCode: target.reportCode,
      fightId: target.fightId,
    });

    if (dryRun) {
      const note = existing.length > 0 && !force
        ? `would skip (${existing.length} snapshot(s) already in store)`
        : 'would extract';
      log(`${progress} DRY-RUN ${tag} — ${note}`);
      outcomes.push({
        target,
        status: 'dry-run',
        raiderCount: existing.length,
        snapshotsWritten: 0,
        snapshotsSkipped: existing.length,
        appPointsDelta: 0,
        dbPointsDelta: 0,
      });
      continue;
    }

    if (existing.length > 0 && !force) {
      skippedFights++;
      snapshotsSkipped += existing.length;
      log(`${progress} SKIP ${tag} — ${existing.length} snapshot(s) already in store`);
      outcomes.push({
        target,
        status: 'skipped',
        raiderCount: existing.length,
        snapshotsWritten: 0,
        snapshotsSkipped: existing.length,
        appPointsDelta: 0,
        dbPointsDelta: 0,
      });
      continue;
    }

    const extraction = await extractFight(wcl, target.reportCode, target.fightId, {
      raidNight: target.raidNight,
      useCache,
      includeRankings,
      includeBracketParses,
      talentTreeClassifier: sharedTalentClassifier,
    });

    // Harvest & backfill per-night raider class/spec/role so wipes inherit kill rankings.
    for (const r of extraction.raiders) {
      recordIdentity(target.raidNight, r);
    }
    for (const r of extraction.raiders) {
      const known = identityByNightRaider.get(`${target.raidNight}|${r.name.trim().toLowerCase()}`);
      if (!known) continue;
      if ((!r.className || r.className === 'Unknown') && known.className) {
        r.className = known.className;
      }
      if (!r.specName && known.specName) {
        r.specName = known.specName;
      }
      if (!r.role && known.role) {
        r.role = known.role;
      }
      if (r.characterId === null && known.characterId !== null) {
        r.characterId = known.characterId;
      }
    }

    const snaps = buildSnapshotsFromExtraction(extraction);
    const appended = appendSnapshots(stateDir, snaps, { forceNewRevision: force });

    const appDelta = extraction.costLedger.totalAppPointsDelta;
    const dbDelta = extraction.costLedger.totalDbPointsDelta;
    extractedFights++;
    snapshotsWritten += appended.written.length;
    snapshotsSkipped += appended.skipped.length;
    totalAppPointsDelta = Number((totalAppPointsDelta + appDelta).toFixed(2));
    totalDbPointsDelta = Number((totalDbPointsDelta + dbDelta).toFixed(2));

    log(
      `${progress} OK   ${tag} — ${extraction.raiders.length} raider(s), ` +
      `${appended.written.length} written / ${appended.skipped.length} skipped ` +
      `(+${appDelta} app / +${dbDelta} DB pts)`,
    );
    outcomes.push({
      target,
      status: 'extracted',
      raiderCount: extraction.raiders.length,
      snapshotsWritten: appended.written.length,
      snapshotsSkipped: appended.skipped.length,
      appPointsDelta: appDelta,
      dbPointsDelta: dbDelta,
    });
  }

  const rateLimit = wcl.getRateLimit();
  const quotaStr = rateLimit
    ? ` | WCL quota: app ${rateLimit.pointsSpent}/${rateLimit.limit}` +
      (rateLimit.databaseLimit !== null ? `, DB ${rateLimit.databasePointsSpent}/${rateLimit.databaseLimit}` : '')
    : '';
  log(
    `[extract] done (${dryRun ? 'dry-run' : 'live'}): ${extractedFights} extracted, ${skippedFights} skipped, ` +
    `${snapshotsWritten} snapshot(s) written, ${snapshotsSkipped} skipped ` +
    `(delta +${totalAppPointsDelta} app / +${totalDbPointsDelta} DB pts)${quotaStr}`,
  );

  return {
    dryRun,
    targets,
    outcomes,
    extractedFights,
    skippedFights,
    snapshotsWritten,
    snapshotsSkipped,
    totalAppPointsDelta,
    totalDbPointsDelta,
    rateLimit,
  };
}
