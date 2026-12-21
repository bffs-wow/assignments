# WoW: Forever Consumables Reference (Wowhead Class Guides)

- **Issue:** #104 (T21)
- **Fetched / Generated:** 2026-12-21 (`2026-12-21T21:47:48Z`)
- **Scope:** **CONSUMABLES ONLY** (no enchants, no leveling-only duplicate tables). Does **not** modify `src/data/forever-standards.json`, `src/data/forever-policy.json`, or scoring logic.
- **Structured Data Artifact:** [`src/data/forever-consumables-reference.json`](../../src/data/forever-consumables-reference.json)
- **Live Sheet Target:** `'Consumables'` tab in **Best Friends Forever Raider Review** workbook (`GOOGLE_SHEET_ID`), published via [`src/performance/consumables-sheet-writer.ts`](../../src/performance/consumables-sheet-writer.ts).

---

## Summary

- **Specs Covered:** **28 / 28** class/spec/role combinations across all 9 classes and 27 talent trees (Feral Druid split into Tank and DPS; every `pve-healer` URL returned HTTP 200 directly without requiring alternate slugs).
- **Missing / Failed URLs:** **0** (28 / 28 HTTP 200 OK).
- **Total Sheet Rows:** **993** (1 header row + **992** item rows: **738 Primary** / **254 Alternative**), covering **163 unique consumable items**.

---

## Fetch & Parse Method

1. **Fetching (Playwright headless Chromium):**
   - Plain `curl` receives HTTP 403 from Wowhead.
   - Each spec URL (`https://www.wowhead.com/forever/guide/classes/<class>/<spec>/enchants-consumables-pve-<role>`) was fetched with headless Chromium (`/home/sean/homelab/empower/web/node_modules/playwright/index.mjs`) using a standard desktop Chrome user-agent, `waitUntil: 'domcontentloaded'`, and a 1.5s settle delay before reading `page.content()`.
   - Important fetch note: Wowhead assets (`zamimg.com` stylesheets/scripts) must **not** be aborted via `page.route`, or Wowhead responds with a 6.5 KB `Wowhead - Static CDN Error` stub instead of guide content.
2. **HTML Extraction:**
   - Wowhead emits each guide body three times in the HTML response: the live rendered `<div id="guide-body">`, raw BBCode inside a `<script>` block, and a `<noscript>` fallback. Parsing strictly inside `<div id="guide-body">` while skipping `<script>` / `<noscript>` / `<style>` yields each table exactly once.
   - Consumable item names were extracted verbatim from `/item=` hyperlinks inside table cells (excluding `/spell=` class-buff links such as `Arcane Intellect`, `Divine Spirit`, `Dire Bear Form`, or `Cat Form` that appear in explanatory notes).
   - Enchant tables (`Slot`, `Gear Slot`) and separate leveling sections (`Best Options by Level`, `Consumes While Levelling`, `Best <Spec> Consumables for Leveling`, `Enchants and Consumables for Leveling`) were excluded, except for the three specs with Wowhead heading typos documented below.
3. **Normalization & Sheet Layout:**
   - All 6 author table formats were normalized into canonical section order:
     `Flasks`, `Elixirs / Juju`, `Weapon Buffs`, `Food`, `Blasted Lands`, `Potions`, `Resource Recovery`, `Target Dummy`, `Explosives`, followed by spec-specific sections (`Special`, `Scrolls`, `Ammo`, `Engineering Utility`).
   - Sheet columns (row 1 header, frozen row 1, active BasicFilter, T18 dark-mode palette `#1b1d21` / `#22252b` / `#2a2f3a`):
     `Class | Spec | Role | Section | Type/Effect | Item | Tier (Primary/Alternative) | Notes (limit/cooldown)`.
   - Deterministic sort: `Class` → `Spec` → `Role` → canonical `Section` order → `Type/Effect` → `Tier` (`Primary` before `Alternative`) → `Item`.

---

## Per-Spec Status & Coverage (28 / 28)

