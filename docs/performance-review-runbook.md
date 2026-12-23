# Raider Performance & Consumables Review — Runbook

Complete operational and architectural reference for the **Best Friends Forever (BFFs)** WoW: Forever (`forever.warcraftlogs.com`) Raider Performance & Consumables Review system.

> **Companion artifacts:**
> - Repo skill (concise agent workflow): [`.agents/skills/raid-performance-review/SKILL.md`](../.agents/skills/raid-performance-review/SKILL.md)
> - Architecture decision record: [`docs/adr/0002-performance-reporting-architecture.md`](adr/0002-performance-reporting-architecture.md)
> - Wayfinder map & open decisions: GitHub issue `#64`
> - Domain glossary: [`CONTEXT.md`](../CONTEXT.md)
> - Research & drift model: [`docs/research/r4-forever-consumable-standards.md`](research/r4-forever-consumable-standards.md) §6

---

## 1. System Map & Data Flow

The pipeline runs end-to-end from the CLI (`node dist/src/index.js <subcommand>`) via local file artifacts in `.cache/cli/` (override with `--state <dir>`):

```text
raiders.json ──► discover ──► discovery.json ──► extract ──► snapshots/<YYYY-MM-DD>.jsonl ──► improve ──► Google Sheet
                    │                               │                                            │         (Summary / Roster / Fix list)
                    ▼                               ▼                                            ▼
             WCL forever API                 WCL forever API                             forever-standards.json
          (recentReports + probe)       (CombatantInfo, Casts, Deaths,                    + forever-policy.json
                                         Debuffs, Rankings, byBracket,                    + eligibility (discovery + raiders)
                                         Summary fallback, Enchants)
```

### Stage 1 — `discover` (`src/performance/discovery.ts`, `src/performance/raiders.ts`)
1. **Known-raider union:** Loads `.cache/cli/raiders.json` (auto-seeded from `src/data/raiders.json` if absent). For every **ID-backed** raider, polls `characterData.character(id).recentReports(limit)` (cached 1h). **Name-only** raiders (no `id`, added in T20) are skipped during WCL polling but kept for guild eligibility.
2. **Raid-only filtering (T16):** Drops zone `3000` (`Dungeons`) during `recentReports` polling before fetching per-report summaries, and strips dungeon encounter IDs (`10000–19999`, e.g., Stratholme `10329`, LBRS `10250`, UBRS `10255`, RFD `10129`) and 5-man fights while preserving known Forever raid bosses (`Onyxia 251084`, `Hyjal Summit 3330–3360`, `Barrow Deeps 3480–3510`) even inside multi-zone logs. Official Forever raid zones: `3001–3006`, `3500–3503`. Opt back in with `--include-dungeons`.
3. **Per-encounter grouping (never `report.zone`):** Multi-zone raid nights mislabel the entire report under the first zone entered; fights are always grouped by `(raidNight, encounterID)`.
4. **Night & split clustering:** Groups duplicate mirror logs per `(night, encounterID)` when roster Jaccard similarity `>= 0.65` **and** fight wall-clock intervals overlap (`±15m` skew). Parallel 20-man / 10-man splits remain separate (`splitIndex: 1, 2, ...`).
5. **Completeness selection:** Within each split cluster, picks the most complete report (max boss pulls → kills → total report boss fights/kills). A more-complete personal log (`guild: null`) is allowed to beat a partial guild log.
6. **Guild eligibility (T16/T20):** Builds `eligibleRaiders` as the union of all characters appearing in guild-tagged raid reports for `--guild-id` (default `835626` = Best Friends Forever, or `WCL_GUILD_ID`) plus all entries in `raiders.json`.
7. **Manual override:** `--report <code>` bypasses `recentReports` polling (0 DB points) and emits the identical `discovery.json` contract (`mode: "manual"`).

