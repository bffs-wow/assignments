# Top-100 Parser Consumable Usage Analysis — WoW: Forever Phase 1 (T23 / T26)

- **Issues:** `bffs-wow/assignments#107` (T23 baseline) → `bffs-wow/assignments#113` (T26 resumable multi-encounter expansion)
- **Updated:** 2026-12-22
- **Instance:** `forever.warcraftlogs.com` (WoW: Forever Phase 1, patch 1.60.1)
- **Data Artifact:** [`src/data/forever-top-consumables.json`](../../src/data/forever-top-consumables.json) (`schemaVersion: "2.0.0"`, zero low-usage filtering — **all 815 observed spec-item rows across 95 unique consumables**, including 218 one-off entries)
- **Resumable Runner:** [`scripts/expand-top-consumables.ts`](../../scripts/expand-top-consumables.ts) (reuses `src/performance/top-consumables.ts`)
- **Cross-Reference Source:** T21 Wowhead Forever Consumables Reference (`wowhead-forever`, 28/28 specs, `2026-12-21T21:47:48Z`)

---

## 1. Staged Expansion Roadmap & Current Progress (T26)

| Stage | Encounter | Zone | Status | Rankings Cached | Unique Report-Fights | Top-100 Parses Sampled | Est. Remaining Hourly Runs (`850` app pts/hr) |
|---:|---|---|---|---:|---:|---:|---:|
| **1** | **Bandalar, Summit Guardian (`3337`)** | Hyjal Summit | **In Progress** (`39.1%` RFs / `52.1%` parses) | Yes (28/28 specs, `2,800` entries) | **856 / 2,187** | **1,458 / 2,800** (`48–72/spec`) | ~3.2 runs (`1,331` RFs remaining, ~2,662 app pts, `0` DB pts) |
| **2** | **Kathris the Haunted (`3346`)** | Hyjal Summit | Queued (starts after Stage 1 = 100%) | Pending (`28` DB pts) | `0 / ?` | `0 / ?` | ~4–5 runs after Stage 1 |
| **3** | **Onyxia (`251084`)** | Onyxia | Queued (starts after Stage 2 = 100%) | Pending (`28` DB pts) | `0 / ?` | `0 / ?` | ~4–5 runs after Stage 2 |

### Unattended Hourly Resume Command (Heartbeat / Cron)

The persistent checkpoint lives at `/home/sean/homelab/herdr/projects/assignments/.cache/top-consumables` (gitignored). Each run performs an upfront WCL `rateLimitData` probe (exiting cleanly with 0 wasted report queries if hourly app points are already `>= 850`), checkpoints atomically every 10 report-fights, skips inaccessible/private reports without re-querying them, stops cleanly at `850/1000` app points, and regenerates `src/data/forever-top-consumables.json` with cumulative progress:

```bash
cd /home/sean/homelab/herdr/projects/assignments && npm run build && node dist/scripts/expand-top-consumables.js \
  --state-dir /home/sean/homelab/herdr/projects/assignments/.cache/top-consumables \
  --app-ceiling 850 \
  --db-ceiling 220 \
  --target-per-spec 100
```

Useful flags:
- `--status`: inspect per-stage RF/parse progress without calling WCL.
- `--aggregate-only`: rebuild `src/data/forever-top-consumables.json` from local checkpoints without calling WCL.
- `--publish-sheet`: push the updated dataset to the live `Top Consumables` Google Sheet tab via `TopConsumablesSheetWriter` after the run completes/checkpoints.

---

## 2. Schema v2 (`schemaVersion: "2.0.0"`)

`src/data/forever-top-consumables.json` is a backward-compatible superset of v1 (`1.0.0`) so `TopConsumablesSheetWriter` continues to work unchanged:
- **Top-level:** `schemaVersion: "2.0.0"`, `status` (`"in-progress" | "complete"`), `completionPct`, `totalParsesAvailable`, `totalParsesSampled`, `uniqueReportFightsTotal`, `uniqueReportFightsQueried`, enriched `encounters[]` with per-encounter RF/parse completion counts, aggregate `costLedger`, and `specs[]`.
- **Per-spec (`specs[]`):** aggregate `parsesAvailable`, `parsesSampled`, `categoryCoverage`, and `itemsByCategory` across all sampled encounters (**zero low-usage filtering** — every consumable observed in CombatantInfo auras, weapon `temporaryEnchant`s, or in-combat friendly casts is kept with exact `count` and `pct`), plus `byEncounter["<encounterId>"]` containing the same breakdown per boss.