| Class | Spec | Role | HTTP | Guide Table Format | Sections | Item Rows (P / A) | Source URL |
| :--- | :--- | :--- | :---: | :--- | :---: | :---: | :--- |
| Druid | Balance | DPS | 200 | `level-progression-tables` | 6 | 28 (24P / 4A) | https://www.wowhead.com/forever/guide/classes/druid/balance/enchants-consumables-pve-dps |
| Druid | Feral | DPS | 200 | `type-best-alternative-table` | 8 | 39 (24P / 15A) | https://www.wowhead.com/forever/guide/classes/druid/feral/enchants-consumables-pve-dps |
| Druid | Feral | Tank | 200 | `buff-and-combat-tables` | 10 | 73 (58P / 15A) | https://www.wowhead.com/forever/guide/classes/druid/feral/enchants-consumables-pve-tank |
| Druid | Restoration | Healer | 200 | `per-category-detail-tables` | 11 | 40 (18P / 22A) | https://www.wowhead.com/forever/guide/classes/druid/restoration/enchants-consumables-pve-healer |
| Hunter | Beast Mastery | DPS | 200 | `type-best-table` | 10 | 21 (19P / 2A) | https://www.wowhead.com/forever/guide/classes/hunter/beast-mastery/enchants-consumables-pve-dps |
| Hunter | Marksmanship | DPS | 200 | `type-best-table` | 10 | 21 (19P / 2A) | https://www.wowhead.com/forever/guide/classes/hunter/marksmanship/enchants-consumables-pve-dps |
| Hunter | Survival | DPS | 200 | `type-best-table` | 10 | 24 (22P / 2A) | https://www.wowhead.com/forever/guide/classes/hunter/survival/enchants-consumables-pve-dps |
| Mage | Arcane | DPS | 200 | `single-raid-table` | 9 | 35 (31P / 4A) | https://www.wowhead.com/forever/guide/classes/mage/arcane/enchants-consumables-pve-dps |
| Mage | Fire | DPS | 200 | `single-raid-table` | 9 | 35 (31P / 4A) | https://www.wowhead.com/forever/guide/classes/mage/fire/enchants-consumables-pve-dps |
| Mage | Frost | DPS | 200 | `single-raid-table` | 8 | 34 (30P / 4A) | https://www.wowhead.com/forever/guide/classes/mage/frost/enchants-consumables-pve-dps |
| Paladin | Holy | Healer | 200 | `type-best-table` | 6 | 9 (9P / 0A) | https://www.wowhead.com/forever/guide/classes/paladin/holy/enchants-consumables-pve-healer |
| Paladin | Protection | Tank | 200 | `buff-and-combat-tables` | 10 | 82 (62P / 20A) | https://www.wowhead.com/forever/guide/classes/paladin/protection/enchants-consumables-pve-tank |
| Paladin | Retribution | DPS | 200 | `type-best-table` | 8 | 25 (23P / 2A) | https://www.wowhead.com/forever/guide/classes/paladin/retribution/enchants-consumables-pve-dps |
| Priest | Discipline | Healer | 200 | `type-best-alternative-table` | 7 | 16 (10P / 6A) | https://www.wowhead.com/forever/guide/classes/priest/discipline/enchants-consumables-pve-healer |
| Priest | Holy | Healer | 200 | `type-best-alternative-table` | 7 | 14 (10P / 4A) | https://www.wowhead.com/forever/guide/classes/priest/holy/enchants-consumables-pve-healer |
| Priest | Shadow | DPS | 200 | `type-best-table` | 7 | 18 (18P / 0A) | https://www.wowhead.com/forever/guide/classes/priest/shadow/enchants-consumables-pve-dps |
| Rogue | Assassination | DPS | 200 | `type-best-table` | 9 | 35 (35P / 0A) | https://www.wowhead.com/forever/guide/classes/rogue/assassination/enchants-consumables-pve-dps |
| Rogue | Combat | DPS | 200 | `type-best-table` | 9 | 35 (35P / 0A) | https://www.wowhead.com/forever/guide/classes/rogue/combat/enchants-consumables-pve-dps |
| Rogue | Subtlety | DPS | 200 | `type-best-table` | 9 | 35 (35P / 0A) | https://www.wowhead.com/forever/guide/classes/rogue/subtlety/enchants-consumables-pve-dps |
| Shaman | Elemental | DPS | 200 | `type-best-table` | 7 | 15 (15P / 0A) | https://www.wowhead.com/forever/guide/classes/shaman/elemental/enchants-consumables-pve-dps |
| Shaman | Enhancement | DPS | 200 | `type-best-table` | 8 | 21 (21P / 0A) | https://www.wowhead.com/forever/guide/classes/shaman/enhancement/enchants-consumables-pve-dps |
| Shaman | Restoration | Healer | 200 | `per-category-detail-tables` | 11 | 36 (18P / 18A) | https://www.wowhead.com/forever/guide/classes/shaman/restoration/enchants-consumables-pve-healer |
| Warlock | Affliction | DPS | 200 | `tiered-raid-tables` | 9 | 45 (14P / 31A) | https://www.wowhead.com/forever/guide/classes/warlock/affliction/enchants-consumables-pve-dps |
| Warlock | Demonology | DPS | 200 | `tiered-raid-tables` | 9 | 47 (16P / 31A) | https://www.wowhead.com/forever/guide/classes/warlock/demonology/enchants-consumables-pve-dps |
| Warlock | Destruction | DPS | 200 | `tiered-raid-tables` | 9 | 46 (15P / 31A) | https://www.wowhead.com/forever/guide/classes/warlock/destruction/enchants-consumables-pve-dps |
| Warrior | Arms | DPS | 200 | `buff-and-combat-tables` | 10 | 69 (52P / 17A) | https://www.wowhead.com/forever/guide/classes/warrior/arms/enchants-consumables-pve-dps |
| Warrior | Fury | DPS | 200 | `type-best-table` | 9 | 17 (17P / 0A) | https://www.wowhead.com/forever/guide/classes/warrior/fury/enchants-consumables-pve-dps |
| Warrior | Protection | Tank | 200 | `buff-and-combat-tables` | 10 | 77 (57P / 20A) | https://www.wowhead.com/forever/guide/classes/warrior/protection/enchants-consumables-pve-tank |

