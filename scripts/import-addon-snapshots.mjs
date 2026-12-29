#!/usr/bin/env node
/**
 * BFFS Raid Snapshot — SavedVariables Lua parser & pre-pull policy reporter (Issue #123 / T31).
 *
 * Reads WoW: Forever SavedVariables (`BFFSRaidSnapshot.lua`) OR `/bffs export` JSON,
 * normalizes per-raid-night snapshots to `.cache/cli/addon-snapshots/<raidNight>.json`,
 * and prints a pre-pull consumables policy compliance report.
 *
 * Policy rules:
 *   - Reuses `src/data/forever-consumables-policy.json` when present (or via `--policy`),
 *     falling back cleanly to `src/data/forever-standards.json` + `src/data/forever-policy.json`.
 *   - Enforces pre-pull buffs: Tank Flask (or policy-required flask), Elixirs, Stat Food
 *     (explicitly excluding Forever `1243969 Well Fed XP Boost`), and Weapon Imbues
 *     (ONLY when `reported === true`; unreported single-client captures are labeled
 *     `unreported`, never falsely flagged as missing).
 *   - Per T29 (#119): Potions and Resource Recovery (runes, Thistle Tea, healthstones)
 *     are strictly INFORMATIONAL — never flagged as required violations.
 *   - Per R5: Players with `aurasPartial === true` are labeled `PARTIAL` with zero false
 *     missing-consumable violations.
 *
 * Usage:
 *   node scripts/import-addon-snapshots.mjs --file path/to/BFFSRaidSnapshot.lua
 *   node scripts/import-addon-snapshots.mjs --wow-dir "/mnt/c/Program Files (x86)/World of Warcraft" --account MYACCT
 *   node scripts/import-addon-snapshots.mjs --self-check
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

export const NORMALIZED_SCHEMA_VERSION = '1.0.0';

// ---------------------------------------------------------------------------
// WoW: Forever aura & consumable catalogs (mirrors src/performance/extract.ts)
// ---------------------------------------------------------------------------

export const WELL_FED_XP_BOOST_SPELL_ID = 1243969;

export const KNOWN_FLASK_AURA_IDS = new Set([
  17624, // Flask of Petrification
  17626, // Flask of the Titans
  17627, // Flask of Distilled Wisdom
  17628, // Flask of Supreme Power
  17629, // Flask of Chromatic Resistance
]);

export const KNOWN_COMBAT_FOOD_AURA_IDS = new Set([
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

export const KNOWN_ELIXIR_AURA_IDS = new Set([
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

/** Known bag item IDs captured by BFFSRaidSnapshot.lua for informational readiness reporting. */
export const BAG_ITEM_CATALOG = Object.freeze({
  // Potions (informational per T29)
  13444: { name: 'Major Mana Potion', category: 'potion', informational: true },
  13446: { name: 'Major Healing Potion', category: 'potion', informational: true },
  13442: { name: 'Mighty Rage Potion', category: 'potion', informational: true },
  13455: { name: 'Greater Stoneshield Potion', category: 'potion', informational: true },
  3387: { name: 'Limited Invulnerability Potion', category: 'potion', informational: true },
  5634: { name: 'Free Action Potion', category: 'potion', informational: true },
  // Resource Recovery (informational per T29)
  12662: { name: 'Demonic Rune', category: 'resource_recovery', informational: true },
  20520: { name: 'Dark Rune', category: 'resource_recovery', informational: true },
  7676: { name: 'Thistle Tea', category: 'resource_recovery', informational: true },
  19013: { name: 'Major Healthstone', category: 'resource_recovery', informational: true },
  // Explosives (informational)
  10646: { name: 'Goblin Sapper Charge', category: 'explosive', informational: true },
  18641: { name: 'Dense Dynamite', category: 'explosive', informational: true },
  // Pre-pull staples carried in bags
  13510: { name: 'Flask of the Titans', category: 'flask', informational: false },
  13511: { name: 'Flask of Distilled Wisdom', category: 'flask', informational: false },
  13512: { name: 'Flask of Supreme Power', category: 'flask', informational: false },
  13513: { name: 'Flask of Chromatic Resistance', category: 'flask', informational: false },
  13452: { name: 'Elixir of the Mongoose', category: 'elixir', informational: false },
  13454: { name: 'Greater Arcane Elixir', category: 'elixir', informational: false },
  9264: { name: 'Elixir of Shadow Power', category: 'elixir', informational: false },
  9206: { name: 'Elixir of Giants', category: 'elixir', informational: false },
  13447: { name: 'Elixir of the Sages', category: 'elixir', informational: false },
  13445: { name: 'Elixir of Superior Defense', category: 'elixir', informational: false },
  12820: { name: 'Winterfall Firewater', category: 'elixir', informational: false },
  20007: { name: 'Mageblood Elixir', category: 'elixir', informational: false },
  21546: { name: 'Elixir of Greater Firepower', category: 'elixir', informational: false },
  6373: { name: 'Elixir of Fire Power', category: 'elixir', informational: false },
  17708: { name: 'Elixir of Frost Power', category: 'elixir', informational: false },
  12451: { name: 'Juju Power', category: 'elixir', informational: false },
  12460: { name: 'Juju Might', category: 'elixir', informational: false },
  20749: { name: 'Brilliant Wizard Oil', category: 'weapon_buff', informational: false },
  20748: { name: 'Brilliant Mana Oil', category: 'weapon_buff', informational: false },
  20750: { name: 'Wizard Oil', category: 'weapon_buff', informational: false },
  20747: { name: 'Lesser Mana Oil', category: 'weapon_buff', informational: false },
  20746: { name: 'Lesser Wizard Oil', category: 'weapon_buff', informational: false },
  18262: { name: 'Elemental Sharpening Stone', category: 'weapon_buff', informational: false },
  12404: { name: 'Dense Sharpening Stone', category: 'weapon_buff', informational: false },
  12643: { name: 'Dense Weightstone', category: 'weapon_buff', informational: false },
  8928: { name: 'Instant Poison VI', category: 'weapon_buff', informational: false },
  20844: { name: 'Deadly Poison IV', category: 'weapon_buff', informational: false },
  20452: { name: 'Smoked Desert Dumplings', category: 'food', informational: false },
  13928: { name: 'Grilled Squid', category: 'food', informational: false },
  13931: { name: 'Nightfin Soup', category: 'food', informational: false },
  18254: { name: 'Runn Tum Tuber Surprise', category: 'food', informational: false },
  21023: { name: "Dirge's Kickin' Chimaerok Chops", category: 'food', informational: false },
});