---

## 3. WCL API Cost Ledger (Measured Live)

| Stage / Run | Queries | App Points | DB Points | Runtime / Notes |
|---|---:|---:|---:|---|
| T23 Bandalar rankings (28 specs × top-100) | 4 batched | ~28.0 | 28 | Cached at `.cache/top-consumables/top-consumables-rankings-3337.json` |
| T23 Pilot + Initial 28-spec Bandalar sample (`432` RFs → `896` parses) | 432 + 2 ench | ~862.1 | 0 | Seeded into T26 checkpoint (`0` duplicate fetches) |
| **T26 Batch 1 — Bandalar expansion (`+424` RFs → `1,458` parses)** | **424 + 1 ench** | **~849.4** | **0** | **5m18s**; stopped cleanly at `852.39/1000` app (`resetIn 3062s`), **0 rate-limit errors** |
| **Cumulative recorded in checkpoint ledger** | **856 RFs + 3 ench** | **1,709.5** | **28** | (`28` DB pts spent during initial cached rankings discovery; `0` DB pts in report batches) |

---

## 4. All 28 Specs — Category Coverage Summary (`N = 1,458` Top-100 Bandalar Parses)

| Class | Spec | Role | N / Avail | Flask % | Elixir % | Food % | Weapon Buff % | Potion % | Rune % | Unique Items Seen |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Druid | Balance | DPS | 50 / 100 | 100.0% | 88.0% | 96.0% | 94.0% | 62.0% | 18.0% | 28 |
| Druid | Feral | DPS | 62 / 100 | 40.3% | 100.0% | 100.0% | 93.5% | 93.5% | 0.0% | 36 |
| Druid | Feral | Tank | 55 / 100 | 52.7% | 100.0% | 100.0% | 92.7% | 49.1% | 0.0% | 40 |
| Druid | Restoration | Healer | 49 / 100 | 100.0% | 51.0% | 98.0% | 87.8% | 83.7% | 67.3% | 16 |
| Hunter | Beast Mastery | DPS | 50 / 100 | 72.0% | 100.0% | 98.0% | 84.0% | 82.0% | 52.0% | 32 |
| Hunter | Marksmanship | DPS | 60 / 100 | 73.3% | 100.0% | 100.0% | 96.7% | 93.3% | 71.7% | 33 |
| Hunter | Survival | DPS | 50 / 100 | 54.0% | 100.0% | 100.0% | 98.0% | 84.0% | 46.0% | 39 |
| Mage | Arcane | DPS | 50 / 100 | 100.0% | 100.0% | 94.0% | 100.0% | 96.0% | 16.0% | 26 |
| Mage | Fire | DPS | 50 / 100 | 98.0% | 100.0% | 98.0% | 88.0% | 88.0% | 2.0% | 23 |
| Mage | Frost | DPS | 50 / 100 | 96.0% | 90.0% | 94.0% | 94.0% | 82.0% | 2.0% | 19 |
| Paladin | Holy | Healer | 49 / 100 | 91.8% | 57.1% | 98.0% | 87.8% | 85.7% | 69.4% | 15 |
| Paladin | Protection | Tank | 49 / 100 | 93.9% | 100.0% | 95.9% | 91.8% | 65.3% | 2.0% | 45 |
| Paladin | Retribution | DPS | 50 / 100 | 98.0% | 98.0% | 100.0% | 96.0% | 76.0% | 6.0% | 35 |
| Priest | Discipline | Healer | 48 / 100 | 89.6% | 50.0% | 97.9% | 93.8% | 66.7% | 43.8% | 18 |
| Priest | Holy | Healer | 49 / 100 | 95.9% | 65.3% | 93.9% | 83.7% | 91.8% | 79.6% | 15 |
| Priest | Shadow | DPS | 50 / 100 | 100.0% | 100.0% | 100.0% | 96.0% | 84.0% | 28.0% | 23 |
| Rogue | Assassination | DPS | 50 / 100 | 24.0% | 100.0% | 98.0% | 98.0% | 94.0% | 0.0% | 36 |
| Rogue | Combat | DPS | 50 / 100 | 24.0% | 100.0% | 100.0% | 98.0% | 86.0% | 0.0% | 38 |
| Rogue | Subtlety | DPS | 72 / 100 | 27.8% | 100.0% | 98.6% | 100.0% | 97.2% | 0.0% | 36 |
| Shaman | Elemental | DPS | 50 / 100 | 98.0% | 100.0% | 100.0% | 98.0% | 84.0% | 56.0% | 30 |
| Shaman | Enhancement | DPS | 50 / 100 | 92.0% | 100.0% | 100.0% | 96.0% | 80.0% | 48.0% | 39 |
| Shaman | Restoration | Healer | 50 / 100 | 98.0% | 72.0% | 98.0% | 88.0% | 86.0% | 56.0% | 16 |
| Warlock | Affliction | DPS | 50 / 100 | 100.0% | 100.0% | 100.0% | 98.0% | 96.0% | 56.0% | 26 |
| Warlock | Demonology | DPS | 49 / 100 | 98.0% | 93.9% | 93.9% | 91.8% | 79.6% | 30.6% | 25 |
| Warlock | Destruction | DPS | 48 / 100 | 93.8% | 95.8% | 95.8% | 87.5% | 64.6% | 25.0% | 30 |
| Warrior | Arms | DPS | 50 / 100 | 46.0% | 100.0% | 100.0% | 100.0% | 94.0% | 0.0% | 28 |
| Warrior | Fury | DPS | 69 / 100 | 27.5% | 100.0% | 100.0% | 100.0% | 94.2% | 0.0% | 32 |
| Warrior | Protection | Tank | 49 / 100 | 32.7% | 100.0% | 98.0% | 95.9% | 67.3% | 0.0% | 36 |

