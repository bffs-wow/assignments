/**
 * Known raiders registry (`raiders.json` in the state directory).
 *
 * Per ADR-0002, Warcraft Logs v2 has no guild-reports-list endpoint, so report
 * discovery polls `characterData.character(id).recentReports` across a curated
 * set of high-attendance raiders spanning all guild splits.
 *
 * If `<stateDir>/raiders.json` does not exist yet, it is seeded from the
 * canonical T7 BFFs seed list (`src/data/raiders.json`: Apple Pi 114351226,
 * Miyo Xd 113511284, Thunder Mage 113627379).
 */
import fs from 'node:fs';
import path from 'node:path';

import { ARTIFACTS, artifactPath, saveJson } from '../state.ts';

export interface KnownRaider {
  id: number;
  name: string;
  className?: string;
  spec?: string;
}

export interface RaidersFile {
  raiders: KnownRaider[];
}

/** Fallback seed raiders from T7 (used if src/data/raiders.json is absent). */
export const DEFAULT_SEED_RAIDERS: readonly KnownRaider[] = [
  { id: 113511284, name: 'Miyo Xd' },
  { id: 113627379, name: 'Thunder Mage', className: 'Mage' },
  { id: 114351226, name: 'Apple Pi', className: 'Paladin' },
];

function normalizeRaider(r: KnownRaider): KnownRaider {
  if (!Number.isInteger(r.id) || r.id <= 0) {
    throw new Error(`raider id must be a positive integer (got ${r.id})`);
  }
  const name = String(r.name ?? '').trim();
  if (!name) {
    throw new Error(`raider name must be non-empty (id ${r.id})`);
  }
  const out: KnownRaider = { id: r.id, name };
  const cls = r.className?.trim();
  const spec = r.spec?.trim();
  if (cls) out.className = cls;
  if (spec) out.spec = spec;
  return out;
}

function sortRaiders(raiders: KnownRaider[]): KnownRaider[] {
  return [...raiders].sort((a, b) => a.id - b.id);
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
 * Add or update a known raider in `<stateDir>/raiders.json` by character id.
 * Preserves deterministic ascending-by-id ordering.
 */
export function addRaider(
  stateDir: string,
  input: KnownRaider,
): { added: boolean; raider: KnownRaider; raiders: KnownRaider[] } {
  const raider = normalizeRaider(input);
  const existing = loadRaiders(stateDir);
  const byId = new Map<number, KnownRaider>(existing.map(r => [r.id, r]));
  const added = !byId.has(raider.id);
  const prev = byId.get(raider.id);
  const merged: KnownRaider = {
    id: raider.id,
    name: raider.name,
    ...(raider.className ?? prev?.className ? { className: raider.className ?? prev?.className } : {}),
    ...(raider.spec ?? prev?.spec ? { spec: raider.spec ?? prev?.spec } : {}),
  };
  byId.set(raider.id, merged);
  const raiders = sortRaiders([...byId.values()]);
  saveJson(stateDir, ARTIFACTS.raiders, { raiders });
  return { added, raider: merged, raiders };
}
