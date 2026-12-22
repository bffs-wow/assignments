/**
 * Derive and publish the official `Required Consumables` Google Sheet tab and
 * `src/data/forever-consumables-policy.json` from the live `All Consumables` tab
 * (Issue #111 / T25).
 *
 * Usage:
 *   npm run build
 *   node scripts/publish-required-consumables.mjs [--out src/data/forever-consumables-policy.json] [--env /path/to/.env]
 */
import path from 'node:path';
import dotenv from 'dotenv';
import {
  REQUIRED_CONSUMABLES_TAB,
  SOURCE_CONSUMABLES_TAB,
  publishRequiredConsumablesPolicy,
} from '../dist/src/performance/required-consumables-policy.js';

const args = process.argv.slice(2);
const flagVal = (flag) => {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : undefined;
};

const envPath = flagVal('--env');
dotenv.config(envPath ? { path: envPath } : undefined);

const sourceTab = flagVal('--source-tab') ?? SOURCE_CONSUMABLES_TAB;
const targetTab = flagVal('--target-tab') ?? REQUIRED_CONSUMABLES_TAB;
const jsonOutputPath = path.resolve(flagVal('--out') ?? 'src/data/forever-consumables-policy.json');

const res = await publishRequiredConsumablesPolicy({
  sourceTab,
  targetTab,
  jsonOutputPath,
});

if (!res.ok || !res.policy) {
  console.error(`Publish failed [${res.errorCode ?? 'ERROR'}]: ${res.error}`);
  process.exit(1);
}

console.log('\n--- Official Required Consumables Policy Summary ---');
for (const sp of Object.values(res.policy.specs)) {
  const flask = sp.flask ? sp.flask.items.join(' / ') : (sp.flaskStatus === 'tbd' ? 'TBD' : '—');
  const elixirs = sp.elixirs.map(e => e.item).join('; ') || '—';
  const wep = sp.weaponBuff
    ? (sp.weaponBuff.mode === 'pick_one' ? `one of: ${sp.weaponBuff.items.join(' / ')}` : sp.weaponBuff.items.join('; '))
    : '—';
  const food = sp.food.join(' / ') || '—';
  const pots = sp.potions.join('; ') || '—';
  const rr = (sp.resourceRecovery ?? []).join('; ') || '—';
  const spec = [
    sp.ammo ? `Ammo: one of: ${sp.ammo.items.join(' / ')}` : '',
    ...sp.special,
  ].filter(Boolean).join('; ') || '—';
  console.log(`${sp.policyKey} (${sp.role}) | Flask: ${flask} | Elixirs: ${elixirs} | Wep: ${wep} | Food: ${food} | Pots: ${pots} | Resource Recovery: ${rr} | Special: ${spec}`);
}
console.log(`\nTBD items (${res.policy.tbdItems.length}):`);
for (const t of res.policy.tbdItems) {
  console.log(`  - ${t.policyKey} [${t.section}]: ${t.item}`);
}