---

## 5. Top-Line Empirical Findings (at `N = 1,458`, `48–72` Parses/Spec)

With sample size increased by `+62.7%` (from `896` to `1,458` top-100 parses), every major T23 trend tightened with narrower confidence intervals and surfaced `815` total spec-item observations (`95` distinct consumables, including `218` 1-off items):

### 5.1 High-Usage Items Top Parsers Use That Are **Not on Wowhead** Spec Guides
- **Sharpening Stones on Warriors & Rogues:**
  - `Elemental Sharpening Stone`: Fury Warrior **91.3%** (`63/69`), Arms Warrior **84.0%** (`42/50`), Subtlety Rogue **69.4%** (`50/72`), Assassination Rogue **48.0%** (`24/50`).
  - `Dense Sharpening Stone`: Combat Rogue **64.0%** (`32/50`), Assassination Rogue **50.0%** (`25/50`), Subtlety Rogue **45.8%** (`33/72`).
- **`Winterfall Firewater` on Fury Warrior:** **89.9%** (`62/69`) — omitted from Wowhead's Fury table (which lists only `Juju Might`).
- **`Elixir of the Mongoose` on Casters & Healers:** Shadow Priest **86.0%** (`43/50`), Balance Druid **60.0%** (`30/50`), Restoration Shaman **58.0%** (`29/50`), Holy Paladin **49.0%** (`24/49`).
- **`Rumsey Rum Black Label` on Melee DPS:** Fury Warrior **63.8%** (`44/69`), Subtlety Rogue **52.8%** (`38/72`), Assassination Rogue **40.0%** (`20/50`).
- **Engineering Explosives on Single-Target Bandalar:** `Goblin Sapper Charge` on Retribution Paladin **56.0%** (`28/50`), Enhancement Shaman **50.0%** (`25/50`), Shadow Priest **40.0%** (`20/50`); `Dense Dynamite` on Survival Hunter **50.0%** (`25/50`).
- **`Flask of Natural Aggression` on Arms Warrior:** **40.0%** (`20/50`) — Wowhead's Arms Warrior guide lists only `Flask of the Titans`.

### 5.2 Flask & Elixir Patterns Confirmed at Higher `N`
- **Casters, Healers, and Spell-Scaling Hybrids flask near-universally (`89.6%–100%`)**, including Protection Paladin (`93.9%`), Retribution Paladin (`98.0%`), and Enhancement Shaman (`92.0%`).
- **Physical Melee DPS & Warrior Tanks remain low-flask on farm:** Rogues (`24.0%–27.8%`), Fury Warrior (`27.5%`), Protection Warrior (`32.7%`), Feral DPS (`40.3%`), Arms Warrior (`46.0%`), Feral Tank (`52.7%`).
- **Healer elixirs remain substantially lower (`50.0%–72.0%`)** than DPS/Tanks (`88.0%–100%`), relying on `Flask of Distilled Wisdom` + `Major Mana Potion` + `Demonic/Dark Rune` + `Lesser Mana Oil`.
