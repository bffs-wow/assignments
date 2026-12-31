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

/**
 * Class names returned by WoW: Forever's GetInspectSpecialization / GetSpecializationInfo
 * instead of actual spec names (Issue #126 / T32). Never accept these as specs.
 */
export const CLASS_ONLY_NAMES = new Set([
  'warrior',
  'paladin',
  'hunter',
  'rogue',
  'priest',
  'shaman',
  'mage',
  'warlock',
  'druid',
  'deathknight',
  'monk',
  'demonhunter',
  'evoker',
]);

/**
 * WoW: Forever Phase 1 `nodeID -> weight` centroids (synced with
 * `src/performance/talent-tree.ts` `FOREVER_TALENT_NODE_SPEC_SEED`).
 */
export const FOREVER_TALENT_NODE_SPEC_SEED = Object.freeze({
  hunter: {
    Marksmanship: {
      104960: 5, 104996: 5, 104997: 1, 104998: 5, 104999: 2, 105001: 2,
      105002: 5, 105004: 1, 105005: 2, 105006: 4, 105007: 1, 105008: 5,
      105009: 5, 105011: 5, 110870: 3,
    },
    Survival: {
      104960: 5, 104966: 1, 104969: 5, 104975: 2, 104976: 3, 104981: 1,
      104983: 1, 104985: 2, 104987: 3, 104991: 2, 104993: 2, 104995: 3,
      104996: 5, 105008: 5, 105011: 5, 110860: 1, 110861: 5,
    },
  },
  druid: {
    Balance: {
      104917: 2, 104920: 3, 104922: 5, 104923: 5, 104924: 5, 104925: 3,
      104927: 2, 104928: 1, 104929: 2, 104930: 1, 104931: 2, 104932: 5,
      104934: 1, 104935: 3, 104936: 5, 104937: 1, 104957: 5, 104958: 1,
    },
    Feral: {
      104922: 5, 104924: 3, 104938: 5, 104940: 3, 104942: 2, 104943: 2,
      104944: 1, 104945: 3, 104946: 2, 104947: 2, 104948: 2, 104950: 2,
      104951: 1, 104952: 3, 104953: 5, 104954: 2, 104955: 1, 104958: 5,
      113563: 1,
    },
    Restoration: {
      104910: 1, 104911: 3, 104912: 1, 104913: 5, 104914: 3, 104915: 1,
      104916: 5, 104918: 1, 104920: 3, 104921: 1, 104922: 5, 104924: 5,
      104925: 2, 104927: 2, 104928: 1, 104929: 2, 104957: 5, 104958: 5,
    },
  },
  paladin: {
    Holy: {
      105320: 1, 105321: 5, 105323: 1, 105324: 2, 105325: 1, 105327: 1,
      105329: 5, 105330: 1, 105332: 5, 105333: 3, 105335: 5, 105632: 2,
      105699: 2, 105701: 3, 105703: 3, 105706: 5, 110871: 2, 110873: 2,
      113631: 2,
    },
    Protection: {
      105625: 1, 105626: 5, 105627: 5, 105628: 1, 105630: 3, 105632: 2,
      105634: 3, 105636: 5, 105638: 3, 105699: 2, 105700: 1, 105701: 3,
      105703: 3, 105705: 2, 105707: 5, 110874: 2, 110875: 1, 110878: 1,
      110879: 3,
    },
    Retribution: {
      105331: 1, 105332: 5, 105334: 5, 105638: 3, 105692: 1, 105693: 3,
      105694: 1, 105696: 1, 105697: 3, 105699: 2, 105700: 1, 105701: 3,
      105703: 3, 105704: 2, 105705: 2, 105706: 5, 110882: 5, 113630: 5,
    },
  },
  priest: {
    Holy: {
      105837: 5, 105842: 1, 105843: 3, 105844: 1, 105846: 2, 105848: 1,
      105849: 5, 105851: 1, 105852: 3, 105853: 5, 105854: 1, 105855: 1,
      105856: 1, 105858: 3, 105860: 3, 105863: 4, 105866: 3, 105867: 1,
      110855: 5,
    },
    Shadow: {
      105817: 1, 105818: 5, 105819: 2, 105820: 1, 105821: 3, 105823: 5,
      105824: 1, 105825: 2, 105826: 1, 105829: 2, 105830: 2, 105831: 5,
      105837: 4, 105843: 3, 105844: 1, 105848: 2, 105849: 5, 105867: 2,
      110851: 5, 110854: 1,
    },
  },
  shaman: {
    Elemental: {
      104728: 1, 104729: 5, 104732: 1, 104734: 3, 104735: 5, 104736: 1,
      104753: 4, 104758: 1, 104759: 3, 104760: 1, 104762: 1, 104763: 3,
      104764: 2, 104766: 5, 104768: 1, 104770: 3, 104771: 3, 104772: 5,
      104773: 3,
    },
    Enhancement: {
      104740: 1, 104741: 5, 104742: 2, 104743: 1, 104744: 2, 104745: 1,
      104747: 5, 104749: 1, 104750: 2, 104752: 2, 104753: 5, 104755: 3,
      104756: 4, 104764: 2, 104767: 3, 104768: 1, 104769: 3, 104770: 3,
      104772: 5,
    },
    Restoration: {
      104724: 1, 104725: 5, 104726: 1, 104727: 3, 104728: 1, 104729: 4,
      104731: 3, 104732: 1, 104733: 3, 104734: 3, 104737: 1, 104738: 5,
      104739: 3, 104749: 1, 104752: 2, 104753: 5, 104754: 2, 104755: 2,
      104756: 5, 104757: 1,
    },
  },
  warrior: {
    Arms: {
      105932: 2, 105937: 5, 105938: 5, 105939: 5, 105941: 1, 105944: 5,
      105945: 1, 105947: 2, 105948: 3, 105949: 1, 105950: 3, 105951: 1,
      105952: 2, 105954: 3, 105956: 3, 105958: 3, 105974: 2, 110524: 2,
      110858: 2,
    },
    Fury: {
      105927: 1, 105928: 3, 105930: 1, 105931: 4, 105932: 2, 105933: 5,
      105937: 5, 105939: 5, 105947: 2, 105950: 3, 105951: 1, 105952: 2,
      105953: 3, 105954: 3, 105956: 3, 105958: 3, 105977: 2, 105978: 2,
      113636: 1,
    },
    Protection: {
      105931: 5, 105937: 5, 105939: 5, 105957: 4, 105959: 1, 105961: 3,
      105962: 5, 105964: 2, 105965: 1, 105966: 1, 105969: 3, 105970: 1,
      105971: 2, 105975: 5, 105976: 5, 110856: 3,
    },
  },
  mage: {
    Arcane: {
      105778: 3, 105786: 1, 105790: 1, 105794: 4, 105795: 3, 105796: 5,
      105797: 2, 105798: 1, 105799: 3, 105800: 5, 105801: 1, 105803: 3,
      105806: 1, 105807: 3, 105809: 2, 105810: 5, 105812: 2, 105813: 5,
      113627: 1,
    },
  },
  rogue: {
    Combat: {
      105708: 3, 105714: 1, 105715: 1, 105716: 2, 105720: 2, 105721: 3,
      105722: 5, 105726: 2, 105727: 4, 105728: 1, 105730: 3, 105732: 2,
      105736: 2, 105737: 3, 105739: 3, 105740: 5, 105741: 2, 105759: 2,
      108100: 1, 113635: 2,
    },
  },
  warlock: {
    Affliction: {
      105889: 5, 105900: 1, 105902: 2, 105903: 3, 105907: 5, 105909: 1,
      105910: 5, 105911: 3, 105912: 1, 105914: 2, 105916: 1, 105917: 3,
      105919: 2, 105921: 2, 105924: 5, 105925: 5, 110876: 5,
    },
  },
});

