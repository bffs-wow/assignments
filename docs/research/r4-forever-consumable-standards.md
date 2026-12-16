# R4 — Research: WoW Forever per-spec enchants & consumables standards (Phase 1 baseline)

**Ticket:** [R4 — Research: Wowhead Forever per-spec enchants & consumables standards (baseline list)](https://github.com/bffs-wow/assignments/issues/69) · **Map:** [#64](https://github.com/bffs-wow/assignments/issues/64) (blocks G3 [#70](https://github.com/bffs-wow/assignments/issues/70))
**Status:** research → findings · **Date:** 2026-12-16 · **Game Phase:** WoW Forever Phase 1 (Onyxia's Lair, 10m Barrow Deeps, 20m Hyjal Summit)

---

## TL;DR

- **No gems in WoW Forever.** There are zero gem sockets; the improvement-points tool must skip gem validation entirely.
- **WoW Forever is NOT Vanilla Classic 1:1.** World Buffs are stripped inside raids, making personal enchants and consumables carry the full weight. At the same time, WoW Forever introduces **new enchantable slots** (**Necklace**, **Off-Hand**), **new Leatherworking Armor Kits** (`Mystic`, `Forceful`, `Wild Leather`), **40-player raid feasts** (`Specklefin Feast` / `Grand Lobster Banquet`), **new burst potions** (`Major Frenzy`, `Major Spellblasting`, `Major Mender's`), **revamped classic foods** (`Nightfin Soup` is now **+22 Spell Damage**, NOT MP5; `Grilled Squid` is **+1% Crit**, NOT +10 Agi), **2-minute Greater Protection Potions** (cannot pre-pot 1 hour early), and **new Hyjal/Barrow Deeps zone flasks** (`Flask of Natural Accuracy / Precision / Aggression / Swiftness`).
- **Why "absolute best" is absurdly expensive (300–400g+/week reported):**
  1. **Flask + multi-elixir stacking ("Supermarket Rule"):** Flasks (2h, persist through death) now **stack with Elixirs**, and **multiple Elixirs stack** as long as they buff different stats (crit capped at +2% across Mongoose/Grizzly/Owl/Sages/Whale). Because elixirs **fall off on death**, wiping with a full 6–11 elixir stack burns 25–60g+ *per wipe*.
  2. **Lotus bottleneck:** Classic Flasks require `1x Black Lotus` (50g vendor cap at Mister Graphed in Powderfuse Port) + 26 high-end herbs; Hyjal Natural Flasks require `1x Death Lotus` + 18–24 zone herbs (`Demonsage`, `Marefoil`).
  3. **Nexus Crystal & Raid-Drop enchants:** Many Phase 1 BiS glove, cloak, off-hand, and 2H caster enchants require 2–4 `Nexus Crystal`s (e.g., `Subtlety`, `Superior Strength`, `Superior Agility`, `2H Spellblasting`), and Head/Leg Arcanums require `Pristine Black Diamond` + dungeon BoP mats.
- **Sensible guild minimum line (recommended input for G3 [#70](https://github.com/bffs-wow/assignments/issues/70)):**
  - **Enchants:** Require affordable non-Nexus enchants on core slots (Weapon, Chest, Cloak, Bracers, Gloves, Boots, Neck, Shield/Off-Hand, Hunter Scope), explicitly allowing **Armor Kits** (`Mystic` / `Forceful` / `Wild Leather` / `Rugged`) on Legs/Chest/Gloves/Boots and **exempting Shoulders** (only Argent Dawn Exalted in P1) and **Head/Legs Arcanums** on non-BiS dungeon blues.
  - **Consumables:** **Tier (a) Minimum/Required** = no mandatory Flask on farm (use 1–2 cheap core role Elixirs), cheap weapon oil/stone (`Dense` stone, `Wizard Oil`, `Lesser Mana Oil`), guild-dropped Feast or basic stat food, and `Major Mana` / `Major Healing` / `Protection` potions as encounter-required. **Tier (b) Good** = adds top non-Lotus elixir pair, `Brilliant` oils / `Elemental Sharpening Stone`, top personal food, and burst combat potions. **Tier (c) BiS Luxury** = Flask (Classic or Natural) + full multi-elixir stack + Holy Salts food + `Dark/Demonic Rune` + Blasted Lands/Juju + Sappers.
- **Machine-readable data file (`src/data/forever-standards.json`):** Intentionally **not locked here** per ticket instructions — this document embeds canonical Wowhead Forever `spell=` and `item=` IDs for every slot and consumable so the schema can be locked cleanly on the T5 tool spec ticket after G3 [#70](https://github.com/bffs-wow/assignments/issues/70).
- **Adaptable over time (§6 Drift & Refresh Model):** Standards artifacts carry explicit version/provenance/staleness metadata, use a re-runnable discovery & diff workflow with raid-lead approval and retained version history, degrade gracefully on stale data or unknown new items (never falsely penalizing raiders), and separate the **per-spec research catalog** from the **dated guild enforcement policy**.

---

## 1. Provenance, Sources & Refresh Policy

### Primary source access note
- **Wowhead Forever (`https://www.wowhead.com/forever/guide/classes/...`):** The URL pattern was verified from the ticket's seed URL (`https://www.wowhead.com/forever/guide/classes/paladin/protection/enchants-consumables-pve-tank`) and community references across all 9 classes / 28 specs (see Appendix A). Automated CLI fetches to `www.wowhead.com` returned `HTTP 403` from CloudFront; per operational policy, no anti-bot bypass was attempted.
- **Method.gg WoW Forever Class Guides & Master Databases (fetched live 2026-12-16, HTTP 200):** Every one of the **27 live Method WoW Forever spec guides** (`enchants-and-consumables` pages across all 9 classes) plus Method's **3 master Phase 1 databases** were fetched and parsed verbatim, extracting embedded **canonical Wowhead Forever `spell=` and `item=` IDs**:
  - Master Consumables & Enchants list: `https://www.method.gg/wow-forever/list-of-all-consumables-and-enchants-in-wow-forever`
  - Master Alchemy Recipes & Best Consumables: `https://www.method.gg/wow-forever/all-alchemy-recipes-and-best-alchemy-consumables-in-wow-forever`
  - Master Enchanting Recipes & Best Enchants: `https://www.method.gg/wow-forever/all-enchanting-recipes-and-best-enchants-in-wow-forever`
  - All 27 per-spec pages: `https://www.method.gg/wow-forever/class-guides/<spec-slug>/enchants-and-consumables` (full URL table in Appendix A).
- **Cross-check sources (2026-12-16):** Mobalytics (`mobalytics.gg`, including Discipline Priest & Shaman guides), Zockify (`zockify.com`), ForeverChanges (`foreverchanges.pro`), MetaForge (`metaforge.app`), GamesLantern (`gameslantern.com`), and Reddit community economy reports on the Phase 1 Mount Hyjal / Barrow Deeps launch.

### Known source caveats caught during verification
1. **Discipline Priest:** Method.gg does not host a separate `discipline-priest` page (404); Discipline shares the Holy Priest Phase 1 enchant/consumable skeleton with a heavier emphasis on `Brilliant Wizard Oil` (+1% spell crit for Divine Aegis) and mana sustain. Covered explicitly under Priest below.
2. **Method.gg Survival Hunter table shift typo:** Method's live `survival-hunter/enchants-and-consumables` HTML table shifted slots down by one row starting at Shoulders (putting `Enchant Cloak - Agility` in Shoulders, `Enchant Chest - Greater Stats` in Back, etc.). Corrected to true gear slots below.
3. **Method.gg Warlock post-Phase-1 placeholders:** Method's three Warlock guides list `Hoodoo Hex` (`item=19788`, Zul'Gurub) for Head and `Power of the Scourge` (`item=23545`, Naxxramas) for Shoulders. Neither is available in Phase 1; corrected below to Phase 1 `Arcanum of Focus` (Head/Legs) and `Chromatic Mantle of the Dawn` / None (Shoulders).
4. **Beta → Live tuning variance on Natural Flasks:** Method's master table lists the 4 Hyjal/Barrow Deeps Natural Flasks as `+60 Stamina` + `4–5%` secondary stat, while Method's Holy Priest and Tank Alchemy summaries cite `+30 Stamina` + `2%` secondary stat (early tuning adjustment). The item IDs (`274273`–`274276`) are unchanged; verify exact tooltip numbers in-game if scoring stat value rather than buff presence.
5. **Bear Armor Kit bug watch-item:** Method's Feral Tank guide notes a suspected Phase 1 bug where Armor Kits (`Wild Leather Armor Kit` / `Rugged Armor Kit`) receive the Dire Bear Form armor multiplier. If Blizzard hotfixes this, Bear Chest/Gloves/Boots preferences revert to standard `Major Stamina` / `Greater Stats` / `Superior Agility` / `Speed`.

### Refresh cadence
See **§6 Drift, Refresh & Policy-Separation Model** below for the complete versioning schema, re-runnable fetch/diff procedure, refresh triggers (patch notes, phase launches, hotfixes, quarterly schedule, log-driven unknown-item signals), approval workflow, graceful degradation rules, and separation of research tiers from guild policy. (Target first refresh for Phase 1 WIP clearance: **2027-01-16**.)

---

## 2. WoW Forever Rules That Affect Validation & Tool Design

| Mechanic | WoW Forever Behavior | Consequence for Improvement-Points Tool |
|---|---|---|
| **Gems** | None exist in WoW Forever. | **Skip gem checks completely.** |
| **World Buffs** | Stripped upon entering raid instances. | Do not track/penalize missing World Buffs; personal enchants & consumables matter more. |
| **Enchantable Slots (P1)** | **10–12 active slots:** Head, Neck *(NEW)*, Shoulders *(AD Exalted only)*, Back, Chest, Wrist, Hands, Legs, Feet, Main-Hand (or 2H), Off-Hand *(NEW for caster OH)* / Shield, Ranged *(Hunters only: Scope)*. | **Never flag** Rings, Waist, Trinkets, Relics (Idol/Libram/Totem), or non-Hunter Ranged/Wands. **Exempt Shoulders** at Minimum tier in P1. |
| **Armor Kits** | Leatherworking kits (`Mystic Rugged` +6 SP/+40 Armor, `Forceful Rugged` +10 AP/+40 Armor, `Wild Leather` +4 Def/+10 Sta, `Core` Def, `Rugged` Armor) permanently enchant **Chest, Legs, Hands, Feet** (and Head for some kits). | Accept appropriate Armor Kits as **valid Minimum/Good enchants** on Legs/Chest/Gloves/Boots (prevents false-positive flags on non-BiS gear). |
| **Flask + Elixir Stacking** | **1 Flask** (2h, persists through death) **stacks with Elixirs**. **Multiple Elixirs** stack if they grant different stats (1h, **lost on death**). Crit across Mongoose / Grizzly / Owl / Sages / Whale caps at **+2% Crit** (primary stats still stack). | Do **not** assume "Flask OR Elixirs" mutual exclusion. Do **not** require a full 6+ elixir stack — losing them on wipes causes severe gold burnout. |
| **Weapon Buffs Stacking** | Oils (`Wizard`/`Mana`/`Frost`/`Shadow`) and Stones (`Dense`/`Elemental`) **stack with Windfury Totem AND Rogue Poisons**. | Horde/Alliance melee and Rogues should still have a weapon stone/oil checked alongside class imbues/poisons. |
| **Food & Feasts** | Classic foods were reworked (`Nightfin Soup` = +22 SP, NOT MP5; `Grilled Squid` = +1% Crit). All cooked foods last 15m (+5% kill XP). **40-player Feasts** (`Specklefin Feast`, `Grand Lobster Banquet`) last **45m** and grant `+20 AP, +23 SP, +44 Heal, +10 Sta`. `Dragonbreath Chili` stacks if eaten *after* primary food; Alcohol (`Rumsey Rum Black Label` +15 Sta) also stacks. | Accepting the Feast Well-Fed aura satisfies Minimum food for **every role**. |
| **Protection Potions** | `Greater Fire / Nature / Shadow / Frost / Arcane Protection Potion` last **only 2 minutes** (not 1h like Classic). | Only check on bosses with lethal elemental bursts (e.g., Onyxia P2 Fire, Hyjal Nature), not as a standing pre-raid buff. |
| **Healing Potions & Runes** | Traditional healing potion progression moved to First Aid (`Discolored Healing Potion` / bandages), alongside classic `Major Healing Potion`. `Dark Rune` / `Demonic Rune` share CD with `Major Healthstone` (separate from potion CD). | Never flag a player for missing `Dark Rune` if they needed `Major Healthstone` for survival. |

---

## 3. Cost-Tier Framework (Minimum vs Good vs BiS Luxury)

### Why the Cost Cliffs Happen (Reagent Reality in Phase 1)
1. **Flask Cliff (~70–150g per 2h flask):**
   - Classic Flasks (`Titans`, `Supreme Power`, `Distilled Wisdom`, `Chromatic Resistance`) require `1x Black Lotus` (50g fixed-price vendor floor at Mister Graphed in Powderfuse Port) + `20x` primary herb (`Dreamfoil`/`Gromsblood`/`Icecap`) + `6x` secondary (`Mountain Silversage`/`Stonescale Oil`).
   - Hyjal/Barrow Deeps Zone Flasks (`Natural Accuracy / Precision / Aggression / Swiftness`) require `1x Death Lotus` + `12–18x Demonsage` or `Marefoil` + `6–9x` secondary herb.
2. **Elixir Wipe-Tax Cliff:**
   - **Cheap herbs:** `Elixir of the Phalanx` (`2 Golden Sansam + 2 Sungrass`), `Elixir of the Grizzly` (`2 Gromsblood + 1 Blindweed`), `Greater Cleric's Elixir` (`2 Arthas' Tears + 1 Purple Lotus`), `Elixir of Nature Power` (`3 Golden Sansam + 1 Sungrass`), `Elixir of Shadow Power` (`2 Ghost Mushroom`), `Arcane Elixir` (`1 Blindweed + 1 Goldthorn`), `Elixir of Greater Strength/Agility/Fortitude`.
   - **Expensive herbs:** `Elixir of the Mongoose` (`2 Mountain Silversage + 2 Plaguebloom`), `Elixir of the Owl` (`3 Dreamfoil + 2 Mountain Silversage`), `Greater Arcane Elixir` (`2 Dreamfoil + 1 Mountain Silversage`), `Elixir of Cunning` (`3 Dreamfoil + 1 Gromsblood`), `Mageblood` / `Greater Mageblood` (`Dreamfoil + Plaguebloom`). Stacking 5–10 elixirs and wiping repeatedly is the #1 driver of the community's 300–400g/week consumable crunch.
3. **Weapon Oil / Stone Cliff:**
   - **Cheap:** `Dense Sharpening Stone` / `Dense Weightstone` (Dense Stone + Runecloth), `Wizard Oil` / `Lesser Mana Oil` (`1 Dream Dust + 1 Purple Lotus`), `Frost Oil` / `Shadow Oil`.
   - **Expensive:** `Brilliant Wizard Oil` / `Brilliant Mana Oil` (**`2x Large Brilliant Shard`** per 5-charge oil!), `Elemental Sharpening Stone` (`2x Elemental Earth`).
4. **Food Cliff:**
   - **Cheap / Guild-Shared:** `Specklefin Feast` / `Grand Lobster Banquet` (45m raid-wide!), or standard Cooking 250–275 dishes (`Steaming Stag Steak`, `Bear Bruscitti`, `Swiftstrike Steak`, `Poached Sunscale Salmon`, `Mightfish Steak`, `Savory Turtle Stew`, `Nightfin Soup`, `Baked Salmon`, `Lobster Stew`, `Sage's Tea`, `Prehistoric Pulled Raptor`).
   - **Expensive:** **Holy Salts** recipes (`Filet o' Flank` +25 Agi/+10 Sta, `Prowler Steak` +25 Str/+10 Sta, `Sunrise Omelette` +25 SP/+55 Heal/+10 Sta — `Holy Salts` drops in Plaguelands/New Avalon) + stacked `Dragonbreath Chili` + `Rumsey Rum Black Label`.
5. **Enchant Cliff (Phase 1):**
   - **Nexus Crystal & Raid-Drop Enchants (Tier C Luxury on non-BiS):** `Enchant Cloak - Subtlety` (`4 Nexus`), `Dodge` (`3 Nexus`), `Gloves - Superior Strength` (`4 Nexus`), `Superior Agility` (`3 Nexus`), `Arcane/Fire/Frost/Holy/Natural/Shadow Power` (`2–3 Nexus` + rare drops), `Threat` (`4 Nexus`), `2H Spellblasting` (`3 Nexus + Blood of Heroes`), `2H Mighty Healing Power` (`4 Nexus + 4 Fel Crystal + 4 Azerothium Bar`), `2H Mighty Spell Power` (`2 Nexus + 2 Fel Crystal`), `Off-Hand Excellent Spirit / Superior Intellect` (`2 Nexus`).
   - **High-Cost Classic Enchants (Tier B Good on keepers, Tier A exempt on blues):** `Crusader` (`2 Righteous Orb + 4 LBS`), `1H Spell Power` (`4 LBS + 12 GEE + 12 Essences + 2 Golden Pearls`), `1H Healing Power` (`4 LBS + 1 Righteous Orb + 12 Essences`), `Chest - Greater Stats` (`4 LBS + 10 GEE + 15 Illusion Dust`), Head/Leg **Arcanums** (`Pristine Black Diamond` + dungeon BoP mats).
   - **Affordable Baseline (Tier A Minimum):** `Necklace` enchants (Skill 210 — Radiant Shards/Nether Essences), `Armor Kits` (`Mystic` / `Forceful` / `Wild Leather` / `Rugged`), `Weapon - Fiery / Insight / Recovery / Revelation` (Skill 140 Commerce recipes — very cheap!), `Chest - Stats (+3)` / `Major Stamina` / `Major Intellect`, `Boots - Minor Speed`, `Gloves - Minor Haste` / `+7 Agi` / `+7 Str`, `Bracer - Greater Str/Agi/Sta` / `Superior Deflection` (3 LBS), `Off-Hand - Wisdom` (no Nexus Crystals!), `Sniper Scope`.

### Global Tier Definitions (Proposed Baseline for G3 [#70](https://github.com/bffs-wow/assignments/issues/70))

| Dimension | **(a) Minimum / Required** *(Sensible Farm & Baseline)* | **(b) Good** *(Solid Progression Standard)* | **(c) Best-in-Slot Luxury** *(Parse / Speedrun)* |
|---|---|---|---|
| **Enchants** | All core slots enchanted with affordable non-Nexus enchants or Leatherworking Armor Kits. **Exempt:** Shoulders (AD Exalted only in P1), Head Arcanum on blue gear, Nexus Crystal recipes, 2x Righteous Orb on temporary weapons. | BiS non-Nexus enchants (`Crusader`, `Greater Stats`, `1H Spell/Heal Power`, `Bracer Greater SP/Heal/Sup Str/Sup Agi`, `Off-Hand Wisdom`) + Head/Leg Arcanums on epic/BiS keepers. Shoulders still optional unless Exalted. | Every slot including Nexus Crystal BiS (`Subtlety`, `+15 Str/Agi`, `+20 School SP`, `2H Spellblasting` / `Mighty Healing`, `OH Excellent Spirit/Sup Int`), Head+Leg Arcanums, `Chromatic Mantle of the Dawn` on Shoulders. |
| **Flask** | **Not required** on farm (optional; recommended for Main Tanks on hard progression). | **Main Tanks:** `Flask of the Titans` or `Natural Precision`. **DPS/Healers:** Optional (required only on wall-progression bosses). | **Everyone:** Role-BiS Flask (`Natural Accuracy / Aggression / Precision / Swiftness` in Hyjal/Barrow Deeps; `Supreme Power` / `Distilled Wisdom` / `Titans` everywhere). |
| **Elixirs** | **1–2 cheap core role elixirs** (re-popped on kill pulls, not trash). | **2–3 primary role elixirs** (e.g., Mongoose + Grizzly, Greater Arcane + School/Owl, Greater Cleric's + Mageblood, Phalanx + Mongoose). | **Full "supermarket" stack** (4–10 non-overlapping elixirs including off-stat crit/intellect/spirit/defensive elixirs + `Gift of Arthas`). |
| **Food & Drink** | **Guild Feast** (`Specklefin Feast` / `Grand Lobster Banquet`) OR basic tier-1 role food (`+15` stat / `Nightfin Soup` / `Sunny Tea`). | **Top standard cooked food** (`+20 Str/Agi/Sta/Int/Spi`, `+40 AP`, `Baked Salmon`/`Lobster Stew` +28 SP, `Sage's Tea` +44 Heal, `Grilled Squid` +1% Crit). | **Holy Salts food** (`Filet o' Flank`, `Prowler Steak`, `Sunrise Omelette`) **+ stacked `Dragonbreath Chili` + Alcohol** (`Rumsey Rum Black Label` / `Kreeg's`). |
| **Weapon Buff** | `Dense Sharpening/Weightstone`, `Wizard Oil`, `Lesser Mana Oil`, `Frost`/`Shadow Oil`, Rogue Poisons. | `Elemental Sharpening Stone` (or `Dense` on blunt/OH), `Brilliant Wizard Oil`, `Brilliant Mana Oil`. | Same as Good, maintained 100% on both MH & OH (plus Undead-specific `Blessed Wizard Oil` / `Consecrated Sharpening Stone` where applicable). |
| **Combat Potions & Utility** | `Major Mana Potion` (healers/mana users), `Major Healing Potion` / `Heavy Runecloth Bandage`, encounter-mandatory `Greater Protection Potion` (2m), Tank `Lesser/Greater Stoneshield`. | Role burst pot on key bosses (`Major Frenzy`, `Major Spellblasting`, `Major Mender's`, `Mighty Rage`), `Greater Stoneshield` (tanks), `Free Action` / `LIP` where relevant. | Burst potions on cooldown every pull, `Dark Rune` / `Demonic Rune`, **Blasted Lands** buffs (`R.O.I.D.S.`, `Scorpok`, `Lung Juice`, `Cerebral Cortex`), **Jujus/Firewater**, `Goblin Sapper Charge` + `Dense/Saf-T Dynamite`, `Thistle Tea`, `Manual Crowd Pummeler`, Mage `Comprehension Scrolls`. |

---

## 4. Per-Class & Per-Spec Standards (All 9 Classes / 28 Specs)

> **Reading the tables:**
> - **Min / Budget Enchant** = acceptable under Tier (a) Minimum without flagging the player.
> - **BiS Enchant (P1)** = Phase 1 target from Method.gg WoW Forever guides (with Wowhead Forever `spell=` / `item=` IDs).
> - Slots marked *(exempt at Min)* should not trigger a penalty in Tier (a).

---

### 4.1 Warrior — Protection, Fury, Arms

- **Sources:**
  - Method: [Protection](https://www.method.gg/wow-forever/class-guides/protection-warrior/enchants-and-consumables) · [Fury](https://www.method.gg/wow-forever/class-guides/fury-warrior/enchants-and-consumables) · [Arms](https://www.method.gg/wow-forever/class-guides/arms-warrior/enchants-and-consumables)
  - Wowhead pattern: `wowhead.com/forever/guide/classes/warrior/{protection/enchants-consumables-pve-tank, fury/enchants-consumables-pve-dps, arms/enchants-consumables-pve-dps}`

#### Enchants by Slot (Warrior)

| Slot | Protection (Tank) — **Min / Budget** | Protection (Tank) — **BiS (P1)** | Fury & Arms (DPS) — **Min / Budget** | Fury & Arms (DPS) — **BiS (P1)** |
|---|---|---|---|---|
| **Head** | *(exempt on blue)* / `Rugged` or `Wild Leather Armor Kit` | `Lesser Arcanum of Constitution` (`item=11642`) | *(exempt on blue)* / `Forceful Rugged Armor Kit` (`item=252488`) | `Lesser Arcanum of Voracity` (`item=11645`) |
| **Neck** | `Enchant Necklace - Deflection` (`spell=1249060`) or `Agility` (`spell=1249059`) | `Enchant Necklace - Agility` (`spell=1249059`) or `Deflection` (`spell=1249060`) | `Enchant Necklace - Strength` (`spell=1249019`) or `Agility` (`spell=1249059`) | `Enchant Necklace - Strength` (`spell=1249019`) |
| **Shoulders** | *(exempt in P1)* | `Chromatic Mantle of the Dawn` (`item=18182`) *(AD Exalted)* | *(exempt in P1)* | `Chromatic Mantle of the Dawn` (`item=18182`) *(AD Exalted)* |
| **Back** | `Enchant Cloak - Superior Defense` (`spell=20015`) or `Lesser Agility` | `Enchant Cloak - Agility` (`spell=1219587`) or `Dodge` (`spell=25086`) | `Enchant Cloak - Lesser Agility` or `Agility` (`spell=1219587`) | `Enchant Cloak - Agility` (`spell=1219587`) |
| **Chest** | `Enchant Chest - Major Stamina` (`spell=20026`) or `Stats` (+3) | `Enchant Chest - Greater Stats` (`spell=20025`) | `Enchant Chest - Stats` (`spell=13941`) or `Forceful Rugged Armor Kit` (`item=252488`) | `Enchant Chest - Greater Stats` (`spell=20025`) |
| **Wrists** | `Enchant Bracer - Greater Stamina` (`spell=13945`) or `Superior Deflection` (`spell=1248665`) | `Enchant Bracer - Superior Stamina` (`spell=20011`) | `Enchant Bracer - Greater Strength` or `Superior Strength` (`spell=20010`) | `Enchant Bracer - Superior Strength` (`spell=20010`) |
| **Gloves** | `Enchant Gloves - Minor Haste` (`spell=13948`) or `Agility` (+7) or `Wild Leather Armor Kit` (`item=279258`) | `Enchant Gloves - Superior Agility` (`spell=25080`) or `Threat` (`spell=25072`) | `Enchant Gloves - Greater Strength` (`spell=20013`) or `Minor Haste` (`spell=13948`) | `Enchant Gloves - Superior Strength` (`spell=1248640`) *(4 Nexus)* |
| **Legs** | `Wild Leather` (`item=279258`) or `Rugged Armor Kit` (`item=15564`) | `Lesser Arcanum of Constitution` (`item=11642`) | `Forceful Rugged Armor Kit` (`item=252488`) | `Lesser Arcanum of Voracity` (`item=11645`) |
| **Feet** | `Enchant Boots - Minor Speed` (`spell=13890`) or `Greater Stamina` (`spell=20020`) | `Enchant Boots - Speed` (`spell=1328948`) | `Enchant Boots - Minor Speed` (`spell=13890`) | `Enchant Boots - Minor Speed` (`spell=13890`) |
| **Weapon (MH / 2H / OH)** | `Fiery Weapon` (`spell=13898`), `Recovery` (`spell=1248760`), or `Greater Striking` | `Enchant Weapon - Crusader` (`spell=20034`) *(both MH/OH for Fury)* | `Fiery Weapon` (`spell=13898`) or `Greater Striking` / `2H Greater Impact` | `Enchant Weapon - Crusader` (`spell=20034`) *(Fury: 2x Crusader; Arms: 2H Crusader)* |
| **Shield (Prot)** | `Enchant Shield - Greater Stamina` or `Lesser Block` (`item=11168`) | `Enchant Shield - Excellent Stamina` (`spell=1219581`) | — | — |

#### Consumables by Tier (Warrior)

| Spec | **(a) Minimum / Required** | **(b) Good** | **(c) BiS Luxury** |
|---|---|---|---|
| **Protection (Tank)** | **Elixirs:** `Elixir of the Phalanx` (`item=250329`, +400 HP/+500 Armor) + `Elixir of Greater Agility` (`item=9187`) or `Elixir of Greater Strength` (`item=9206`). **Food:** Feast or `Spider Sausage` (`item=17222`) / `Savory Turtle Stew` (`item=250068`). **Weapon:** `Dense Sharpening/Weightstone` (`12404`/`12643`). **Pots:** `Lesser`/`Greater Stoneshield Potion` (`4623`/`13455`), `Major Healing` (`13446`) / `Discolored` (`241650`), `Free Action` (`5634`). | **Flask:** `Flask of the Titans` (`item=13510`) on progression. **Elixirs:** `Elixir of the Phalanx` (`250329`) + `Elixir of the Mongoose` (`13452`) + `Elixir of Greater Strength` (`9206`). **Food:** `Savory Turtle Stew` (`250068`) or `Clam Linguine` (`250081`). **Weapon:** `Elemental Sharpening Stone` (`18262`). **Pots:** `Greater Stoneshield` (`13455`), `Mighty Rage Potion` (`13442`), `Magic Resistance Potion` (`9036`). | **Flask:** `Flask of the Titans` (`13510`) or `Flask of Natural Precision` (`274275`) / `Natural Accuracy` (`274273`) in Hyjal/Barrow Deeps. **Full Stack:** + `Juju Power` (`12451`), `Troll's Blood` (`3826`), `Rumsey Rum Black Label` (`21151`), `Lung Juice Cocktail` (`8411`) / `Scorpok` (`8412`) / `R.O.I.D.S.` (`8410`), `Goblin Sapper Charge` (`10646`), `Dense`/`Saf-T Clever Dynamite` (`18641`/`260814`). |
| **Fury & Arms (DPS)** | **Elixirs:** `Elixir of the Grizzly` (`item=250351`, +25 Str/+2% Crit — cheap mats!) or `Elixir of Greater Strength` (`9206`). **Food:** Feast or `Savory Stag Sliders` (`250065`) / `Bear Bruscitti` (`250070`) / `Steaming Stag Steak` (`250071`). **Weapon:** `Dense Sharpening/Weightstone` (`12404`/`12643`). **Pots:** `Great Rage` (`5633`) / `Major Healing` (`13446`), boss `Greater Prot Pots`. | **Elixirs:** `Elixir of the Mongoose` (`13452`) + `Elixir of Greater Strength` (`9206`) *(or `Grizzly` `250351`)*. **Food:** `Bear Bruscitti` (`250070`) / `Steaming Stag Steak` (`250071`) or `Grilled Squid` (`13928`). **Weapon:** `Elemental Sharpening Stone` (`18262`). **Pots:** `Mighty Rage Potion` (`13442`) or `Major Frenzy Potion` (`250943`), `Free Action` (`5634`). | **Flask:** `Flask of Natural Aggression` (`item=274274`) or `Natural Precision` (`274275`) / `Titans` (`13510`). **Full Stack:** + `Juju Power` (`12451`), `Elixir of the Phalanx` (`250329`), `Troll's Blood` (`3826`), `Prowler Steak` (Holy Salts), `Rumsey Rum Black Label` (`21151`), `R.O.I.D.S.` (`8410`), `Goblin Sapper Charge` (`10646`) + `Dense`/`Saf-T Dynamite` (`18641`/`260814`). |

---

### 4.2 Paladin — Protection, Holy, Retribution

- **Sources:**
  - Method: [Protection](https://www.method.gg/wow-forever/class-guides/protection-paladin/enchants-and-consumables) · [Holy](https://www.method.gg/wow-forever/class-guides/holy-paladin/enchants-and-consumables) · [Retribution](https://www.method.gg/wow-forever/class-guides/retribution-paladin/enchants-and-consumables)
  - Wowhead pattern: `wowhead.com/forever/guide/classes/paladin/{protection/enchants-consumables-pve-tank, holy/enchants-consumables-pve-healer, retribution/enchants-consumables-pve-dps}` *(seed URL from Issue #69)*

#### Enchants by Slot (Paladin)

| Slot | Protection (Tank) — **Min → BiS** | Holy (Healer) — **Min → BiS** | Retribution (DPS: Deep Ret / Spell Shock) — **Min → BiS** |
|---|---|---|---|
| **Head** | *(exempt blue)* → `Arcanum of Rapidity` (`item=18329`) | *(exempt blue)* → `Arcanum of Focus` (`item=18330`) | *(exempt blue)* → `Lesser Arcanum of Voracity` (`item=11645`) |
| **Neck** | `Deflection` (`spell=1249060`) or `Spell Power` (`spell=1249057`) | `Enchant Necklace - Healing Power` (`spell=1249058`) | `Strength` (`spell=1249019`, Deep Ret) or `Spell Power` (`spell=1249057`, Spell Shock) |
| **Shoulders** | *(exempt P1)* → `Chromatic Mantle of the Dawn` (`item=18182`) | *(exempt P1)* → `Chromatic Mantle of the Dawn` (`item=18182`) | *(exempt P1)* → `Chromatic Mantle of the Dawn` (`item=18182`) |
| **Back** | `Minor Agility` (`item=11039`) / `Superior Defense` (`spell=20015`) → `Agility` (`spell=1219587`) | `Greater Resistance` (`spell=20014`) | `Minor Agility` (`item=11039`) → `Agility` (`spell=1219587`) |
| **Chest** | `Mystic Rugged Armor Kit` (`item=252487`) or `Stats` (+3) → `Greater Stats` (`spell=20025`) | `Major Intellect` (`spell=20028`) *(cheap!)* | `Stats` (`spell=13941`) / `Forceful Rugged` (`item=252488`) → `Greater Stats` (`spell=20025`) |
| **Wrists** | `Superior Deflection` (`spell=1248665`) or `Greater Stamina` (`spell=13945`) → `Superior Deflection` / `Greater Spellpower` (`spell=1220624`) | `Mana Regeneration` (`spell=23801`) or `Lesser Healing` → `Healing Power` (`spell=23802`) | `Greater Strength` → `Superior Strength` (`spell=20010`) |
| **Gloves** | `Mystic Rugged Armor Kit` (`item=252487`) → `Enchant Gloves - Holy Power` (`spell=1213622`) *(2 Nexus)* | `Minor Haste` (`spell=13948`) / `Mystic Rugged` (`item=252487`) → `Healing Power` (`spell=25079`) | `Greater Strength` (`spell=20013`) / `Mystic Rugged` → `Superior Strength` (`spell=1248640`) or `Holy Power` (`spell=1213622`, Spell Shock) |
| **Legs** | `Mystic Rugged Armor Kit` (`item=252487`) → `Mystic Rugged` or `Arcanum of Rapidity` (`item=18329`) | `Mystic Rugged Armor Kit` (`item=252487`) → `Arcanum of Focus` (`item=18330`) | `Forceful` (`item=252488`) / `Mystic` (`item=252487`) Kit → `Lesser Arcanum of Voracity` (`item=11645`) |
| **Feet** | `Greater Stamina` (`spell=20020`) or `Minor Speed` (`spell=13890`) → `Greater Stamina` / `Greater Agility` (`spell=20023`) | `Mystic Rugged Armor Kit` (`item=252487`) or `Minor Speed` (`spell=13890`) | `Minor Speed` (`spell=13890`) → `Greater Agility` (`spell=20023`) |
| **Weapon** | `Fiery Weapon` (`spell=13898`, *sims near Crusader for Prot!*) → `Crusader` (`spell=20034`) | `Insight` (`spell=1248757`) / `Mighty Intellect` → `Healing Power` (`spell=22750`) | `Fiery` (`spell=13898`) / `Greater Impact` → `Crusader` (`spell=20034`, Deep Ret) or `2H Spellblasting` (`spell=1219580`, Spell Shock) |
| **Shield** | `Lesser Block` (`item=11168`) → `Lesser Block` or `Excellent Stamina` (`spell=1219581`) | `Superior Spirit` (`spell=20016`) → `Enchant Shield - Critical Strike` (`spell=1220623`) | — |

#### Consumables by Tier (Paladin)

| Spec | **(a) Minimum / Required** | **(b) Good** | **(c) BiS Luxury** |
|---|---|---|---|
| **Protection (Tank)** | **Elixirs:** `Elixir of the Phalanx` (`250329`) + `Arcane Elixir` (or `Elixir of Holy Power` `21546`). **Food:** Feast or `Savory Turtle Stew` (`250068`) / `Nightfin Soup` (`13931`). **Weapon:** `Wizard Oil` (`20750`) or `Frost`/`Shadow Oil` (`3829`/`3824`). **Pots:** `Major Mana` (`13444`), `Lesser`/`Greater Stoneshield` (`4623`/`13455`), `Free Action` (`5634`). | **Flask:** `Flask of the Titans` (`13510`) or `Supreme Power` (`13512`) on progression. **Elixirs:** `Phalanx` (`250329`) + `Greater Arcane Elixir` (`13454`) + `Elixir of the Grizzly` (`250351`) or `Mongoose` (`13452`). **Food:** `Baked Salmon` (`13935`) or `Savory Turtle Stew` (`250068`). **Weapon:** `Frost Oil` (`3829`, ST) / `Wizard Oil` (`20750`, AoE). **Pots:** `Major Spellblasting` (`250937`), `Greater Stoneshield` (`13455`), `Major Mana` (`13444`). | **Flask:** `Flask of Natural Precision` (`274275`, *Sta scales w/ BoK!*) or `Supreme Power` (`13512`). **Full Supermarket Stack:** `Grizzly`/`Ferocity` + `Greater Arcane` + `Holy Power` (`21546`) + `Mongoose` + `Owl` (`250337`) + `Sages` (`250338`) + `Phalanx` + `Gift of Arthas` (`9088`) + `Juju Might` (`12460`) + `Greater Mageblood` (`250341`). **Extras:** `Dragonbreath Chili` (`12217`) + `Rumsey Rum` (`21151`), `Dark`/`Demonic Rune` (`20520`/`12662`), `Goblin Sapper` (`10646`) + `Advanced Target Dummy` (`4392`, *BoP-able!*). |
| **Holy (Healer)** | **Elixirs:** `Greater Cleric's Elixir` (`250333`, +40 Heal — cheap!). **Food/Drink:** Feast (`238641`/`238642`) or `Sunny Tea` (`249869`) / `Sage's Tea` (`249870`). **Weapon:** `Lesser Mana Oil` (`20747`) or `Wizard Oil` (`20750`). **Pots:** `Major Mana Potion` (`13444`). | **Elixirs:** `Greater Cleric's Elixir` (`250333`) + `Mageblood`/`Greater Mageblood Elixir` (`20007`/`250341`). **Food/Drink:** `Sage's Tea` (`249870`). **Weapon:** `Brilliant Wizard Oil` (`20749`, *+1% crit for Illumination*) or `Brilliant Mana Oil` (`20748`). **Pots:** `Major Mana` (`13444`) + `Major Mender's Potion` (`250949`). | **Flask:** `Flask of Distilled Wisdom` (`13511`). **Elixirs:** + `Elixir of the Owl` (`250337`, +Int/+2% crit). **Food:** `Sunrise Omelette` (`238639`, Holy Salts). **Runes:** `Dark`/`Demonic Rune` (`20520`/`12662`). |
| **Retribution (DPS)** | **Elixirs:** `Elixir of the Grizzly` (`250351`) + `Arcane Elixir` (or `Elixir of Holy Power` `21546`). **Food:** Feast or `Steaming Stag Steak` (`250071`) / `Nightfin Soup` (`13931`). **Weapon:** `Wizard Oil` (`20750`) or `Dense Sharpening/Weightstone`. **Pots:** `Major Mana` (`13444`), `Free Action` (`5634`). | **Elixirs:** `Grizzly` (`250351`) + `Greater Arcane` (`13454`) + `Holy Power` (`21546`). **Food:** `Baked Salmon` (`13935`, hybrid/Shock) or `Steaming Stag Steak` (`250071`). **Weapon:** `Brilliant Wizard Oil` (`20749`, *stacks w/ Windfury!*). **Pots:** `Major Frenzy` (`250943`, Deep Ret) or `Major Spellblasting` (`250937`, Spell Shock). | **Flask:** `Flask of Supreme Power` (`13512`) or `Flask of Natural Precision` (`274275`). **Full Stack:** + `Mongoose` (`13452`), `Owl` (`250337`), `Sages` (`250338`), `Juju Might` (`12460`), `Greater Mageblood` (`250341`), `Dragonbreath Chili` (`12217`), `Dark`/`Demonic Rune` (`20520`/`12662`). |

---

### 4.3 Druid — Feral Tank (Bear), Feral DPS (Cat), Balance, Restoration

- **Sources:**
  - Method: [Feral Tank](https://www.method.gg/wow-forever/class-guides/feral-tank-druid/enchants-and-consumables) · [Feral DPS](https://www.method.gg/wow-forever/class-guides/feral-dps-druid/enchants-and-consumables) · [Balance](https://www.method.gg/wow-forever/class-guides/balance-druid/enchants-and-consumables) · [Restoration](https://www.method.gg/wow-forever/class-guides/restoration-druid/enchants-and-consumables)
  - Wowhead pattern: `wowhead.com/forever/guide/classes/druid/{feral/enchants-consumables-pve-tank, feral/enchants-consumables-pve-dps, balance/enchants-consumables-pve-dps, restoration/enchants-consumables-pve-healer}`

#### Enchants by Slot (Druid)

| Slot | Feral Tank (Bear) — **Min → BiS** | Feral DPS (Cat) — **Min → BiS** | Balance (DPS) — **Min → BiS** | Restoration (Healer) — **Min → BiS** |
|---|---|---|---|---|
| **Head** | *(exempt blue)* → `Lesser Arcanum of Voracity (Sta)` (`item=11646`) | *(exempt blue)* → `Lesser Arcanum of Voracity` (`item=11645`) / `Constitution` (`11642`) | *(exempt blue)* → `Arcanum of Focus` (`item=18330`) | *(exempt blue)* → `Lesser Arcane Amalgamation` (`spell=15406`) or `Arcanum of Focus` (`item=18330`) |
| **Neck** | `Deflection` (`spell=1249060`) or `Strength` (`spell=1249019`) | `Agility` (`spell=1249059`) or `Strength` (`spell=1249019`) | `Spell Power` (`spell=1249057`) | `Healing Power` (`spell=1249058`) |
| **Shoulders** | *(exempt P1)* → `Chromatic Mantle of the Dawn` (`item=18182`) | *(exempt P1)* → `Chromatic Mantle of the Dawn` (`item=18182`) | *(exempt P1)* → `Chromatic Mantle of the Dawn` (`item=18182`) | *(exempt P1)* → `Chromatic Mantle of the Dawn` (`item=18182`) |
| **Back** | `Superior Defense` (`spell=20015`) or `Lesser Agility` (`11206`) → `Defense` / `Dodge` (`25086`) | `Lesser Agility` (`item=11206`) → `Agility` (`spell=1219587`) | `Greater Resistance` (`spell=20014`) → `Subtlety` (`spell=25084`) *(4 Nexus)* | `Greater Resistance` (`spell=20014`) → `Greater Resistance` / `Subtlety` (`spell=25084`) |
| **Chest** | `Rugged Armor Kit` (`15564`) or `Major Stamina` (`20026`) → `Wild Leather Armor Kit` (`item=279258`)\* | `Forceful Rugged Armor Kit` (`item=252488`) → `Greater Stats` (`spell=20025`) | `Mystic Rugged Armor Kit` (`item=252487`) → `Mystic Rugged` or `Greater Stats` (`spell=20025`) | `Major Intellect` (`spell=20028`) → `Major Intellect` or `Greater Stats` (`spell=20025`) |
| **Wrists** | `Superior Deflection` (`spell=1248665`) or `Greater Stamina` → `Superior Deflection` / `Superior Stamina` (`20011`) | `Greater Agility` (`item=249514`) → `Superior Strength` (`20010`) or `Superior Agility` (`1248599`) | `Superior Intellect` (`spell=1248661`) → `Greater Spellpower` (`spell=1220624`) | `Superior Intellect` (`spell=1248661`) → `Healing Power` (`spell=23802`) |
| **Gloves** | `Rugged Armor Kit` (`15564`) → `Wild Leather Armor Kit` (`item=279258`)\* | `Greater Strength` / `Agility` (+7) → `Superior Strength` (`1248640`) / `Superior Agility` (`25080`) | `Mystic Rugged Armor Kit` (`item=252487`) → `Enchant Gloves - Arcane Power` (`spell=1213626`) *(2 Nexus)* | `Minor Haste` (`spell=13948`) → `Healing Power` (`spell=25079`) |
| **Legs** | `Rugged Armor Kit` (`15564`) → `Wild Leather Armor Kit` (`item=279258`)\* | `Forceful Rugged Armor Kit` (`item=252488`) → `Lesser Arcanum of Voracity` (`item=11645`) | `Mystic Rugged Armor Kit` (`item=252487`) → `Arcanum of Focus` (`item=18330`) | `Mystic Rugged Armor Kit` (`item=252487`) → `Arcanum of Focus` / `Amalgamation` (`15406`) |
| **Feet** | `Minor Speed` (`spell=13890`) / `Rugged Kit` → `Speed` (`spell=1328948`) or `Wild Leather Kit` (`279258`)\* | `Minor Speed` (`spell=13890`) → `Greater Agility` (`spell=20023`) | `Mystic Rugged` (`item=252487`) or `Minor Speed` (`13890`) → `Speed` (`spell=1328948`) | `Spirit` (`spell=20024`) or `Greater Stamina` (`20020`) |
| **Weapon / OH** | `Recovery` (`spell=1248760`, *cheap!*) or `2H Superior Impact` (`20030`) → `Recovery` / `2H Strength` (`1248668`) | `2H Greater Impact` / `Fiery` → `Crusader` (`spell=20034`) or `2H Agility` (`spell=27837`) | 1H: `Revelation` (`1248805`) → `Spell Power` (`22749`) + OH `Wisdom` (`1219579`); 2H: `Mighty SP` (`1248607`) → `2H Spellblasting` (`1219580`) | 1H: `Insight` (`1248757`) + OH `Wisdom` (`1219579`) → `OH Excellent Spirit` (`1219578`); 2H: `Major Spirit` → `2H Mighty Healing Power` (`1248636`) |

*\*Bear Tank note: Watch for hotfix on Bear Form armor-kit multiplier (§1 caveat #5).*

#### Consumables by Tier (Druid)

| Spec | **(a) Minimum / Required** | **(b) Good** | **(c) BiS Luxury** |
|---|---|---|---|
| **Feral Tank (Bear)** | **Elixirs:** `Elixir of the Phalanx` (`250329`) + `Elixir of Greater Agility` (`9187`). **Food:** Feast or `Savory Turtle Stew` (`250068`). **Weapon:** `Dense Weightstone` (`12643`). **Pots:** `Greater Stoneshield Potion` (`13455`, *#1 EP tank consume!*), `Major Healing` (`13446`). | **Flask:** `Flask of the Titans` (`13510`) on progression. **Elixirs:** `Phalanx` (`250329`) + `Mongoose` (`13452`) or `Cunning` (`250328`). **Food:** `Savory Turtle Stew` (`250068`). **Weapon:** `Dense Weightstone` (`12643`). **Pots:** `Greater Stoneshield` (`13455`), `Major Healthstone` (`9421`). | **Flask:** `Flask of the Titans` (`13510`). **Full EP Stack:** + `Lung Juice Cocktail` (`8411`), `Rumsey Rum Black Label` (`21151`), `Juju Power` (`12451`), `Gift of Arthas` (`9088`), `Juju Might` (`12460`), `Dragonbreath Chili` (`12217`) + `Greater Arcane` (`13454`) + `Minor Force` (`247755`) + `Fire Power`, `Sapper` (`10646`) + `Dark Bomb` (`260817`). |
| **Feral DPS (Cat)** | **Elixirs:** `Elixir of the Grizzly` (`250351`) or `Elixir of Greater Agility` (`9187`). **Food:** Feast or `Steaming Stag Steak` (`250071`) / `Swiftstrike Steak` (`250072`) / `Poached Sunscale Salmon` (`13932`). **Weapon:** `Dense Weightstone` (`12643`). **Pots:** `Major Mana` (`13444`, powershifting). | **Elixirs:** `Grizzly` (`250351`) + `Mongoose` (`13452`) or `Cunning` (`250328`). **Food:** `Steaming Stag Steak` (`250071`) or `Swiftstrike Steak` (`250072`). **Weapon:** `Dense Weightstone` (`12643`) or `Frost`/`Shadow Oil`. **Pots:** `Major Frenzy Potion` (`250943`) / `Mighty Rage` (`13442`), `Major Mana` (`13444`). | **Flask:** `Flask of Natural Aggression` (`274274`) or `Natural Precision` (`274275`). **Full Stack:** + `Owl` (`250337`), `Whale` (`250348`), `Fortitude` (`250334`), `Major Troll's Blood` (`20004`), `Juju Might` (`12460`), `Manual Crowd Pummeler` (`9449`), `Thistle Tea` (`7676`), `Dark`/`Demonic Rune`, `Scorpok`/`R.O.I.D.S.`, `Dragonbreath Chili` + `Greater Arcane` + `Greater Firepower`, `Bogling Root` (`5206`), `Goblin Sapper` (`10646`). |
| **Balance (DPS)** | **Elixirs:** `Elixir of Nature Power` (`250343`, +40 Nature — cheap!) + `Arcane Elixir`. **Food:** Feast or `Nightfin Soup` (`13931`) / `Baked Salmon` (`13935`). **Weapon:** `Wizard Oil` (`20750`). **Pots:** `Major Mana` (`13444`), boss `Greater Prot Pots`. | **Elixirs:** `Elixir of Nature Power` (`250343`) + `Greater Arcane Elixir` (`13454`) + `Elixir of the Owl` (`250337`). **Food:** `Baked Salmon` (`13935`). **Weapon:** `Brilliant Wizard Oil` (`20749`). **Pots:** `Major Spellblasting` (`250937`) or `Elemental Purging` (`250954`), `Major Mana` (`13444`). | **Flask:** `Flask of Supreme Power` (`13512`). **Full Stack:** + `Greater Mageblood` (`250341`), `Sages`/`Whale` (`250338`/`250348`), `Greater Fortitude` (`250335`), `Major Troll's Blood` (`20004`), `Greater Defense` (`13445`), `Sunrise Omelette` (`238639`), `Dark`/`Demonic Rune`, `Dragonfire`/`Caustic Smog` AoE pots (`250953`/`250951`), `Saf-T Clever Dynamite` (`260814`) / `Sapper` (`10646`). |
| **Restoration (Healer)** | **Elixirs:** `Greater Cleric's Elixir` (`250333`) + `Elixir of Greater Spirit` (`250347`) or `Elixir of the Sages` (`13447`). **Food/Drink:** Feast or `Sunny Tea` (`249869`) / `Sage's Tea` (`249870`). **Weapon:** `Lesser Mana Oil` (`20747`). **Pots:** `Major Mana` (`13444`). | **Elixirs:** `Greater Cleric's Elixir` (`250333`) + `Greater Mageblood Elixir` (`250341`) + `Elixir of the Sages` (`13447`). **Food/Drink:** `Sage's Tea` (`249870`). **Weapon:** `Brilliant Mana Oil` (`20748`) or `Brilliant Wizard Oil` (`20749`). **Pots:** `Major Mana` (`13444`), `Major Mender's` (`250949`), `Living Action` (`20008`). | **Flask:** `Flask of Distilled Wisdom` (`13511`) or `Flask of Natural Swiftness` (`274276`, Hyjal/Barrow Deeps). **Extras:** `Sunrise Omelette` (`238639`), `Major Rejuvenation Potion` (`18253`), `Dark`/`Demonic Rune` (`20520`/`12662`). |

---

### 4.4 Rogue — Assassination, Combat, Subtlety

- **Sources:**
  - Method: [Assassination](https://www.method.gg/wow-forever/class-guides/assassination-rogue/enchants-and-consumables) · [Combat](https://www.method.gg/wow-forever/class-guides/combat-rogue/enchants-and-consumables) · [Subtlety](https://www.method.gg/wow-forever/class-guides/subtlety-rogue/enchants-and-consumables) *(all three specs share the identical P1 enchant/consumable baseline)*
  - Wowhead pattern: `wowhead.com/forever/guide/classes/rogue/{assassination,combat,subtlety}/enchants-consumables-pve-dps`

#### Enchants by Slot (All 3 Rogue Specs)

| Slot | Min / Budget Enchant | BiS Enchant (P1) |
|---|---|---|
| **Head** | *(exempt on blue)* / `Forceful Rugged Armor Kit` (`item=252488`) | `Core Armor Kit` (`item=18251`) or `Lesser Arcanum of Voracity (Agi)` (`item=11647`) |
| **Neck** | `Enchant Necklace - Agility` (`spell=1249059`) | `Enchant Necklace - Agility` (`spell=1249059`) |
| **Shoulders** | *(exempt in P1)* | `Chromatic Mantle of the Dawn` (`item=18182`) *(AD Exalted)* |
| **Back** | `Enchant Cloak - Lesser Agility` (`item=11206`) | `Enchant Cloak - Agility` (`spell=1219587`) |
| **Chest** | `Enchant Chest - Stats` (`spell=13941`) or `Forceful Rugged Armor Kit` (`item=252488`) | `Enchant Chest - Greater Stats` (`spell=20025`) |
| **Wrists** | `Enchant Bracer - Greater Agility` (`spell=1248500`) | `Enchant Bracer - Superior Agility` (`spell=1248599`) |
| **Gloves** | `Enchant Gloves - Agility` (`spell=13815`) or `Minor Haste` (`spell=13948`) | `Enchant Gloves - Superior Agility` (`spell=25080`) *(3 Nexus)* |
| **Legs** | `Forceful Rugged Armor Kit` (`item=252488`) | `Core Armor Kit` (`item=18251`) or `Lesser Arcanum of Voracity (Agi)` (`item=11647`) |
| **Feet** | `Enchant Boots - Minor Speed` (`spell=13890`) | `Enchant Boots - Minor Speed` (`spell=13890`) |
| **Main Hand** | `Fiery Weapon` (`spell=13898`) or `Greater Striking` | `Enchant Weapon - Crusader` (`spell=20034`) |
| **Off Hand** | `Enchant Weapon - Greater Striking` or `Fiery Weapon` (`spell=13898`) | `Enchant Weapon - Agility` (`spell=23800`) |

#### Consumables by Tier (All 3 Rogue Specs)

| **(a) Minimum / Required** | **(b) Good** | **(c) BiS Luxury** |
|---|---|---|
| **Elixirs:** `Elixir of Greater Agility` (`9187`) or `Elixir of Ferocity` (`250350`). **Food:** Feast or `Tender Wolf Steak` (`18045`) / `Swiftstrike Steak` (`250072`) / `Grilled Squid` (`13928`). **Weapon:** `Deadly Poison` (`2892`) + `Instant Poison` (`6947`) **+ `Dense Sharpening Stone` (`12404`)** *(stones stack with Poisons in Forever!)*. **Defensive:** `Heavy Runecloth Bandage` (`14530`), `Major Healing Potion` (`13446`). | **Elixirs:** `Elixir of the Mongoose` (`13452`) + `Elixir of Ferocity` (`250350`) or `Distilled Firewater` (`246948`). **Food:** `Grilled Squid` (`13928`, +1% Crit) or `Swiftstrike Steak` (`250072`, +20 Agi). **Weapon:** Poisons + `Elemental Sharpening Stone` (`18262`). **Pots:** `Major Frenzy Potion` (`250943`), `Thistle Tea` (`7676`). | **Flask:** `Flask of Natural Accuracy` (`274273`) or `Flask of Natural Aggression` (`274274`). **Full Stack:** + `Elixir of the Grizzly` (`250351`), `Juju Might` (`12460`) / `Winterfall Firewater` (`12820`), `Filet o' Flank` (Holy Salts, +25 Agi/+10 Sta) + `Dragonbreath Chili` (`12217`), `Ground Scorpok Assay` (`8412`), `Thistle Tea` (`7676`) on CD, `Goblin Sapper Charge` (`10646`) + `Saf-T Clever Dynamite` (`260814`). |

---

### 4.5 Hunter — Beast Mastery, Marksmanship, Survival

- **Sources:**
  - Method: [Beast Mastery](https://www.method.gg/wow-forever/class-guides/beast-mastery-hunter/enchants-and-consumables) · [Marksmanship](https://www.method.gg/wow-forever/class-guides/marksmanship-hunter/enchants-and-consumables) · [Survival](https://www.method.gg/wow-forever/class-guides/survival-hunter/enchants-and-consumables) *(slot-shift typo on Method's Survival HTML corrected below)*
  - Wowhead pattern: `wowhead.com/forever/guide/classes/hunter/{beast-mastery,marksmanship,survival}/enchants-consumables-pve-dps`

#### Enchants by Slot (Hunter)

| Slot | BM & Marksmanship — **Min / Budget** | BM & Marksmanship — **BiS (P1)** | Survival (Melee/Hybrid) — **BiS (P1)** *(Min = same as BM/MM)* |
|---|---|---|---|
| **Head** | *(exempt on blue)* | `Lesser Arcanum of Voracity (Agi)` (`item=11647`) | `Arcanum of Rapidity` (`item=18329`) or `Voracity (Agi)` (`11647`) |
| **Neck** | `Enchant Necklace - Agility` (`spell=1249059`) | `Enchant Necklace - Agility` (`spell=1249059`) | `Enchant Necklace - Agility` (`spell=1249059`) |
| **Shoulders** | *(exempt in P1)* | `Chromatic Mantle of the Dawn` (`item=18182`) *(AD Exalted)* | `Chromatic Mantle of the Dawn` (`item=18182`) *(AD Exalted)* |
| **Back** | `Enchant Cloak - Lesser Agility` (`item=11206`) | `Enchant Cloak - Agility` (`spell=1219587`) or `Subtlety` (`spell=25084`) | `Enchant Cloak - Agility` (`spell=1219587`) or `Subtlety` (`spell=25084`) |
| **Chest** | `Enchant Chest - Stats` (`spell=13941`) | `Enchant Chest - Greater Stats` (`spell=20025`) | `Enchant Chest - Greater Stats` (`spell=20025`) |
| **Wrists** | `Enchant Bracer - Greater Agility` (`spell=1248500`) | `Enchant Bracer - Superior Agility` (`spell=1248599`) | `Enchant Bracer - Superior Agility` (`spell=1248599`) |
| **Gloves** | `Enchant Gloves - Agility` (`spell=13815`) | `Enchant Gloves - Superior Agility` (`spell=25080`) *(3 Nexus)* | `Enchant Gloves - Superior Agility` (`spell=25080`) *(3 Nexus)* |
| **Legs** | `Forceful Rugged Armor Kit` (`item=252488`) | `Lesser Arcanum of Voracity (Agi)` (`item=11647`) | `Arcanum of Rapidity` (`item=18329`) or `Voracity (Agi)` (`11647`) |
| **Feet** | `Enchant Boots - Minor Speed` (`spell=13890`) | `Enchant Boots - Minor Speed` (`spell=13890`) or `Greater Agility` (`20023`) | `Enchant Boots - Minor Speed` (`spell=13890`) or `Greater Agility` (`20023`) |
| **Melee Weapon(s)** | `2H Lesser Agility` or `2x +7/+15 Agi` | `Enchant 2H Weapon - Agility` (`spell=27837`) or `2x Enchant Weapon - Agility` (`spell=23800`) | MH `Crusader` (`spell=20034`) + OH `Agility` (`spell=23800`) *(Alt: 2x Agility)* |
| **Ranged Weapon (Scope)** | `Sniper Scope` (`item=10548`, +7 dmg) | `Saf-T Ultra Precision Scope` (`item=279272`, +2% Crit) or `Biznicks 247x128 Accurascope` (`item=18283`, +3% Hit) | `Saf-T Ultra Precision Scope` (`item=279272`) or `Biznicks` (`18283`) |

#### Consumables by Tier (Hunter)

| **(a) Minimum / Required** | **(b) Good** | **(c) BiS Luxury** |
|---|---|---|
| **Ammo:** Top P1 vendor/crafted arrows or bullets *(always check!)*. **Elixirs:** `Elixir of Greater Agility` (`9187`) or `Elixir of Cunning` (`250328`). **Food:** Feast or `Poached Sunscale Salmon` (`13932`, +40 AP) / `Mightfish Steak` (`13934`, +40 AP). **Pots:** `Major Mana Potion` (`13444`), `Major Healing` (`13446`). | **Elixirs:** `Elixir of Cunning` (`250328`, +25 Agi/+25 Int) + `Elixir of the Mongoose` (`13452`, *note Agi won't double-stack; pick Cunning for mana or Mongoose for +2% crit*). **Food:** `Poached Sunscale Salmon` (`13932`) or `Swiftstrike Steak` (`250072`). **Pots:** `Major Frenzy Potion` (`250943`) or `Potion of Beast Slaying` (`250955`, +180 AP vs Beasts), `Major Mana` (`13444`). *(Survival adds `Dense`/`Elemental Sharpening Stone` on melee weapons.)* | **Flask:** `Flask of Natural Aggression` (`274274`, *BM/MM/Surv BiS*) or `Natural Accuracy` (`274273`, BM/MM) / `Natural Precision` (`274275`, Survival). **Full Stack:** + `Greater Mageblood` (`250341`), `Filet o' Flank` (Holy Salts) + `Dragonbreath Chili` (`12217`), `Ground Scorpok Assay` (`8412`), `Dark`/`Demonic Rune` (`20520`/`12662`), `Goblin Sapper Charge` (`10646`). |

---

### 4.6 Priest — Holy, Discipline, Shadow

- **Sources:**
  - Method: [Holy](https://www.method.gg/wow-forever/class-guides/holy-priest/enchants-and-consumables) · [Shadow](https://www.method.gg/wow-forever/class-guides/shadow-priest/enchants-and-consumables) · Cross-check: Mobalytics Discipline Priest P1 guide
  - Wowhead pattern: `wowhead.com/forever/guide/classes/priest/{holy/enchants-consumables-pve-healer, discipline/enchants-consumables-pve-healer, shadow/enchants-consumables-pve-dps}`

#### Enchants by Slot (Priest)

| Slot | Holy & Discipline (Healer) — **Min / Budget** | Holy & Discipline (Healer) — **BiS (P1)** | Shadow (DPS) — **Min / Budget** | Shadow (DPS) — **BiS (P1)** |
|---|---|---|---|---|
| **Head** | *(exempt blue)* | `Arcanum of Focus` (`item=18330`) *(Alt: `Resilience` `11644` FR)* | *(exempt blue)* | `Arcanum of Focus` (`item=18330`) |
| **Neck** | `Enchant Necklace - Healing Power` (`spell=1249058`) | `Enchant Necklace - Healing Power` (`spell=1249058`) | `Enchant Necklace - Spell Power` (`spell=1249057`) | `Enchant Necklace - Spell Power` (`spell=1249057`) |
| **Shoulders** | *(exempt P1)* | `Chromatic Mantle of the Dawn` (`item=18182`) *(or `Flame` `18169`)* | *(exempt P1)* | `Chromatic Mantle of the Dawn` (`item=18182`) *(AD Exalted)* |
| **Back** | `Enchant Cloak - Greater Resistance` (`spell=20014`) | `Enchant Cloak - Subtlety` (`spell=25084`) *(4 Nexus)* or `Greater Nature/Fire Res` (`25082`/`25081`) | `Enchant Cloak - Greater Resistance` (`spell=20014`) | `Greater Resistance` (`spell=20014`) or `Subtlety` (`spell=25084`) |
| **Chest** | `Major Intellect` (`spell=20028`) or `Mystic Rugged Armor Kit` (`item=252487`) | `Enchant Chest - Living Stats` (`spell=1213616`, +4 stats/+15 NR) or `Greater Stats` (`20025`) | `Mystic Rugged Armor Kit` (`item=252487`) | `Mystic Rugged Armor Kit` (`item=252487`) or `Greater Stats` (`spell=20025`) |
| **Wrists** | `Mana Regeneration` (`spell=23801`) or `Superior Spirit` (`spell=20009`) | `Enchant Bracer - Healing Power` (`spell=23802`) | `Superior Intellect` (`spell=1248661`) | `Enchant Bracer - Greater Spellpower` (`spell=1220624`) |
| **Gloves** | `Minor Haste` (`spell=13948`) or `Mystic Rugged` (`item=252487`) | `Enchant Gloves - Healing Power` (`spell=25079`) | `Mystic Rugged Armor Kit` (`item=252487`) | `Mystic Rugged Armor Kit` (`item=252487`) or `Shadow Power` (`spell=25073`, *3 Nexus*) |
| **Legs** | `Mystic Rugged Armor Kit` (`item=252487`) | `Arcanum of Focus` (`item=18330`) | `Mystic Rugged Armor Kit` (`item=252487`) | `Arcanum of Focus` (`item=18330`) |
| **Feet** | `Spirit` (`spell=20024`), `Minor Speed` (`13890`), or `Mystic Rugged` (`252487`) | `Enchant Boots - Speed` (`spell=1328948`) | `Minor Speed` (`13890`) or `Mystic Rugged` (`252487`) | `Enchant Boots - Speed` (`spell=1328948`) |
| **1H Weapon** | `Enchant Weapon - Insight` (`spell=1248757`, *cheap!*) | `Enchant Weapon - Healing Power` (`spell=22750`) *(Alt: `Insight` / `Mighty Spirit` `23803`)* | `Enchant Weapon - Revelation` (`spell=1248805`, *cheap!*) | `Revelation` (`spell=1248805`) or `Spell Power` (`spell=22749`) |
| **Off-Hand** | `Enchant Off-Hand - Wisdom` (`spell=1219579`, *no Nexus!*) | `Enchant Off-Hand - Excellent Spirit` (`spell=1219578`, *2 Nexus*) or `Superior Intellect` (`1219577`) | `Enchant Off-Hand - Wisdom` (`spell=1219579`) | `Superior Intellect` (`spell=1219577`) or `Wisdom` (`spell=1219579`) |
| **2H Staff** | `Major Spirit` (`20035`) or `Major Intellect` (`20036`) | `Enchant 2H Weapon - Mighty Healing Power` (`spell=1248636`) | `Major Intellect` (`20036`) | `Enchant 2H Weapon - Mighty Spell Power` (`spell=1248607`) or `Spellblasting` (`1219580`) |

#### Consumables by Tier (Priest)

| Spec | **(a) Minimum / Required** | **(b) Good** | **(c) BiS Luxury** |
|---|---|---|---|
| **Holy & Discipline (Healer)** | **Elixirs:** `Greater Cleric's Elixir` (`250333`, +40 Heal). **Food/Drink:** Feast (`238641`/`238642`) or `Sunny Tea` (`249869`) / `Sage's Tea` (`249870`). **Weapon:** `Lesser Mana Oil` (`20747`). **Pots:** `Major Mana Potion` (`13444`, *pop early at -2200 mana!*), boss 2m `Greater Fire/Nature/Shadow Prot Pots` (`13457`/`13458`/`13459`). | **Elixirs:** `Greater Cleric's Elixir` (`250333`) + `Greater Mageblood Elixir` (`250341`, 20 MP5). *(Note: `Elixir of Sages` Spirit does NOT stack w/ Divine Spirit — only use for +2% Crit if needed.)* **Food/Drink:** `Sage's Tea` (`249870`) or `Wicked Smoothie` (`249876`, +20 Spi) / `Soaring Pamplona` (`250066`). **Weapon:** `Brilliant Mana Oil` (`20748`, Holy) or `Brilliant Wizard Oil` (`20749`, Disc for Divine Aegis crit). **Pots:** `Major Mana` (`13444`), `Major Mender's` (`250949`), `Juju Ember` (`12455`, Onyxia). | **Flask:** `Flask of Distilled Wisdom` (`13511`), `Flask of Natural Swiftness` (`274276`, Hyjal/Barrow Deeps), or `Chromatic Resistance` (`13513`, Onyxia prog). **Extras:** `Sunrise Omelette` (`238639`), `Dark`/`Demonic Rune` (`20520`/`12662`), `Kreeg's Stout Beatdown` (`18284`) / `Gordok Green Grog` (`18269`), `Magic Resistance Potion` (`9036`, *doesn't stack w/ Aura/Totem*). |
| **Shadow (DPS)** | **Elixirs:** `Elixir of Shadow Power` (`9264`, +40 Shadow — cheap!) + `Arcane Elixir`. **Food:** Feast or `Nightfin Soup` (`13931`) / `Baked Salmon` (`13935`). **Weapon:** `Wizard Oil` (`20750`). **Pots:** `Major Mana` (`13444`), boss 2m `Greater Prot Pots`. | **Elixirs:** `Elixir of Shadow Power` (`9264`) + `Greater Arcane Elixir` (`13454`) + `Elixir of the Owl` (`250337`) *(note: Method's Shadow text mistakenly labels item 250337 "Mongoose"; ID 250337 is `Elixir of the Owl`!)*. **Food:** `Baked Salmon` (`13935`) or `Lobster Stew` (`13933`). **Weapon:** `Wizard Oil` (`20750`) or `Brilliant Wizard Oil` (`20749`). **Pots:** `Major Spellblasting` (`250937`), `Elemental Purging` (`250954`), `Major Mana` (`13444`), `LIP` (`3387`). | **Flask:** `Flask of Supreme Power` (`13512`). **Full Stack:** + `Greater Mageblood` (`250341`), `Elixir of the Phalanx` (`250329`), `Major Troll's Blood` (`20004`), `Cerebral Cortex Compound` (`8423`), `Sunrise Omelette` (`238639`), `Dark`/`Demonic Rune`, `Dragonfire Potion` (`250953`, AoE). |

---

### 4.7 Mage — Arcane, Fire, Frost

- **Sources:**
  - Method: [Arcane](https://www.method.gg/wow-forever/class-guides/arcane-mage/enchants-and-consumables) · [Fire](https://www.method.gg/wow-forever/class-guides/fire-mage/enchants-and-consumables) · [Frost](https://www.method.gg/wow-forever/class-guides/frost-mage/enchants-and-consumables)
  - Wowhead pattern: `wowhead.com/forever/guide/classes/mage/{arcane,fire,frost}/enchants-consumables-pve-dps`

#### Enchants by Slot (Mage — Arcane / Fire / Frost)

| Slot | Min / Budget Enchant (All 3 Specs) | BiS Enchant (P1) — Spec Notes |
|---|---|---|
| **Head** | *(exempt blue)* | `Arcanum of Focus` (`item=18330`) |
| **Neck** | `Enchant Necklace - Spell Power` (`spell=1249057`) | `Enchant Necklace - Spell Power` (`spell=1249057`) |
| **Shoulders** | *(exempt P1)* | `Chromatic Mantle of the Dawn` (`item=18182`) *(AD Exalted)* |
| **Back** | `Enchant Cloak - Superior Defense` (`spell=20015`) or `Greater Resistance` (`20014`) | `Enchant Cloak - Superior Defense` (`spell=20015`) or `Subtlety` (`spell=25084`, *high threat Fire/Arcane*) |
| **Chest** | `Mystic Rugged Armor Kit` (`item=252487`) | `Mystic Rugged Armor Kit` (`item=252487`) *(+6 SP, cheap & BiS!)* |
| **Wrists** | `Enchant Bracer - Superior Intellect` (`spell=1248661`) | `Enchant Bracer - Greater Spellpower` (`spell=1220624`) |
| **Hands** | `Mystic Rugged Armor Kit` (`item=252487`) | **Arcane:** `Enchant Gloves - Arcane Power` (`spell=1213626`, *2 Nexus*); **Fire:** `Mystic Rugged` (`252487`) or `Fire Power` (`25078`, *2 Nexus*); **Frost:** `Mystic Rugged` (`252487`) or `Frost Power` (`25074`, *3 Nexus*) |
| **Legs** | `Mystic Rugged Armor Kit` (`item=252487`) | `Arcanum of Focus` (`item=18330`) |
| **Feet** | `Mystic Rugged Armor Kit` (`item=252487`) or `Minor Speed` (`13890`) | `Mystic Rugged Armor Kit` (`item=252487`) or `Speed` (`1328948`) |
| **1H Main Hand** | `Enchant Weapon - Revelation` (`spell=1248805`, *cheap & BiS!*) | `Enchant Weapon - Revelation` (`spell=1248805`) *(Alt: `Spell Power` `22749`)* |
| **Off-Hand** | `Enchant Off-Hand - Wisdom` (`spell=1219579`) | `Enchant Off-Hand - Wisdom` (`spell=1219579`) |
| **2H Staff** | `Major Intellect` (`spell=20036`) | `Enchant 2H Weapon - Spellblasting` (`spell=1219580`) *(3 Nexus + Blood of Heroes)* |

#### Consumables by Tier (Mage)

| **(a) Minimum / Required** | **(b) Good** | **(c) BiS Luxury** |
|---|---|---|
| **Class:** `Mana Ruby` (`item=8008`, conjured — always expected!). **Elixirs:** `Arcane Elixir` (+ `Elixir of Fire Power` `6373` for Fire / `Frost Power` `17708` for Frost). **Food:** Feast or `Nightfin Soup` (`13931`) / `Baked Salmon` (`13935`). **Weapon:** `Wizard Oil` (`20750`). **Pots:** `Major Mana` (`13444`), `Major Healing` (`13446`). | **Elixirs:** `Greater Arcane Elixir` (`13454`) + `Greater Mageblood Elixir` (`250341`) + spec school elixir (`Fire Power` `6373` / `Frost Power` `17708`). **Food:** `Baked Salmon` (`13935`). **Weapon:** `Brilliant Wizard Oil` (`20749`). **Pots:** `Major Spellblasting Potion` (`250937`), `Major Mana` (`13444`). **Class Scrolls (Comprehension):** `Scroll of Cat Familiar` (`277493`, +12 Int 1h). | **Flask:** `Flask of Supreme Power` (`13512`) or `Flask of Natural Aggression` (`274274`) / `Natural Swiftness` (`274276`) in Hyjal/Barrow Deeps. **Full Stack:** + `Elixir of Sages` (`250338`) / `Owl` (`250337`), `Elixir of Greater Fortitude` (`250335`), `Sunrise Omelette` (`238639`), `Dark`/`Demonic Rune`, **Mage Scrolls:** `Scroll of Cat Familiar` (`277493`) + `Scroll of Protection IV` (`10305`) + spec imbue scroll (`Scroll of Imbue Precision` `277502` Arcane / `Imbue Greater Flame` `277500` Fire / `Imbue Greater Frost` `277501` Frost). |

---

### 4.8 Warlock — Affliction, Demonology, Destruction

- **Sources:**
  - Method: [Affliction](https://www.method.gg/wow-forever/class-guides/affliction-warlock/enchants-and-consumables) · [Demonology](https://www.method.gg/wow-forever/class-guides/demonology-warlock/enchants-and-consumables) · [Destruction](https://www.method.gg/wow-forever/class-guides/destruction-warlock/enchants-and-consumables) *(post-P1 ZG `Hoodoo Hex` & Naxx `Power of the Scourge` replaced with P1 baselines below)*
  - Wowhead pattern: `wowhead.com/forever/guide/classes/warlock/{affliction,demonology,destruction}/enchants-consumables-pve-dps`

#### Enchants by Slot (All 3 Warlock Specs)

| Slot | Min / Budget Enchant | BiS Enchant (P1) |
|---|---|---|
| **Head** | *(exempt blue)* | `Arcanum of Focus` (`item=18330`) *(Note: Method lists `Hoodoo Hex` `19788` — not available in P1)* |
| **Neck** | `Enchant Necklace - Spell Power` (`spell=1249057`) | `Enchant Necklace - Spell Power` (`spell=1249057`) |
| **Shoulders** | *(exempt P1)* | `Chromatic Mantle of the Dawn` (`item=18182`) *(Note: Method lists `Power of the Scourge` `23545` — Naxx/post-P1)* |
| **Back** | `Enchant Cloak - Greater Resistance` (`spell=20014`) | `Enchant Cloak - Subtlety` (`spell=25084`) *(4 Nexus)* |
| **Chest** | `Major Intellect` (`spell=20028`) or `Mystic Rugged Armor Kit` (`item=252487`) | `Major Intellect` (`spell=20028`), `Mystic Rugged` (`item=252487`), or `Greater Stats` (`spell=20025`) |
| **Wrists** | `Enchant Bracer - Superior Intellect` (`spell=1248661`) | `Enchant Bracer - Greater Spellpower` (`spell=1220624`) |
| **Gloves** | `Mystic Rugged Armor Kit` (`item=252487`) or `Minor Haste` (`spell=13948`) | `Enchant Gloves - Shadow Power` (`spell=25073`, *3 Nexus*) *(or `Fire Power` `25078` for Fire Demo/Destro)* |
| **Legs** | `Mystic Rugged Armor Kit` (`item=252487`) *(or `Mystic Thick` `252462`)* | `Arcanum of Focus` (`item=18330`) |
| **Feet** | `Enchant Boots - Minor Speed` (`spell=13890`) or `Mystic Rugged` (`252487`) | `Enchant Boots - Minor Speed` (`spell=13890`) or `Greater Stamina` (`spell=20020`) |
| **1H / Off-Hand** | `Revelation` (`spell=1248805`) + OH `Wisdom` (`spell=1219579`) | `Spell Power` (`spell=22749`) or `Revelation` (`1248805`) + OH `Superior Intellect` (`spell=1219577`) |
| **2H Staff** | `Major Intellect` (`spell=20036`) | `Enchant 2H Weapon - Spellblasting` (`spell=1219580`) *(3 Nexus + Blood of Heroes)* |

#### Consumables by Tier (All 3 Warlock Specs)

| **(a) Minimum / Required** | **(b) Good** | **(c) BiS Luxury** |
|---|---|---|
| **Elixirs:** `Elixir of Shadow Power` (`9264`, *or `Fire Power` for Fire build*) + `Arcane Elixir`. **Food:** Feast or `Nightfin Soup` (`13931`) / `Baked Salmon` (`13935`). **Weapon:** `Wizard Oil` (`20750`, *stacks w/ Firestone/Spellstone*). **Pots:** `Major Healing` (`13446`) / `Major Healthstone` (`9421`). | **Elixirs:** `Elixir of Shadow Power` (`9264`) + `Greater Arcane Elixir` (`13454`). **Food:** `Baked Salmon` (`13935`) or `Lobster Stew` (`13933`). **Weapon:** `Brilliant Wizard Oil` (`20749`). **Pots:** `Major Spellblasting Potion` (`250937`), `Living Action Potion` (`20008`), `Major Rejuvenation` (`18253`). | **Flask:** `Flask of Natural Aggression` (`274274`, *Hyjal/Barrow Deeps BiS*) or `Flask of Supreme Power` (`13512`, *Onyxia/other*). **Full Stack:** + `Elixir of the Owl` (`250337`), `Greater Fortitude` (`250335`), `Sunrise Omelette` (`238639`), `Demonic Rune` (`12662`, *off-GCD mana without burning GCD on Life Tap*), `Goblin Sapper Charge` (`10646`). |

---

### 4.9 Shaman — Restoration, Elemental, Enhancement

- **Sources:**
  - Method: [Restoration](https://www.method.gg/wow-forever/class-guides/restoration-shaman/enchants-and-consumables) · [Elemental](https://www.method.gg/wow-forever/class-guides/elemental-shaman/enchants-and-consumables) · [Enhancement](https://www.method.gg/wow-forever/class-guides/enhancement-shaman/enchants-and-consumables)
  - Wowhead pattern: `wowhead.com/forever/guide/classes/shaman/{restoration/enchants-consumables-pve-healer, elemental/enchants-consumables-pve-dps, enhancement/enchants-consumables-pve-dps}`

#### Enchants by Slot (Shaman)

| Slot | Restoration (Healer) — **Min → BiS** | Elemental (DPS) — **Min → BiS** | Enhancement (DPS) — **Min → BiS** |
|---|---|---|---|
| **Head** | *(exempt blue)* → `Arcanum of Focus` (`item=18330`) | *(exempt blue)* → `Arcanum of Focus` (`item=18330`) | *(exempt blue)* → `Arcanum of Focus` (`item=18330`) or `Voracity (Str)` (`11645`) |
| **Neck** | `Enchant Necklace - Healing Power` (`spell=1249058`) | `Enchant Necklace - Spell Power` (`spell=1249057`) | `Enchant Necklace - Strength` (`spell=1249019`) |
| **Shoulders** | *(exempt P1)* → `Chromatic Mantle of the Dawn` (`item=18182`) | *(exempt P1)* → `Chromatic Mantle of the Dawn` (`item=18182`) | *(exempt P1)* → `Chromatic Mantle of the Dawn` (`item=18182`) |
| **Back** | `Greater Resistance` (`20014`) → `Subtlety` (`spell=25084`) *(4 Nexus)* | `Greater Resistance` (`20014`) → `Subtlety` (`spell=25084`) *(4 Nexus)* | `Lesser Agility` / `Agility` (`1219587`) → `Subtlety` (`spell=25084`) |
| **Chest** | `Mystic Rugged Armor Kit` (`item=252487`) or `Major Intellect` (`20028`) | `Mystic Rugged Armor Kit` (`item=252487`) | `Stats` (`13941`) / `Forceful Rugged` (`252488`) → `Greater Stats` (`spell=20025`) |
| **Wrists** | `Mana Regeneration` (`23801`) → `Healing Power` (`spell=23802`) | `Superior Intellect` (`1248661`) → `Greater Spellpower` (`spell=1220624`) | `Greater Strength` → `Superior Strength` (`spell=20010`) |
| **Gloves** | `Minor Haste` (`13948`) / `Mystic Rugged` → `Healing Power` (`spell=25079`) | `Mystic Rugged` (`252487`) → `Enchant Gloves - Natural Power` (`spell=1248645`) | `Minor Haste` (`spell=13948`) → `Minor Haste` or `Superior Strength` (`spell=1248640`) |
| **Legs** | `Mystic Rugged Armor Kit` (`item=252487`) → `Arcanum of Focus` (`item=18330`) | `Mystic Rugged Armor Kit` (`item=252487`) → `Arcanum of Focus` (`item=18330`) | `Forceful Rugged Armor Kit` (`item=252488`) |
| **Feet** | `Mystic Rugged` (`item=252487`) or `Minor Speed` (`13890`) | `Mystic Rugged` (`item=252487`) or `Minor Speed` (`13890`) | `Forceful Rugged Armor Kit` (`item=252488`) or `Minor Speed` (`13890`) |
| **Weapon / Shield** | 1H: `Insight` (`1248757`) → `Healing Power` (`22750`); 2H: `2H Mighty Healing Power` (`1248636`); Shield: `Superior Spirit` (`20016`) / `Critical Strike` (`1220623`) | 1H: `Revelation` (`spell=1248805`, *cheap & BiS!*); Shield: `Critical Strike` (`1220623`) or OH `Wisdom` (`1219579`) | `Fiery` (`13898`) / `Greater Impact` → `Enchant Weapon - Crusader` (`spell=20034`) |

#### Consumables by Tier (Shaman)

| Spec | **(a) Minimum / Required** | **(b) Good** | **(c) BiS Luxury** |
|---|---|---|---|
| **Restoration (Healer)** | **Elixirs:** `Greater Cleric's Elixir` (`250333`). **Food/Drink:** Feast or `Sunny Tea` (`249869`) / `Sage's Tea` (`249870`). **Weapon:** `Lesser Mana Oil` (`20747`). **Pots:** `Major Mana` (`13444`). | **Elixirs:** `Greater Cleric's` (`250333`) + `Greater Mageblood` (`250341`). **Food/Drink:** `Sage's Tea` (`249870`). **Weapon:** `Brilliant Mana Oil` (`20748`) or `Brilliant Wizard Oil` (`20749`). **Pots:** `Major Mana` (`13444`), `Major Mender's Potion` (`250949`). | **Flask:** `Flask of Distilled Wisdom` (`13511`) or `Natural Swiftness` (`274276`). **Full Stack:** + `Elixir of the Owl` (`250337`), `Elixir of Sages` (`250338`), `Sunrise Omelette` (`238639`), `Dark`/`Demonic Rune` (`20520`/`12662`). |
| **Elemental (DPS)** | **Elixirs:** `Elixir of Nature Power` (`250343`, +40 Nature — cheap!) + `Arcane Elixir`. **Food:** Feast or `Nightfin Soup` (`13931`) / `Baked Salmon` (`13935`). **Weapon:** `Wizard Oil` (`20750`). **Pots:** `Major Mana` (`13444`). | **Elixirs:** `Elixir of Nature Power` (`250343`) + `Greater Arcane Elixir` (`13454`) + `Elixir of the Owl` (`250337`). **Food:** `Nightfin Soup` (`13931`) or `Baked Salmon` (`13935`). **Weapon:** `Brilliant Wizard Oil` (`20749`). **Pots:** `Major Spellblasting Potion` (`250937`), `Major Mana` (`13444`). | **Flask:** `Flask of Supreme Power` (`13512`) or `Natural Accuracy` (`274273`). **Full Stack:** + `Greater Mageblood` (`250341`), `Sunrise Omelette` (`238639`), `Dark`/`Demonic Rune` (`20520`/`12662`). |
| **Enhancement (DPS)** | **Elixirs:** `Elixir of the Grizzly` (`250351`) or `Elixir of Ferocity` (`250350`). **Food:** Feast or `Mightfish Steak` (`13934`) / `Steaming Stag Steak` (`250071`). **Weapon:** `Dense Weightstone`/`Sharpening Stone` (`12643`/`12404`) or `Shadow Oil` (`3824`) *(coexists with Shaman weapon imbues!)*. **Pots:** `Major Mana` (`13444`). | **Elixirs:** `Elixir of the Grizzly` (`250351`) + `Elixir of the Mongoose` (`13452`) + `Elixir of Ferocity` (`250350`). **Food:** `Mightfish Steak` (`13934`) or `Prehistoric Pulled Raptor` (`250075`, mana/Int). **Weapon:** `Shadow Oil` (`3824`) or `Dense Weightstone` (`12643`) / `Elemental Sharpening Stone` (`18262`). **Pots:** `Major Frenzy Potion` (`250943`) or `Major Spellblasting` (`250937`), `Major Mana` (`13444`). | **Flask:** `Flask of Supreme Power` (`13512`, *hybrid scaling*) or `Natural Aggression` (`274274`) / `Natural Swiftness` (`274276`). **Full Stack:** + `Elixir of Greater Strength` (`9206`), `Juju Might` (`12460`) / `Winterfall Firewater` (`12820`), `Dragonbreath Chili` (`12217`), `Dark`/`Demonic Rune` (`20520`/`12662`), `Goblin Sapper Charge` (`10646`). |

---

## 5. Data-Shape Notes & Implemented Artifacts (T10 / #81)

> **Status: IMPLEMENTED (2026-12-16, T10 / #81, per G3 #70).** The machine-readable research catalog (`src/data/forever-standards.json`), dated guild enforcement policy (`src/data/forever-policy.json`), and Valibot-validated loader/lookup module (`src/shared/forever-standards.ts`) are now committed and validated by unit tests (`test/unit/forever-standards.test.ts`). Follow **§6** below whenever refreshing standards or adjusting guild enforcement policy.

Recommended structure considerations surfaced by this research:
1. **Allowlists per slot, not single IDs:** Because WCL `CombatantInfo` reports permanent enchant IDs (`permanentEnchant`) and several valid enchants exist per tier (e.g., `Mystic Rugged Armor Kit` vs `Greater Stats` vs `Major Intellect` on Chest; `Crusader` vs `Fiery Weapon` on Prot Pal MH), model each `(class, spec, slot)` with tiered allowlists: `{ minimum: number[], good: number[], bis: number[], exemptBelowIlvl?: number, phaseExempt?: boolean }`.
2. **Item ID vs Spell ID vs PermanentEnchant ID:** Method/Wowhead links expose `spell=` (craft spell) or `item=` (formula/kit/arcanum), whereas WCL `CombatantInfo.gear[].permanentEnchant` reports the **Enchantment ID** (`SpellItemEnchantment.dbc` ID — different from both spell ID and item ID!). T5 will need a small mapping table validated against a live `forever.warcraftlogs.com` report (per R3 #65).
3. **Consumable detection by Buff Aura ID (not item ID):** WCL `Buffs` table reports **buff spell/aura IDs** (e.g., Well Fed, Elixir aura, Flask aura, temporary weapon enchant), while `Casts` reports combat potion usage. Group consumables into **category slots** (`flask`, `elixirs`, `food`, `weaponBuff`, `combatPotions`, `utility`) with a `minCount` per tier (e.g., Tier (a) `elixirs.minCount = 1`, `flask.required = false`; Tier (b) `elixirs.minCount = 2`).
4. **No `gems` key at all** in the Forever schema — omit rather than keeping an empty array so UI/sheet generators never render a blank Gems column.
5. **Version metadata & policy split:** Include the §6.1 top-level version/provenance metadata block on every standards file, and keep guild enforcement settings in a separate dated policy artifact (§6.6) rather than hard-coding pass/fail thresholds inside the research data.

---

## 6. Drift, Refresh & Policy-Separation Model

WoW Forever is an actively evolving game: patches tune existing items, new phases unlock raids/enchants/slots, theorycraft shifts, and economy hotfixes move items across cost tiers. The standards layer must therefore treat **drift as normal** and stay cheap to re-verify, safe to degrade, and cleanly decoupled from guild policy.

### 6.1 Required Artifact Metadata

Every machine-readable standards artifact (e.g., `src/data/forever-standards.json` and any archived snapshot) **must** carry a top-level metadata block:

```json
{
  "schemaVersion": "1.0.0",
  "standardsVersion": "2026-12-16",
  "gamePhase": "Phase 1 (Onyxia / Barrow Deeps / Hyjal Summit)",
  "gamePatch": "1.60.1",
  "sources": [
    {
      "url": "https://www.method.gg/wow-forever/list-of-all-consumables-and-enchants-in-wow-forever",
      "title": "List of All Consumables and Enchants in WoW Forever",
      "fetchedAt": "2026-12-16T15:59:00Z",
      "sourceType": "method-master"
    },
    {
      "url": "https://www.method.gg/wow-forever/all-alchemy-recipes-and-best-alchemy-consumables-in-wow-forever",
      "title": "All Alchemy Recipes and Best Alchemy Consumables in WoW Forever",
      "fetchedAt": "2026-12-16T15:59:00Z",
      "sourceType": "method-master"
    },
    {
      "url": "https://www.method.gg/wow-forever/all-enchanting-recipes-and-best-enchants-in-wow-forever",
      "title": "All Enchanting Recipes and Best Enchants in WoW Forever",
      "fetchedAt": "2026-12-16T15:59:00Z",
      "sourceType": "method-master"
    }
  ],
  "reviewedBy": "seanmarthur",
  "refreshAfter": "2027-01-16"
}
```

| Field | Format / Semantics |
|---|---|
| `schemaVersion` | SemVer (`MAJOR.MINOR.PATCH`) for the JSON shape itself; bumped on breaking parser changes in T5+. |
| `standardsVersion` | ISO date `YYYY-MM-DD` (or `YYYY-MM-DD.N` for same-day revisions) identifying the research snapshot. Logged on every generated raid-night report for auditability. |
| `gamePhase` / `gamePatch` | Active WoW Forever content phase and client patch/build (e.g., `Phase 1`, `1.60.1`) at the time of verification. |
| `sources[]` | Every primary source fetched: `{ url, title, fetchedAt (ISO-8601 UTC), sourceType }` where `sourceType` ∈ `method-master` \| `method-spec` \| `wowhead-guide` \| `mobalytics-spec` \| `wcl-live-probe` \| `blizzard-bluepost`. |
| `reviewedBy` | Raid lead / officer GitHub handle who approved the diff (e.g., `seanmarthur`), paired with the approving PR in git history. |
| `refreshAfter` | ISO date (`YYYY-MM-DD`) after which the scan tool flags the standards as stale (§6.5). Default: **+30 days** during active phase launch / WIP-guide periods; **+90 days** (quarterly) during stable farm phases. |

### 6.2 Re-Runnable Sources & Discovery Procedure

A future agent (or officer) can regenerate and diff the standards from scratch without guessing where data came from:

1. **Fetch the 3 Method.gg master databases** (HTTP GET, polite ~200ms spacing):
   - `https://www.method.gg/wow-forever/list-of-all-consumables-and-enchants-in-wow-forever`
   - `https://www.method.gg/wow-forever/all-alchemy-recipes-and-best-alchemy-consumables-in-wow-forever`
   - `https://www.method.gg/wow-forever/all-enchanting-recipes-and-best-enchants-in-wow-forever`
2. **Fetch all 27 Method.gg per-spec pages** listed in **Appendix A** (`https://www.method.gg/wow-forever/class-guides/<spec-slug>/enchants-and-consumables`), plus probe `discipline-priest` to check whether a dedicated page has been published (was HTTP 404 on 2026-12-16).
3. **Check Wowhead Forever & cross-check sources:**
   - Probe the canonical Wowhead Forever URL pattern from **Appendix A** (`https://www.wowhead.com/forever/guide/classes/<class>/<spec>/enchants-consumables-pve-<role>`). If automated HTTP still returns CloudFront 403, rely on Method's embedded `wowhead.com/forever/{spell,item}=<id>` links plus cross-checks against Mobalytics (`mobalytics.gg`), Zockify (`zockify.com`), ForeverChanges (`foreverchanges.pro`), and MetaForge (`metaforge.app`) — or have a human export pages from a browser session.
4. **Extract structured records from each page:**
   - Parse `<article>` / `<main>` headings, tables, and list items.
   - Capture every `wowhead.com/forever/spell=<id>` and `wowhead.com/forever/item=<id>` link alongside slot name, primary/alternative column, and recipe reagents (for cost-tier classification).
5. **Run verification & hygiene checks before diffing:**
   - **Slot sanity check:** Verify enchant slot names match true slots (catches guide table-shift bugs like Method's Phase 1 Survival Hunter table).
   - **Phase-availability gate:** Strip or flag any enchants/consumables from unreleased raids (e.g., ZG `Hoodoo Hex`, Naxx `Power of the Scourge` in Phase 1).
   - **Mechanic watch-items:** Check whether Blizzard changed enchantable slots (e.g., new Shoulder or Ring enchants), Bear armor-kit scaling, Natural Flask stats, Protection Potion duration, or elixir stacking rules.
   - **Reagent cost-cliff check:** Re-evaluate Tier (a)/(b)/(c) placement if Nexus Crystal, Black/Death Lotus, Large Brilliant Shard, or Holy Salts recipes/drop rates change.
   - **Live WCL ID cross-check (once WCL Forever lane is active):** Sample a recent guild report on `forever.warcraftlogs.com` (`CombatantInfo.gear[].permanentEnchant`, `Buffs`, `Casts`) to confirm newly added spell/item IDs map to the exact `SpellItemEnchantment` and buff aura IDs seen in live logs.
6. **Generate a structured diff** against the currently committed standards artifact (see §6.4).

### 6.3 Refresh Triggers

Run the discovery & refresh workflow whenever any of the following occur:

| Trigger | Examples | Urgency |
|---|---|---|
| **Patch notes / major patch** | New client build, class/spec rework, new enchantable gear slot (e.g., Rings/Shoulders), revamped food/elixir stats or durations. | Before next raid reset |
| **Phase / raid tier launch** | Phase 2+ raid unlock, new zone-specific flasks, new raid-drop enchanting formulas, new faction shoulder/head/leg enchants. | Launch week (update `gamePhase`) |
| **Targeted hotfix / economy shift** | Lotus vendor/spawn adjustment, Bear armor-kit bugfix, elixir stacking hotfix, Method/Wowhead removing `Work In Progress` banners. | Within 1–2 weeks |
| **Quarterly scheduled check** | Calendar boundary (`today > refreshAfter`; 30d during WIP launch, 90d on stable farm). | Next maintenance cycle |
| **Log-driven drift signal** | Post-raid scan reports repeated `FLAGGED_FOR_REVIEW` unknown enchants or consumables across multiple raiders (§6.5). | Before next raid night |

### 6.4 Change Process & Version History

Standards updates never silently auto-merge into enforcement. Every refresh follows a four-step loop:

1. **Regenerate draft (agent):** Run §6.2 to produce an updated draft of the research doc and/or `src/data/forever-standards.json` on a branch (`chore/refresh-forever-standards-<YYYY-MM-DD>`).
2. **Human-review diff:** Open a PR with a concise, categorized diff table highlighting:
   - **Added** enchants & consumables (with slot/category, IDs, and proposed tier)
   - **Removed / deprecated** entries (with reason: nerfed, superseded, or phase-gated)
   - **Re-tiered** entries (e.g., an item dropping from Luxury → Good as mats get cheaper)
   - **Mechanic / slot rule changes** (e.g., Shoulders becoming required in Phase 2)
3. **Raid-lead approval (Sean):** Sean reviews the diff, adjusts any tier placements if needed, and approves the PR.
4. **Bump `standardsVersion` & retain history:**
   - Bump `standardsVersion` to the approval date (`YYYY-MM-DD`), set `reviewedBy: "seanmarthur"`, and advance `refreshAfter`.
   - **Retain prior versions:** Never overwrite history destructively. Archive the superseded file under a dated history path (e.g., `src/data/standards-history/forever-standards-<oldVersion>.json`, exact path locked in T5) in addition to git history, and stamp every generated raid-night scan artifact with `{ standardsVersion, policyVersion }` so historical scores remain explainable when standards evolve.

### 6.5 Graceful Degradation for the Scan Tool

Stale or incomplete standards must **never** break raid-night reporting or unfairly ding raiders who adopt a brand-new patch enchant or consumable before the repo is refreshed:

| Condition | Scan Tool Behavior | Scoring Impact |
|---|---|---|
| **Stale standards** (`today > refreshAfter`) | Continue scoring normally; emit a prominent warning in CLI output and the generated sheet header: **`standards stale (v<standardsVersion>, refreshAfter <date>): re-verify`**. | None (warning only; alerts officers before enforcing). |
| **Unknown permanent enchant on a gear slot** (`permanentEnchant > 0`, ID not in standards) | Mark slot **`FLAGGED_FOR_REVIEW`** with the raw enchant ID and item name so officers/agents can catalog it in the next refresh. **Never mark as `MISSING`.** | **0 penalty** (treated as enchanted; does not count as a violation). |
| **Truly unenchanted slot** (`permanentEnchant == 0` on a required, non-exempt slot) | Mark slot **`MISSING`**. | Counts as a fixable improvement point per active policy. |
| **Unknown consumable / buff in log** (buff/cast present in WCL `Buffs`/`Casts`, absent from standards table) | Treat as **"known all right"** (`UNKNOWN_OK` / `FLAGGED_FOR_REVIEW` for catalog addition). Log it in the report's *New/Unrecognized Items* appendix for refresh review. **Never mark as a violation.** | **0 penalty**; if recognizable as an active Well Fed / Flask / Elixir / Weapon Buff aura, credit the category conservatively rather than falsely failing the raider. |
| **Unknown spec / new role variant** | Fall back to class/role baseline and emit `FLAGGED_FOR_REVIEW` on the raider row. | No false-positive gear/consumable violations. |

### 6.6 Separating Research Tiers from Guild Policy

Keep **what exists in the game** separate from **what the guild enforces this week**:

- **Research Catalog (`forever-standards.json`, versioned by `standardsVersion`):**
  - Per-class/spec inventory of enchants and consumables categorized objectively into `(a) minimum`, `(b) good`, and `(c) luxury` based on stats and reagent cost cliffs.
  - Updated when the **game or theorycraft** changes (§6.3).
- **Guild Policy (`guild-standards-policy.json` or Sheet config tab, versioned independently by `policyVersion` + `effectiveFrom`):**
  - Declares what qualifies as passing for a given raid context — without duplicating item lists. Example shape (DRAFT for G3 [#70](https://github.com/bffs-wow/assignments/issues/70) / T5):
    ```json
    {
      "policyVersion": "2026-12-16",
      "effectiveFrom": "2026-12-18",
      "approvedBy": "seanmarthur",
      "contexts": {
        "farm": {
          "enchantTier": "minimum",
          "consumableTier": "minimum",
          "exemptSlots": ["shoulders"],
          "exemptHeadArcanumBelowIlvl": 60,
          "flaskRequired": false,
          "minElixirs": 1,
          "feastSatisfiesFood": true
        },
        "progression": {
          "enchantTier": "good",
          "consumableTier": "good",
          "exemptSlots": ["shoulders"],
          "flaskRequiredRoles": ["tank"],
          "minElixirs": 2,
          "feastSatisfiesFood": true
        }
      }
    }
    ```
- **Payoff:** Changing guild expectations (e.g., relaxing Onyxia from `progression` to `farm`, or raising Hyjal Summit to require `good` consumables) is a 2-line policy edit with its own `effectiveFrom` date — it **never requires rewriting or re-verifying the 28-spec research file**, and a patch refresh of the research file **never silently changes guild enforcement policy**.

---

## Appendix A — Complete Guide URL Pattern (All 9 Classes / 28 Specs)

**Wowhead Forever canonical URL pattern:**
`https://www.wowhead.com/forever/guide/classes/<class>/<spec>/enchants-consumables-pve-<role>`

**Method.gg live verified URL pattern (all 27 fetched 2026-12-16):**
`https://www.method.gg/wow-forever/class-guides/<spec-slug>/enchants-and-consumables`

| Class | Spec | Role | Wowhead Forever URL | Method.gg Verified URL |
|---|---|---|---|---|
| **Warrior** | Protection | Tank | `https://www.wowhead.com/forever/guide/classes/warrior/protection/enchants-consumables-pve-tank` | `https://www.method.gg/wow-forever/class-guides/protection-warrior/enchants-and-consumables` |
| **Warrior** | Fury | DPS | `https://www.wowhead.com/forever/guide/classes/warrior/fury/enchants-consumables-pve-dps` | `https://www.method.gg/wow-forever/class-guides/fury-warrior/enchants-and-consumables` |
| **Warrior** | Arms | DPS | `https://www.wowhead.com/forever/guide/classes/warrior/arms/enchants-consumables-pve-dps` | `https://www.method.gg/wow-forever/class-guides/arms-warrior/enchants-and-consumables` |
| **Paladin** | Protection | Tank | `https://www.wowhead.com/forever/guide/classes/paladin/protection/enchants-consumables-pve-tank` | `https://www.method.gg/wow-forever/class-guides/protection-paladin/enchants-and-consumables` |
| **Paladin** | Holy | Healer | `https://www.wowhead.com/forever/guide/classes/paladin/holy/enchants-consumables-pve-healer` | `https://www.method.gg/wow-forever/class-guides/holy-paladin/enchants-and-consumables` |
| **Paladin** | Retribution | DPS | `https://www.wowhead.com/forever/guide/classes/paladin/retribution/enchants-consumables-pve-dps` | `https://www.method.gg/wow-forever/class-guides/retribution-paladin/enchants-and-consumables` |
| **Druid** | Feral (Tank) | Tank | `https://www.wowhead.com/forever/guide/classes/druid/feral/enchants-consumables-pve-tank` | `https://www.method.gg/wow-forever/class-guides/feral-tank-druid/enchants-and-consumables` |
| **Druid** | Feral (DPS) | DPS | `https://www.wowhead.com/forever/guide/classes/druid/feral/enchants-consumables-pve-dps` | `https://www.method.gg/wow-forever/class-guides/feral-dps-druid/enchants-and-consumables` |
| **Druid** | Balance | DPS | `https://www.wowhead.com/forever/guide/classes/druid/balance/enchants-consumables-pve-dps` | `https://www.method.gg/wow-forever/class-guides/balance-druid/enchants-and-consumables` |
| **Druid** | Restoration | Healer | `https://www.wowhead.com/forever/guide/classes/druid/restoration/enchants-consumables-pve-healer` | `https://www.method.gg/wow-forever/class-guides/restoration-druid/enchants-and-consumables` |
| **Rogue** | Assassination | DPS | `https://www.wowhead.com/forever/guide/classes/rogue/assassination/enchants-consumables-pve-dps` | `https://www.method.gg/wow-forever/class-guides/assassination-rogue/enchants-and-consumables` |
| **Rogue** | Combat | DPS | `https://www.wowhead.com/forever/guide/classes/rogue/combat/enchants-consumables-pve-dps` | `https://www.method.gg/wow-forever/class-guides/combat-rogue/enchants-and-consumables` |
| **Rogue** | Subtlety | DPS | `https://www.wowhead.com/forever/guide/classes/rogue/subtlety/enchants-consumables-pve-dps` | `https://www.method.gg/wow-forever/class-guides/subtlety-rogue/enchants-and-consumables` |
| **Hunter** | Beast Mastery | DPS | `https://www.wowhead.com/forever/guide/classes/hunter/beast-mastery/enchants-consumables-pve-dps` | `https://www.method.gg/wow-forever/class-guides/beast-mastery-hunter/enchants-and-consumables` |
| **Hunter** | Marksmanship | DPS | `https://www.wowhead.com/forever/guide/classes/hunter/marksmanship/enchants-consumables-pve-dps` | `https://www.method.gg/wow-forever/class-guides/marksmanship-hunter/enchants-and-consumables` |
| **Hunter** | Survival | DPS | `https://www.wowhead.com/forever/guide/classes/hunter/survival/enchants-consumables-pve-dps` | `https://www.method.gg/wow-forever/class-guides/survival-hunter/enchants-and-consumables` |
| **Priest** | Holy | Healer | `https://www.wowhead.com/forever/guide/classes/priest/holy/enchants-consumables-pve-healer` | `https://www.method.gg/wow-forever/class-guides/holy-priest/enchants-and-consumables` |
| **Priest** | Discipline | Healer | `https://www.wowhead.com/forever/guide/classes/priest/discipline/enchants-consumables-pve-healer` | *(404 on Method — shares Holy Priest P1 guide + Mobalytics Discipline guide)* |
| **Priest** | Shadow | DPS | `https://www.wowhead.com/forever/guide/classes/priest/shadow/enchants-consumables-pve-dps` | `https://www.method.gg/wow-forever/class-guides/shadow-priest/enchants-and-consumables` |
| **Mage** | Arcane | DPS | `https://www.wowhead.com/forever/guide/classes/mage/arcane/enchants-consumables-pve-dps` | `https://www.method.gg/wow-forever/class-guides/arcane-mage/enchants-and-consumables` |
| **Mage** | Fire | DPS | `https://www.wowhead.com/forever/guide/classes/mage/fire/enchants-consumables-pve-dps` | `https://www.method.gg/wow-forever/class-guides/fire-mage/enchants-and-consumables` |
| **Mage** | Frost | DPS | `https://www.wowhead.com/forever/guide/classes/mage/frost/enchants-consumables-pve-dps` | `https://www.method.gg/wow-forever/class-guides/frost-mage/enchants-and-consumables` |
| **Warlock** | Affliction | DPS | `https://www.wowhead.com/forever/guide/classes/warlock/affliction/enchants-consumables-pve-dps` | `https://www.method.gg/wow-forever/class-guides/affliction-warlock/enchants-and-consumables` |
| **Warlock** | Demonology | DPS | `https://www.wowhead.com/forever/guide/classes/warlock/demonology/enchants-consumables-pve-dps` | `https://www.method.gg/wow-forever/class-guides/demonology-warlock/enchants-and-consumables` |
| **Warlock** | Destruction | DPS | `https://www.wowhead.com/forever/guide/classes/warlock/destruction/enchants-consumables-pve-dps` | `https://www.method.gg/wow-forever/class-guides/destruction-warlock/enchants-and-consumables` |
| **Shaman** | Restoration | Healer | `https://www.wowhead.com/forever/guide/classes/shaman/restoration/enchants-consumables-pve-healer` | `https://www.method.gg/wow-forever/class-guides/restoration-shaman/enchants-and-consumables` |
| **Shaman** | Elemental | DPS | `https://www.wowhead.com/forever/guide/classes/shaman/elemental/enchants-consumables-pve-dps` | `https://www.method.gg/wow-forever/class-guides/elemental-shaman/enchants-and-consumables` |
| **Shaman** | Enhancement | DPS | `https://www.wowhead.com/forever/guide/classes/shaman/enhancement/enchants-consumables-pve-dps` | `https://www.method.gg/wow-forever/class-guides/enhancement-shaman/enchants-and-consumables` |

---

## Appendix B — Key WoW Forever-Exclusive Items & Enchants Quick Reference

| Category | Name | Wowhead Forever ID | Effect / Notes |
|---|---|---|---|
| **Flask (Hyjal/BD)** | `Flask of Natural Accuracy` | `item=274273` | +Stamina & +Hit Chance *(Mount Hyjal, Hyjal Summit, Barrow Deeps only; 1x Death Lotus + 12 Demonsage + 9 Golden Sansam)* |
| **Flask (Hyjal/BD)** | `Flask of Natural Precision` | `item=274275` | +Stamina & reduced chance to be dodged/parried *(1x Death Lotus + 12 Marefoil + 9 Dreamfoil)* |
| **Flask (Hyjal/BD)** | `Flask of Natural Aggression` | `item=274274` | +Stamina & +Crit Chance *(1x Death Lotus + 18 Demonsage + 6 Mountain Silversage)* |
| **Flask (Hyjal/BD)** | `Flask of Natural Swiftness` | `item=274276` | +Stamina & +Haste *(1x Death Lotus + 18 Marefoil + 6 Icecap)* |
| **Elixir (Forever)** | `Elixir of the Phalanx` | `item=250329` | +400 Max Health, +500 Armor *(2 Golden Sansam + 2 Sungrass — cheap!)* |
| **Elixir (Forever)** | `Elixir of the Grizzly` | `item=250351` | +25 Strength, +2% Crit *(2 Gromsblood + 1 Blindweed — cheap!)* |
| **Elixir (Forever)** | `Elixir of Cunning` | `item=250328` | +25 Agility, +25 Intellect *(3 Dreamfoil + 1 Gromsblood)* |
| **Elixir (Forever)** | `Elixir of the Owl` | `item=250337` | +25 Intellect, +2% Crit *(3 Dreamfoil + 2 Mountain Silversage)* |
| **Elixir (Forever)** | `Elixir of Sages` / `Whale` | `item=250338` / `250348` | +25 Spirit, +2% Crit *(Spirit doesn't stack w/ Divine Spirit)* |
| **Elixir (Forever)** | `Greater Cleric's Elixir` | `item=250333` | +40 Healing *(2 Arthas' Tears + 1 Purple Lotus — cheap!)* |
| **Elixir (Forever)** | `Greater Mageblood Elixir` | `item=250341` | 20 MP5 |
| **Elixir (Forever)** | `Elixir of Nature Power` | `item=250343` | +40 Nature Spell Damage *(3 Golden Sansam + 1 Sungrass — cheap!)* |
| **Elixir (Forever)** | `Elixir of Ferocity` | `item=250350` | +18 Strength, +18 Agility |
| **Potion (Forever)** | `Major Frenzy Potion` | `item=250943` | +80 Attack Power for 30s *(2 Plaguebloom + 2 Blindweed)* |
| **Potion (Forever)** | `Major Spellblasting Potion` | `item=250937` | +47 Spell Damage for 30s *(2 Dreamfoil + 1 Mountain Silversage)* |
| **Potion (Forever)** | `Major Mender's Potion` | `item=250949` | +88 Spell Healing for 30s *(2 Dreamfoil + 1 Sungrass)* |
| **Feast (Forever)** | `Specklefin Feast` / `Grand Lobster Banquet` | `item=238641` / `238642` | 40-player feast, 45m: +20 AP, +23 SP, +44 Healing, +10 Stamina |
| **Food (Holy Salts)** | `Filet o' Flank` / `Prowler Steak` / `Sunrise Omelette` | `item=238639` *(Omelette)* | +25 Agi/+10 Sta · +25 Str/+10 Sta · +25 SP/+55 Heal/+10 Sta *(15m, expensive `Holy Salts` mat)* |
| **Food (Forever Std)** | `Sage's Tea` / `Savory Turtle Stew` / `Steaming Stag Steak` / `Swiftstrike Steak` / `Prehistoric Pulled Raptor` | `249870` / `250068` / `250071` / `250072` / `250075` | +44 Heal · +20 Sta · +20 Str · +20 Agi · +20 Int *(15m + 5% kill XP)* |
| **Armor Kits (Forever)** | `Mystic Rugged` / `Forceful Rugged` / `Wild Leather` | `252487` / `252488` / `279258` | +6 SP/+40 Armor · +10 AP/+40 Armor · +4 Def/+10 Sta *(Chest/Legs/Hands/Feet)* |
| **Neck Enchants (Forever)** | `Agility` / `Strength` / `Deflection` / `Spell Power` / `Healing Power` | `spell=1249059` / `1249019` / `1249060` / `1249057` / `1249058` | +5 Agi · +5 Str · +5 Def · +6 SP · +11 Heal/+4 SP *(Skill 210 — affordable!)* |
| **Off-Hand Enchants (Forever)** | `Wisdom` / `Superior Intellect` / `Excellent Spirit` | `spell=1219579` / `1219577` / `1219578` | +6 Int/+5 Spi *(no Nexus)* · +9 Int *(2 Nexus)* · +12 Spi *(2 Nexus)* |
| **Weapon Enchants (Forever)** | `Insight` / `Recovery` / `Revelation` / `2H Spellblasting` / `2H Mighty Healing` / `2H Mighty SP` | `spell=1248757` / `1248760` / `1248805` / `1219580` / `1248636` / `1248607` | +100% Spi proc · 5% HP on parry/dodge · 100% crit proc *(all Skill 140, cheap!)* · +65 SP · +100 Heal/+34 SP · +55 SP *(Nexus Crystals)* |
| **Scope (Forever)** | `Saf-T Ultra Precision Scope` | `item=279272` | +2% Ranged Crit *(Engineering 300)* |
