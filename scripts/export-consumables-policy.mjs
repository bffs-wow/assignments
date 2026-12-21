/**
 * Export officer-set `Guild Expectation` tiers from the live Google Sheets
 * `Consumables` tab into a machine-readable JSON policy file (Issue #108 / T24).
 *
 * Usage:
 *   npm run build
 *   node scripts/export-consumables-policy.mjs [--out .cache/cli/forever-consumables-policy.json] [--tab Consumables] [--env /path/to/.env]
 */
import path from 'node:path';
import dotenv from 'dotenv';
import {
  DEFAULT_CONSUMABLES_TAB,
  exportConsumablesPolicy,
} from '../dist/src/performance/consumables-sheet-writer.js';

const args = process.argv.slice(2);
const flagVal = (flag) => {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : undefined;
};

const envPath = flagVal('--env');
dotenv.config(envPath ? { path: envPath } : undefined);

const tabTitle = flagVal('--tab') ?? DEFAULT_CONSUMABLES_TAB;
const outArg = flagVal('--out') ?? '.cache/cli/forever-consumables-policy.json';
const outputPath = path.resolve(outArg);

const res = await exportConsumablesPolicy({ tabTitle, outputPath });
if (!res.ok || !res.policy) {
  console.error(`Export failed [${res.errorCode ?? 'ERROR'}]: ${res.error}`);
  process.exit(1);
}

console.log(
  `Exported ${res.policy.rowCount} rows across ${res.policy.specCount} specs from "${res.policy.tabTitle}" (${res.policy.workbookTitle ?? 'workbook'}) -> ${res.outputPath}`,
);
console.log('Counts by Guild Expectation:', JSON.stringify(res.policy.countsByExpectation));