function normalizeAlphaLower(str) {
  return String(str ?? '').toLowerCase().replace(/[^a-z]/g, '');
}

/** Reject empty, unknown, or class-only spec strings (e.g. "Paladin", "Warrior"). */
export function sanitizeSpecName(specName, className) {
  if (typeof specName !== 'string') return null;
  let clean = specName.trim();
  if (!clean) return null;
  if (clean === 'Feral Combat') clean = 'Feral';
  const norm = normalizeAlphaLower(clean);
  if (!norm || norm === 'unknown') return null;
  if (CLASS_ONLY_NAMES.has(norm)) return null;
  const clsNorm = normalizeAlphaLower(className);
  if (clsNorm && norm === clsNorm) return null;
  return clean;
}

/** Derive spec from Classic/Wrath-style `talentTabs` (`[{ name, points }]`). */
export function classifyTalentTabs(className, talentTabs) {
  const entries = Array.isArray(talentTabs)
    ? talentTabs
    : (talentTabs && typeof talentTabs === 'object' ? Object.values(talentTabs) : []);
  let bestName = null;
  let bestPts = 0;
  let tie = false;

  for (const tab of entries) {
    if (!tab || typeof tab !== 'object') continue;
    const pts = Number(tab.points ?? 0);
    if (!Number.isFinite(pts) || pts <= 0) continue;
    if (pts > bestPts) {
      bestPts = pts;
      bestName = tab.name;
      tie = false;
    } else if (pts === bestPts) {
      tie = true;
    }
  }
  if (tie || bestPts <= 0) return null;
  return sanitizeSpecName(bestName, className);
}

/** Derive spec from Forever `C_Traits` `talentNodes` (`{ [nodeId]: rank }`) via cosine similarity. */
export function classifyTalentNodes(className, talentNodes) {
  if (!talentNodes || typeof talentNodes !== 'object') return null;
  const classKey = normalizeAlphaLower(className);
  const classSeed = FOREVER_TALENT_NODE_SPEC_SEED[classKey];
  if (!classSeed) return null;

  const candidate = new Map();
  for (const [k, v] of Object.entries(talentNodes)) {
    const nid = Number(k);
    const rank = Number(v);
    if (Number.isInteger(nid) && nid > 0 && Number.isFinite(rank) && rank > 0) {
      candidate.set(nid, rank);
    }
  }
  if (candidate.size === 0) return null;

  const specs = Object.keys(classSeed).sort();
  if (specs.length === 0) return null;

  const docFreq = new Map();
  for (const spec of specs) {
    for (const nidStr of Object.keys(classSeed[spec])) {
      const nid = Number(nidStr);
      docFreq.set(nid, (docFreq.get(nid) ?? 0) + 1);
    }
  }
  const weight = (nid) => (specs.length > 1 ? 1 / (docFreq.get(nid) ?? 1) : 1);

  const ranked = [];
  for (const spec of specs) {
    const centroid = classSeed[spec];
    let dot = 0;
    let normCand = 0;
    let normProf = 0;
    for (const [nid, rank] of candidate.entries()) {
      const w = weight(nid);
      const wr = rank * w;
      normCand += wr * wr;
      const pv = centroid[nid];
      if (pv !== undefined) dot += wr * (pv * w);
    }
    for (const [nidStr, pv] of Object.entries(centroid)) {
      const w = weight(Number(nidStr));
      const wp = pv * w;
      normProf += wp * wp;
    }
    const sim = normCand > 0 && normProf > 0 ? dot / (Math.sqrt(normCand) * Math.sqrt(normProf)) : 0;
    ranked.push({ spec, score: Math.round(sim * 1000) / 1000 });
  }

  ranked.sort((a, b) => (b.score - a.score) || a.spec.localeCompare(b.spec));
  const best = ranked[0];
  const second = ranked[1];
  const margin = second ? Math.round((best.score - second.score) * 1000) / 1000 : best.score;
  if (!best || best.score < 0.55) return null;
  if (second && margin < 0.08) return null;
  return best.spec;
}

// ---------------------------------------------------------------------------
// WCL Snapshot Spec Enrichment (.cache/cli/snapshots/<raidNight>.jsonl)
// ---------------------------------------------------------------------------

