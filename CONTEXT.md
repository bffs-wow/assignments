# Raid Assignment Automation (WoW Forever)

Generates raid cooldown assignments for **World of Warcraft: Forever** (`wow:forever`) from Raid-Helper signups and Warcraft Logs (`forever.warcraftlogs.com`) timelines. Outputs local artifacts (`committed.json`, `assignments.tsv`) and feeds the upcoming per-tier **live-follow raid sheet** (#47; see `docs/prototype/live-follow-sheet.html`).

> **Historical note (2026-12-16, #72):** Mists of Pandaria / Siege of Orgrimmar support (`SOO-Assigns-Import`, WeakAura import box, baked `soo-encounters.json`, `mop_skills.json`) has been retired. Because `wow:forever` enforces retail Midnight-era combat addon restrictions (see `docs/research/r1-wow-forever-addon-policy.md`), there is no in-game WeakAura import box; the human-readable live-follow sheet is the raid-night surface.

## Language

### The workbook

**raid sheet**:
The guild's per-tier shared Google Sheets workbook for WoW Forever. Persists the active roster and human-readable **live-follow** boss assignment tabs. Exists in two copies: the production raid sheet and the test raid sheet.
_Avoid_: "the spreadsheet", "the Google Sheet" (ambiguous — which tab?)

**production raid sheet**:
The live, raid-leader-facing copy of the raid sheet. Automated writers must never write to it until output is proven on the test raid sheet.

**test raid sheet**:
A developer-owned copy of the raid sheet used for integration testing and initial release. All automated writes go here (via `GOOGLE_SHEET_ID`) while the production raid sheet stays untouched.

**live-follow sheet**:
The human-readable per-boss raid plan format designed for raid leaders and raiders to read directly during pulls in `wow:forever` (prototype at `docs/prototype/live-follow-sheet.html`). Successor to the retired MoP WeakAura import grid.

### Events, roles, and spells

**event**:
A trigger point an assignment keys on: a boss ability, phase marker, or encounter start (e.g., `"Encounter Start (Ragnaros)"`, `"Wrath of Ragnaros"`). In WoW Forever, canonical encounter events are bootstrapped from Warcraft Logs (`forever.warcraftlogs.com`) timelines rather than a baked static file.

**role tag**:
The abstract roster slot an assignment targets (`PROTWARR1`, `PROTPALA1`, `PRIEST1`, `RDRUID1`, `ALL`, `MELEEDPS`, `RANGEDDPS`). Code field: `roleTag`.
_Avoid_: "role key", "spec"

**role-name binding**:
The mapping from a role tag to the player who fills it, derived from Raid-Helper signups by `src/shared/roster-roles.ts` and persisted in `rolemappings.json`.

**spell table**:
The WoW Forever assignable cooldown catalog in `src/data/forever_skills.json` (level-60 seed list; refreshed from live `forever.warcraftlogs.com` `masterData.abilities`). Replaces the retired MoP `mop_skills.json`.

**occurrence**:
The ordinal cast(s) of the event an assignment covers — a single number (`1`) or a comma list (`"1,4"`).

**assignment**:
One deliverable row: `event`, `occurrence`, `roleTag`, `timingOffset` (seconds relative to the event; negative = pre-call, fractional allowed), `spellName`, `notes`, and `spellId` (plus optional `tts` / `cd` metadata).

### Raider performance & consumables review

**raider review workbook**:
The guild's shared Google Sheets workbook for post-raid performance and consumables review (*Best Friends Forever Raider Review*). Distinct from the live-follow raid sheet used during pulls.
_Avoid_: "the review spreadsheet", "the raid sheet"

**snapshot**:
An immutable, append-only record of raw per-fight observations and metrics for one raider on one boss fight during a raid night. Historical trends and sheet regenerations read snapshots rather than re-querying logs.
_Avoid_: "cached fight", "log dump"

**improvement point**:
One actionable, fixable finding for a raider, classified by severity: **HARD** (sustained preparedness failure below the coverage threshold), **SOFT** (partial preparedness coverage, below-target ilvl-bracket parse, or avoidable deaths/mechanics), or **REVIEW** (needs officer verification, zero penalty).
_Avoid_: "penalty", "demerit", "strike"

**coverage**:
The share of evaluated raid pulls on which a raider satisfied a preparedness requirement, expressed as a percentage and pull ratio (e.g., `38% (3/8 pulls)`). Determines whether a preparedness gap is **HARD** (`< 50%`), **SOFT** (`50–99%`), or clean (`100%`).
_Avoid_: "uptime" (reserved for aura/debuff duration within a single fight)

**known raider**:
A curated guild member entry used to seed report discovery (when paired with a Warcraft Logs character ID) and establish guild eligibility (including name-only entries for members who only appear in personal logs).
_Avoid_: "seed player", "whitelist member"

**Guild Expectation**:
The officer-assigned enforcement tier on a consumable item — `Required`, `Nice to Have`, `Low Priority`, `Ignore`, or `TBD` — set directly by officers on the **All Consumables** tab.
_Avoid_: "guide tier", "Wowhead tier" (those reflect external guide recommendations, not guild policy)

**All Consumables tab**:
The officer-curated master consumables tab in the raider review workbook where officers set each spec's **Guild Expectation**; serves as the human-edited source of truth for guild consumables policy.
_Avoid_: "master list", "raw consumables tab"

**Required Consumables tab**:
The simplified, one-row-per-policy-spec tab derived deterministically from the **All Consumables** tab, showing only the guild's enforced required consumables and any excluded TBD items.
_Avoid_: "policy sheet", "enforced tab"

**Top Consumables tab**:
The empirical reference tab in the raider review workbook summarizing actual consumable usage percentages across top-100 Warcraft Logs parses per class/spec, used as evidence when officers set **Guild Expectation** tiers.
_Avoid_: "BiS consumables tab", "leaderboard tab"

**spec alias map**:
The canonical mapping between every class/spec/role variant observed in Warcraft Logs (all 28 spec-role combinations, including Feral Tank vs Feral DPS and Rogue specs) and its corresponding guild policy entry.
_Avoid_: "spec table", "role map"