---

## Observed Author Format Variations & Quirks

1. **Six Distinct Wowhead Author Layouts:**
   - `buff-and-combat-tables` (4 specs — Feral Tank, Protection Paladin, Arms Warrior, Protection Warrior): Most exhaustive format (69–82 items), with two tables (`Buff Consumables` and `Combat Consumables`), `*` markers, explicit `Limit:` / `Cooldown` notes, and a `Special` group for Alcohol / Dragonbreath Chili / Blasted Lands.
   - `per-category-detail-tables` (2 specs — Restoration Druid, Restoration Shaman): Per-category `<h3>` tables (`Item | Source | Notes`), including Alcohols and Engineering utility items (`Gnomish Rocket Boots`, `Goblin Jumper Cables XL`, `SAF-T Teleport`, `Ultralight Goblin Glider`).
   - `tiered-raid-tables` (3 specs — Affliction, Demonology, Destruction Warlock): Three separate tables (`Core Raid Consumables` mapped to `Primary`; `Optional Raid Consumables` and `Situational Raid Consumables` mapped to `Alternative`).
   - `single-raid-table` (3 specs — Arcane, Fire, Frost Mage): Single 28–29 row `Type | Item | Effect` table including Mage-specific `Scrolls` and `Mana Gems`.
   - `type-best-alternative-table` (3 specs — Feral DPS, Discipline Priest, Holy Priest): Compact `Type | Best | Alternative` table.
   - `type-best-table` (12 specs — Hunters, Holy/Ret Paladin, Shadow Priest, Rogues, Ele/Enh Shaman, Fury Warrior): Compact 2-column `Type | Best` (or `Type | Consumable`) table; all items listed in the `Best` column are recorded as `Primary` unless the cell explicitly marks fallback/priority alternatives.
   - `level-progression-tables` (1 spec — Balance Druid): Five `Type | Item | Level | Effect` tables spanning levels 1–55 (see quirk #2).
2. **Balance Druid Level-Progression Tables:**
   - The Balance Druid page does not separate leveling and endgame consumables inside `Best Balance Druid Consumables in WoW: Forever`; it lists progression chains (e.g., Minor → Lesser → standard → Greater → Superior → Major Spellblasting Potion).
   - Low-level superseded ranks (level 1–35 Minor/Lesser/standard/Greater ranks) were filtered out; max endgame ranks are recorded as `Primary` and immediately adjacent level 35–45 fallbacks (`Superior Spellblasting Potion`, `Superior Mana Potion`, `Arcane Elixir`, `Nightfin Soup`) as `Alternative`. Level-independent raid utility items (`Swiftness Potion`, `Free Action Potion`, `Living Action Potion`, `Dark Rune`, `Demonic Rune`) were preserved.
3. **Wowhead `"for Leveling"` Heading Typos on Endgame Tables:**
   - `rogue/assassination`, `rogue/subtlety`, and `shaman/elemental` title their sole consumables `<h2>` `"Best ... Consumables for Leveling in WoW: Forever"`, even though the tables contain level-60 raid consumables (`Elixir of the Mongoose`, `Juju Power`, `Flask of Natural Precision`, `Flask of Supreme Power`, `Major Spellblasting Potion`, `Cerebral Cortex Compound`). All three Rogue specs have identical 35-item tables.
4. **Spec-Specific Omissions & Notable Divergences on Wowhead:**
   - **Feral Druid DPS:** Does not list any Flask anywhere on the page (no `Flasks` section in its guide).
   - **Arms Warrior:** Lists only `Flask of the Titans` under Flasks (unlike Fury Warrior's `Flask of Natural Aggression` and Protection Warrior's `Titans` / `Natural Precision` / `Chromatic Resistance`).
   - **Holy Paladin:** Very concise 9-item table (Flask, 3 Elixirs, Lesser Mana Oil, Sage's Tea, Major Mana Potion, Dark/Demonic Runes — no Food alternatives, Blasted Lands, Alcohol, or Explosives).
   - **Elemental Shaman:** Row `Critical Strike Elixir` contains prose only (`"Cheapest Option — The primary stats do NOT stack with class buffs"`) with no item links; captured explicitly as `Cheapest 2% Crit Elixir (Owl / Sages / Whale / Mongoose / Grizzly)`.
   - **Discipline Priest:** Includes a callout block immediately below the table noting that the 2% Crit buff is unique across `Elixir of the Whale`, `Elixir of Sages`, and `Elixir of the Owl` (`Sages` and `Owl` added as alternatives under `Spell Crit (2%)`).
   - **Restoration Druid & Restoration Shaman:** List both `Elixir of Sages` (+25 Spirit / +2% Crit, Forever) and `Elixir of the Sages` (+18 Int / +18 Spirit, Classic) as distinct items. (Resto Shaman's `Elixir of the Phalanx` note even retains a Wowhead copy-paste mentioning *"Dire Bear Form"*.)
   - **Retribution Paladin:** Lists `Brilliant Wizard Oil` for AoE alongside `Shadow Oil` for single-target (recorded verbatim).
   - **Hunter Survival vs BM/MM:** Survival diverges with `Flask of Natural Precision (Melee)`, `Elixir of Greater Strength`, and melee weapon buffs (`Elemental Sharpening Stone` MH/2H + `Shadow Oil` OH) instead of BM/MM's `Lesser Mana Oil`.
   - **Warlock Specs:** Differ specifically on class weapon stones and school elixirs — Affliction (`Major Spellstone`, Shadow Power), Demonology (`Major Spellstone` + `Major Firestone`, Shadow + Fire Power), Destruction (`Major Firestone`, Shadow + Fire Power).
   - **Mage Specs:** Differ on imbue scrolls (`Scroll of Imbue Precision` / `Greater Flame` / `Greater Frost`); Arcane & Fire include `Cerebral Cortex Compound`, `Elixir of Fire Power`, and `Potion of Elemental Purging`, whereas Frost adds `Swiftness Potion` and `Invisibility Potion`.
   - **Duplicate `Elixir of the Phalanx` rows on Template A guides:** Appears under both `Health` (alt: `Elixir of Greater Fortitude`) and `Armor` (alt: `Elixir of Greater Defense`) in Feral Tank, Protection Paladin, Arms Warrior, and Protection Warrior because Phalanx provides both stats and overwrites both lower elixirs.