function normalizeFullNameKey(name) {
  return String(name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function firstNameToken(name) {
  const norm = normalizeFullNameKey(name);
  if (!norm) return '';
  return norm.split(' ')[0];
}

function normalizeWclRole(rawRole, className, specName) {
  const r = String(rawRole ?? '').trim().toLowerCase();
  if (r === 'tank' || r === 'healer' || r === 'dps') return r;
  const clsSlug = normalizeSlug(className);
  const specSlug = normalizeSlug(specName);
  if (clsSlug && specSlug) {
    if (DEFAULT_ROLE_BY_CLASS_SPEC[`${clsSlug}:${specSlug}`]) {
      return DEFAULT_ROLE_BY_CLASS_SPEC[`${clsSlug}:${specSlug}`];
    }
    return 'dps';
  }
  return null;
}

/**
 * Load a WCL snapshots JSONL file (`src/performance/snapshot-store.ts` format)
 * and build a safe lookup index by exact full name and first name token.
 */
export function loadWclSnapshotsIndex(jsonlPath) {
  const resolved = path.resolve(jsonlPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`WCL snapshots file not found: ${resolved}`);
  }
  const raw = fs.readFileSync(resolved, 'utf8');
  const lines = raw.split('\n');

  // Aggregate observations per exact normalized WCL raider name
  const perRaider = new Map();
  let rowCount = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch (err) {
      throw new Error(`Invalid JSON in WCL snapshots ${path.basename(resolved)} line ${i + 1}: ${err.message}`);
    }
    rowCount += 1;
    const raider = row?.raider;
    if (!raider || typeof raider.name !== 'string' || !raider.name.trim()) continue;

    const exactKey = normalizeFullNameKey(raider.name);
    const className = typeof raider.className === 'string' && raider.className.trim() ? raider.className.trim() : null;
    const cleanSpec = sanitizeSpecName(raider.specName, className);
    const role = normalizeWclRole(raider.role, className, cleanSpec);

    let acc = perRaider.get(exactKey);
    if (!acc) {
      acc = {
        name: raider.name.trim(),
        exactKey,
        firstToken: firstNameToken(raider.name),
        className,
        specCounts: new Map(),
        roleCounts: new Map(),
        lastSpec: null,
        lastRole: null,
      };
      perRaider.set(exactKey, acc);
    }
    if (className && !acc.className) acc.className = className;
    if (cleanSpec) {
      acc.specCounts.set(cleanSpec, (acc.specCounts.get(cleanSpec) ?? 0) + 1);
      acc.lastSpec = cleanSpec;
    }
    if (role) {
      acc.roleCounts.set(role, (acc.roleCounts.get(role) ?? 0) + 1);
      acc.lastRole = role;
    }
  }

  const pickDominant = (counts, fallback) => {
    let best = fallback;
    let bestCount = -1;
    for (const [k, c] of counts.entries()) {
      if (c > bestCount) {
        bestCount = c;
        best = k;
      }
    }
    return best;
  };

  const byExact = new Map();
  const byFirstToken = new Map();

  for (const acc of perRaider.values()) {
    const dominantSpec = pickDominant(acc.specCounts, acc.lastSpec);
    const dominantRole = pickDominant(acc.roleCounts, acc.lastRole)
      ?? normalizeWclRole(null, acc.className, dominantSpec);
    const entry = {
      name: acc.name,
      className: acc.className,
      specName: dominantSpec,
      role: dominantRole,
    };
    byExact.set(acc.exactKey, entry);
    if (acc.firstToken) {
      const list = byFirstToken.get(acc.firstToken) ?? [];
      list.push(entry);
      byFirstToken.set(acc.firstToken, list);
    }
  }

  return {
    sourcePath: resolved,
    rowCount,
    raiderCount: byExact.size,
    byExact,
    byFirstToken,
  };
}

/**
 * Safely match an addon player against a WCL snapshots index.
 * Prefers exact full-name match; falls back to first-token match narrowed by class,
 * explicitly reporting ambiguous or missing matches instead of guessing.
 */