const KNOWN_TEMP_ENCHANT_NAMES = Object.freeze({
  2506: 'Elemental Sharpening Stone',
  1643: 'Dense Sharpening Stone',
  1703: 'Dense Weightstone',
  2627: 'Wizard Oil',
  2628: 'Brilliant Wizard Oil',
  2629: 'Brilliant Mana Oil',
  2625: 'Lesser Mana Oil',
  2624: 'Lesser Wizard Oil',
  625: 'Instant Poison VI',
  2630: 'Deadly Poison V',
});

// ---------------------------------------------------------------------------
// Lua SavedVariables Lexer & Recursive-Descent Parser (zero dependencies)
// ---------------------------------------------------------------------------

function tokenizeLua(source) {
  const tokens = [];
  let i = 0;
  const len = source.length;

  while (i < len) {
    const ch = source[i];

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i += 1;
      continue;
    }

    // Comments: --[[ ... ]] or -- ...
    if (ch === '-' && source[i + 1] === '-') {
      i += 2;
      if (source[i] === '[' && source[i + 1] === '[') {
        i += 2;
        const closeIdx = source.indexOf(']]', i);
        i = closeIdx === -1 ? len : closeIdx + 2;
      } else {
        while (i < len && source[i] !== '\n') i += 1;
      }
      continue;
    }

    // Long bracket strings [[ ... ]]
    if (ch === '[' && source[i + 1] === '[') {
      i += 2;
      if (source[i] === '\n') i += 1;
      const closeIdx = source.indexOf(']]', i);
      if (closeIdx === -1) throw new SyntaxError('Unterminated Lua long string');
      tokens.push({ type: 'string', value: source.slice(i, closeIdx) });
      i = closeIdx + 2;
      continue;
    }

    // Quoted strings "..." or '...'
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      let out = '';
      while (i < len && source[i] !== quote) {
        if (source[i] === '\\') {
          i += 1;
          const esc = source[i];
          if (esc === 'n') { out += '\n'; i += 1; }
          else if (esc === 'r') { out += '\r'; i += 1; }
          else if (esc === 't') { out += '\t'; i += 1; }
          else if (esc === '\\') { out += '\\'; i += 1; }
          else if (esc === '"') { out += '"'; i += 1; }
          else if (esc === "'") { out += "'"; i += 1; }
          else if (esc >= '0' && esc <= '9') {
            let digits = esc;
            i += 1;
            for (let d = 0; d < 2 && i < len && source[i] >= '0' && source[i] <= '9'; d += 1) {
              digits += source[i];
              i += 1;
            }
            out += String.fromCharCode(parseInt(digits, 10));
          } else {
            out += esc ?? '';
            i += 1;
          }
        } else {
          out += source[i];
          i += 1;
        }
      }
      if (source[i] !== quote) throw new SyntaxError('Unterminated Lua string');
      i += 1;
      tokens.push({ type: 'string', value: out });
      continue;
    }

    // Numbers (including negative numbers)
    if (
      (ch >= '0' && ch <= '9')
      || (ch === '-' && source[i + 1] >= '0' && source[i + 1] <= '9')
      || (ch === '.' && source[i + 1] >= '0' && source[i + 1] <= '9')
    ) {
      const start = i;
      if (ch === '-') i += 1;
      if (source[i] === '0' && (source[i + 1] === 'x' || source[i + 1] === 'X')) {
        i += 2;
        while (i < len && /[0-9a-fA-F]/.test(source[i])) i += 1;
      } else {
        while (i < len && source[i] >= '0' && source[i] <= '9') i += 1;
        if (source[i] === '.') {
          i += 1;
          while (i < len && source[i] >= '0' && source[i] <= '9') i += 1;
        }
        if (source[i] === 'e' || source[i] === 'E') {
          i += 1;
          if (source[i] === '+' || source[i] === '-') i += 1;
          while (i < len && source[i] >= '0' && source[i] <= '9') i += 1;
        }
      }
      const raw = source.slice(start, i);
      tokens.push({ type: 'number', value: Number(raw) });
      continue;
    }

    // Punctuation
    if ('{}[]=,;'.includes(ch)) {
      tokens.push({ type: 'punct', value: ch });
      i += 1;
      continue;
    }

    // Identifiers & keywords
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < len && /[A-Za-z0-9_]/.test(source[i])) i += 1;
      const ident = source.slice(start, i);
      if (ident === 'true') tokens.push({ type: 'boolean', value: true });
      else if (ident === 'false') tokens.push({ type: 'boolean', value: false });
      else if (ident === 'nil') tokens.push({ type: 'nil', value: null });
      else tokens.push({ type: 'ident', value: ident });
      continue;
    }

    throw new SyntaxError(`Unexpected character '${ch}' at offset ${i}`);
  }

  return tokens;
}

/**
 * Parse a WoW SavedVariables Lua file (or JSON exported via `/bffs export`)
 * and return the requested global table (default: `BFFSRaidSnapshotDB`).
 */
