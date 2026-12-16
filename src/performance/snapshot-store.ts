/**
 * Append-only snapshot store per (raid night, raider) under stateDir
 * (ADR-0002 / Issue #80 T9).
 *
 * Storage layout:
 *   <stateDir>/snapshots/<YYYY-MM-DD>.jsonl
 *
 * Guarantees:
 *   - Strictly append-only: prior lines are NEVER overwritten or truncated.
 *   - Deterministic snapshot IDs computed from
 *     (raidNight, reportCode, fightId, normalizedRaiderName, standardsVersion, policyVersion, revision).
 *   - Idempotent by default: re-appending the same snapshotId is a no-op (skipped),
 *     preventing duplicate rows on repeated extraction runs.
 *   - Re-scoring with a new standardsVersion/policyVersion or forceNewRevision=true
 *     appends a new immutable entry with a distinct deterministic ID while keeping
 *     all prior history intact.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { SNAPSHOT_SCHEMA_VERSION } from './types.ts';
import type {
  FightExtractionResult,
  RaiderNightSnapshot,
} from './types.ts';

const RAID_NIGHT_RE = /^\d{4}-\d{2}-\d{2}$/;

export class SnapshotStoreError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'SnapshotStoreError';
    this.code = code;
    Object.setPrototypeOf(this, SnapshotStoreError.prototype);
  }
}

export interface SnapshotIdentityInput {
  raidNight: string;
  reportCode: string;
  fightId: number;
  raiderName: string;
  standardsVersion: string | null;
  policyVersion: string | null;
  revision?: number;
}

export interface BuildSnapshotsOptions {
  /** Standards catalog version placeholder (null until G3 #70 / R4 scoring runs). */
  standardsVersion?: string | null;
  /** Guild enforcement policy version placeholder (R4 §6.6). */
  policyVersion?: string | null;
  /** Starting revision number (default: 1). */
  revision?: number;
}

export interface AppendSnapshotsOptions {
  /**
   * When true and a snapshot with the same logical key already exists,
   * append a new immutable entry with revision = maxExisting + 1 instead of skipping.
   * Prior entries are still NEVER overwritten. Default: false (idempotent skip).
   */
  forceNewRevision?: boolean;
}

export interface AppendSnapshotsResult {
  written: RaiderNightSnapshot[];
  skipped: RaiderNightSnapshot[];
  files: string[];
}

export interface ReadSnapshotsFilter {
  raidNight?: string;
  raiderName?: string;
  reportCode?: string;
  fightId?: number;
  encounterId?: number;
  standardsVersion?: string | null;
}

function assertValidRaidNight(raidNight: string): void {
  if (!RAID_NIGHT_RE.test(raidNight)) {
    throw new SnapshotStoreError(
      'INVALID_RAID_NIGHT',
      `invalid raidNight "${raidNight}" — expected YYYY-MM-DD`,
    );
  }
}

function normalizeRaiderKey(name: string): string {
  return name.trim().toLowerCase();
}

/** Logical identity key shared across revisions of the same (night, fight, raider, standards, policy). */
function logicalKey(input: Omit<SnapshotIdentityInput, 'revision'>): string {
  return JSON.stringify([
    input.raidNight,
    input.reportCode,
    input.fightId,
    normalizeRaiderKey(input.raiderName),
    input.standardsVersion ?? null,
    input.policyVersion ?? null,
  ]);
}

/**
 * Compute a deterministic, collision-resistant snapshot ID for an immutable
 * (raidNight, reportCode, fightId, raider, standardsVersion, policyVersion, revision) entry.
 */
export function computeSnapshotId(input: SnapshotIdentityInput): string {
  assertValidRaidNight(input.raidNight);
  const revision = input.revision ?? 1;
  const canonical = JSON.stringify([
    input.raidNight,
    input.reportCode,
    input.fightId,
    normalizeRaiderKey(input.raiderName),
    input.standardsVersion ?? null,
    input.policyVersion ?? null,
    revision,
  ]);
  const digest = crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 16);
  return `snap_${digest}`;
}

export function snapshotsDir(stateDir: string): string {
  return path.join(stateDir, 'snapshots');
}

export function snapshotFilePath(stateDir: string, raidNight: string): string {
  assertValidRaidNight(raidNight);
  return path.join(snapshotsDir(stateDir), `${raidNight}.jsonl`);
}

/**
 * Convert a FightExtractionResult into one immutable RaiderNightSnapshot per
 * extracted raider, with standardsVersion/policyVersion placeholders (null by default).
 */