### Stage 2 — `extract` (`src/performance/extract.ts`, `src/performance/extract-runner.ts`, `src/performance/snapshot-store.ts`)
1. **Target planning:** Expands `discovery.json` into deduplicated `(raidNight, reportCode, fightId)` targets. Default selects kill fights (or the last pull on wipe-only bosses); pass `--all-pulls` for every pull. Kills execute before wipes so class/spec/role harvested from kill rankings backfills wipe fights on the same night.
2. **Idempotent pre-flight:** Checks `.cache/cli/snapshots/<night>.jsonl` before calling WCL. Already-extracted `(night, reportCode, fightId)` fights are skipped with **0 WCL API calls** unless `--force` (which appends a new revision without overwriting prior lines).
3. **Per-fight WCL extraction (cached 7d on disk for immutable report data, 1h for rankings):**
   - Report probe (`fights`, `masterData.actors`, `masterData.abilities`, `rankedCharacters`)
   - `events(CombatantInfo)` — all players' 19-slot gear, permanent/temporary enchants, pre-pull auras, and `talentTree` in 1 call (~1 app pt, 0 DB pts)
   - `events(Casts, Friendlies)` — total casts + in-combat consumable casts (potions, runes, healthstones, explosives, utility)
   - `table(Debuffs, Enemies)`, `table(Buffs, Friendlies)`, `table(Debuffs, Friendlies)` + `events(Debuffs, Friendlies)`
   - `events(Deaths)` — per-raider deaths with relative timestamp and killer ability
   - Batched `gameData.enchant` — resolves all unique enchant IDs in 1 call (0 DB pts)
   - `report.rankings` (kills only; skipped on wipes) + batched `character.encounterRankings(encounterID, byBracket: true)` (T14, batches of 20) for ilvl-bracket parses
   - **Unranked player & wipe spec resolution (T17):** `report.rankings` → lazy `table(Summary)` fallback (1 app pt, **0 DB pts**, cached 7d) → `CombatantInfo` `talentTree` `nodeID -> spec` classifier (`src/performance/talent-tree.ts`, calibrated from ranked peers across the batch + static Forever Phase 1 seed) → legacy 3-tree `talents`. Kill players absent from `report.rankings` and `rankedCharacters` also attempt batched `character(name, serverSlug, serverRegion).encounterRankings(byBracket: true)`; if WCL returns `null`, they are tagged with raw flag `UNRANKED_PLAYER`.
4. **Append-only snapshots:** Writes raw-fact records (`schemaVersion: "1.0.0"`, deterministic `snapshotId`) to `.cache/cli/snapshots/<YYYY-MM-DD>.jsonl`.

### Stage 3 — `improve` (`src/performance/scoring.ts`, `src/performance/review-sheet-writer.ts`)
1. **Inputs:** Reads latest revision per `(night, reportCode, fightId, raider)` from snapshots, loads `src/data/forever-standards.json` + `src/data/forever-policy.json`, and builds eligibility from `discovery.json` + `raiders.json` (pass `--include-pugs` to retain non-guild personal-log participants flagged `REVIEW`).
2. **Scoring dimensions:**
   - **Preparedness (pull-coverage %, T19):** Computes `{ covered, total, pct }` across all evaluated pulls per raider for:
     - Tank flask (required for tanks per G3; optional for non-tanks)
     - Food buff (excludes `1243969 Well Fed XP Boost`; Feast satisfies)
     - Role elixirs (`>= minElixirs`: `1` at `baseline`, `2` at `progression`)
     - Weapon oil/stone (only where `weaponBuffApplicable` for spec)
     - Required core-slot enchants (Armor Kits accepted; `shoulders` & `head` exempt at `baseline`; `neck`/`offHand`/`shield`/`ranged` checked per spec applicability; rings/waist/trinkets/relic never flagged)
     - **Tiered severity** (policy-configurable in `forever-policy.json` `preparednessCoverage`): **HARD** `< 50%`, **SOFT** `50–99%`, **clean** at `100%`. Format: e.g. `Flask 38% (3/8 pulls)`, `Food 75% (6/8 pulls)`, with missed encounter lists preserved in `detail`.
   - **Performance (SOFT):** Mean ilvl-bracket parse (`metrics.bracketPercent`) vs policy target (`50`th percentile). Genuinely unranked kill players display `— (unranked)` with 0 parse penalty.
   - **Mechanics (SOFT):** Deaths (with killing ability + encounter) and optional avoidable debuff / debuff uptime checks.
   - **Attendance (display-only):** Retained in JSON scorecard (`attendancePct`/`attendanceDisplay`); dropped from the `Roster` sheet tab in T18.
   - **Graceful degradation (R4 §6.5):** Unknown class/spec emits `REVIEW` (0 spec penalty, role baseline fallback); unknown enchant ID > 0 incurs 0 penalty; stale standards (`today > refreshAfter`) emit a top-level warning without blocking scoring.
3. **Output:** Writes local `.cache/cli/{improvement-report.json, roster.csv, fix-list.csv}` previews and (unless `--dry-run`) publishes dark-mode **`Summary`**, **`Roster`**, and **`Fix list`** tabs to Google Sheets with clickable WCL character and report hyperlinks.

---

## 2. Policy Evolution & Sources of Truth

Keep **what exists in the game**, **what top parsers bring**, and **what BFFs enforces** cleanly separated:

