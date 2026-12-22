# Top-100 Parser Consumable Usage Analysis — WoW: Forever Phase 1 (T23)

- **Issue:** `bffs-wow/assignments#107` (T23)
- **Date:** 2026-12-21
- **Instance:** `forever.warcraftlogs.com` (WoW: Forever Phase 1, patch 1.60.1)
- **Primary Encounter:** **Bandalar, Summit Guardian** (`encounterID: 3337`, Hyjal Summit 20-man)
- **Data Artifact:** [`src/data/forever-top-consumables.json`](../../src/data/forever-top-consumables.json)
- **Live Sheet Tab:** **`Top Consumables`** (`sheetId=1675111938`, 534 rows = 1 frozen header + 533 data rows) in the *Best Friends Forever Raider Review* Google Sheet
- **Cross-Reference Source:** T21 Wowhead Forever Consumables Reference (`wowhead-forever`, 28/28 specs, `2026-12-21T21:47:48Z`)

---

## 1. Method & Encounter Selection

### Why Bandalar, Summit Guardian (`3337`)?
Bandalar is the opening 20-man boss of Hyjal Summit (zone `3002`) and a clean single-target throughput check with deep parse volume across every spec-role combination:
- **28 / 28** WoW Forever spec-role combinations (all 9 classes / 27 talent trees, with Druid Feral split into **Feral DPS** and **Guardian / Feral Tank**) had a full **100+ ranked parses** on page 1 of `worldData.encounter(3337).characterRankings`.
- Healers were queried with `metric: hps`; Tanks and DPS with `metric: dps`.

### Query Pipeline & Deduplication
1. **Rankings discovery:** 4 batched GraphQL queries (`7` specs per call) fetched page 1 (top 100 entries) for all 28 specs (`2,800` ranking entries total; `2,187` unique `(reportCode, fightID)` pairs).
2. **Greedy multi-spec report-fight scheduling (`selectReportFightsGreedy`):** Top parsers cluster in the same top-guild kills (up to 8 top-100 specs in a single 20-man Bandalar kill). Fetching each unique `(reportCode, fightID)` **once** via a combined GraphQL query:
   - `masterData { actors(type: "Player") abilities }`
   - `events(dataType: CombatantInfo)` — pre-pull auras (flasks, elixirs, food, scrolls, pre-potted stoneshield) + equipped weapon `temporaryEnchant` IDs (oils, sharpening stones, weightstones)
   - `events(dataType: Casts, hostilityType: Friendlies)` — in-combat consumable casts (potions, runes, explosives, healthstones, Thistle Tea)
   yielded **~2.07 top-100 parses per report-fight query** at an observed live cost of **2.00 app points / 0 DB points per report-fight**.