export function matchPlayerInWclIndex(playerName, className, wclIndex) {
  if (!wclIndex) return { status: 'no_index', entry: null, matchedBy: null, candidates: [], reason: 'no_wcl_index' };
  const exactKey = normalizeFullNameKey(playerName);
  const addonCls = normalizeAlphaLower(className);
  const hasKnownAddonClass = Boolean(addonCls && addonCls !== 'unknown');

  const exact = wclIndex.byExact.get(exactKey);
  if (exact) {
    if (hasKnownAddonClass && exact.className && normalizeAlphaLower(exact.className) !== addonCls) {
      return {
        status: 'unresolved',
        entry: null,
        matchedBy: null,
        candidates: [exact.name],
        reason: 'class_mismatch',
      };
    }
    if (!exact.specName) {
      return {
        status: 'unresolved',
        entry: null,
        matchedBy: 'exact',
        candidates: [exact.name],
        reason: 'wcl_spec_missing',
      };
    }
    return {
      status: 'matched',
      entry: exact,
      matchedBy: 'exact',
      candidates: [exact.name],
      reason: null,
    };
  }

  const tok = firstNameToken(playerName);
  const rawMatches = tok ? (wclIndex.byFirstToken.get(tok) ?? []) : [];
  if (rawMatches.length === 0) {
    return { status: 'unresolved', entry: null, matchedBy: null, candidates: [], reason: 'not_in_wcl' };
  }

  const classMatches = hasKnownAddonClass
    ? rawMatches.filter((m) => !m.className || normalizeAlphaLower(m.className) === addonCls)
    : rawMatches;

  if (classMatches.length === 0) {
    return {
      status: 'unresolved',
      entry: null,
      matchedBy: null,
      candidates: rawMatches.map((m) => m.name).sort(),
      reason: 'class_mismatch',
    };
  }

  if (classMatches.length > 1) {
    return {
      status: 'ambiguous',
      entry: null,
      matchedBy: null,
      candidates: classMatches.map((m) => m.name).sort(),
      reason: 'ambiguous_first_token',
    };
  }

  const only = classMatches[0];
  if (!only.specName) {
    return {
      status: 'unresolved',
      entry: null,
      matchedBy: 'first-token',
      candidates: [only.name],
      reason: 'wcl_spec_missing',
    };
  }

  return {
    status: 'matched',
    entry: only,
    matchedBy: 'first-token',
    candidates: [only.name],
    reason: null,
  };
}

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
 * Hardened against class-only / unknown specs (Issue #126 / T32): NEVER emits bogus
 * `paladin:paladin` policy keys and NEVER silently defaults unresolved specs to `dps`.
 * Potions and Resource Recovery are ALWAYS informational per T29 (#119).
 */
export function resolveSpecPrePullRequirements(loadedPolicy, className, specName, roleHint = null) {
  const clsSlug = normalizeSlug(className);
  const cleanSpec = sanitizeSpecName(specName, className);

  const baselineCtx = loadedPolicy.basePolicy?.contexts?.[loadedPolicy.basePolicy?.defaultContext ?? 'baseline'];
  const flaskRequiredRoles = new Set(baselineCtx?.flaskPolicy?.requiredRoles ?? ['tank']);
  const baselineMinElixirs = baselineCtx?.consumableRequirements?.minElixirs ?? 1;
  const baselineFoodRequired = baselineCtx?.consumableRequirements?.foodRequired ?? true;
  const baselineWeaponRequired = baselineCtx?.consumableRequirements?.weaponBuffRequiredWhenApplicable ?? true;

  // Hard guard: class-only or missing spec MUST stay unresolved (never silently default to dps)
  if (!cleanSpec) {
    return {
      policyKey: `${clsSlug || 'unknown'}:unresolved`,
      role: 'unknown',
      unresolvedSpec: true,
      source: 'unresolved',
      flaskRequired: false,
      flaskExamples: [],
      minElixirs: baselineMinElixirs,
      elixirExamples: ['role elixir'],
      foodRequired: baselineFoodRequired,
      foodExamples: ['Feast / Stat Food'],
      weaponBuffApplicable: false,
      weaponBuffExamples: [],
    };
  }

  // Disambiguate Druid Feral into Feral Tank vs Feral DPS when roleHint is available
  let effectiveSpec = cleanSpec;
  if (clsSlug === 'druid' && normalizeSlug(cleanSpec) === 'feral') {
    if (roleHint === 'tank') effectiveSpec = 'Feral Tank';
    else if (roleHint === 'dps') effectiveSpec = 'Feral DPS';
  }

  const specSlug = normalizeSlug(effectiveSpec);
  const stdKey = clsSlug && specSlug ? `${clsSlug}:${specSlug}` : '';

  // 1. Prefer `forever-consumables-policy.json` when available
  const cp = loadedPolicy.consumablesPolicy;
  if (cp && cp.specs) {
    let policyKey = null;
    if (stdKey && cp.aliasMap?.[stdKey]) {
      policyKey = cp.aliasMap[stdKey];
    } else if (className && effectiveSpec) {
      const capClass = className[0].toUpperCase() + className.slice(1).toLowerCase();
      policyKey = cp.wclAliasMap?.[`${capClass}/${effectiveSpec}`]
        ?? cp.wclAliasMap?.[`${capClass}/All`]
        ?? null;
    }

    const specEntry = policyKey ? cp.specs[policyKey] : null;
    if (specEntry) {
      const role = String(specEntry.role ?? roleHint ?? 'dps').toLowerCase();
      const flaskItems = specEntry.flask?.items ?? [];
      const elixirItems = (specEntry.elixirs ?? []).map((e) => e.item).filter(Boolean);
      const weaponItems = specEntry.weaponBuff?.items ?? [];
      const foodDisplay = specEntry.foodDisplay ?? specEntry.foodBest ?? 'Feast / Stat Food';
      return {
        policyKey,
        role,
        unresolvedSpec: false,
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
  if (!stdSpec && !DEFAULT_ROLE_BY_CLASS_SPEC[stdKey] && !roleHint) {
    // Unknown spec string not present in policy or standards: do NOT silently default to dps
    return {
      policyKey: `${clsSlug || 'unknown'}:unresolved`,
      role: 'unknown',
      unresolvedSpec: true,
      source: 'unresolved',
      flaskRequired: false,
      flaskExamples: [],
      minElixirs: baselineMinElixirs,
      elixirExamples: ['role elixir'],
      foodRequired: baselineFoodRequired,
      foodExamples: ['Feast / Stat Food'],
      weaponBuffApplicable: false,
      weaponBuffExamples: [],
    };
  }

  const role = stdSpec?.role ?? DEFAULT_ROLE_BY_CLASS_SPEC[stdKey] ?? roleHint;
  const roleBase = loadedPolicy.standards?.roleBaselines?.[role] ?? loadedPolicy.standards?.roleBaselines?.dps;

  const extractNames = (arr) => (Array.isArray(arr) ? arr.map((x) => x.name).filter(Boolean).slice(0, 4) : []);
  const weaponApplicable = stdSpec?.applicability?.weaponBuffApplicable ?? roleBase?.weaponBuffApplicable ?? true;

  return {
    policyKey: stdKey || `${clsSlug || 'unknown'}:${specSlug}`,
    role,
    unresolvedSpec: false,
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

export function resolvePlayerSpec(playerName, rawPlayer, wclIndex = null) {
  const className = String(rawPlayer?.class ?? 'UNKNOWN');
  const rawSpec = rawPlayer?.spec ? String(rawPlayer.spec) : null;
  const sanitizedAddonSpec = sanitizeSpecName(rawSpec, className);

  // 1. Valid non-class spec directly from addon
  if (sanitizedAddonSpec) {
    // Special case: Druid "Feral" can be disambiguated into Feral Tank vs Feral DPS via WCL role
    if (normalizeAlphaLower(className) === 'druid' && normalizeSlug(sanitizedAddonSpec) === 'feral' && wclIndex) {
      const m = matchPlayerInWclIndex(playerName, className, wclIndex);
      if (m.status === 'matched' && m.entry?.role) {
        const disambigSpec = m.entry.role === 'tank' ? 'Feral Tank' : (m.entry.role === 'dps' ? 'Feral DPS' : sanitizedAddonSpec);
        return {
          rawSpec,
          resolvedSpec: disambigSpec,
          roleHint: m.entry.role,
          status: 'enriched',
          source: 'wcl',
          matchedBy: m.matchedBy,
          wclName: m.entry.name,
          candidates: m.candidates,
          reason: null,
        };
      }
    }
    return {
      rawSpec,
      resolvedSpec: sanitizedAddonSpec,
      roleHint: null,
      status: 'addon',
      source: 'addon',
      matchedBy: null,
      wclName: null,
      candidates: [],
      reason: null,
    };
  }

  // 2. Addon Classic/Wrath talentTabs fallback
  const tabSpec = classifyTalentTabs(className, rawPlayer?.talentTabs);
  if (tabSpec) {
    return {
      rawSpec,
      resolvedSpec: tabSpec,
      roleHint: null,
      status: 'talent_tabs',
      source: 'addon_talent_tabs',
      matchedBy: null,
      wclName: null,
      candidates: [],
      reason: null,
    };
  }

  // 3. Addon Forever C_Traits talentNodes fallback
  const nodeSpec = classifyTalentNodes(className, rawPlayer?.talentNodes);
  if (nodeSpec) {
    return {
      rawSpec,
      resolvedSpec: nodeSpec,
      roleHint: null,
      status: 'talent_nodes',
      source: 'addon_talent_nodes',
      matchedBy: null,
      wclName: null,
      candidates: [],
      reason: null,
    };
  }

  // 4. Authoritative WCL snapshot spec enrichment (exact -> class-filtered first token)
  if (wclIndex) {
    const m = matchPlayerInWclIndex(playerName, className, wclIndex);
    if (m.status === 'matched' && m.entry) {
      let spec = m.entry.specName;
      if (normalizeAlphaLower(className) === 'druid' && normalizeSlug(spec) === 'feral' && m.entry.role) {
        spec = m.entry.role === 'tank' ? 'Feral Tank' : (m.entry.role === 'dps' ? 'Feral DPS' : spec);
      }
      return {
        rawSpec,
        resolvedSpec: spec,
        roleHint: m.entry.role,
        status: 'enriched',
        source: 'wcl',
        matchedBy: m.matchedBy,
        wclName: m.entry.name,
        candidates: m.candidates,
        reason: null,
      };
    }
    if (m.status === 'ambiguous') {
      return {
        rawSpec,
        resolvedSpec: null,
        roleHint: null,
        status: 'ambiguous',
        source: 'none',
        matchedBy: null,
        wclName: null,
        candidates: m.candidates,
        reason: m.reason,
      };
    }
    return {
      rawSpec,
      resolvedSpec: null,
      roleHint: null,
      status: 'unresolved',
      source: 'none',
      matchedBy: m.matchedBy,
      wclName: null,
      candidates: m.candidates,
      reason: m.reason ?? (rawSpec ? 'class_only_spec' : 'missing_spec'),
    };
  }

  return {
    rawSpec,
    resolvedSpec: null,
    roleHint: null,
    status: 'unresolved',
    source: 'none',
    matchedBy: null,
    wclName: null,
    candidates: [],
    reason: rawSpec ? 'class_only_spec' : 'missing_spec',
  };
}

export function evaluatePlayerPrePull(playerName, rawPlayer, loadedPolicy, options = {}) {
  const className = String(rawPlayer?.class ?? 'UNKNOWN');
  const specResolution = resolvePlayerSpec(playerName, rawPlayer, options.wclIndex ?? null);
  const specName = specResolution.resolvedSpec;
  const reported = Boolean(rawPlayer?.reported);
  const aurasPartial = Boolean(rawPlayer?.aurasPartial);
  const auras = Array.isArray(rawPlayer?.auras) ? rawPlayer.auras : [];
  const imbues = normalizeImbues(rawPlayer?.imbues);
  const { informational, prePullStock } = classifyBagCounts(rawPlayer?.bagCounts);
  const classified = classifyPlayerAuras(auras);
  const req = resolveSpecPrePullRequirements(loadedPolicy, className, specName, specResolution.roleHint);

  const violations = [];

  // Weapon imbue status: NEVER falsely flag missing when player did not report via addon or spec is unresolved
  let weaponBuffStatus = req.unresolvedSpec ? 'unresolved_spec' : 'not_applicable';
  if (!req.unresolvedSpec && req.weaponBuffApplicable) {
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
    if (!req.unresolvedSpec && req.flaskRequired && classified.flasks.length === 0) {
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
  } else if (req.unresolvedSpec) {
    status = 'UNRESOLVED';
  } else if (violations.length > 0) {
    status = 'MISSING';
  }

  return {
    name: playerName,
    class: className,
    spec: specName,
    role: req.role,
    policyKey: req.policyKey,
    specResolution: {
      rawSpec: specResolution.rawSpec,
      resolvedSpec: specResolution.resolvedSpec,
      role: req.role,
      status: req.unresolvedSpec && specResolution.status !== 'ambiguous' ? 'unresolved' : specResolution.status,
      source: specResolution.source,
      matchedBy: specResolution.matchedBy,
      wclName: specResolution.wclName,
      candidates: specResolution.candidates,
      reason: specResolution.reason,
    },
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
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const stateDir = path.resolve(options.stateDir ?? path.join(repoRoot, '.cache/cli'));

  // Explicit WCL index or per-night auto-discovered `.cache/cli/snapshots/<night>.jsonl`
  const explicitWclIndex = options.wclIndex
    ?? (options.wclSnapshotsPath ? loadWclSnapshotsIndex(options.wclSnapshotsPath) : null);
  const wclIndexCache = new Map();

  const getWclIndexForNight = (raidNight) => {
    if (options.noWclEnrich) return null;
    if (explicitWclIndex) return explicitWclIndex;
    if (wclIndexCache.has(raidNight)) return wclIndexCache.get(raidNight);
    const autoPath = path.join(stateDir, 'snapshots', `${raidNight}.jsonl`);
    const idx = fs.existsSync(autoPath) ? loadWclSnapshotsIndex(autoPath) : null;
    wclIndexCache.set(raidNight, idx);
    return idx;
  };

  const rawSnapshots = Array.isArray(rawDb?.snapshots) ? rawDb.snapshots : [];
  const byNight = new Map();

  for (const rawSnap of rawSnapshots) {
    if (!rawSnap || typeof rawSnap !== 'object') continue;
    const ts = Number(rawSnap.ts) || 0;
    const raidNight = String(rawSnap.raidNight ?? (ts > 0 ? new Date((ts - 4 * 3600) * 1000).toISOString().slice(0, 10) : 'unknown'));
    if (nightFilter && raidNight !== nightFilter) continue;

    const wclIndex = getWclIndexForNight(raidNight);
    const rawPlayers = rawSnap.players && typeof rawSnap.players === 'object' ? rawSnap.players : {};
    const playerNames = Object.keys(rawPlayers).sort((a, b) => a.localeCompare(b));
    const evaluatedPlayers = playerNames.map((name) =>
      evaluatePlayerPrePull(name, rawPlayers[name], loadedPolicy, { wclIndex }),
    );

    const summary = {
      totalPlayers: evaluatedPlayers.length,
      okCount: evaluatedPlayers.filter((p) => p.status === 'OK').length,
      missingCount: evaluatedPlayers.filter((p) => p.status === 'MISSING').length,
      partialCount: evaluatedPlayers.filter((p) => p.status === 'PARTIAL').length,
      unresolvedSpecCount: evaluatedPlayers.filter((p) => p.status === 'UNRESOLVED').length,
      enrichedSpecCount: evaluatedPlayers.filter((p) => p.specResolution.status === 'enriched').length,
      ambiguousSpecCount: evaluatedPlayers.filter((p) => p.specResolution.status === 'ambiguous').length,
      unreportedImbueCount: evaluatedPlayers.filter((p) => p.detected.weaponBuffStatus === 'unreported').length,
      totalViolations: evaluatedPlayers.reduce((sum, p) => sum + p.violations.length, 0),
    };

    const inspectQueuePending = Number.isFinite(Number(rawSnap.inspectQueuePending))
      ? Number(rawSnap.inspectQueuePending)
      : 0;
    const inspectPendingCount = Number.isFinite(Number(rawSnap.inspectPendingCount))
      ? Number(rawSnap.inspectPendingCount)
      : 0;
    const inspectUnreachableCount = Number.isFinite(Number(rawSnap.inspectUnreachableCount))
      ? Number(rawSnap.inspectUnreachableCount)
      : 0;

    // Never promote routine inspectQueuePending > 0 into partial=true when cached data is complete
    const partialReasons = Array.isArray(rawSnap.partialReasons) ? rawSnap.partialReasons : [];
    const partial = rawSnap.partial !== undefined
      ? Boolean(rawSnap.partial)
      : (partialReasons.length > 0 || evaluatedPlayers.some((p) => p.aurasPartial));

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
      inspectQueuePending,
      inspectPendingCount,
      inspectUnreachableCount,
      partial,
      partialReasons,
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
    const wclIndex = getWclIndexForNight(raidNight);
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
      wclEnrichment: wclIndex
        ? {
          enabled: true,
          sourcePath: (() => {
            const rel = path.relative(repoRoot, wclIndex.sourcePath);
            return rel && !rel.startsWith('..') ? rel : wclIndex.sourcePath;
          })(),
          raiderCount: wclIndex.raiderCount,
        }
        : {
          enabled: false,
          sourcePath: null,
          raiderCount: 0,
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
  const wclNote = nightData.wclEnrichment?.enabled
    ? `WCL spec enrichment: ${nightData.wclEnrichment.sourcePath} (${nightData.wclEnrichment.raiderCount} raiders)`
    : 'WCL spec enrichment: off';
  lines.push(
    `Policy: ${nightData.policy.source} (v${nightData.policy.policyVersion}) | `
    + `Potions & Resource Recovery: ${nightData.policy.potionsAndRecoveryMode} | `
    + `${wclNote} | Snapshots: ${nightData.snapshotCount}`,
  );
  lines.push('');

  for (let i = 0; i < nightData.snapshots.length; i += 1) {
    const s = nightData.snapshots[i];
    const encLabel = s.encounterName
      ? ` — ${s.encounterName}${s.encounterId ? ` (#${s.encounterId})` : ''}`
      : (s.zoneName ? ` — ${s.zoneName}` : '');
    const ageLabel = s.snapshotAgeSec != null ? ` [age ${s.snapshotAgeSec}s]` : '';
    const queueLabel = s.inspectQueuePending > 0 ? ` [queue: ${s.inspectQueuePending} pending]` : '';
    const partialLabel = s.partial ? ` [partial: ${s.partialReasons.join(',') || 'true'}]` : '';
    lines.push(
      `[#${i + 1}] ${s.trigger}${encLabel} @ ${s.isoTime ?? s.ts}${ageLabel}${queueLabel}${partialLabel} `
      + `(OK ${s.summary.okCount}, MISSING ${s.summary.missingCount}, PARTIAL ${s.summary.partialCount}, UNRESOLVED ${s.summary.unresolvedSpecCount})`,
    );

    for (const p of s.players) {
      const specText = p.spec ? `/${p.spec}` : '/?';
      const enrichTag = p.specResolution.status === 'enriched'
        ? ` [wcl:${p.specResolution.matchedBy}]`
        : (p.specResolution.status === 'talent_nodes' || p.specResolution.status === 'talent_tabs'
          ? ` [${p.specResolution.status}]`
          : '');
      const specLabel = `${p.class}${specText} (${p.role})${enrichTag}`;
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
        lines.push(`  [OK]         ${p.name} (${specLabel})${imbueNote}${infoNote}`);
      } else if (p.status === 'PARTIAL') {
        lines.push(`  [PARTIAL]    ${p.name} (${specLabel}) — secret/partial aura read; skipped missing checks${imbueNote}${infoNote}`);
      } else if (p.status === 'UNRESOLVED') {
        const candStr = p.specResolution.candidates.length > 0
          ? ` candidates=[${p.specResolution.candidates.join(', ')}]`
          : '';
        const issueStr = p.violations.length > 0 ? `; ${p.violations.map((v) => v.message).join('; ')}` : '';
        lines.push(
          `  [UNRESOLVED] ${p.name} (${specLabel}) — spec ${p.specResolution.status} (${p.specResolution.reason ?? 'unknown'}${candStr}); role-dependent checks skipped${issueStr}${infoNote}`,
        );
      } else {
        const issueStr = p.violations.map((v) => v.message).join('; ');
        lines.push(`  [MISSING]    ${p.name} (${specLabel}) — ${issueStr}${imbueNote}${infoNote}`);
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
    wclSnapshotsPath: options.wclSnapshotsPath,
    wclIndex: options.wclIndex,
    stateDir: options.stateDir,
    noWclEnrich: options.noWclEnrich,
    repoRoot: options.repoRoot,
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
    // 1. Parse + import Lua SavedVariables fixture (with WCL auto-enrich disabled to test addon-only first)
    const res = importAddonSnapshots({
      file: fixturePath,
      outDir: tmpOutDir,
      noWclEnrich: true,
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

    // BrokenSpecPal: Forever class-only spec ("Paladin") with NO talents/WCL -> MUST NOT default to dps or paladin:paladin
    const brokenPal = byName(snap1, 'BrokenSpecPal');
    assert.equal(brokenPal.status, 'UNRESOLVED');
    assert.equal(brokenPal.role, 'unknown');
    assert.equal(brokenPal.spec, null);
    assert.equal(brokenPal.policyKey, 'paladin:unresolved');
    assert.equal(brokenPal.specResolution.status, 'unresolved');
    assert.equal(brokenPal.specResolution.reason, 'class_only_spec');

    // TalentNodePal: Forever class-only spec ("Paladin") + Protection C_Traits talentNodes -> resolves to Protection (tank) & catches TANK_MISSING_FLASK
    const talentPal = byName(snap1, 'TalentNodePal');
    assert.equal(talentPal.spec, 'Protection');
    assert.equal(talentPal.role, 'tank');
    assert.equal(talentPal.specResolution.status, 'talent_nodes');
    assert.equal(talentPal.status, 'MISSING');
    assert.deepEqual(talentPal.violations.map((v) => v.flag), ['TANK_MISSING_FLASK']);

    // TalentTabSham: Forever class-only spec ("Shaman") + Classic talentTabs (Enhancement=31) -> resolves to Enhancement (dps)
    const talentSham = byName(snap1, 'TalentTabSham');
    assert.equal(talentSham.spec, 'Enhancement');
    assert.equal(talentSham.role, 'dps');
    assert.equal(talentSham.specResolution.status, 'talent_tabs');
    assert.equal(talentSham.status, 'OK');

    // Snapshot 2: ENCOUNTER_START frozen snapshot with inspectQueuePending=3 but cached data complete -> partial MUST be false!
    const snap2 = night.snapshots[1];
    assert.equal(snap2.trigger, 'ENCOUNTER_START');
    assert.equal(snap2.encounterId, 3337);
    assert.equal(snap2.encounterName, 'Bandalar, Summit Guardian');
    assert.equal(snap2.snapshotAgeSec, 3);
    assert.equal(snap2.partial, false, 'Snapshot with pending queue but complete cached data must NOT be partial');
    assert.equal(snap2.inspectQueuePending, 3);
    assert.equal(snap2.inspectPendingCount, 1);
    assert.equal(snap2.inspectUnreachableCount, 1);
    assert.deepEqual(snap2.partialReasons, []);
    assert.equal(byName(snap2, 'Thunder Mage').status, 'OK');
    assert.deepEqual(byName(snap2, 'Apple Pi').violations.map((v) => v.flag), ['TANK_MISSING_FLASK']);

    // 2. Verify JSON `/bffs export` compatibility
    const parsedFromLua = parseLuaSavedVariables(fs.readFileSync(fixturePath, 'utf8'));
    const parsedFromJson = parseLuaSavedVariables(JSON.stringify(parsedFromLua));
    assert.equal(parsedFromJson.snapshots.length, 2);

    // 3. Verify WCL snapshot enrichment (`--wcl-snapshots` & safe first-token / ambiguous / missing handling)
    const wclJsonlPath = path.join(tmpOutDir, '2026-12-28.jsonl');
    const wclLines = [
      { raidNight: '2026-12-28', raider: { name: 'BrokenSpecPal', className: 'Paladin', specName: 'Protection', role: 'tank' } },
      { raidNight: '2026-12-28', raider: { name: 'Ragorog Deathweaver', className: 'Hunter', specName: 'Marksmanship', role: 'dps' } },
      { raidNight: '2026-12-28', raider: { name: 'Litch Mikonnell', className: 'Warlock', specName: 'Affliction', role: 'dps' } },
      { raidNight: '2026-12-28', raider: { name: 'Litch Tank', className: 'Warrior', specName: 'Protection', role: 'tank' } },
      { raidNight: '2026-12-28', raider: { name: 'Alex Holy', className: 'Paladin', specName: 'Holy', role: 'healer' } },
      { raidNight: '2026-12-28', raider: { name: 'Alex Tank', className: 'Paladin', specName: 'Protection', role: 'tank' } },
      { raidNight: '2026-12-28', raider: { name: 'Bear Tank', className: 'Druid', specName: 'Feral', role: 'tank' } },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n';
    fs.writeFileSync(wclJsonlPath, wclLines, 'utf8');

    const wclIndex = loadWclSnapshotsIndex(wclJsonlPath);
    const loadedPolicy = loadConsumablesPolicy();

    // 3a. Exact match enriches class-only BrokenSpecPal -> Protection (tank) & enforces TANK_MISSING_FLASK
    const enrichedPal = evaluatePlayerPrePull('BrokenSpecPal', parsedFromLua.snapshots[0].players['BrokenSpecPal'], loadedPolicy, { wclIndex });
    assert.equal(enrichedPal.spec, 'Protection');
    assert.equal(enrichedPal.role, 'tank');
    assert.equal(enrichedPal.specResolution.status, 'enriched');
    assert.equal(enrichedPal.specResolution.matchedBy, 'exact');
    assert.deepEqual(enrichedPal.violations.map((v) => v.flag), ['TANK_MISSING_FLASK']);

    // 3b. First-token match: "Ragorog" -> "Ragorog Deathweaver" (Marksmanship)
    const enrichedHunter = evaluatePlayerPrePull('Ragorog', {
      class: 'HUNTER',
      spec: 'Hunter',
      reported: false,
      aurasPartial: false,
      auras: [{ spellId: 17538, name: 'Elixir of the Mongoose' }, { spellId: 1249520, name: 'Well Fed' }],
    }, loadedPolicy, { wclIndex });
    assert.equal(enrichedHunter.spec, 'Marksmanship');
    assert.equal(enrichedHunter.role, 'dps');
    assert.equal(enrichedHunter.specResolution.status, 'enriched');
    assert.equal(enrichedHunter.specResolution.matchedBy, 'first-token');
    assert.equal(enrichedHunter.specResolution.wclName, 'Ragorog Deathweaver');

    // 3c. First-token class disambiguation: "Litch" (WARLOCK) narrows to "Litch Mikonnell", skipping "Litch Tank" (Warrior)
    const enrichedWarlock = evaluatePlayerPrePull('Litch', {
      class: 'WARLOCK',
      spec: 'Warlock',
      reported: false,
      aurasPartial: false,
      auras: [{ spellId: 17628, name: 'Flask of Supreme Power' }, { spellId: 17539, name: 'Greater Arcane Elixir' }, { spellId: 1249520, name: 'Well Fed' }],
    }, loadedPolicy, { wclIndex });
    assert.equal(enrichedWarlock.spec, 'Affliction');
    assert.equal(enrichedWarlock.specResolution.status, 'enriched');
    assert.equal(enrichedWarlock.specResolution.wclName, 'Litch Mikonnell');

    // 3d. Ambiguous first-token (same class): "Alex" (PALADIN) matches both "Alex Holy" & "Alex Tank" -> MUST NOT guess!
    const ambigPal = evaluatePlayerPrePull('Alex', {
      class: 'PALADIN',
      spec: 'Paladin',
      reported: false,
      aurasPartial: false,
      auras: [{ spellId: 17539, name: 'Greater Arcane Elixir' }, { spellId: 1249520, name: 'Well Fed' }],
    }, loadedPolicy, { wclIndex });
    assert.equal(ambigPal.status, 'UNRESOLVED');
    assert.equal(ambigPal.role, 'unknown');
    assert.equal(ambigPal.spec, null);
    assert.equal(ambigPal.specResolution.status, 'ambiguous');
    assert.deepEqual(ambigPal.specResolution.candidates, ['Alex Holy', 'Alex Tank']);

    // 3e. Missing from WCL: "Unknownpal" (PALADIN) -> explicitly unresolved, never silently dps
    const missingWcl = evaluatePlayerPrePull('Unknownpal', {
      class: 'PALADIN',
      spec: 'Paladin',
      reported: false,
      aurasPartial: false,
      auras: [{ spellId: 17539, name: 'Greater Arcane Elixir' }, { spellId: 1249520, name: 'Well Fed' }],
    }, loadedPolicy, { wclIndex });
    assert.equal(missingWcl.status, 'UNRESOLVED');
    assert.equal(missingWcl.role, 'unknown');
    assert.equal(missingWcl.specResolution.status, 'unresolved');
    assert.equal(missingWcl.specResolution.reason, 'not_in_wcl');

    // 3f. Druid Feral + WCL role=tank -> Feral Tank policy key
    const feralTank = evaluatePlayerPrePull('Bear', {
      class: 'DRUID',
      spec: 'Druid',
      reported: false,
      aurasPartial: false,
      auras: [{ spellId: 17538, name: 'Elixir of the Mongoose' }, { spellId: 1249520, name: 'Well Fed' }],
    }, loadedPolicy, { wclIndex });
    assert.equal(feralTank.spec, 'Feral Tank');
    assert.equal(feralTank.role, 'tank');
    assert.equal(feralTank.policyKey, 'Druid/Feral Tank');
    assert.deepEqual(feralTank.violations.map((v) => v.flag), ['TANK_MISSING_FLASK']);

    // 4. Verify fallback to `forever-standards.json` + `forever-policy.json` (when consumables policy absent)
    const loadedFallback = loadConsumablesPolicy({ policyPath: path.join(tmpOutDir, 'nonexistent-policy.json') });
    const mageFallbackEval = evaluatePlayerPrePull('Thunder Mage', parsedFromLua.snapshots[0].players['Thunder Mage'], loadedFallback);
    assert.deepEqual(
      mageFallbackEval.violations.map((v) => v.flag).sort(),
      ['MISSING_ELIXIR', 'MISSING_FOOD'],
    );
    // Class-only spec under fallback also stays unresolved (never dps!)
    const palFallbackEval = evaluatePlayerPrePull('BrokenSpecPal', parsedFromLua.snapshots[0].players['BrokenSpecPal'], loadedFallback);
    assert.equal(palFallbackEval.role, 'unknown');
    assert.equal(palFallbackEval.policyKey, 'paladin:unresolved');

    // 5. Verify human-readable report formatting (with WCL enrichment enabled)
    const enrichedImport = importAddonSnapshots({
      file: fixturePath,
      outDir: tmpOutDir,
      wclSnapshotsPath: wclJsonlPath,
      importedAt: '2026-12-28T23:00:00.000Z',
    });
    const reportText = formatPrePullReport(enrichedImport.nights['2026-12-28']);
    assert.ok(reportText.includes('BFFS Pre-Pull Addon Report — 2026-12-28'));
    assert.ok(reportText.includes('T29'));
    assert.ok(reportText.includes('[imbue: unreported]'));
    assert.ok(reportText.includes('[PARTIAL]'));
    assert.ok(reportText.includes('[wcl:exact]'));
    assert.ok(reportText.includes('[queue: 3 pending]'));

    console.log('Self-check PASSED (Lua/JSON parsers, class-only spec guard, talentNodes/talentTabs fallback, WCL exact/first-token/ambiguous/missing enrichment, non-partial queue lag, T29 informational potions/runes, unreported imbues, aurasPartial guard).');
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
    else if (a === '--no-wcl-enrich') opts.noWclEnrich = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--file' && argv[i + 1]) opts.file = argv[++i];
    else if (a === '--wow-dir' && argv[i + 1]) opts.wowDir = argv[++i];
    else if (a === '--account' && argv[i + 1]) opts.account = argv[++i];
    else if (a === '--out-dir' && argv[i + 1]) opts.outDir = argv[++i];
    else if (a === '--night' && argv[i + 1]) opts.night = argv[++i];
    else if (a === '--policy' && argv[i + 1]) opts.policyPath = argv[++i];
    else if (a === '--wcl-snapshots' && argv[i + 1]) opts.wclSnapshotsPath = argv[++i];
    else if (a === '--state-dir' && argv[i + 1]) opts.stateDir = argv[++i];
    else throw new Error(`Unknown or incomplete argument: ${a}`);
  }
  return opts;
}

function printUsage() {
  console.log(`Usage: node scripts/import-addon-snapshots.mjs [options]

Options:
  --file <path>           Path to BFFSRaidSnapshot.lua (or /bffs export JSON)
  --wow-dir <dir>         WoW root directory (auto-checks _forever_/WTF/Account/<acct>/SavedVariables/)
  --account <name>        WoW Account folder name under WTF/Account/
  --out-dir <dir>         Output directory (default: .cache/cli/addon-snapshots)
  --night <date>          Filter to a single YYYY-MM-DD raid night
  --policy <path>         Override consumables policy JSON path
  --wcl-snapshots <path>  WCL snapshots JSONL for authoritative spec/role enrichment
                          (auto-checks .cache/cli/snapshots/<night>.jsonl when omitted)
  --state-dir <dir>       CLI state dir for auto WCL snapshot lookup (default: .cache/cli)
  --no-wcl-enrich         Disable automatic WCL snapshot spec enrichment
  --quiet                 Write JSON only; suppress stdout policy report
  --self-check            Run built-in assert verification against fixture
  -h, --help              Show this help`);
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