export function buildSnapshotsFromExtraction(
  extraction: FightExtractionResult,
  options: BuildSnapshotsOptions = {},
): RaiderNightSnapshot[] {
  const standardsVersion = options.standardsVersion ?? null;
  const policyVersion = options.policyVersion ?? null;
  const revision = options.revision ?? 1;
  assertValidRaidNight(extraction.raidNight);

  const costLedgerSummary = {
    totalQueries: extraction.costLedger.totalQueries,
    liveQueries: extraction.costLedger.liveQueries,
    cacheHits: extraction.costLedger.cacheHits,
    totalAppPointsDelta: extraction.costLedger.totalAppPointsDelta,
    totalDbPointsDelta: extraction.costLedger.totalDbPointsDelta,
  };

  return extraction.raiders.map(raider => {
    // Healers with an HPS parse use HPS as their primary parse metric so their
    // healing ilvl-bracket percentile isn't shadowed by a DPS report.rankings row.
    const primaryParse = (raider.parse.dps?.role === 'healer' && raider.parse.hps)
      ? raider.parse.hps
      : (raider.parse.dps ?? raider.parse.hps);
    const bracketPercent = primaryParse?.bracketPercent
      ?? raider.parse.hps?.bracketPercent
      ?? raider.parse.dps?.bracketPercent
      ?? null;
    const rankPercent = primaryParse?.rankPercent
      ?? raider.parse.dps?.rankPercent
      ?? raider.parse.hps?.rankPercent
      ?? null;
    const snapshotId = computeSnapshotId({
      raidNight: extraction.raidNight,
      reportCode: extraction.fight.reportCode,
      fightId: extraction.fight.fightId,
      raiderName: raider.name,
      standardsVersion,
      policyVersion,
      revision,
    });

    return {
      schemaVersion: SNAPSHOT_SCHEMA_VERSION,
      snapshotId,
      revision,
      raidNight: extraction.raidNight,
      extractedAt: extraction.extractedAt,
      reportCode: extraction.fight.reportCode,
      fightId: extraction.fight.fightId,
      encounterId: extraction.fight.encounterId,
      encounterName: extraction.fight.encounterName,
      kill: extraction.fight.kill,
      durationSec: extraction.fight.durationSec,
      raider: {
        sourceID: raider.sourceID,
        name: raider.name,
        className: raider.className,
        specName: raider.specName,
        ...(raider.role ? { role: raider.role } : {}),
        characterId: raider.characterId,
      },
      standardsVersion,
      policyVersion,
      metrics: {
        avgItemLevel: raider.derived.avgItemLevel,
        equippedSlotCount: raider.derived.equippedSlotCount,
        permanentEnchantCount: raider.derived.permanentEnchantCount,
        temporaryEnchantCount: raider.derived.temporaryEnchantCount,
        totalCasts: raider.facts.totalCasts,
        consumableCastCount: raider.facts.consumableCasts.length,
        deathCount: raider.facts.deaths.length,
        dps: raider.parse.dps ? raider.parse.dps.amount : null,
        hps: raider.parse.hps ? raider.parse.hps.amount : null,
        rankPercent,
        bracketPercent,
      },
      rawFlags: [...raider.derived.rawFlags],
      facts: raider.facts,
      derived: raider.derived,
      extractionMeta: {
        instance: extraction.instance,
        costLedgerSummary,
      },
    };
  });
}

function readJsonlFile(file: string): RaiderNightSnapshot[] {
  if (!fs.existsSync(file)) return [];
  const raw = fs.readFileSync(file, 'utf8');
  const out: RaiderNightSnapshot[] = [];
  const lines = raw.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      out.push(JSON.parse(line) as RaiderNightSnapshot);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new SnapshotStoreError(
        'CORRUPT_SNAPSHOT',
        `invalid JSON on line ${i + 1} of ${path.basename(file)}: ${msg}`,
      );
    }
  }
  return out;
}

/**
 * Append snapshots to <stateDir>/snapshots/<raidNight>.jsonl without ever
 * overwriting prior lines. Identical snapshotIds are skipped idempotently
 * unless `forceNewRevision: true` is passed (which appends revision N+1).
 */
