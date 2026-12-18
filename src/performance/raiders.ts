/**
 * Known raiders registry (`raiders.json` in the state directory).
 *
 * Per ADR-0002, Warcraft Logs v2 has no guild-reports-list endpoint, so report
 * discovery polls `characterData.character(id).recentReports` across a curated
 * set of high-attendance raiders spanning all guild splits.
 *
 * Entries may also omit `id` (name-only known raiders, T20 / Issue #101) when
 * a guild member's WCL character ID is unknown (e.g., personal-log-only player
 * absent from WCL character lookups). Name-only entries are skipped during WCL
 * `character.recentReports` polling but included in guild raider eligibility.
 *
 * If `<stateDir>/raiders.json` does not exist yet, it is seeded from the
 * canonical BFFs seed list (`src/data/raiders.json`).
 */
import fs from 'node:fs';
import path from 'node:path';

import { ARTIFACTS, artifactPath, saveJson } from '../state.ts';

export interface KnownRaider {
  /** Optional Warcraft Logs character id (omit for name-only eligibility entries). */
  id?: number;
  name: string;
  className?: string;
  spec?: string;
}

export interface RaidersFile {
  raiders: KnownRaider[];
}

/** Fallback seed raiders (used if src/data/raiders.json is absent). */
export const DEFAULT_SEED_RAIDERS: readonly KnownRaider[] = [
  { id: 113511284, name: 'Miyo Xd' },
  { id: 113627379, name: 'Thunder Mage', className: 'Mage' },
  { id: 114351226, name: 'Apple Pi', className: 'Paladin' },
  { name: 'Ragorog Deathweaver', className: 'Hunter' },
];

function normalizeNameKey(name: string): string {
  return name.trim().toLowerCase();
}

export function normalizeRaider(r: KnownRaider): KnownRaider {
  let validId: number | undefined;
  if (r.id !== undefined && r.id !== null) {
    if (!Number.isInteger(r.id) || r.id <= 0) {
      throw new Error(`raider id must be a positive integer (got ${r.id})`);
    }
    validId = r.id;
  }
  const name = String(r.name ?? '').trim();
  if (!name) {
    throw new Error(`raider name must be non-empty${validId !== undefined ? ` (id ${validId})` : ''}`);
  }
  const out: KnownRaider = validId !== undefined ? { id: validId, name } : { name };
  const cls = r.className?.trim();
  const spec = r.spec?.trim();
  if (cls) out.className = cls;
  if (spec) out.spec = spec;
  return out;
}

/**
 * Deterministic ordering for known raiders:
 *   1. ID-backed raiders ascending by numeric character `id`
 *   2. Name-only raiders (no `id`) ascending by case-insensitive `name`
 */
export function sortRaiders(raiders: readonly KnownRaider[]): KnownRaider[] {
  return [...raiders].sort((a, b) => {
    const aHasId = typeof a.id === 'number';
    const bHasId = typeof b.id === 'number';
    if (aHasId && bHasId) return a.id! - b.id!;
    if (aHasId !== bHasId) return aHasId ? -1 : 1;
    const aKey = a.name.toLowerCase();
    const bKey = b.name.toLowerCase();
    if (aKey !== bKey) return aKey < bKey ? -1 : 1;
    return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0);
  });
}

/** Read the bundled seed raiders from `src/data/raiders.json` (with fallback). */
export function loadSeedRaiders(): KnownRaider[] {
  try {
    const seedPath = path.join(import.meta.dirname, '..', 'data', 'raiders.json');
    const parsed = JSON.parse(fs.readFileSync(seedPath, 'utf8')) as Partial<RaidersFile>;
    if (Array.isArray(parsed.raiders) && parsed.raiders.length > 0) {
      return sortRaiders(parsed.raiders.map(normalizeRaider));
    }
  } catch { /* fall through to built-in seed */ }
  return sortRaiders(DEFAULT_SEED_RAIDERS.map(normalizeRaider));
}

/**
 * Load known raiders from `<stateDir>/raiders.json`.
 * If the file does not exist yet, returns the seeded BFFs raiders without
 * failing (pass `persistSeed: true` or call `ensureRaidersFile` to materialize it).
 */
export function loadRaiders(stateDir: string, { persistSeed = false }: { persistSeed?: boolean } = {}): KnownRaider[] {
  const file = artifactPath(stateDir, ARTIFACTS.raiders);
  if (!fs.existsSync(file)) {
    const seeded = loadSeedRaiders();
    if (persistSeed) saveJson(stateDir, ARTIFACTS.raiders, { raiders: seeded });
    return seeded;
  }
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<RaidersFile> | KnownRaider[];
  const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.raiders) ? parsed.raiders : []);
  return sortRaiders(list.map(normalizeRaider));
}

/** Ensure `<stateDir>/raiders.json` exists on disk (seeding if absent). */
export function ensureRaidersFile(stateDir: string): KnownRaider[] {
  return loadRaiders(stateDir, { persistSeed: true });
}

/** List current known raiders (seeding `<stateDir>/raiders.json` if missing). */
export function listRaiders(stateDir: string): KnownRaider[] {
  return ensureRaidersFile(stateDir);
}

/**
 * Add or update a known raider in `<stateDir>/raiders.json`.
 *
 * Matching rules:
 *   - With `id`: matches an existing entry by `id`, or upgrades an existing
 *     name-only entry with the same case-insensitive `name`.
 *   - Without `id` (name-only): matches an existing entry by case-insensitive
 *     `name`, preserving any existing `id` if one was already recorded.
 *
 * Preserves deterministic ordering (ID-backed ascending, then name-only A-Z).
 */
export function addRaider(
  stateDir: string,
  input: KnownRaider,
): { added: boolean; raider: KnownRaider; raiders: KnownRaider[] } {
  const raider = normalizeRaider(input);
  const existing = loadRaiders(stateDir);
  const nameKey = normalizeNameKey(raider.name);

  let matchIdx = -1;
  if (raider.id !== undefined) {
    matchIdx = existing.findIndex(r => r.id === raider.id);
    if (matchIdx === -1) {
      matchIdx = existing.findIndex(r => r.id === undefined && normalizeNameKey(r.name) === nameKey);
    }
  } else {
    matchIdx = existing.findIndex(r => normalizeNameKey(r.name) === nameKey);
  }

  const added = matchIdx === -1;
  const prev = added ? undefined : existing[matchIdx];
  const mergedId = raider.id ?? prev?.id;
  const merged: KnownRaider = {
    ...(mergedId !== undefined ? { id: mergedId } : {}),
    name: raider.name,
    ...(raider.className ?? prev?.className ? { className: raider.className ?? prev?.className } : {}),
    ...(raider.spec ?? prev?.spec ? { spec: raider.spec ?? prev?.spec } : {}),
  };

  const next = [...existing];
  if (added) next.push(merged);
  else next[matchIdx] = merged;

  const raiders = sortRaiders(next);
  saveJson(stateDir, ARTIFACTS.raiders, { raiders });
  return { added, raider: merged, raiders };
}