| Layer | Source of Truth | Derived Artifact(s) | Who Edits / Approves |
|---|---|---|---|
| **Officer consumable expectations** | Live **`All Consumables`** tab (Column I `Guild Expectation`) | **`Required Consumables`** tab + `src/data/forever-consumables-policy.json` | Officers edit live dropdowns; re-run publish script; Sean approves JSON PR |
| **Wowhead consumables reference** | `src/data/forever-consumables-reference.json` (T21, 28/28 specs) | Seeds `All Consumables` tab (preserving existing Column I edits) | Agent refresh via Playwright when Wowhead guides change; Sean approves PR |
| **Guide standards + scoring thresholds** | `src/data/forever-standards.json` + `src/data/forever-policy.json` | Consumed directly by `improve` (`scoring.ts`) | Agent drafts refresh per R4 §6; Sean approves PR & bumps versions |
| **Empirical top-parser usage** | `src/data/forever-top-consumables.json` (T23/T26, WCL top-100) | Live **`Top Consumables`** tab | Agent runs quota-paced WCL collection; informs officer tier decisions |

### 2.1 Changing Guild Consumable Expectations (`All Consumables` → `Required Consumables`)
1. **Officers edit tiers directly in Google Sheets** on the **`All Consumables`** tab, Column I (**`Guild Expectation`** dropdown): `Required`, `Nice to Have`, `Low Priority`, `Ignore`, or `TBD`.
   - Never hand-edit the **`Required Consumables`** tab — it is regenerated from `All Consumables`.
   - To refresh Wowhead reference items into `All Consumables` without overwriting officer Column I edits (PR #109):
     ```bash
     npm run build
     node scripts/push-consumables-sheet.mjs --tab "All Consumables"
     ```
2. **Re-derive `Required Consumables` tab + `src/data/forever-consumables-policy.json`** (PR #112):
   ```bash
   npm run build
   node scripts/publish-required-consumables.mjs
   ```
   *(Optional raw Column I dump from PR #109: `node scripts/export-consumables-policy.mjs --tab "All Consumables"`.)*
3. **Derivation rules applied deterministically by `src/performance/required-consumables-policy.ts` (Sean, 2026-12-22):**
   - **Druid Feral split & Rogue rollup:** Splits Druid Feral into `Feral DPS` (`Role=DPS`) and `Feral Tank` (`Role=Tank`); Rogue uses `Spec=All` (Subtlety non-required extras excluded).
   - **Combat potions:** DPS on-use combat potions are expected, not required (excluded from `Required` enforcement); Healers and Hunters keep required mana potions; Tanks keep `Greater Stoneshield Potion`.
   - **Resource Recovery:** Included where marked `Required` (normalized into the `Resource Recovery` column: `Dark Rune`/`Demonic Rune` for Healers & Hunters; `Thistle Tea` for Feral DPS & Rogues).
   - **Food (pick 1):** Multiple required foods condense into one `Food (pick 1)` set joined by ` / `.
   - **Deduplication & mutually exclusive picks:** Duplicate items within a spec+section deduplicate while keeping the union of types/notes. Single-slot mutually exclusive picks (Hunter Ammo, Ret Paladin weapon oils, Feral Tank stones, Food) group as `one of: a / b`; distinct buff-type Elixirs and Rogue dual-wield Poisons + `Elemental Sharpening Stone` remain additive (`; `).
   - **Rule 4B (`Elemental Sharpening Stone`):** Where `Elemental Sharpening Stone` works for a class/spec (Rogue/All, Warrior Arms/Fury/Protection), it is required and `Dense Weightstone` is dropped.
   - **TBD exclusions:** Rows with `Guild Expectation = TBD` or `?` in the item name are excluded from required enforcement and listed in the TBD footnote below the table.
   - **28-spec alias map:** Exported in `forever-consumables-policy.json` mapping every WCL/standards spec key (`druid:feral-dps`, `rogue:combat`, etc.) to its policy key.
   - **Current integration note:** `scoring.ts` currently enforces `src/data/forever-standards.json` + `src/data/forever-policy.json`; wiring `forever-consumables-policy.json` into `scoring.ts` is the follow-up integration step once PR #112 merges.

### 2.2 Refreshing `forever-standards.json` & `forever-policy.json` (R4 §6)
- **Triggers:** Major patch or class/slot rework, new raid phase launch, economy/recipe hotfix, repeated `FLAGGED_FOR_REVIEW` unknown enchants/consumables in post-raid scans, or `today > refreshAfter` (30d during active phase launch, 90d on farm; emits `standards stale (v..., refreshAfter ...): re-verify`).
- **Procedure:** Follow [`docs/research/r4-forever-consumable-standards.md`](research/r4-forever-consumable-standards.md) §6.2–6.4:
  1. Re-fetch Method.gg master/spec guides and Wowhead Forever guides (via Playwright; see §4).
  2. Cross-check live WCL IDs on `forever.warcraftlogs.com`.
  3. Open a PR on `chore/refresh-forever-standards-<YYYY-MM-DD>` with a categorized Added / Removed / Re-tiered diff table.
  4. **Approval & versioning:** Sean (`seanmarthur`) approves the PR; bump `standardsVersion` (`YYYY-MM-DD` or `YYYY-MM-DD.N`), update `reviewedBy` and `refreshAfter`. Policy changes (`forever-policy.json` — coverage thresholds, tank flask rule, parse target) bump `policyVersion` + `effectiveFrom` independently so research refreshes never silently alter guild enforcement. Never overwrite prior history destructively.

### 2.3 Refreshing Empirical `Top Consumables` (T23 PR #110 / T26 `#113`)
- **Artifact & tab:** `src/data/forever-top-consumables.json` + live **`Top Consumables`** tab (`Class | Spec | Role | Category | Consumable | Usage % | Parses (n/N)`, 7 columns, dark-mode description header rows 1–6, frozen row 7 header, `BasicFilter` on table range).
- **Method & cost:** `src/performance/top-consumables.ts` queries `worldData.encounter(id).characterRankings` for all 28 specs (~28 app + 28 DB pts, cached), greedily deduplicates `(reportCode, fightID)` across specs (~2.0 app pts, 0 DB pts per combined `masterData + CombatantInfo + Casts` call), checkpoints after every batch, and stops below the hourly app-point ceiling. T23 sampled **896 top-100 parses** (28–36/spec) on Bandalar (`3337`) in **~890.1 app / 28 DB pts**. T26 (`#113`) tracks resumable multi-hour expansion to all ~2,800 top-100 parses + additional encounters.
- **Usage:** Evidence input for officers reviewing `All Consumables` expectations (see [`docs/research/top-parser-consumables.md`](research/top-parser-consumables.md)).

---

## 3. Weekly Routine (Tue/Thu Raids → Wed/Fri Scan)

Run from the repo root (`/home/sean/homelab/herdr/projects/assignments`):

```bash
# 0. Ensure build is current
npm run build

# 1. Check/update known raiders if new regulars joined or someone only appears in personal logs
node dist/src/index.js raiders list
# Optional:
# node dist/src/index.js raiders add --id <wclCharId> --name "<Name>" --class <Class> --spec <Spec>
# node dist/src/index.js raiders add --name "<Name>" --class <Class>   # name-only eligibility (T20)

# 2. Discover raid reports for the night (YYYY-MM-DD in US Eastern raid-night date)
node dist/src/index.js discover --night 2026-12-22

# 3. Preview planned extraction targets (0 WCL calls)
node dist/src/index.js extract --night 2026-12-22 --dry-run

# 4. Extract per-fight facts + bracket parses into append-only snapshots
node dist/src/index.js extract --night 2026-12-22

# 5. Dry-run scoring preview (inspect .cache/cli/roster.csv & fix-list.csv before pushing)
node dist/src/index.js improve --night 2026-12-22 --dry-run

# 6. Push live Summary, Roster, and Fix list tabs to Google Sheets
node dist/src/index.js improve --night 2026-12-22
```

### WCL Quota Management During Weekly Runs
- **Limits on `forever.warcraftlogs.com`:** **1,000 App Points/hr** and **250 Database Points/hr** (enforced by `WCLService`, which warns at 80% and refuses at 95%).
- **Typical night spend:**
  - `discover`: ~3–6 DB pts (1 DB pt per ID-backed seed raider, cached 1h) + ~1 app pt per report summary (cached 7d).
  - `extract`: ~9–11 app pts / 0 DB pts per fight for events/tables/enchants, **plus** batched `character.encounterRankings(byBracket: true)` (~`2 + N` DB pts per 20-char kill batch → **~175–250 DB pts** on a full multi-split 20-man + 40-man Onyxia night).
- **Wide split nights (2 hourly windows):** If `extract` stops near 95% DB quota, check the printed `WCL quota` summary, wait for `pointsResetIn`, and re-run the exact same `node dist/src/index.js extract --night <YYYY-MM-DD>` command. Already-extracted fights are skipped with **0 API calls**.
- **Check live quota anytime:** Every `discover` and `extract` run prints `WCL quota: app X/1000, DB Y/250` from `rateLimitData`.

### Common Operational Variants
- **Manual single report** (e.g., officer uploaded a late/unlisted log):
  ```bash
  node dist/src/index.js discover --report <code>
  node dist/src/index.js extract --report <code>
  node dist/src/index.js improve --report <code> --dry-run
  ```
- **Progression policy context** (stricter `good` tier + 2 elixirs):
  ```bash
  node dist/src/index.js improve --night <YYYY-MM-DD> --context progression
  ```
- **Re-extract after a parser fix** (appends revision 2 without overwriting revision 1):
  ```bash
  node dist/src/index.js extract --night <YYYY-MM-DD> --force
  ```
- **Officer review after live push:** Open `Summary` (check raid nights, reports/bosses covered, total HARD/SOFT/REVIEW counts), scan `Roster` top-to-bottom (sorted by HARD desc → SOFT desc → Deaths desc → Name asc), and review `Fix list` for actionable per-raider callouts and clickable WCL report links.

---

## 4. Environment, Credentials & External Tools

### Required `.env` Keys (never commit `.env`)

| Variable | Required For | Value / Notes |
|---|---|---|
| `WCL_CLIENT_ID` | `discover`, `extract`, top-consumables | WCL v2 OAuth client ID |
| `WCL_CLIENT_SECRET` | `discover`, `extract`, top-consumables | WCL v2 OAuth client secret |
| `WCL_INSTANCE` | All WCL commands | Must be `forever` (default in CLI; routes to `https://forever.warcraftlogs.com`) |
| `WCL_GUILD_ID` | `discover` (optional) | Defaults to `835626` (Best Friends Forever) |
| `GOOGLE_CLIENT_ID` | `improve` (live), sheet scripts | Desktop OAuth client ID from Google Cloud |
| `GOOGLE_CLIENT_SECRET` | `improve` (live), sheet scripts | Desktop OAuth client secret |
| `GOOGLE_REFRESH_TOKEN` | `improve` (live), sheet scripts | Minted per clone via `scripts/google-oauth-wizard.sh` |
| `GOOGLE_SHEET_ID` | `improve` (live), sheet scripts | `1-uKs6ofW7qmHubeqL3h-c4zsnweKBa-EJwk6Pn41kw0` (*Best Friends Forever Raider Review*) |
| `RAID_HELPER_API_KEY` | `mappings` / roster lookups | Optional for performance review; used by RaidHelper roster/attendance integration |
| `RAID_HELPER_EVENT_ID` | Integration tests / `mappings` | Optional default event ID |

### WCL Forever Host Opt-In
- `forever.warcraftlogs.com` enforces the v2 **Database Points** rate-limit model.
- Your API client **must** be opted into the new rate limits at **`https://forever.warcraftlogs.com/profile`**; otherwise every GraphQL call returns HTTP `401` (`WCLServiceError: NOT_AUTHENTICATED`).

### Google Sheets OAuth Wizard (`scripts/google-oauth-wizard.sh`)
Run `bash scripts/google-oauth-wizard.sh` whenever setting up a new checkout or after `invalid_grant`:
- **5 stages:** (1) Google Cloud project → (2) Enable Google Sheets API → (3) Consent screen (Audience + Data access) → (4) Desktop OAuth client → (5) Authorize + capture refresh token (prompts for `GOOGLE_SHEET_ID` and verifies live read access).
- **Loopback redirect:** Uses `http://127.0.0.1:${OAUTH_PORT}/` (default port `53682`, Desktop client requirement — never rewrite `redirect_uri` in the URL).
- **Headless Linux host (`arthur-server`):** Forward loopback from the machine with your browser:
  ```bash
  ssh -L 53682:127.0.0.1:53682 <host-ip>
  ```
  Then open the auth URL printed by the wizard on your browser machine.
- **Per-clone refresh tokens:** Refresh tokens are persisted in `.env` (gitignored); each host/worktree that pushes live needs valid creds in its `.env` (or `--env /home/sean/homelab/herdr/projects/assignments/.env`).

### Wowhead Scraping (Playwright Headless Chromium)
- Plain `curl` / Node `fetch` against `https://www.wowhead.com/forever/...` returns **CloudFront HTTP 403**.
- Use the host's installed Playwright headless Chromium package:
  ```text
  /home/sean/homelab/empower/web/node_modules/playwright/index.mjs
  ```
  (Used by T21 to fetch all 28/28 Wowhead Forever enchants-and-consumables guides with 0 failures; see `docs/research/consumables-reference.md` on PR #105/main.)

---

## 5. Google Sheet Tab Map (*Best Friends Forever Raider Review*)

Workbook ID: `1-uKs6ofW7qmHubeqL3h-c4zsnweKBa-EJwk6Pn41kw0`

| Tab | Role | Generated vs Curated | Writer / Command | Safe to Overwrite? |
|---|---|---|---|---|
| **`Summary`** | Overview counts, standards/policy versions, clickable WCL reports & boss split coverage, severity legend | Generated | `improve` (`review-sheet-writer.ts`) | Yes — regenerated every `improve` run |
| **`Roster`** | One row per eligible guild raider: Name (WCL link), Class/Spec, Preparedness flags (coverage %), ilvl-avg Parse vs 50%, Deaths, Top fix | Generated | `improve` (`review-sheet-writer.ts`) | Yes — regenerated every `improve` run |
| **`Fix list`** | Flat deterministically sorted HARD → SOFT → REVIEW actionable items with clickable WCL Report links | Generated | `improve` (`review-sheet-writer.ts`) | Yes — regenerated every `improve` run |
| **`All Consumables`** | Full 28-spec Wowhead Forever consumables reference + Column I **`Guild Expectation`** officer dropdown | **Officer-curated (source of truth)** | Seeded/refreshed by `scripts/push-consumables-sheet.mjs --tab "All Consumables"` (PR #109, preserves Column I edits) | **NEVER clear blindly** — Column I holds live officer edits |
| **`Required Consumables`** | Official per-spec guild policy table (10 cols + TBD footnote) derived from `All Consumables` | Derived | `scripts/publish-required-consumables.mjs` (PR #112) | Yes — derived deterministically from `All Consumables` |
| **`Top Consumables`** | Empirical WCL top-100 parse consumable usage (`Class \| Spec \| Role \| Category \| Consumable \| Usage % \| Parses (n/N)`) + 6-row description header block | Generated | `TopConsumablesSheetWriter` (PR #110 / T26 `#113`) | Yes — regenerated from `forever-top-consumables.json` |

---

## 6. Local State & Artifacts (`.cache/cli/`)

| Path | Produced By | Purpose | Safe to Delete / Rebuild? |
|---|---|---|---|
| `.cache/cli/raiders.json` | `raiders list/add`, `discover` | Active known-raider registry (ID-backed + name-only). Seeded from `src/data/raiders.json` if missing. | **Keep** if locally customized (sync additions back to `src/data/raiders.json`). |
| `.cache/cli/discovery.json` | `discover` | Selected reports, nights, splits, `eligibleRaiders`, `excludedDungeonReports`. | Yes — rebuild via `discover` (~3–6 DB pts, cached 1h). |
| `.cache/cli/snapshots/<YYYY-MM-DD>.jsonl` | `extract` | Append-only immutable per-fight raider snapshots. Historical record for scoring & trends. | **Keep** — deleting forces re-extraction from WCL (DB pts for bracket parses). |
| `.cache/cli/improvement-report.json` | `improve` | Full structured scoring output JSON (`--dry-run` and live). | Yes — rebuilt locally from snapshots in <1s (0 WCL calls). |
| `.cache/cli/roster.csv`, `fix-list.csv` | `improve` | Plain CSV previews matching `Roster` and `Fix list` tabs. | Yes — rebuilt locally from snapshots in <1s. |
| `.cache/wcl/` (or WCL cache dir) | `WCLService` | Disk-cached WCL GraphQL responses (7d report data, 1h rankings) and per-(instance, clientId) OAuth token cache. | Yes — safe to clear (forces fresh WCL fetches). |

---

## 7. Troubleshooting

| Issue | Likely Cause | Resolution |
|---|---|---|
| `WCLServiceError [NOT_AUTHENTICATED]` / HTTP `401` | (a) Stale disk-cached OAuth token, or (b) WCL client key not opted into Forever rate limits. | T12 automatically clears the stale token cache and retries once. If `401` persists, visit `https://forever.warcraftlogs.com/profile`, opt the API key into the new rate limits, and retry. |
| Google Sheets `NOT_AUTHENTICATED` / `invalid_grant` | OAuth refresh token expired, revoked, or Testing-mode 7-day expiry. | Re-run `bash scripts/google-oauth-wizard.sh` (with SSH port forward if headless) to mint a fresh `GOOGLE_REFRESH_TOKEN` in `.env`. |
| WCL DB point cap hit (`>= 95%` of `250/hr`) | Extracting a large multi-split raid night in one shot (`byBracket` costs ~`2 + N` DB pts per kill batch). | Wait for `pointsResetIn` (logged in quota line) and re-run `node dist/src/index.js extract --night <YYYY-MM-DD>`. Already-extracted fights skip at 0 cost. |
| Guild member missing from `Roster` (listed in `excludedPugs`) | Raider only appeared in personal logs (`guild: null`) and is not yet in `raiders.json`. | Add them as a name-only raider: `node dist/src/index.js raiders add --name "<Name>"` (and commit to `src/data/raiders.json`), then re-run `improve`. |
| Non-guild pugs appearing on `Roster` | Running `improve` without `.cache/cli/discovery.json`, with `--include-pugs`, or with a legacy pre-T16 `discovery.json`. | Re-run `discover --night <YYYY-MM-DD>` so `discovery.json` contains `eligibleRaiders`, then re-run `improve` without `--include-pugs`. |
| Parse column displays `— (unranked)` | Player is genuinely unindexed on WCL (absent from `report.rankings`, `rankedCharacters`, and `character(name, server, region)` — e.g., Ragorog Deathweaver). | Expected behavior (T17). Spec still resolves via `table(Summary)` / `talentTree`; no false parse penalty is emitted. |
| `REVIEW` point: `Unrecognized spec (...)` | Wipe-only fight with missing rankings and unmapped class/spec, or new spec alias. | Zero penalty (R4 §6.5). Ensure kill fights are extracted on the same night (auto-backfills wipes), or add alias in `src/shared/forever-standards.ts` / `src/performance/talent-tree.ts`. |
| Wrong WCL host / `report not found` | `WCL_INSTANCE` set to `classic` or `retail` instead of `forever`. | Set `WCL_INSTANCE=forever` in `.env` or pass `--instance forever`. |
| Wowhead returns HTTP `403` | CloudFront blocks `curl` / Node `fetch`. | Use Playwright headless Chromium (`/home/sean/homelab/empower/web/node_modules/playwright/index.mjs`). |

---

## 8. Session Resume Checklist

If an agent session is lost or a new contributor picks up mid-week:

1. **Read core context (in order):**
   - [`AGENTS.md`](../AGENTS.md) and [`CONTEXT.md`](../CONTEXT.md)
   - [`docs/adr/0002-performance-reporting-architecture.md`](adr/0002-performance-reporting-architecture.md)
   - This runbook (`docs/performance-review-runbook.md`)
2. **Check live GitHub state:**
   - `gh issue view 64` (Raider performance wayfinder map & decisions)
   - `gh issue list --state open` and `gh pr list --state open` (check pending PRs — e.g., `#109`, `#110`, `#112`, `#113`)
3. **Inspect local repo & pipeline state:**
   - `git status` and `git log -n 10 --oneline`
   - `ls -la .cache/cli/ .cache/cli/snapshots/` (see which raid nights are already discovered/extracted)
   - `npm run typecheck && npm test` (verify baseline is green before making changes)
4. **Verify credentials before live calls:**
   - Confirm `.env` has `WCL_CLIENT_ID`, `WCL_CLIENT_SECRET`, `WCL_INSTANCE=forever`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`, `GOOGLE_SHEET_ID` (never print secret values).

---

## 9. File, Module, Script & Test Map

### Core Performance Modules (`src/performance/`)
| File | Responsibility | Status |
|---|---|---|
| `src/performance/raiders.ts` | Known-raider registry (`raiders.json`), seeding from `src/data/raiders.json`, ID-backed + name-only support (T8/T20) | `main` |
| `src/performance/discovery.ts` | `recentReports` union, raid-only dungeon filter, per-`encounterID` grouping, Jaccard+overlap split clustering, completeness winner, guild `835626` eligibility (T8/T16/T20) | `main` |
| `src/performance/extract.ts` | Per-fight WCL extraction (`CombatantInfo`, `Casts`, `Deaths`, `Debuffs`, `Buffs`, batched `gameData.enchant`, `report.rankings`, batched `byBracket` + by-name fallback, `table(Summary)` fallback) (T9/T14/T15/T17) | `main` |
| `src/performance/talent-tree.ts` | WoW Forever `talentTree` `nodeID -> spec` classifier (live ranked-peer calibration + static Forever Phase 1 seed) (T17) | `main` |
| `src/performance/extract-runner.ts` | Batch `discovery.json` → `extractFight` → `appendSnapshots` CLI runner, idempotent skip, kill-before-wipe identity backfill, shared `TalentTreeSpecClassifier` (T13/T16/T17) | `main` |
| `src/performance/snapshot-store.ts` | Append-only JSONL store (`.cache/cli/snapshots/<night>.jsonl`), deterministic `snapshotId`, latest-revision reader (T9) | `main` |
| `src/performance/scoring.ts` | Preparedness pull-coverage % + tiered severity (HARD `<50%` / SOFT `50–99%`), parse vs 50% target, mechanics, eligibility filter, unranked display, report/boss summaries (T11/T15/T16/T17/T18/T19) | `main` |
| `src/performance/review-sheet-writer.ts` | Dark-mode Google Sheets publisher for `Summary`, `Roster`, and `Fix list` tabs + WCL hyperlinks + `--dry-run` CSV/JSON writers (T11/T18/T19) | `main` |
| `src/performance/consumables-sheet-writer.ts` | Wowhead T21 reference loader + `All Consumables`/`Consumables` tab writer (+ T24 Column I `Guild Expectation` dropdown & policy exporter in PR #109) | `main` (T24 in PR `#109`) |
| `src/performance/top-consumables.ts` | Quota-aware resumable WCL top-100 parse consumable analyzer + greedy multi-spec deduplication (T23) | PR `#110` |
| `src/performance/top-consumables-sheet-writer.ts` | Dark-mode `Top Consumables` tab writer (7 cols `A:G`, 6-row description header, frozen row 7, `BasicFilter`) (T23) | PR `#110` |
| `src/performance/required-consumables-policy.ts` | `All Consumables` → `Required Consumables` derivation rules, 28-spec alias map, JSON exporter & dark-mode tab writer (T25) | PR `#112` |
| `src/performance/types.ts` | Shared T9 extraction and `RaiderNightSnapshot` TypeScript contracts | `main` |

### Shared Standards, Services & Data
| File | Responsibility | Status |
|---|---|---|
| `src/shared/forever-standards.ts` | Valibot schema validator + loaders for `forever-standards.json` and `forever-policy.json`, spec lookup, freshness check, coverage thresholds (T10/T19) | `main` |
| `src/services/wcl.ts` | WCL v2 GraphQL client (`forever` host, 7d/1h disk cache, app + DB point tracking, T12 stale-token invalidation on 401) | `main` |
| `src/services/google-sheets.ts` | Google OAuth refresh-token + Sheets REST client (`SheetsAdapter` seam) | `main` |
| `src/cli.ts`, `src/index.ts`, `src/state.ts` | Commander CLI (`discover`, `extract`, `raiders`, `improve`) and `.cache/cli/` artifact helpers | `main` |
| `src/data/raiders.json` | Canonical BFFs seed raider list (ID-backed + name-only) | `main` |
| `src/data/forever-standards.json` | Versioned 28-spec Phase 1 enchants & consumables research catalog (R4 / T10) | `main` |
| `src/data/forever-policy.json` | Versioned guild enforcement policy (G3 thresholds, tank flask rule, parse target, T19 coverage tiers) | `main` |
| `src/data/forever-consumables-reference.json` | 28-spec Wowhead Forever consumables reference (T21) | `main` |
| `src/data/forever-top-consumables.json` | Empirical WCL top-100 consumable usage across 28 specs (T23) | PR `#110` |
| `src/data/forever-consumables-policy.json` | Official derived `Required Consumables` JSON policy + 28-spec alias map (T25) | PR `#112` |

### Scripts (`scripts/`)
| Script | Purpose | Status |
|---|---|---|
| `scripts/google-oauth-wizard.sh` | Interactive 5-stage Google Sheets OAuth setup & refresh-token minting | `main` |
| `scripts/live-smoke-b1.mjs` | Quick live read smoke check for Google Sheets credentials | `main` |
| `scripts/push-consumables-sheet.mjs` | Push Wowhead reference to `All Consumables` tab while preserving officer Column I edits (`--tab "All Consumables"`) | PR `#109` |
| `scripts/export-consumables-policy.mjs` | Export raw Column I `Guild Expectation` rows from `All Consumables` | PR `#109` |
| `scripts/publish-required-consumables.mjs` | Derive & publish `Required Consumables` tab + `src/data/forever-consumables-policy.json` from `All Consumables` | PR `#112` |

### Unit Tests (`test/unit/`)
- `discovery.test.ts` (T8/T20), `dungeon-pug-filter.test.ts` (T16), `fight-extraction.test.ts` (T9/T14/T15), `extract-runner.test.ts` (T13), `snapshot-store.test.ts` (T9), `forever-standards.test.ts` (T10), `scoring-sheet.test.ts` (T11/T15/T18), `preparedness-coverage.test.ts` (T19), `unranked-spec-talent-tree.test.ts` (T17), `consumables-reference.test.ts` (T21; T24 in PR `#109`), `top-consumables.test.ts` (T23 in PR `#110`), `required-consumables-policy.test.ts` (T25 in PR `#112`), `wcl.test.ts` (T3/T12), `google-sheets.test.ts`, `cli.test.ts`.