export function appendSnapshots(
  stateDir: string,
  snapshots: RaiderNightSnapshot[],
  options: AppendSnapshotsOptions = {},
): AppendSnapshotsResult {
  const { forceNewRevision = false } = options;
  const written: RaiderNightSnapshot[] = [];
  const skipped: RaiderNightSnapshot[] = [];
  const touchedFiles = new Set<string>();

  if (snapshots.length === 0) {
    return { written, skipped, files: [] };
  }

  // Group by raidNight so each file is read once.
  const byNight = new Map<string, RaiderNightSnapshot[]>();
  for (const snap of snapshots) {
    assertValidRaidNight(snap.raidNight);
    const list = byNight.get(snap.raidNight) ?? [];
    list.push(snap);
    byNight.set(snap.raidNight, list);
  }

  fs.mkdirSync(snapshotsDir(stateDir), { recursive: true });

  for (const [raidNight, nightSnaps] of byNight.entries()) {
    const file = snapshotFilePath(stateDir, raidNight);
    const existing = readJsonlFile(file);
    const seenIds = new Set<string>(existing.map(s => s.snapshotId));
    const maxRevisionByLogical = new Map<string, number>();

    for (const s of existing) {
      const lk = logicalKey({
        raidNight: s.raidNight,
        reportCode: s.reportCode,
        fightId: s.fightId,
        raiderName: s.raider.name,
        standardsVersion: s.standardsVersion,
        policyVersion: s.policyVersion,
      });
      const prev = maxRevisionByLogical.get(lk) ?? 0;
      if ((s.revision ?? 1) > prev) maxRevisionByLogical.set(lk, s.revision ?? 1);
    }

    const linesToAppend: string[] = [];

    for (const rawSnap of nightSnaps) {
      const lk = logicalKey({
        raidNight: rawSnap.raidNight,
        reportCode: rawSnap.reportCode,
        fightId: rawSnap.fightId,
        raiderName: rawSnap.raider.name,
        standardsVersion: rawSnap.standardsVersion,
        policyVersion: rawSnap.policyVersion,
      });

      let candidate = rawSnap;
      if (seenIds.has(candidate.snapshotId)) {
        if (!forceNewRevision) {
          skipped.push(candidate);
          continue;
        }
        const nextRev = (maxRevisionByLogical.get(lk) ?? candidate.revision ?? 1) + 1;
        const nextId = computeSnapshotId({
          raidNight: candidate.raidNight,
          reportCode: candidate.reportCode,
          fightId: candidate.fightId,
          raiderName: candidate.raider.name,
          standardsVersion: candidate.standardsVersion,
          policyVersion: candidate.policyVersion,
          revision: nextRev,
        });
        candidate = {
          ...candidate,
          revision: nextRev,
          snapshotId: nextId,
        };
      }

      seenIds.add(candidate.snapshotId);
      const prevMax = maxRevisionByLogical.get(lk) ?? 0;
      if (candidate.revision > prevMax) maxRevisionByLogical.set(lk, candidate.revision);
      linesToAppend.push(JSON.stringify(candidate) + '\n');
      written.push(candidate);
    }

    if (linesToAppend.length > 0) {
      fs.appendFileSync(file, linesToAppend.join(''), 'utf8');
      touchedFiles.add(file);
    }
  }

  return {
    written,
    skipped,
    files: [...touchedFiles].sort(),
  };
}

/** List all raid nights (YYYY-MM-DD, ascending) that have snapshot files in stateDir. */
export function listSnapshotNights(stateDir: string): string[] {
  const dir = snapshotsDir(stateDir);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter(f => f.endsWith('.jsonl'))
    .map(f => f.slice(0, -'.jsonl'.length))
    .filter(name => RAID_NIGHT_RE.test(name))
    .sort();
}

/** Read append-only snapshots from stateDir with optional filters (preserves append order). */
export function readSnapshots(
  stateDir: string,
  filter: ReadSnapshotsFilter = {},
): RaiderNightSnapshot[] {
  const nights = filter.raidNight
    ? (assertValidRaidNight(filter.raidNight), [filter.raidNight])
    : listSnapshotNights(stateDir);

  const wantRaider = filter.raiderName ? normalizeRaiderKey(filter.raiderName) : null;
  const results: RaiderNightSnapshot[] = [];

  for (const night of nights) {
    const rows = readJsonlFile(snapshotFilePath(stateDir, night));
    for (const row of rows) {
      if (wantRaider && normalizeRaiderKey(row.raider.name) !== wantRaider) continue;
      if (filter.reportCode !== undefined && row.reportCode !== filter.reportCode) continue;
      if (filter.fightId !== undefined && row.fightId !== filter.fightId) continue;
      if (filter.encounterId !== undefined && row.encounterId !== filter.encounterId) continue;
      if (filter.standardsVersion !== undefined && row.standardsVersion !== filter.standardsVersion) continue;
      results.push(row);
    }
  }

  return results;
}

/**
 * Return the latest appended snapshot per (raidNight, reportCode, fightId, raider)
 * without mutating the underlying append-only history.
 */
export function readLatestSnapshots(
  stateDir: string,
  filter: ReadSnapshotsFilter = {},
): RaiderNightSnapshot[] {
  const all = readSnapshots(stateDir, filter);
  const latestByKey = new Map<string, RaiderNightSnapshot>();
  for (const snap of all) {
    const key = `${snap.raidNight}|${snap.reportCode}|${snap.fightId}|${normalizeRaiderKey(snap.raider.name)}`;
    latestByKey.set(key, snap);
  }
  return [...latestByKey.values()];
}