export function parseLuaSavedVariables(source, varName = 'BFFSRaidSnapshotDB') {
  const trimmed = String(source ?? '').trim();
  if (!trimmed) {
    throw new Error('Input SavedVariables file is empty');
  }

  // Support direct `/bffs export` JSON paste files seamlessly
  if (trimmed.startsWith('{')) {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && varName in parsed) {
      return parsed[varName];
    }
    return parsed;
  }

  const tokens = tokenizeLua(trimmed);
  let pos = 0;

  const peek = (offset = 0) => tokens[pos + offset];
  const next = () => tokens[pos++];
  const expectPunct = (ch) => {
    const t = next();
    if (!t || t.type !== 'punct' || t.value !== ch) {
      throw new SyntaxError(`Expected '${ch}' but got ${t ? `${t.type}(${t.value})` : 'EOF'}`);
    }
  };

  function parseValue() {
    const t = peek();
    if (!t) throw new SyntaxError('Unexpected EOF while parsing Lua value');
    if (t.type === 'string' || t.type === 'number' || t.type === 'boolean' || t.type === 'nil') {
      next();
      return t.value;
    }
    if (t.type === 'punct' && t.value === '{') {
      return parseTable();
    }
    throw new SyntaxError(`Unexpected token ${t.type}(${t.value}) while parsing Lua value`);
  }

  function parseTable() {
    expectPunct('{');
    const entries = [];
    let autoIndex = 1;

    while (pos < tokens.length) {
      const t = peek();
      if (t.type === 'punct' && t.value === '}') {
        next();
        break;
      }

      let key;
      let val;

      if (t.type === 'punct' && t.value === '[') {
        next();
        key = parseValue();
        expectPunct(']');
        expectPunct('=');
        val = parseValue();
      } else if (t.type === 'ident' && peek(1)?.type === 'punct' && peek(1)?.value === '=') {
        key = next().value;
        expectPunct('=');
        val = parseValue();
      } else {
        key = autoIndex;
        autoIndex += 1;
        val = parseValue();
      }

      entries.push([key, val]);

      const sep = peek();
      if (sep && sep.type === 'punct' && (sep.value === ',' || sep.value === ';')) {
        next();
      }
    }

    if (entries.length === 0) {
      return {};
    }

    // Convert pure sequential 1..N integer-keyed Lua tables into JS arrays
    let isSequentialArray = true;
    const seenIndices = new Set();
    for (const [k] of entries) {
      if (typeof k !== 'number' || !Number.isInteger(k) || k < 1 || seenIndices.has(k)) {
        isSequentialArray = false;
        break;
      }
      seenIndices.add(k);
    }
    if (isSequentialArray) {
      for (let idx = 1; idx <= entries.length; idx += 1) {
        if (!seenIndices.has(idx)) {
          isSequentialArray = false;
          break;
        }
      }
    }

    if (isSequentialArray) {
      const arr = new Array(entries.length);
      for (const [k, v] of entries) {
        arr[k - 1] = v;
      }
      return arr;
    }

    const obj = {};
    for (const [k, v] of entries) {
      obj[String(k)] = v;
    }
    return obj;
  }

  const globals = {};
  while (pos < tokens.length) {
    const t = next();
    if (t.type === 'ident' && peek()?.type === 'punct' && peek()?.value === '=') {
      expectPunct('=');
      globals[t.value] = parseValue();
      if (peek()?.type === 'punct' && peek()?.value === ';') next();
    }
  }

  if (!(varName in globals)) {
    throw new Error(`Global variable '${varName}' not found in Lua SavedVariables file`);
  }
  return globals[varName];
}

// ---------------------------------------------------------------------------
// Policy & Standards Loader
// Supports BOTH `forever-consumables-policy.json` (PR #112) AND
// `forever-standards.json` + `forever-policy.json` (on main).
// ---------------------------------------------------------------------------

