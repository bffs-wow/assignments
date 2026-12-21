/**
 * Push the Wowhead Forever consumables reference to the Google Sheets
 * `Consumables` tab with column I (`Guild Expectation`), dropdown validation,
 * dark-mode styling, and preservation of any existing officer edits (T21 / T24).
 *
 * Usage:
 *   npm run build
 *   node scripts/push-consumables-sheet.mjs [--tab Consumables] [--env /path/to/.env]
 */
import dotenv from 'dotenv';
import {
  ConsumablesSheetWriter,
  DEFAULT_CONSUMABLES_TAB,
  loadConsumablesReference,
} from '../dist/src/performance/consumables-sheet-writer.js';

const args = process.argv.slice(2);
const flagVal = (flag) => {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : undefined;
};

const envPath = flagVal('--env');
dotenv.config(envPath ? { path: envPath } : undefined);

const tabTitle = flagVal('--tab') ?? DEFAULT_CONSUMABLES_TAB;
const data = loadConsumablesReference();
const writer = new ConsumablesSheetWriter({ tabTitle });
const res = await writer.push(data);

if (!res.ok) {
  console.error(`Consumables sheet push failed [${res.errorCode ?? 'ERROR'}]: ${res.error}`);
  process.exit(1);
}

console.log(JSON.stringify(res, null, 2));
