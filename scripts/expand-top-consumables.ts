#!/usr/bin/env node
/**
 * Resumable, quota-paced CLI runner for Issue #113 (T26):
 * Expands `src/data/forever-top-consumables.json` across ALL top-100 parses/spec
 * on Bandalar (3337), then Kathris the Haunted (3346), then Onyxia (251084).
 *
 * Designed for unattended hourly heartbeats / cron:
 *   - Upfront WCL `rateLimitData` probe (exits cleanly with 0 wasted queries if quota >= ceiling).
 *   - Atomic checkpoint saves every batch (`--checkpoint-every`, default 10).
 *   - Stops cleanly when hourly app points reach `--app-ceiling` (default 850 of 1000)
 *     and writes the cumulative `schemaVersion: '2.0.0'` dataset JSON before exiting 0.
 *
 * Usage:
 *   npm run build && node dist/scripts/expand-top-consumables.js
 *   node dist/scripts/expand-top-consumables.js --status
 *   node dist/scripts/expand-top-consumables.js --aggregate-only
 *   node dist/scripts/expand-top-consumables.js --encounters 3337,3346,251084 --app-ceiling 850
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

import WCLService from '../src/services/wcl.ts';
import {
  DEFAULT_EXPANSION_ENCOUNTERS,
  aggregateMultiEncounterTopConsumables,
  countUniqueRankingReportFights,
  runMultiEncounterExpansion,
  writeJsonAtomic,
} from '../src/performance/top-consumables.ts';
import type {
  EncounterDataBundle,
  EncounterExpansionConfig,
  SpecRankingsCache,
  TopConsumablesCheckpoint,
  WowheadReferenceFile,
} from '../src/performance/top-consumables.ts';
import { TopConsumablesSheetWriter } from '../src/performance/top-consumables-sheet-writer.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Support running either from source (`scripts/`) or compiled (`dist/scripts/`)
const REPO_ROOT = path.basename(path.dirname(__dirname)) === 'dist'
  ? path.resolve(__dirname, '..', '..')
  : path.resolve(__dirname, '..');

const KNOWN_ENCOUNTERS: Record<number, EncounterExpansionConfig> = Object.fromEntries(
  DEFAULT_EXPANSION_ENCOUNTERS.map(e => [e.id, e]),
);

interface CliArgs {
  stateDir: string;
  outputPath: string;
  wowheadRefPath: string;
  envPath: string | null;
  encounters: EncounterExpansionConfig[];
  targetPerSpec: number;
  appCeiling: number;
  dbCeiling: number;
  maxReports: number;
  delayMs: number;
  checkpointEvery: number;
  statusOnly: boolean;
  aggregateOnly: boolean;
  publishSheet: boolean;
}

function parseCliArgs(argv: string[]): CliArgs {
  const get = (flag: string): string | undefined => {
    const idx = argv.indexOf(flag);
    return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : undefined;
  };
  const has = (flag: string): boolean => argv.includes(flag);

  const encCsv = get('--encounters');
  const encounters: EncounterExpansionConfig[] = encCsv
    ? encCsv.split(',').map(s => Number(s.trim())).filter(n => Number.isInteger(n) && n > 0).map(id =>
      KNOWN_ENCOUNTERS[id] ?? { id, name: `Encounter ${id}`, zone: 'Unknown' },
    )
    : [...DEFAULT_EXPANSION_ENCOUNTERS];

  const defaultStateDir = process.env.TOP_CONSUMABLES_STATE_DIR
    ? path.resolve(process.env.TOP_CONSUMABLES_STATE_DIR)
    : path.join(REPO_ROOT, '.cache', 'top-consumables');

  return {
    stateDir: path.resolve(get('--state-dir') ?? defaultStateDir),
    outputPath: path.resolve(get('--output') ?? path.join(REPO_ROOT, 'src', 'data', 'forever-top-consumables.json')),
    wowheadRefPath: path.resolve(get('--wowhead-ref') ?? path.join(REPO_ROOT, 'src', 'data', 'forever-consumables-reference.json')),
    envPath: get('--env') ? path.resolve(get('--env')!) : null,
    encounters,
    targetPerSpec: Number(get('--target-per-spec') ?? 100),
    appCeiling: Number(get('--app-ceiling') ?? 850),
    dbCeiling: Number(get('--db-ceiling') ?? 220),
    maxReports: get('--max-reports') ? Number(get('--max-reports')) : Infinity,
    delayMs: Number(get('--delay-ms') ?? 100),
    checkpointEvery: Number(get('--checkpoint-every') ?? 10),
    statusOnly: has('--status'),
    aggregateOnly: has('--aggregate-only'),
    publishSheet: has('--publish-sheet'),
  };
}

function loadEnvFile(explicitPath: string | null): void {
  const candidates = [
    explicitPath,
    path.join(REPO_ROOT, '.env'),
    '/home/sean/homelab/herdr/projects/assignments/.env',
  ].filter((p): p is string => Boolean(p));

  for (const p of candidates) {
    if (fs.existsSync(p)) {
      dotenv.config({ path: p });
      return;
    }
  }
}

function loadLocalBundles(
  stateDir: string,
  encounters: readonly EncounterExpansionConfig[],
): { bundles: EncounterDataBundle[]; sharedEnchants: Record<number, string> } {
  const sharedPath = path.join(stateDir, 'enchant-catalog.json');
  const sharedEnchants: Record<number, string> = fs.existsSync(sharedPath)
    ? JSON.parse(fs.readFileSync(sharedPath, 'utf8')) as Record<number, string>
    : {};

  const bundles: EncounterDataBundle[] = encounters.map(encounter => {
    const rPath = path.join(stateDir, `top-consumables-rankings-${encounter.id}.json`);
    const cPath = path.join(stateDir, `top-consumables-checkpoint-${encounter.id}.json`);
    const rankingsCache = fs.existsSync(rPath)
      ? JSON.parse(fs.readFileSync(rPath, 'utf8')) as SpecRankingsCache
      : null;
    const checkpoint = fs.existsSync(cPath)
      ? JSON.parse(fs.readFileSync(cPath, 'utf8')) as TopConsumablesCheckpoint
      : null;
    return { encounter, rankingsCache, checkpoint };
  });

  return { bundles, sharedEnchants };
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  loadEnvFile(args.envPath);

  if (args.statusOnly || args.aggregateOnly) {
    const { bundles, sharedEnchants } = loadLocalBundles(args.stateDir, args.encounters);
    let wowheadRef: WowheadReferenceFile | null = null;
    if (fs.existsSync(args.wowheadRefPath)) {
      wowheadRef = JSON.parse(fs.readFileSync(args.wowheadRefPath, 'utf8')) as WowheadReferenceFile;
    }
    const dataset = aggregateMultiEncounterTopConsumables({
      bundles,
      sharedEnchantCatalog: sharedEnchants,
      wowheadRef,
      wowheadReferenceSource: wowheadRef ? `wowhead-forever (${wowheadRef.generatedAt ?? 'T21'})` : 'forever-standards.json',
    });

    if (args.aggregateOnly) {
      writeJsonAtomic(args.outputPath, dataset);
      console.log(`[expand-top-consumables] aggregated -> ${args.outputPath}`);
    }

    for (const b of bundles) {
      const rfTotal = countUniqueRankingReportFights(b.rankingsCache);
      const rfQueried = b.checkpoint ? Object.keys(b.checkpoint.reportFights).length : 0;
      const pct = rfTotal > 0 ? ((rfQueried / rfTotal) * 100).toFixed(1) : '0.0';
      console.log(
        `  Stage ${b.encounter.id} (${b.encounter.name}): ` +
        `rankings=${b.rankingsCache ? 'cached' : 'pending'}, RFs=${rfQueried}/${rfTotal} (${pct}%)`,
      );
    }
    console.log(
      `SUMMARY_JSON=${JSON.stringify({
        status: dataset.status,
        completionPct: dataset.completionPct,
        totalParsesSampled: dataset.totalParsesSampled,
        totalParsesAvailable: dataset.totalParsesAvailable,
        uniqueReportFightsQueried: dataset.uniqueReportFightsQueried,
        uniqueReportFightsTotal: dataset.uniqueReportFightsTotal,
        encounters: dataset.encounters,
      })}`,
    );
    return;
  }

  const clientId = process.env.WCL_CLIENT_ID;
  const clientSecret = process.env.WCL_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    console.error('[expand-top-consumables] Missing WCL_CLIENT_ID / WCL_CLIENT_SECRET in environment.');
    process.exit(1);
  }

  const wcl = new WCLService(clientId, clientSecret, {
    instance: 'forever',
    cacheDir: path.join(args.stateDir, 'wcl-cache'),
  });

  // Auto-seed T23 Bandalar (3337) artifacts if present in /tmp and not yet migrated
  const legacySeeds = {
    rankingsByEncounterId: {
      3337: '/tmp/t23-rankings-3337.json',
    },
    checkpointsByEncounterId: {
      3337: '/tmp/t23-state/top-consumables-checkpoint-3337.json',
    },
  };

  const result = await runMultiEncounterExpansion(wcl, {
    encounters: args.encounters,
    stateDir: args.stateDir,
    outputPath: args.outputPath,
    wowheadRefPath: fs.existsSync(args.wowheadRefPath) ? args.wowheadRefPath : undefined,
    targetPerSpec: args.targetPerSpec,
    appPointCeiling: args.appCeiling,
    dbPointCeiling: args.dbCeiling,
    maxNewReportFights: args.maxReports,
    delayMs: args.delayMs,
    checkpointEvery: args.checkpointEvery,
    legacySeeds,
  });

  if (args.publishSheet) {
    const writer = new TopConsumablesSheetWriter({ env: process.env, minUsagePct: 0 });
    const pushRes = await writer.push(result.dataset);
    console.log(`[expand-top-consumables] sheet push: ${JSON.stringify(pushRes)}`);
  }

  console.log('\n=== T26 Expansion Progress ===');
  for (const st of result.stages) {
    const pct = st.uniqueReportFightsTotal > 0
      ? ((st.uniqueReportFightsQueried / st.uniqueReportFightsTotal) * 100).toFixed(1)
      : '0.0';
    console.log(
      `  [${st.complete ? 'DONE' : 'WIP '}] ${st.encounterId} ${st.encounterName} (${st.encounterZone}): ` +
      `${st.uniqueReportFightsQueried}/${st.uniqueReportFightsTotal} RFs (${pct}%), +${st.fetchedThisRun} this run`,
    );
  }
  console.log(
    `SUMMARY_JSON=${JSON.stringify({
      status: result.dataset.status,
      allComplete: result.allComplete,
      stoppedForQuota: result.stoppedForQuota,
      fetchedThisRun: result.fetchedThisRun,
      totalParsesSampled: result.dataset.totalParsesSampled,
      totalParsesAvailable: result.dataset.totalParsesAvailable,
      uniqueReportFightsQueried: result.dataset.uniqueReportFightsQueried,
      uniqueReportFightsTotal: result.dataset.uniqueReportFightsTotal,
      completionPct: result.dataset.completionPct,
      appPointsAfter: result.appPointsAfter,
      dbPointsAfter: result.dbPointsAfter,
      resetInSeconds: result.resetInSeconds,
      stages: result.stages,
    })}`,
  );
}

main().catch((err) => {
  console.error('[expand-top-consumables] FATAL:', err instanceof Error ? err.stack ?? err.message : String(err));
  process.exit(1);
});