3. **Weapon temporary enchant resolution:** All unique `temporaryEnchant` IDs observed across all 896 sampled parses (`12` distinct enchants) were resolved in 2 batched `gameData.enchant` calls (`~2` app pts, `0` DB pts) and mapped to canonical item names (e.g., `Sharpened +8` → `Dense Sharpening Stone`, `Critical +2%` → `Elemental Sharpening Stone`).
4. **Pilot → Full Resumable Run:**
   - **Pilot (10 specs × top 25):** `147` deduplicated report-fights → `335` parses sampled (`292.5` app pts, `0` DB pts). Pilot inspection identified Forever-specific aura/cast aliases (`7844` `Fire Power` → `Elixir of Fire Power`, `11405` `Greater Strength` → `Elixir of Greater Strength`, `10669` `Strike of the Scorpok` → `Ground Scorpok Assay`, `17531` `Restore Mana` → `Major Mana Potion`, `9512` `Restore Energy` → `Thistle Tea`, `3593` `Health II` → `Elixir of Fortitude`, and Wowhead's `"Cheapest 2% Crit Elixir (Owl / Sages / Whale / Mongoose / Grizzly)"` bundle).
   - **Full 28-spec resume:** Resumed from the 147-report checkpoint and added `285` report-fights (`432` unique report-fights total) to cover **all 28 / 28 specs** with **28–36 top-100 parses per spec** (**896 total top-100 parses**).

---

## 2. WCL API Cost Ledger (Measured Live)

| Stage | Queries | App Points | DB Points | Notes |
|---|---:|---:|---:|---|
| 28-spec top-100 rankings (Bandalar `3337`) | 4 batched | ~28.0 | 28 | Cached to disk; 0 DB pts on resume |
| Pilot report-fights (10 specs × 25) | 147 | 292.5 | 0 | ~2.00 app pts / report-fight |
| Full expansion (all 28 specs → 28–36/spec) | 285 | 569.6 | 0 | Resumed checkpoint; 0 duplicate fetches |
| Batched `gameData.enchant` resolution | 2 | ~2.0 | 0 | Resolved all 12 weapon temp enchant IDs |
| **Total pipeline spend** | **438** | **~890.1** | **28** | Final hourly RL: `926.22/1000` app, `35/250` DB (incl. initial probes); **0 rate-limit errors** |

---

## 3. All 28 Specs — Category Coverage Summary (`N = 896` Top-100 Parses)

| Class | Spec | Role | N | Flask % | Elixir % | Food % | Weapon Buff % | Potion % | Rune % |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|
| Druid | Balance | DPS | 30 | 100.0% | 93.3% | 100.0% | 90.0% | 76.7% | 20.0% |
| Druid | Feral | DPS | 34 | 44.1% | 100.0% | 100.0% | 97.1% | 94.1% | 0.0% |
| Druid | Feral | Tank | 35 | 60.0% | 100.0% | 100.0% | 91.4% | 45.7% | 0.0% |
| Druid | Restoration | Healer | 29 | 100.0% | 51.7% | 100.0% | 89.7% | 82.8% | 75.9% |
| Hunter | Beast Mastery | DPS | 33 | 72.7% | 100.0% | 97.0% | 84.8% | 90.9% | 51.5% |
| Hunter | Marksmanship | DPS | 35 | 77.1% | 100.0% | 100.0% | 94.3% | 94.3% | 74.3% |
| Hunter | Survival | DPS | 33 | 48.5% | 100.0% | 100.0% | 97.0% | 81.8% | 48.5% |
| Mage | Arcane | DPS | 30 | 100.0% | 100.0% | 93.3% | 100.0% | 93.3% | 10.0% |
| Mage | Fire | DPS | 33 | 97.0% | 100.0% | 100.0% | 93.9% | 90.9% | 0.0% |
| Mage | Frost | DPS | 30 | 96.7% | 93.3% | 93.3% | 90.0% | 86.7% | 3.3% |
| Paladin | Holy | Healer | 34 | 91.2% | 61.8% | 97.1% | 91.2% | 82.4% | 73.5% |
| Paladin | Protection | Tank | 30 | 93.3% | 100.0% | 100.0% | 96.7% | 60.0% | 3.3% |
| Paladin | Retribution | DPS | 32 | 100.0% | 96.9% | 100.0% | 96.9% | 71.9% | 3.1% |
| Priest | Discipline | Healer | 28 | 92.9% | 42.9% | 96.4% | 89.3% | 64.3% | 42.9% |
| Priest | Holy | Healer | 33 | 93.9% | 69.7% | 90.9% | 84.8% | 93.9% | 81.8% |
| Priest | Shadow | DPS | 30 | 100.0% | 100.0% | 100.0% | 96.7% | 80.0% | 20.0% |
| Rogue | Assassination | DPS | 32 | 21.9% | 100.0% | 96.9% | 100.0% | 90.6% | 0.0% |
| Rogue | Combat | DPS | 30 | 33.3% | 100.0% | 100.0% | 96.7% | 83.3% | 0.0% |
| Rogue | Subtlety | DPS | 35 | 31.4% | 100.0% | 97.1% | 100.0% | 100.0% | 0.0% |
| Shaman | Elemental | DPS | 30 | 96.7% | 100.0% | 100.0% | 96.7% | 86.7% | 60.0% |
| Shaman | Enhancement | DPS | 35 | 88.6% | 100.0% | 100.0% | 97.1% | 85.7% | 51.4% |
| Shaman | Restoration | Healer | 30 | 96.7% | 73.3% | 96.7% | 90.0% | 93.3% | 56.7% |
| Warlock | Affliction | DPS | 35 | 100.0% | 100.0% | 100.0% | 97.1% | 94.3% | 62.9% |
| Warlock | Demonology | DPS | 30 | 100.0% | 96.7% | 96.7% | 90.0% | 80.0% | 30.0% |
| Warlock | Destruction | DPS | 28 | 89.3% | 100.0% | 92.9% | 85.7% | 57.1% | 21.4% |
| Warrior | Arms | DPS | 32 | 40.6% | 100.0% | 100.0% | 100.0% | 90.6% | 0.0% |
| Warrior | Fury | DPS | 36 | 25.0% | 100.0% | 100.0% | 100.0% | 94.4% | 0.0% |
| Warrior | Protection | Tank | 34 | 32.4% | 100.0% | 100.0% | 97.1% | 67.6% | 0.0% |

---

## 4. Notable Empirical Findings & Wowhead Cross-Reference

Across the **533** sheet rows (`>= 4%` usage): **340** match Wowhead `Primary`, **47** match Wowhead `Alternative`, and **146** are **`Not on Wowhead`** for that spec.

### 4.1 Melee & Tank Flask Reality Check
- **Casters, Healers, and Spell-Scaling Hybrids flask near-universally (88.6%–100%):**
  - `Flask of Supreme Power` is near-100% across Balance Druid (`100%`), Arcane/Fire/Frost Mage (`100% / 97.0% / 96.7%`), Shadow Priest (`100%`), Affliction/Demonology/Destruction Warlock (`100% / 100% / 89.3%`), Elemental Shaman (`96.7%`), **Retribution Paladin (`100%`)**, **Enhancement Shaman (`85.7%`)**, and **Protection Paladin (`80.0%` Supreme Power + `13.3%` Titans = `93.3%` total)**.
  - `Flask of Distilled Wisdom` dominates all 5 Healers (`91.2%–100%`) and is also the #1 flask for Hunters (`Marksmanship 54.3%`, `Beast Mastery 48.5%`, `Survival 33.3%`).
- **Physical Melee DPS & Warrior Tanks rarely flask on farm/throughput bosses:**
  - **Protection Warrior:** only **32.4%** flask (`29.4%` `Flask of the Titans`, `2.9%` `Flask of Natural Accuracy`) — **67.6% of top-parsed Prot Warriors run NO flask** on Bandalar!
  - **Feral Tank:** **60.0%** flask (`48.6%` `Titans`, `8.6%` `Natural Aggression`, `2.9%` `Natural Accuracy`).
  - **Fury / Arms Warrior, Rogues, Feral DPS:** **21.9%–44.1%** flask — almost entirely Hyjal's raid-zone **`Flask of Natural Aggression`** (`Feral DPS 44.1%`, `Arms 37.5%`, `Subtlety 25.7%`, `Fury 22.2%`) rather than `Flask of the Titans`.
  - **Policy implication:** BFFs' current G3 rule ("tank missing flask = HARD, non-tank optional") fits **Prot Paladin** (`93.3%`) and progression survival, while noting that on farm fights even top-100 Prot Warriors frequently skip `Titans` (`32.4%`).

### 4.2 Weapon Buffs — BM/MM Hunters Use Mana Oil; Sharpening Stones Dominate Melee
- **Hunters (BM & MM) overwhelmingly oil their melee weapon:** **`Lesser Mana Oil`** is used by **91.4%** of top Marksmanship Hunters and **84.8%** of top Beast Mastery Hunters! (Currently `forever-standards.json` marks `weaponBuffApplicable: false` for BM/MM Hunter — worth reconsidering if officers want to track Hunter Mana Oil.)
- **Sharpening Stones beat or supplement Rogue/Warrior/Survival setups:**
  - `Elemental Sharpening Stone` (`+2% Crit`, enchant `2506`) is used by **91.7%** of Fury Warriors, **84.4%** of Arms Warriors, **71.4%** of Subtlety Rogues, **48.5%** of Survival Hunters, and **46.9%** of Assassination Rogues — yet is tagged `Not on Wowhead` for Warrior/Rogue specs in T21!
  - `Dense Sharpening Stone` (`+8 Dmg`, enchant `1643`) is used by **70.0%** of Combat Rogues, **56.3%** of Assassination Rogues, **48.6%** of Subtlety Rogues, and **39.4%** of Survival Hunters (also `Not on Wowhead` on those Rogue/Survival guides).
  - **Feral Druids** use **`Dense Weightstone`** (`73.5%` DPS / `54.3%` Tank) and `Dense`/`Elemental Sharpening Stone` (`91.4%–97.1%` total weapon buff coverage).
  - **Casters** use **`Wizard Oil`** (`85.7%–100%`) and **Healers** use **`Lesser Mana Oil`** (`73.5%–91.2%`). `Brilliant Wizard Oil` / `Brilliant Mana Oil` have **0%** usage in Phase 1.

### 4.3 Elixirs — Universal Crit Elixirs & Healer Elixir Reality
- **`Elixir of the Mongoose` is huge on Casters & Healers** (`Shadow Priest 86.7%`, `Elemental Shaman 70.0%`, `Balance Druid 66.7%`, `Restoration Shaman 60.0%`, `Holy Paladin 50.0%`, `Holy Priest 42.4%`, `Restoration Druid 34.5%`): Wowhead's caster guides recommend `"Cheapest 2% Crit Elixir (Owl / Sages / Whale / Mongoose / Grizzly)"` and top parsers overwhelmingly pick `Mongoose` (or `Elixir of the Owl` / `Elixir of the Grizzly`).
- **Forever-exclusive elixirs** with strong live adoption: `Elixir of the Phalanx`, `Elixir of Greater Fortitude`, `Elixir of Nature Power`, `Elixir of the Owl`, `Elixir of the Grizzly`, and `Lesser Mageblood Elixir`.
- **Healers run lower elixir rates (`42.9%–73.3%`)** than DPS/Tanks (`93.3%–100%`): Discipline Priest (`42.9%`), Restoration Druid (`51.7%`), Holy Paladin (`61.8%`), Holy Priest (`69.7%`), Restoration Shaman (`73.3%`). Top healers rely primarily on `Flask of Distilled Wisdom` + `Major Mana Potion` + `Demonic/Dark Rune` + `Lesser Mana Oil` rather than stacking expensive mana elixirs.

### 4.4 Combat Potions, Runes & Explosives
- **Forever burst potions** (`Major Spellblasting Potion` for casters/hybrids, `Major Frenzy Potion` for physical DPS) + Classic staples (`Mighty Rage Potion` for Warriors, `Major Mana Potion` for healers/hunters/hybrids) drive **72%–100%** combat potion usage across DPS and healers.
- **Runes (`Demonic Rune` + `Dark Rune`)** are heavily used by Healers (`42.9%–81.8%`), Hunters (`48.5%–74.3%`), Affliction Warlocks (`62.9%`), and Shamans (`51.4%–60.0%`), and **0%** by Warriors, Rogues, Feral Druids, and Fire Mages.
- **Engineering explosives** (`Goblin Sapper Charge`, `Dense Dynamite`, and Forever's `SAF-T Clever Dynamite`) are top-parser staples even on single-target Bandalar (`Retribution Paladin 59.4%` Sapper, `Survival Hunter 54.5%` Dense Dynamite, `Enhancement Shaman 48.6%` Sapper, `Shadow Priest 36.7%` Sapper) — frequently absent from Wowhead's spec guide tables (`Not on Wowhead`).

### 4.5 Wowhead "Primary" Items Skipped by Top Parsers (`< 5%` Usage on Bandalar)
- **`Greater Mageblood Elixir`**: **0%** across all 18 specs listing it Primary (players use `Lesser Mageblood Elixir` / `Mageblood Elixir` or skip entirely).
- **`Dragonbreath Chili`**: **0%** across all 14 specs listing it Primary.
- **`Elixir of the Whale`**: **0%** across all 11 specs listing it Primary (cheaper `Mongoose` / `Owl` wins the 2% crit slot).
- **`Flask of Natural Precision`** (`0%` across 6 specs) & **`Flask of Natural Swiftness`** (`0%` across 4 specs): live logs show `Flask of Natural Aggression` and `Flask of Natural Accuracy` instead.
- **`Caustic Smog Potion`** (skipped in 6/7 specs in favor of `Major Spellblasting` / `Major Frenzy`), **`Greater Cleric's Elixir`** (`0%` in 5/5), **`Elixir of Minor Force`** (`0%` in 5/5).
- Situational/defensive potions (`Free Action Potion`, `Limited Invulnerability Potion`, `Living Action Potion`, `Greater Nature/Shadow Protection Potion`, `Potion of Beast/Demon Slaying`): appropriately skipped on Bandalar.

---

## 5. Sheet Layout Choice

Created a dedicated **`Top Consumables`** tab (rather than merging into T21's `Consumables` tab) because:
1. **146 / 533** high-usage empirical rows (including `Elemental Sharpening Stone` at `91.7%` on Fury Warrior, `Flask of Natural Aggression` at `44.1%` on Feral DPS, `Goblin Sapper Charge` at `59.4%` on Ret Paladin, and `Elixir of the Mongoose` on casters/healers) do **not** have a matching row in Wowhead's per-spec tables and would be lost in a left-join onto T21.
2. Keeping **`Consumables`** (Wowhead guide reference, T21) and **`Top Consumables`** (empirical WCL top-parser usage + `vs Wowhead Tier` badge, T23) side-by-side keeps both tabs clean, filterable, and independently refreshable.
