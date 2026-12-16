# T7 Prototype — Report Discovery & Per-Fight Extraction on Real BFFs Reports

**Issue:** [#74](https://github.com/bffs-wow/assignments/issues/74) · **Branch:** `prototype/t7-discovery-extract` · **Date:** 2026-12-16
**Interactive artifact:** [`docs/prototype/t7-discovery-extract.html`](./t7-discovery-extract.html) (double-click to open; self-contained with live probe data embedded)

---

## 1. Verdict

**The character-union discovery + per-fight extraction architecture works cleanly on live `forever.warcraftlogs.com` data and fits well inside the `1,000` app / `250` DB hourly rate limits.**

- **Discovery cost (3 seed characters + 16 report summaries):** **`21.59` app pts, `3` DB pts** (`~1.45` app + `1` DB per `character.recentReports`; `~1.03` app + `0` DB per `report.summary`).
- **Per-fight extraction cost (1 20-man boss kill — 7 queries + 53-enchant batch):** **`9.00` app pts, `0` DB pts** (`2` app for report probe, `1` app each for `CombatantInfo`, `Casts`, `Deaths`, `table(Debuffs)`, and `gameData.enchant` batched).
- **Weekly projection** (5 seed raiders, 20 candidate reports, 15 boss kills across splits): **~130 app pts (13% of 1,000/hr) and 5 DB pts (2% of 250/hr)**.

---

## 2. Discovery Findings & Sample Report Selection

### Character union (`character.recentReports`)

| Character | WCL ID | Server | Recent Reports | Sample Reports Discovered |
|---|---:|---|---:|---|
| Apple Pi | `114351226` | Normal | 9 | `Bg6ymtYJKHRQaTrw`, `mjWkZ4rXxyM6FBdK` |
| Miyo Xd | `113511284` | Normal | 18 | `PRT2pzhZwrkVFMYg`, `Bg6ymtYJKHRQaTrw`, `mjWkZ4rXxyM6FBdK` |
| Thunder Mage | `113627379` | Normal | 17 | `Bg6ymtYJKHRQaTrw`, `mjWkZ4rXxyM6FBdK`, `MN4wjb3gmrVq2hnG` |

- Union across just **3 characters** expanded coverage from **9 → 22 unique report codes** (16 probed).
- **Apple Pi (`114351226`) alone missed both Omo's 20m Hyjal split (`PRT2pzhZwrkVFMYg`) and Larf's Barrow Deeps (`MN4wjb3gmrVq2hnG`).** Adding 1 raider from each split recovered full guild coverage.

### Per-boss "most complete" selection (4 sample reports)

| Night (EST) | Actual Zone | Boss (encID) | Splits | Selected Report(s) | Notes |
|---|---|---|---:|---|---|
| 2026-12-15 | Hyjal Summit (3002) | Bandalar, Summit Guardian (`3337`) | 2 | Split 1: `Bg6ymtYJKHRQaTrw` (1p/1k, sh1ftry); Split 2: `PRT2pzhZwrkVFMYg` (1p/1k, omoplata) | S1 deduped 2 mirrors (`Bg6ymtYJKHRQaTrw`, `mjWkZ4rXxyM6FBdK`); S2 unique |
| 2026-12-15 | Hyjal Summit (3002) | Old Gloomlurker (`3338`) | 2 | Split 1: `Bg6ymtYJKHRQaTrw` (1p/1k, sh1ftry); Split 2: `PRT2pzhZwrkVFMYg` (1p/1k, omoplata) | S1 deduped 2 mirrors (`Bg6ymtYJKHRQaTrw`, `mjWkZ4rXxyM6FBdK`); S2 unique |
| 2026-12-15 | Hyjal Summit (3002) | Time-Lost Battalion (`3339`) | 2 | Split 1: `Bg6ymtYJKHRQaTrw` (2p/1k, sh1ftry); Split 2: `PRT2pzhZwrkVFMYg` (1p/1k, omoplata) | S1 deduped 2 mirrors (`Bg6ymtYJKHRQaTrw`, `mjWkZ4rXxyM6FBdK`); S2 unique |
| 2026-12-15 | Hyjal Summit (3002) | Sylvestris Dusksong (`3340`) | 2 | Split 1: `Bg6ymtYJKHRQaTrw` (2p/1k, sh1ftry); Split 2: `PRT2pzhZwrkVFMYg` (1p/1k, omoplata) | S1 deduped 2 mirrors (`Bg6ymtYJKHRQaTrw`, `mjWkZ4rXxyM6FBdK`); S2 unique |
| 2026-12-15 | Hyjal Summit (3002) | Anara Chillwind (`3341`) | 1 | Split 1: `PRT2pzhZwrkVFMYg` (2p/1k, omoplata) | S1 unique |
| 2026-12-15 | Hyjal Summit (3002) | Elder Minderel (`3342`) | 1 | Split 1: `PRT2pzhZwrkVFMYg` (4p/0k, omoplata) | S1 unique |
| 2026-12-15 | Hyjal Summit (3002) | Ancient of Decay (`3344`) | 2 | Split 1: `Bg6ymtYJKHRQaTrw` (1p/1k, sh1ftry); Split 2: `PRT2pzhZwrkVFMYg` (1p/1k, omoplata) | S1 deduped 2 mirrors (`Bg6ymtYJKHRQaTrw`, `mjWkZ4rXxyM6FBdK`); S2 unique |
| 2026-12-15 | Hyjal Summit (3002) | Gharalis the Abyssal (`3345`) | 2 | Split 1: `Bg6ymtYJKHRQaTrw` (1p/1k, sh1ftry); Split 2: `PRT2pzhZwrkVFMYg` (1p/1k, omoplata) | S1 deduped 2 mirrors (`Bg6ymtYJKHRQaTrw`, `mjWkZ4rXxyM6FBdK`); S2 unique |
| 2026-12-15 | Hyjal Summit (3002) | Kathris the Haunted (`3346`) | 2 | Split 1: `Bg6ymtYJKHRQaTrw` (6p/1k, sh1ftry); Split 2: `PRT2pzhZwrkVFMYg` (3p/1k, omoplata) | S1 deduped 2 mirrors (`Bg6ymtYJKHRQaTrw`, `mjWkZ4rXxyM6FBdK`); S2 unique |
| 2026-12-15 | Onyxia's Lair (3001) | Onyxia (`251084`) | 1 | Split 1: `Bg6ymtYJKHRQaTrw` (1p/1k, sh1ftry) | S1 deduped 2 mirrors (`Bg6ymtYJKHRQaTrw`, `mjWkZ4rXxyM6FBdK`) |
| 2026-12-14 | Barrow Deeps (3003) | Amethrax (`3484`) | 1 | Split 1: `MN4wjb3gmrVq2hnG` (5p/0k, Sokr) | S1 unique |
| 2026-12-14 | Barrow Deeps (3003) | Khalith the Dreadspinner (`3489`) | 1 | Split 1: `MN4wjb3gmrVq2hnG` (4p/0k, Sokr) | S1 unique |

### Discovery architecture surprises proven by real data

1. **`report.zone` is unreliable on multi-zone raid nights:** Six Dec 15 reports (`mjWkZ4rXxyM6FBdK`, `Bg6ymtYJKHRQaTrw`, `wa9yNq6Vg1dcZHXR`, `A4nQgZ3wf7BJCjKt`, `RZWGBdhMTckxmJ6n`, `7CQWd1tcqPTDzZnA`) report `report.zone = Onyxia's Lair (3001)` while containing 14–15 Hyjal Summit boss fights. **Group by per-fight `encounterID`**, never `report.zone`.
2. **Duplicate loggers + personal logs (`guild: null`):** Seven uploaders logged Dec 15 Onyxia + Apple's 20m split, including 3 personal logs (`guild: null`). Personal log `RZWGBdhMTckxmJ6n` (C3Puyau) captured **16 boss fights / 9 kills** vs 15 / 8 in the guild-tagged uploads — proving character-union discovery beats guild-only `reportData.reports`.
3. **Deduplicating mirrors without dropping parallel splits:** On Dec 15, Apple's 20m (`mjWkZ4rXxyM6FBdK`) and Omo's 20m (`PRT2pzhZwrkVFMYg`) killed 7 of the same Hyjal bosses. Naive "1 report per boss per night" drops an entire split. Clustering by roster Jaccard similarity (`>= 0.65`) + wall-clock fight overlap deduplicates mirrors (`mjWkZ4rXxyM6FBdK` ≡ `Bg6ymtYJKHRQaTrw`) while preserving both splits.

---

## 3. Per-Fight Extraction Summary (`mjWkZ4rXxyM6FBdK` #44 — Kathris the Haunted)

- **Fight:** Kathris the Haunted (`encounterID: 3346`), 20-man Hyjal Summit kill, `222s` (pull 6 of 6).
- **Baseline preparedness across 20 raiders:**
  - **Core 6 slots enchanted** (Chest, Legs, Feet, Wrist, Hands, MainHand): **14/20** (including Forever Neck + Back: **2/20**).
  - **Temporary weapon oil/stone** (`temporaryEnchant`): **19/20** (`Shadow Oil`, `Frost Oil`, `Sharpened +8`, etc.).
  - **Flasked** (`CombatantInfo.auras`): **11/20** (Supreme Power ×7, Distilled Wisdom ×3, Flask of the Titans ×1).
  - **Well Fed (real food, excluding `1243969 Well Fed XP Boost`):** **20/20** (6 distinct Forever food spell IDs `1248406`–`1249927`).
  - **In-combat consumable cast** (`events(Casts, Friendlies)`): **9/20** (Demonic Rune ×5, Major Spellblasting Potion ×3, Superior Spellblasting Potion ×1, Major Frenzy Potion ×1, Dark Rune ×1, Major Healthstone ×1, Stoneshield ×1, Rough Copper Bomb ×1).
  - **Deaths (`events(Deaths)`):** `1` — Myso Happy (Druid) at `t+126.6s` to `Fractured Soul`.
  - **Top raid debuffs on boss (`table(Debuffs, Enemies)`):** Gift of Arthas (`98.0%`), Serpent Sting (`92.0%`), Siphon Life (`91.0%`), Deadly Poison IV (`71.0%`), Stormstrike (`62.0%`).

### Per-raider preparedness snapshot

| Raider | Class | Avg iLvl | Missing Core (6) | Missing Neck/Back | Temp Oil/Stone | Pre-Pull Flask / Food | Combat Pot/Rune | Deaths |
|---|---|---:|---|---|---|---|---|---|
| Myso Happy | Druid | 57.9 | Wrist, Hands, MainHand | Neck, Back | Sharpened +8 | Well Fed | — | t+126.6s Fractured Soul |
| Lorien Windreaver | Hunter | 62.1 | MainHand | Neck, Back | Lesser Mana Oil | Distilled Wisdom + Well Fed | — | 0 |
| Wilkey Down | Druid | 59.8 | MainHand | Neck | Lesser Wizard Oil | Supreme Power + Well Fed | Superior Spellblasting Potion | 0 |
| Sokr Brownmane | Warrior | 59.8 | Hands | Neck | Sharpened +8 | Well Fed | — | 0 |
| Zealotic Shadowbolt | Warlock | 59.1 | Legs | Neck | none | Supreme Power + Well Fed | — | 0 |
| Pem Zugs | Warrior | 58.3 | Feet | Neck, Back | Sharpened +8 | Well Fed | — | 0 |
| Vahn Swiftdr | Druid | 62.5 | OK | Back | Lesser Mana Oil | Well Fed | Demonic Rune | 0 |
| Garglon Bofah | Paladin | 62.4 | OK | Back | Shadow Oil | Supreme Power + Well Fed | — | 0 |
| Albinoelf Achromas | Priest | 62.2 | OK | Back | Wizard Oil | Supreme Power + Well Fed | Demonic Rune, Major Spellblasting Potion, Demonic Rune | 0 |
| Honse Good | Warlock | 62.2 | OK | Back | Wizard Oil | Well Fed | Major Spellblasting Potion | 0 |
| Thunder Mage | Mage | 62.2 | OK | Back | Wizard Oil | Supreme Power + Well Fed | — | 0 |
| Consensual Beefing | Warrior | 62.2 | OK | Neck | Sharpened +8 | Well Fed | Major Healthstone | 0 |
| Saint Sjue | Priest | 62.2 | OK | Back | Lesser Mana Oil | Well Fed | — | 0 |
| Ari Hog | Shaman | 61.9 | OK | Back | Lesser Mana Oil | Distilled Wisdom + Well Fed | Dark Rune | 0 |
| Koz Koz | Warlock | 61.7 | OK | OK | Wizard Oil | Supreme Power + Well Fed | Demonic Rune, Demonic Rune, Major Spellblasting Potion | 0 |
| Saint Chungustus | Priest | 61.6 | OK | Back | Lesser Mana Oil | Distilled Wisdom + Well Fed | — | 0 |
| Ngn Hunt | Hunter | 60.2 | OK | OK | Sharpened +8 | Well Fed | Major Frenzy Potion | 0 |
| Apple Pi | Paladin | 59.4 | OK | Neck | Frost Oil | Flask of the Titans + Well Fed | Stoneshield Potion, Rough Copper Bomb | 0 |
| Twotoe Mctoes | Shaman | 59.2 | OK | Neck, Back | Shadow Oil | Supreme Power + Well Fed | — | 0 |
| Lurkin Rog | Rogue | 57.0 | OK | Neck | Sharpened +8 | Well Fed | — | 0 |

---

## 4. Measured API Point Costs (`rateLimitData`)

| Phase & Query Type | Count | App Pts / Call | DB Pts / Call | Notes |
|---|---:|---:|---:|---|
| `character.recentReports(limit: 20)` | 3 | `1.25–1.47` | **`1`** | Only query consuming DB points |
| `report.summary` (`fights` + `rankedCharacters` + meta) | 16 | `1.02–1.03` | `0` | User-eligible points |
| `report.probe` (`fights` + `phases` + `masterData`) | 1 | `2.00` | `0` | 0 extra cost for `phases` |
| `events(CombatantInfo)` (20 raiders) | 1 | `1.00` | `0` | Includes gear, enchants, pre-pull auras |
| `events(Casts, Friendlies)` (2,753 events) | 1 | `1.00` | `0` | Fits in 1 page (`limit: 10000`) |
| `events(Deaths)` (1 event) | 1 | `1.00` | `0` | — |
| `table(Debuffs, Friendlies)` / `table(Debuffs, Enemies)` | 2 | `1.00` | `0` | Direct uptime % per aura |
| `events(Debuffs, Friendlies)` (378 events) | 1 | `1.00` | `0` | Per-raider debuff attribution |
| `gameData.enchant` (batched 53 unique IDs) | 1 | `1.00` (`0.53` raw) | `0` | `0.01`/enchant, min `1.0`/request; **53/53 resolved** |

---

## 5. Findings & Gaps for R4 / Spec

1. **Enchant ID → name is solved natively by WCL (`gameData.enchant`):** All **53/53** observed permanent & temporary enchant IDs resolved cleanly in one aliased query (`1` app pt, `0` DB pts), including Forever custom enchants (`8218: +6 Spell Power`, `8489/8492: Spell Power + Armor`, `8217: Revelation`, `7661: +6 Int/+5 Spi`).
2. **What R4 still needs to supply:**
   - **Forever slot-enchant baseline by class/role:** Forever adds permanent enchants to **Neck** (10/20 players) and **Off-Hand** (10/13 equipped), plus Spell Power/AP armor kits on Chest/Legs/Feet/Hands. We need role-aware rules distinguishing enchantable Shields/Weapons from non-enchantable Held-in-Offhand items and Hunter Ranged weapons from Wands/Relics.
   - **Enchant quality tier mapping:** `gameData.enchant` returns names only, not whether an enchant is BiS vs budget vs low-rank armor kit.
   - **Forever consumable spell ID catalog:** Pre-pull buffs appear in `CombatantInfo.auras` (must exclude `1243969 Well Fed XP Boost`, present on 20/20 raiders, and include all 6 Forever `Well Fed` IDs `1248xxx–1249xxx`); in-combat potions use Forever IDs (`1251932` Major Spellblasting Potion, `1251931` Superior Spellblasting Potion, `1251940` Major Frenzy Potion) alongside classic Demonic/Dark Runes. Do not regex-match spell names.
3. **`report.phases` is empty (`[]`) on Hyjal Summit:** WCL has not yet defined phase boundaries for Forever Phase 1 bosses; `fights.bossPercentage` and `fights.fightPercentage` work as expected.