function normalizeSlug(str) {
  return String(str ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

const DEFAULT_ROLE_BY_CLASS_SPEC = Object.freeze({
  'warrior:protection': 'tank',
  'paladin:protection': 'tank',
  'druid:feral-tank': 'tank',
  'druid:guardian': 'tank',
  'paladin:holy': 'healer',
  'priest:holy': 'healer',
  'priest:discipline': 'healer',
  'shaman:restoration': 'healer',
  'druid:restoration': 'healer',
});

export function loadConsumablesPolicy(options = {}) {
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const consumablesPolicyPath = options.policyPath
    ? path.resolve(options.policyPath)
    : path.join(repoRoot, 'src/data/forever-consumables-policy.json');
  const standardsPath = path.join(repoRoot, 'src/data/forever-standards.json');
  const basePolicyPath = path.join(repoRoot, 'src/data/forever-policy.json');

  const standards = fs.existsSync(standardsPath)
    ? JSON.parse(fs.readFileSync(standardsPath, 'utf8'))
    : null;
  const basePolicy = fs.existsSync(basePolicyPath)
    ? JSON.parse(fs.readFileSync(basePolicyPath, 'utf8'))
    : null;

  let consumablesPolicy = options.consumablesPolicyObj ?? null;
  let sourceLabel = 'forever-standards.json + forever-policy.json';
  if (!consumablesPolicy && fs.existsSync(consumablesPolicyPath)) {
    consumablesPolicy = JSON.parse(fs.readFileSync(consumablesPolicyPath, 'utf8'));
    sourceLabel = path.relative(repoRoot, consumablesPolicyPath) || consumablesPolicyPath;
  } else if (options.consumablesPolicyObj) {
    sourceLabel = 'forever-consumables-policy.json (in-memory)';
  }

  return {
    source: sourceLabel,
    policyVersion: consumablesPolicy?.policyVersion ?? basePolicy?.policyVersion ?? 'unknown',
    standardsVersion: standards?.standardsVersion ?? null,
    consumablesPolicy,
    standards,
    basePolicy,
  };
}

/**
 * Resolve pre-pull consumable requirements for a given class + spec.
 * Potions and Resource Recovery are ALWAYS informational per T29 (#119).
 */
export function resolveSpecPrePullRequirements(loadedPolicy, className, specName) {
  const clsSlug = normalizeSlug(className);
  const specSlug = normalizeSlug(specName);
  const stdKey = clsSlug && specSlug ? `${clsSlug}:${specSlug}` : '';

  const baselineCtx = loadedPolicy.basePolicy?.contexts?.[loadedPolicy.basePolicy?.defaultContext ?? 'baseline'];
  const flaskRequiredRoles = new Set(baselineCtx?.flaskPolicy?.requiredRoles ?? ['tank']);
  const baselineMinElixirs = baselineCtx?.consumableRequirements?.minElixirs ?? 1;
  const baselineFoodRequired = baselineCtx?.consumableRequirements?.foodRequired ?? true;
  const baselineWeaponRequired = baselineCtx?.consumableRequirements?.weaponBuffRequiredWhenApplicable ?? true;

  // 1. Prefer `forever-consumables-policy.json` when available
  const cp = loadedPolicy.consumablesPolicy;
  if (cp && cp.specs) {
    let policyKey = null;
    if (stdKey && cp.aliasMap?.[stdKey]) {
      policyKey = cp.aliasMap[stdKey];
    } else if (className && specName) {
      const capClass = className[0].toUpperCase() + className.slice(1).toLowerCase();
      const capSpec = specName;
      policyKey = cp.wclAliasMap?.[`${capClass}/${capSpec}`] ?? cp.wclAliasMap?.[`${capClass}/All`] ?? null;
    }

    const specEntry = policyKey ? cp.specs[policyKey] : null;
    if (specEntry) {
      const role = String(specEntry.role ?? 'dps').toLowerCase();
      const flaskItems = specEntry.flask?.items ?? [];
      const elixirItems = (specEntry.elixirs ?? []).map((e) => e.item).filter(Boolean);
      const weaponItems = specEntry.weaponBuff?.items ?? [];
      const foodDisplay = specEntry.foodDisplay ?? specEntry.foodBest ?? 'Feast / Stat Food';
      return {
        policyKey,
        role,
        source: 'forever-consumables-policy',
        flaskRequired: flaskItems.length > 0 || flaskRequiredRoles.has(role),
        flaskExamples: flaskItems.length > 0 ? flaskItems : ['Flask of the Titans'],
        minElixirs: elixirItems.length > 0 ? Math.min(baselineMinElixirs, elixirItems.length) : 0,
        elixirExamples: elixirItems,
        foodRequired: Boolean(specEntry.foodBest || (specEntry.food && specEntry.food.length > 0) || baselineFoodRequired),
        foodExamples: [foodDisplay],
        weaponBuffApplicable: baselineWeaponRequired && weaponItems.length > 0,
        weaponBuffExamples: weaponItems,
      };
    }
  }

  // 2. Fallback to `forever-standards.json` + `forever-policy.json`
  const stdSpec = stdKey ? loadedPolicy.standards?.specs?.[stdKey] : null;
  const role = stdSpec?.role ?? DEFAULT_ROLE_BY_CLASS_SPEC[stdKey] ?? 'dps';
  const roleBase = loadedPolicy.standards?.roleBaselines?.[role] ?? loadedPolicy.standards?.roleBaselines?.dps;

  const extractNames = (arr) => (Array.isArray(arr) ? arr.map((x) => x.name).filter(Boolean).slice(0, 4) : []);
  const weaponApplicable = stdSpec?.applicability?.weaponBuffApplicable ?? roleBase?.weaponBuffApplicable ?? true;

  return {
    policyKey: stdKey || `${clsSlug || 'unknown'}:${specSlug || 'unknown'}`,
    role,
    source: stdSpec ? 'forever-standards' : 'role-baseline',
    flaskRequired: flaskRequiredRoles.has(role),
    flaskExamples: extractNames(roleBase?.flasks).length > 0 ? extractNames(roleBase?.flasks) : ['Flask of the Titans'],
    minElixirs: baselineMinElixirs,
    elixirExamples: extractNames(roleBase?.elixirs),
    foodRequired: baselineFoodRequired,
    foodExamples: extractNames(roleBase?.food),
    weaponBuffApplicable: Boolean(baselineWeaponRequired && weaponApplicable),
    weaponBuffExamples: extractNames(roleBase?.weaponBuff),
  };
}

// ---------------------------------------------------------------------------
// Aura & Consumable Classification
// ---------------------------------------------------------------------------

export function classifyPlayerAuras(auras) {
  const flasks = [];
  const elixirs = [];
  const foods = [];
  let sawXpBoost = false;

  for (const aura of Array.isArray(auras) ? auras : []) {
    const id = Number(aura?.spellId ?? aura?.abilityId ?? 0);
    const name = String(aura?.name ?? '');
    const lower = name.toLowerCase();

    if (id === WELL_FED_XP_BOOST_SPELL_ID || /well fed xp boost/i.test(name)) {
      sawXpBoost = true;
      continue;
    }

    if (KNOWN_FLASK_AURA_IDS.has(id) || /\bflask\b/i.test(lower) || /^(supreme power|distilled wisdom|chromatic resistance)$/i.test(name.trim())) {
      flasks.push({ spellId: id, name, remSec: aura.remSec ?? null });
      continue;
    }

    if (
      KNOWN_COMBAT_FOOD_AURA_IDS.has(id)
      || /\bwell fed\b/i.test(lower)
      || /increased (stamina|spirit|strength|agility|intellect|spell|healing|attack power)/i.test(lower)
    ) {
      foods.push({ spellId: id, name, remSec: aura.remSec ?? null });
      continue;
    }

    if (
      KNOWN_ELIXIR_AURA_IDS.has(id)
      || /\belixir\b/i.test(lower)
      || /\bfirewater\b/i.test(lower)
      || /\bjuju\b/i.test(lower)
      || /\brumsey rum\b/i.test(lower)
      || /\bgordok green grog\b/i.test(lower)
      || /\bkreeg'?s stout\b/i.test(lower)
      || /\bmageblood\b/i.test(lower)
      || /\bgift of arthas\b/i.test(lower)
      || /\b(greater arcane|shadow power|nature power|holy power|firepower|greater strength|greater agility|greater defense|greater fortitude)\b/i.test(lower)
    ) {
      elixirs.push({ spellId: id, name, remSec: aura.remSec ?? null });
    }
  }

  return {
    flasks,
    elixirs,
    foods,
    hasWellFedXpBoostOnly: sawXpBoost && foods.length === 0,
  };
}

function classifyBagCounts(bagCounts) {
  const informational = [];
  const prePullStock = [];
  if (!bagCounts || typeof bagCounts !== 'object') {
    return { informational, prePullStock };
  }

  for (const [rawId, rawQty] of Object.entries(bagCounts)) {
    const itemId = Number(rawId);
    const qty = Number(rawQty);
    if (!Number.isFinite(itemId) || !Number.isFinite(qty) || qty <= 0) continue;
    const entry = BAG_ITEM_CATALOG[itemId] ?? { name: `Item ${itemId}`, category: 'unknown', informational: true };
    const item = { itemId, name: entry.name, category: entry.category, count: qty };
    if (entry.informational) {
      informational.push(item);
    } else {
      prePullStock.push(item);
    }
  }

  informational.sort((a, b) => a.name.localeCompare(b.name));
  prePullStock.sort((a, b) => a.name.localeCompare(b.name));
  return { informational, prePullStock };
}

function normalizeImbues(rawImbues) {
  const out = { mh: null, oh: null };
  if (!rawImbues || typeof rawImbues !== 'object') return out;
  for (const slot of ['mh', 'oh']) {
    const im = rawImbues[slot];
    if (im && typeof im === 'object' && Number(im.enchantId) > 0) {
      const enchantId = Number(im.enchantId);
      out[slot] = {
        enchantId,
        name: KNOWN_TEMP_ENCHANT_NAMES[enchantId] ?? `Temp Enchant #${enchantId}`,
        remSec: Number.isFinite(Number(im.remSec)) ? Number(im.remSec) : 0,
        charges: Number.isFinite(Number(im.charges)) ? Number(im.charges) : 0,
      };
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Pre-Pull Policy Evaluation & Normalization
// ---------------------------------------------------------------------------

export function evaluatePlayerPrePull(playerName, rawPlayer, loadedPolicy) {
  const className = String(rawPlayer?.class ?? 'UNKNOWN');
  const specName = rawPlayer?.spec ? String(rawPlayer.spec) : null;
  const reported = Boolean(rawPlayer?.reported);
  const aurasPartial = Boolean(rawPlayer?.aurasPartial);
  const auras = Array.isArray(rawPlayer?.auras) ? rawPlayer.auras : [];
  const imbues = normalizeImbues(rawPlayer?.imbues);
  const { informational, prePullStock } = classifyBagCounts(rawPlayer?.bagCounts);
  const classified = classifyPlayerAuras(auras);
  const req = resolveSpecPrePullRequirements(loadedPolicy, className, specName);

  const violations = [];

  // Weapon imbue status: NEVER falsely flag missing when player did not report via addon
  let weaponBuffStatus = 'not_applicable';
  if (req.weaponBuffApplicable) {
    if (!reported) {
      weaponBuffStatus = 'unreported';
    } else if (imbues.mh || imbues.oh) {
      weaponBuffStatus = 'present';
    } else {
      weaponBuffStatus = 'missing';
      violations.push({
        flag: 'MISSING_WEAPON_BUFF',
        category: 'Weapon Buff',
        message: `Missing weapon oil/stone (${req.weaponBuffExamples.slice(0, 2).join(' / ') || 'role weapon buff'})`,
      });
    }
  }

  // Aura-based checks: SKIP if aurasPartial === true (R5 secret-value protection)
  if (!aurasPartial) {
    if (req.flaskRequired && classified.flasks.length === 0) {
      const flag = req.role === 'tank' ? 'TANK_MISSING_FLASK' : 'MISSING_FLASK';
      violations.push({
        flag,
        category: 'Flask',
        message: req.role === 'tank'
          ? `Tank missing flask (${req.flaskExamples.slice(0, 2).join(' / ')})`
          : `Missing required flask (${req.flaskExamples.slice(0, 2).join(' / ')})`,
      });
    }

    if (req.minElixirs > 0 && classified.elixirs.length < req.minElixirs) {
      violations.push({
        flag: 'MISSING_ELIXIR',
        category: 'Elixir',
        message: `Missing elixir (${classified.elixirs.length}/${req.minElixirs}; e.g. ${req.elixirExamples.slice(0, 2).join(' / ') || 'role elixir'})`,
      });
    }

    if (req.foodRequired && classified.foods.length === 0) {
      violations.push({
        flag: 'MISSING_FOOD',
        category: 'Food',
        message: classified.hasWellFedXpBoostOnly
          ? `Missing stat food (only Well Fed XP Boost ${WELL_FED_XP_BOOST_SPELL_ID} active)`
          : `Missing stat food (${req.foodExamples.slice(0, 2).join(' / ') || 'Feast / Stat Food'})`,
      });
    }
  }

  let status = 'OK';
  if (aurasPartial) {
    status = 'PARTIAL';
  } else if (violations.length > 0) {
    status = 'MISSING';
  }

  return {
    name: playerName,
    class: className,
    spec: specName,
    role: req.role,
    policyKey: req.policyKey,
    reported,
    aurasPartial,
    status,
    detected: {
      flasks: classified.flasks,
      elixirs: classified.elixirs,
      foods: classified.foods,
      hasWellFedXpBoostOnly: classified.hasWellFedXpBoostOnly,
      weaponBuffStatus,
      imbues,
      gearEnchantCount: rawPlayer?.gearEnchants && typeof rawPlayer.gearEnchants === 'object'
        ? Object.values(rawPlayer.gearEnchants).filter((id) => Number(id) > 0).length
        : 0,
    },
    violations,
    // Strictly informational per T29 (#119): potions, runes, Thistle Tea, healthstones, explosives
    informational: {
      potionsAndRecovery: informational,
      prePullBagStock: prePullStock,
    },
  };
}

export function normalizeAddonSnapshots(rawDb, options = {}) {
  const loadedPolicy = options.loadedPolicy ?? loadConsumablesPolicy(options);
  const nightFilter = options.night ?? null;

  const rawSnapshots = Array.isArray(rawDb?.snapshots) ? rawDb.snapshots : [];
  const byNight = new Map();

  for (const rawSnap of rawSnapshots) {
    if (!rawSnap || typeof rawSnap !== 'object') continue;
    const ts = Number(rawSnap.ts) || 0;
    const raidNight = String(rawSnap.raidNight ?? (ts > 0 ? new Date((ts - 4 * 3600) * 1000).toISOString().slice(0, 10) : 'unknown'));
    if (nightFilter && raidNight !== nightFilter) continue;

    const rawPlayers = rawSnap.players && typeof rawSnap.players === 'object' ? rawSnap.players : {};
    const playerNames = Object.keys(rawPlayers).sort((a, b) => a.localeCompare(b));
    const evaluatedPlayers = playerNames.map((name) => evaluatePlayerPrePull(name, rawPlayers[name], loadedPolicy));

    const summary = {
      totalPlayers: evaluatedPlayers.length,
      okCount: evaluatedPlayers.filter((p) => p.status === 'OK').length,
      missingCount: evaluatedPlayers.filter((p) => p.status === 'MISSING').length,
      partialCount: evaluatedPlayers.filter((p) => p.status === 'PARTIAL').length,
      unreportedImbueCount: evaluatedPlayers.filter((p) => p.detected.weaponBuffStatus === 'unreported').length,
      totalViolations: evaluatedPlayers.reduce((sum, p) => sum + p.violations.length, 0),
    };

    const normalizedSnap = {
      ts,
      isoTime: ts > 0 ? new Date(ts * 1000).toISOString() : null,
      raidNight,
      trigger: String(rawSnap.trigger ?? 'UNKNOWN'),
      initiator: rawSnap.initiator ?? null,
      initiatorSecret: Boolean(rawSnap.initiatorSecret),
      encounterId: rawSnap.encounterId ?? null,
      encounterName: rawSnap.encounterName ?? null,
      zoneName: rawSnap.zoneName ?? null,
      groupSize: Number(rawSnap.groupSize) || evaluatedPlayers.length,
      snapshotAgeSec: rawSnap.snapshotAgeSec ?? null,
      partial: Boolean(rawSnap.partial),
      partialReasons: Array.isArray(rawSnap.partialReasons) ? rawSnap.partialReasons : [],
      readyCheck: rawSnap.readyCheck ?? null,
      summary,
      players: evaluatedPlayers,
    };

    if (!byNight.has(raidNight)) byNight.set(raidNight, []);
    byNight.get(raidNight).push(normalizedSnap);
  }

  const nights = {};
  for (const [raidNight, snaps] of byNight.entries()) {
    snaps.sort((a, b) => a.ts - b.ts);
    nights[raidNight] = {
      schemaVersion: NORMALIZED_SCHEMA_VERSION,
      raidNight,
      sourceAddonVersion: String(rawDb?.addonVersion ?? 'unknown'),
      sourceSchemaVersion: Number(rawDb?.schemaVersion ?? 1),
      importedAt: options.importedAt ?? new Date().toISOString(),
      policy: {
        source: loadedPolicy.source,
        policyVersion: loadedPolicy.policyVersion,
        standardsVersion: loadedPolicy.standardsVersion,
        potionsAndRecoveryMode: 'informational-only (T29)',
      },
      snapshotCount: snaps.length,
      snapshots: snaps,
    };
  }

  return nights;
}

// ---------------------------------------------------------------------------
// CLI Report Formatter
// ---------------------------------------------------------------------------

export function formatPrePullReport(nightData) {
  const lines = [];
  lines.push(`=== BFFS Pre-Pull Addon Report — ${nightData.raidNight} ===`);
  lines.push(
    `Policy: ${nightData.policy.source} (v${nightData.policy.policyVersion}) | `
    + `Potions & Resource Recovery: ${nightData.policy.potionsAndRecoveryMode} | `
    + `Snapshots: ${nightData.snapshotCount}`,
  );
  lines.push('');

  for (let i = 0; i < nightData.snapshots.length; i += 1) {
    const s = nightData.snapshots[i];
    const encLabel = s.encounterName
      ? ` — ${s.encounterName}${s.encounterId ? ` (#${s.encounterId})` : ''}`
      : (s.zoneName ? ` — ${s.zoneName}` : '');
    const ageLabel = s.snapshotAgeSec != null ? ` [age ${s.snapshotAgeSec}s]` : '';
    lines.push(
      `[#${i + 1}] ${s.trigger}${encLabel} @ ${s.isoTime ?? s.ts}${ageLabel} `
      + `(OK ${s.summary.okCount}, MISSING ${s.summary.missingCount}, PARTIAL ${s.summary.partialCount})`,
    );

    for (const p of s.players) {
      const specLabel = `${p.class}${p.spec ? `/${p.spec}` : ''} (${p.role})`;
      const imbueNote = p.detected.weaponBuffStatus === 'unreported'
        ? ' [imbue: unreported]'
        : (p.detected.weaponBuffStatus === 'present'
          ? ` [imbue: ${(p.detected.imbues.mh ?? p.detected.imbues.oh)?.name ?? 'active'}]`
          : '');
      const infoItems = p.informational.potionsAndRecovery
        .map((it) => `${it.name} x${it.count}`)
        .join(', ');
      const infoNote = infoItems ? ` | info (T29): ${infoItems}` : '';

      if (p.status === 'OK') {
        lines.push(`  [OK]      ${p.name} (${specLabel})${imbueNote}${infoNote}`);
      } else if (p.status === 'PARTIAL') {
        lines.push(`  [PARTIAL] ${p.name} (${specLabel}) — secret/partial aura read; skipped missing checks${imbueNote}${infoNote}`);
      } else {
        const issueStr = p.violations.map((v) => v.message).join('; ');
        lines.push(`  [MISSING] ${p.name} (${specLabel}) — ${issueStr}${imbueNote}${infoNote}`);
      }
    }
    lines.push('');
  }

  return lines.join('\n').trimEnd();
}

// ---------------------------------------------------------------------------
// Default SavedVariables Path Resolver & End-to-End Importer
// ---------------------------------------------------------------------------

export function findDefaultSavedVariablesPath(options = {}) {
  if (options.file) return path.resolve(options.file);

  const candidates = [];
  const envDir = options.wowDir ?? process.env.WOW_FOREVER_DIR ?? process.env.WOW_DIR;
  const account = options.account ?? process.env.WOW_ACCOUNT;

  const rootDirs = [
    envDir,
    '/mnt/c/Program Files (x86)/World of Warcraft',
    '/mnt/c/Program Files/World of Warcraft',
    'C:\\Program Files (x86)\\World of Warcraft',
    path.join(os.homedir(), 'Games/world-of-warcraft/drive_c/Program Files (x86)/World of Warcraft'),
    path.join(os.homedir(), '.wine/drive_c/Program Files (x86)/World of Warcraft'),
  ].filter(Boolean);

  for (const root of rootDirs) {
    const wtfAcctDir = path.join(root, '_forever_', 'WTF', 'Account');
    if (account) {
      candidates.push(path.join(wtfAcctDir, account, 'SavedVariables', 'BFFSRaidSnapshot.lua'));
    } else if (fs.existsSync(wtfAcctDir)) {
      for (const acctEntry of fs.readdirSync(wtfAcctDir)) {
        if (acctEntry === 'SavedVariables') continue;
        candidates.push(path.join(wtfAcctDir, acctEntry, 'SavedVariables', 'BFFSRaidSnapshot.lua'));
      }
    }
  }

  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

export function importAddonSnapshots(options = {}) {
  const inputPath = findDefaultSavedVariablesPath(options);
  if (!inputPath) {
    throw new Error(
      'Could not find BFFSRaidSnapshot.lua. Pass --file <path> or set --wow-dir + --account (or WOW_FOREVER_DIR).',
    );
  }
  if (!fs.existsSync(inputPath)) {
    throw new Error(`SavedVariables file not found: ${inputPath}`);
  }

  const rawText = fs.readFileSync(inputPath, 'utf8');
  const rawDb = parseLuaSavedVariables(rawText, 'BFFSRaidSnapshotDB');
  const loadedPolicy = loadConsumablesPolicy(options);
  const nights = normalizeAddonSnapshots(rawDb, {
    loadedPolicy,
    night: options.night ?? null,
    importedAt: options.importedAt,
  });

  const outDir = path.resolve(options.outDir ?? path.join(REPO_ROOT, '.cache/cli/addon-snapshots'));
  fs.mkdirSync(outDir, { recursive: true });

  const writtenFiles = [];
  for (const [raidNight, nightData] of Object.entries(nights)) {
    const outPath = path.join(outDir, `${raidNight}.json`);
    fs.writeFileSync(outPath, `${JSON.stringify(nightData, null, 2)}\n`, 'utf8');
    writtenFiles.push(outPath);
  }

  return { inputPath, outDir, writtenFiles, nights };
}

// ---------------------------------------------------------------------------
// Self-check suite (node:assert/strict, zero test framework required)
// ---------------------------------------------------------------------------

export function runSelfCheck() {
  const fixturePath = path.join(REPO_ROOT, 'addons/bffs-raid-snapshot/fixtures/BFFSRaidSnapshot.sample.lua');
  assert.ok(fs.existsSync(fixturePath), `Fixture missing: ${fixturePath}`);

  const tmpOutDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bffs-addon-selfcheck-'));
  try {
    // 1. Parse + import Lua SavedVariables fixture
    const res = importAddonSnapshots({
      file: fixturePath,
      outDir: tmpOutDir,
      importedAt: '2026-12-28T23:00:00.000Z',
    });

    assert.equal(res.writtenFiles.length, 1, 'Expected 1 normalized raid-night file');
    const outFile = path.join(tmpOutDir, '2026-12-28.json');
    assert.ok(fs.existsSync(outFile), 'Expected 2026-12-28.json output file');

    const night = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    assert.equal(night.raidNight, '2026-12-28');
    assert.equal(night.snapshotCount, 2);

    // Snapshot 1: READY_CHECK
    const snap1 = night.snapshots[0];
    assert.equal(snap1.trigger, 'READY_CHECK');
    assert.equal(snap1.initiator, 'Sokr');
    assert.equal(snap1.readyCheck.confirms['Thunder Mage'].secret, true);
    assert.equal(snap1.readyCheck.confirms['Thunder Mage'].status, 'arrived');

    const byName = (snap, name) => snap.players.find((p) => p.name === name);

    // Sokr: clean tank with flask, elixir, food, MH stone, informational potions
    const sokr = byName(snap1, 'Sokr');
    assert.equal(sokr.status, 'OK');
    assert.equal(sokr.violations.length, 0);
    assert.equal(sokr.detected.weaponBuffStatus, 'present');
    assert.equal(sokr.detected.imbues.mh.name, 'Elemental Sharpening Stone');
    assert.equal(sokr.informational.potionsAndRecovery.length, 2);

    // Apple Pi: tank missing flask -> TANK_MISSING_FLASK
    const apple = byName(snap1, 'Apple Pi');
    assert.equal(apple.status, 'MISSING');
    assert.deepEqual(apple.violations.map((v) => v.flag), ['TANK_MISSING_FLASK']);

    // Thunder Mage: XP boost 1243969 ONLY + missing flask/elixir + potions/runes in bags (T29 informational ONLY)
    const mage = byName(snap1, 'Thunder Mage');
    assert.equal(mage.status, 'MISSING');
    assert.equal(mage.detected.hasWellFedXpBoostOnly, true);
    assert.deepEqual(mage.violations.map((v) => v.flag).sort(), ['MISSING_ELIXIR', 'MISSING_FLASK', 'MISSING_FOOD']);
    assert.ok(
      mage.informational.potionsAndRecovery.some((i) => i.itemId === 13444 && i.category === 'potion'),
      'Major Mana Potion should be informational only (T29)',
    );
    assert.ok(
      mage.informational.potionsAndRecovery.some((i) => i.itemId === 12662 && i.category === 'resource_recovery'),
      'Demonic Rune should be informational only (T29)',
    );

    // Miyo Xd: reported=false single-client capture -> weapon buff unreported, NOT missing!
    const miyo = byName(snap1, 'Miyo Xd');
    assert.equal(miyo.status, 'OK');
    assert.equal(miyo.violations.length, 0);
    assert.equal(miyo.detected.weaponBuffStatus, 'unreported');

    // Ragorog: aurasPartial=true -> PARTIAL status, zero false violations
    const ragorog = byName(snap1, 'Ragorog');
    assert.equal(ragorog.status, 'PARTIAL');
    assert.equal(ragorog.violations.length, 0);

    // Snapshot 2: ENCOUNTER_START frozen snapshot
    const snap2 = night.snapshots[1];
    assert.equal(snap2.trigger, 'ENCOUNTER_START');
    assert.equal(snap2.encounterId, 3337);
    assert.equal(snap2.encounterName, 'Bandalar, Summit Guardian');
    assert.equal(snap2.snapshotAgeSec, 3);
    assert.equal(byName(snap2, 'Thunder Mage').status, 'OK');
    assert.deepEqual(byName(snap2, 'Apple Pi').violations.map((v) => v.flag), ['TANK_MISSING_FLASK']);

    // 2. Verify JSON `/bffs export` compatibility
    const parsedFromLua = parseLuaSavedVariables(fs.readFileSync(fixturePath, 'utf8'));
    const parsedFromJson = parseLuaSavedVariables(JSON.stringify(parsedFromLua));
    assert.equal(parsedFromJson.snapshots.length, 2);

    // 3. Verify fallback to `forever-standards.json` + `forever-policy.json` (when consumables policy absent)
    const loadedFallback = loadConsumablesPolicy({ policyPath: path.join(tmpOutDir, 'nonexistent-policy.json') });
    const mageFallbackEval = evaluatePlayerPrePull('Thunder Mage', parsedFromLua.snapshots[0].players['Thunder Mage'], loadedFallback);
    // Under base forever-policy.json, non-tank flask is optional; elixir + food required, potions/runes still informational
    assert.deepEqual(
      mageFallbackEval.violations.map((v) => v.flag).sort(),
      ['MISSING_ELIXIR', 'MISSING_FOOD'],
    );

    // 4. Verify human-readable report formatting
    const reportText = formatPrePullReport(night);
    assert.ok(reportText.includes('BFFS Pre-Pull Addon Report — 2026-12-28'));
    assert.ok(reportText.includes('T29'));
    assert.ok(reportText.includes('[imbue: unreported]'));
    assert.ok(reportText.includes('[PARTIAL] Ragorog'));

    console.log('Self-check PASSED (Lua parser, JSON export parser, normalization, forever-consumables-policy + fallback, T29 informational potions/runes, unreported imbues, aurasPartial guard).');
    console.log('');
    console.log(reportText);
  } finally {
    fs.rmSync(tmpOutDir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// CLI Entrypoint
// ---------------------------------------------------------------------------

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--self-check') opts.selfCheck = true;
    else if (a === '--quiet') opts.quiet = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--file' && argv[i + 1]) opts.file = argv[++i];
    else if (a === '--wow-dir' && argv[i + 1]) opts.wowDir = argv[++i];
    else if (a === '--account' && argv[i + 1]) opts.account = argv[++i];
    else if (a === '--out-dir' && argv[i + 1]) opts.outDir = argv[++i];
    else if (a === '--night' && argv[i + 1]) opts.night = argv[++i];
    else if (a === '--policy' && argv[i + 1]) opts.policyPath = argv[++i];
    else throw new Error(`Unknown or incomplete argument: ${a}`);
  }
  return opts;
}

function printUsage() {
  console.log(`Usage: node scripts/import-addon-snapshots.mjs [options]

Options:
  --file <path>      Path to BFFSRaidSnapshot.lua (or /bffs export JSON)
  --wow-dir <dir>    WoW root directory (auto-checks _forever_/WTF/Account/<acct>/SavedVariables/)
  --account <name>   WoW Account folder name under WTF/Account/
  --out-dir <dir>    Output directory (default: .cache/cli/addon-snapshots)
  --night <date>     Filter to a single YYYY-MM-DD raid night
  --policy <path>    Override consumables policy JSON path
  --quiet            Write JSON only; suppress stdout policy report
  --self-check       Run built-in assert verification against fixture
  -h, --help         Show this help`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    if (opts.help) {
      printUsage();
      process.exit(0);
    }
    if (opts.selfCheck) {
      runSelfCheck();
      process.exit(0);
    }
    const result = importAddonSnapshots(opts);
    if (!opts.quiet) {
      console.log(`Imported ${result.inputPath} -> ${result.writtenFiles.join(', ')}\n`);
      for (const nightData of Object.values(result.nights)) {
        console.log(formatPrePullReport(nightData));
        console.log('');
      }
    }
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
