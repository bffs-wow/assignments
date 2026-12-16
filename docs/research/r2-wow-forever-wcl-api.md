# R2 — Warcraft Logs API support for wow:forever logs

**Ticket:** [R2: Research — Warcraft Logs API support for wow:forever logs](https://github.com/bffs-wow/assignments/issues/61) · **Map:** [#47](https://github.com/bffs-wow/assignments/issues/47)
**Status:** research → findings · **Date:** 2026-12-16

---

## TL;DR

- **Dedicated WCL host, not retail or classic:** Warcraft Logs v2 has no `gameType` GraphQL enum — it partitions WoW flavors by subdomain host. `wow:forever` lives on **`https://forever.warcraftlogs.com`** (`https://forever.warcraftlogs.com/api/v2/client`). None of the five existing hosts (`www`, `classic`, `fresh`, `vanilla`, `sod`) carry WoW Forever zones. **Existing code does NOT work as-is**: `forever` must be added to `WCL_INSTANCE` (`src/services/wcl.ts` and `src/cli.ts`).
- **Same OAuth client-credentials flow, plus a mandatory one-time rate-limit opt-in:** Our existing `WCL_CLIENT_ID` / `WCL_CLIENT_SECRET` already mints valid Bearer tokens from both `https://www.warcraftlogs.com/oauth/token` and `https://forever.warcraftlogs.com/oauth/token` (HTTP 200). However, calling `https://forever.warcraftlogs.com/api/v2/client` currently returns **HTTP 401**:
  > `{"status":401,"error":"To use the WoW Forever API, the API key must be opted into the new API rate limits. See https://forever.warcraftlogs.com/profile for opt-in."}`
  Sean must opt the API key into Archon's new Application Points / Database Points rate-limit system on `https://forever.warcraftlogs.com/profile` before live Forever queries succeed.
- **Fresh zone and encounter IDs:** Phase 1 raids launched **December 9, 2026** as three separate zones in a brand-new `3000+` zone ID band — **Onyxia's Lair (`3001`)**, **Hyjal Summit (`3002`, 20-man, 13 bosses)**, and **The Barrow Deeps (`3003`, 10-man, 8 bosses; 3 reputation-gated)**. Encounter IDs also use a fresh namespace (e.g., Onyxia = `251084` on `3001`, vs. `1084`/`101084` on Classic/Era). `src/data/soo-encounters.json` does not port; for new tiers without a WeakAura import-box constraint, event vocabularies can be bootstrapped directly from WCL `masterData.abilities` + enemy `Casts` + `phases`/`phaseTransitions`.
- **Combat logs and `events` survive the Midnight addon purge intact:** Midnight / WoW Forever's "Secret Values" restrictions block *in-game Lua* combat reads, not the game client's local `WoWCombatLog.txt` writer. Verified live on a Midnight retail raid kill (same client codebase as `wow:forever`): `events` (`Casts`, `DamageTaken`), `fights` (`bossPercentage`, `phaseTransitions`), and `phases` all return full timelines.
- **Community-pull lane needs three fixes before it works on `wow:forever`:** (1) add `forever` host + opt key in, (2) replace/parameterize the hardcoded `src/data/mop_skills.json` cooldown filter in `src/services/wcl.ts` (otherwise MoP spell IDs silently match ~0 Forever raid cooldowns), and (3) track `databaseLimitPerHour` / `databasePointsSpentThisHour` in `rateLimitData` because `Encounter.characterRankings` now consumes a separate **`[Database Points]`** budget (`250/hr` on our free key vs. `3,600/hr` Application Points).

---

## 1. Instance / `gameType` encoding

### Primary findings

1. **No `gameType` enum in the WCL v2 GraphQL schema.** Full schema introspection (`__schema { types { name kind } }`) against `https://www.warcraftlogs.com/api/v2/client` (live probe, 2026-12-16) confirms there is no `gameType`, `flavor`, or `instance` enum or query argument anywhere in the v2 schema. Warcraft Logs separates WoW game modes strictly by **subdomain host**, each exposing `/api/v2/client` backed by that game mode's world/report database.
2. **`wow:forever` has a dedicated subdomain: `forever.warcraftlogs.com`.**
   - Official Archon/WCL launch documentation and zone portals route all WoW Forever logs, rankings, and statistics to `https://forever.warcraftlogs.com` (and companion meta analytics to `https://www.archon.gg/wow-forever`).
   - Live probe (2026-12-16) against `worldData.expansions` across every existing host in `src/services/wcl.ts` confirmed that **none** of them contain WoW Forever expansions or Phase 1 raids (Hyjal Summit 13-boss, The Barrow Deeps, Forever Onyxia's Lair):

| `WCL_INSTANCE` | Host | Live probe status (2026-12-16) | Expansions returned | Contains `wow:forever`? |
|---|---|---|---|---|
| `retail` | `https://www.warcraftlogs.com` | `200 OK` | `7:Midnight` (24 zones) down to `0:Mists of Pandaria` | No |
| `classic` | `https://classic.warcraftlogs.com` | `200 OK` | `1004:Mists of Pandaria` down to `1000:Classic` | No (only TBC `BT / Hyjal` & Classic/Wrath `Onyxia`) |
| `fresh` | `https://fresh.warcraftlogs.com` | `200 OK` | `1001:The Burning Crusade`, `1000:Classic` | No |
| `vanilla` | `https://vanilla.warcraftlogs.com` | `200 OK` | `2000:Classic` (29 zones) | No |
| `sod` | `https://sod.warcraftlogs.com` | `200 OK` | `2000:Classic` (29 zones) | No |
| **`forever` (new)** | **`https://forever.warcraftlogs.com`** | **`401` (rate-limit opt-in gate)** | Dedicated Forever instance (Phase 1 zones `3001`–`3003`) | **Yes** |

   - Probed alternative subdomains (`4ever`, `wowforever`, `tbc`, `era`, `anniversary`, `midnight` under `.warcraftlogs.com`): all returned `ENOTFOUND`.
3. **Disambiguation — `foreverlogs.gg` is NOT Warcraft Logs.** During research, `https://foreverlogs.gg` also appeared under the name "Forever Logs". Inspection of its homepage HTML and documentation confirms it is an independent third-party combat log analyzer with its own REST API (`https://foreverlogs.gg/docs/api`, `/api/public/v1`) and CurseForge companion addon — separate from Archon / Warcraft Logs (`forever.warcraftlogs.com`). Our client targets official Warcraft Logs (`forever.warcraftlogs.com`).

### Impact on `WCL_INSTANCE`

The current choice set (`retail | classic | fresh | vanilla | sod`) **does not** map to `wow:forever`. Adding `forever` requires updates in two places:
- `src/services/wcl.ts` lines 109–115 (`INSTANCE_HOSTS`): add `forever: 'https://forever.warcraftlogs.com'`.
- `src/cli.ts` line 12 (`INSTANCE_CHOICES`) and line 46 (`instanceOption()` help text): add `'forever'`.

**Sources**
- Live GraphQL probe against `www`, `classic`, `fresh`, `vanilla`, `sod`, and `forever.warcraftlogs.com` (2026-12-16).
- Archon / Warcraft Logs official Phase 1 raid coverage: ["WoW Forever Phase 1 Raids on Warcraft Logs"](https://www.archon.gg/wow-forever/articles/news/wow-forever-phase-1-raids-on-warcraft-logs).
- Archon / Warcraft Logs official upload guide: ["How to Upload Logs for WoW Forever on Warcraft Logs"](https://www.archon.gg/wow-forever/articles/help/how-to-upload-logs-for-wow-forever-on-warcraft-logs).
- Third-party platform disambiguation: `https://foreverlogs.gg/` and `https://foreverlogs.gg/docs/api` (inspected 2026-12-16).

---

## 2. Zone & encounter IDs (and the ADR-0001 vocabulary question)

### Primary findings

1. **WoW: Forever Phase 1 raids launched December 9, 2026** (3:00 PM PST globally) as three distinct level-60 raids:
   - **Onyxia's Lair** — 40-player (1 boss, Drakefire Amulet attunement).
   - **Hyjal Summit** — 20-player, **13 bosses** (redesigned endgame raid, no attunement; distinct from TBC's 5-boss Mount Hyjal).
   - **The Barrow Deeps** — 10-player, **8 bosses** (first 5 accessible immediately; remaining 3 gated behind *The Watchers* reputation).
2. **Fresh numeric zone IDs (`3000+` band) and fresh encounter IDs (`25xxxx` band):**
   Warcraft Logs assigns disjoint numeric bands per game flavor (observed live across `www`, `classic`, `vanilla` and verified via `forever.warcraftlogs.com` public zone URLs):
   - Retail (`www`): expansions `0–7`, zones `1–66` (500s for Complete Raids).
   - Progression Classic (`classic` / `fresh`): expansions `1000–1004`, zones `1000–1536`.
   - Classic Era / SoD (`vanilla` / `sod`): expansion `2000`, zones `2000–2510`.
   - **WoW: Forever (`forever.warcraftlogs.com`)**: zones in the **`3000+`** band, kept as **three separate zones** on the front page:

| Zone ID | Raid Name | Size | Bosses | Verified WCL URL | Observed Encounter ID(s) |
|---:|---|---:|---:|---|---|
| `3001` | Onyxia's Lair | 40 | 1 | `https://forever.warcraftlogs.com/zone/rankings/3001` | `251084` (Onyxia, via `zone/statistics/3001?boss=251084` — `+250000` offset from original `1084`) |
| `3002` | Hyjal Summit | 20 | 13 | `https://forever.warcraftlogs.com/zone/rankings/3002` | Pending live `worldData` dump post-opt-in |
| `3003` | The Barrow Deeps | 10 | 8 | `https://forever.warcraftlogs.com/zone/rankings/3003` | Pending live `worldData` dump post-opt-in |

   - **Live probe note:** Direct GraphQL enumeration of `worldData.expansions` on `forever.warcraftlogs.com/api/v2/client` is currently blocked by the HTTP `401` rate-limit opt-in gate (Section 5). Once Sean opts the API key in at `https://forever.warcraftlogs.com/profile`, running `ENCOUNTER_LOOKUP_QUERY` (`src/services/wcl.ts:202-209`) will immediately return the full expansion ID, zone IDs, and every boss encounter ID for `3001`–`3003` (plus leveling dungeons, which WCL also tracks on Forever for Archon meta builds without formal leaderboards).
   - Because `WCLService._resolveEncounterId()` (`src/services/wcl.ts:503-530`) already resolves encounter names dynamically via `worldData.expansions`, name-based lookup will work automatically once the key is opted in and `WCL_INSTANCE=forever` is set — watch for duplicate zone names (e.g., future "Complete Raid" zones), where `_resolveEncounterId` logs candidates and picks the first hit unless a numeric encounter ID is supplied.

### Gate on ADR-0001 (baked event vocabulary)

- **Nothing in `src/data/soo-encounters.json` ports.** That file holds 14 Siege of Orgrimmar bosses frozen for the MoP WeakAura import box (`docs/adr/0001-baked-soo-event-vocabulary.md`). WoW Forever Phase 1 has completely different bosses, zone IDs, and encounter IDs.
- **Where does the event vocabulary come from until a raid lead supplies it?**
  In MoP SoO, the event vocabulary had to come from the sheet's `MoP-Data-Assigns` lookup table because the WeakAura import box required exact machine-matched `event key` strings (`CONTEXT.md`). Per R1 (`docs/research/r1-wow-forever-addon-policy.md`) and map #47, **there is no in-combat WeakAura import box on `wow:forever`** — the live-read Google Sheet *is* the human-facing deliverable.
  Therefore, for any new Forever raid tier before the raid lead curates a sheet vocabulary, the pipeline can **bootstrap a draft per-boss event vocabulary directly from WCL**:
  1. Probe 1–3 public or guild kill/prog reports for the encounter (`REPORT_PROBE_QUERY` + `phases` + `fights { phaseTransitions }` + enemy `Casts` + friendly `DamageTaken`).
  2. Extract the top damage-dealing / recurring enemy cast abilities (`masterData.abilities` names + `abilityGameID`) and WCL `phases` (`EncounterPhases.phases[].name`).
  3. Write/review that list into a per-tier encounter vocabulary JSON (or a hidden config tab on the tier workbook) and freeze it once the raid lead signs off.

**Sources**
- Blizzard official announcement: ["World of Warcraft: Forever Raids Go Live December 9"](https://news.blizzard.com/en-us/article/24320506/world-of-warcraft-forever-raids-go-live-december-9).
- Archon / Warcraft Logs: ["WoW Forever Phase 1 Raids on Warcraft Logs"](https://www.archon.gg/wow-forever/articles/news/wow-forever-phase-1-raids-on-warcraft-logs).
- Warcraft Logs Forever public zone URLs: `https://forever.warcraftlogs.com/zone/rankings/3001`, `https://forever.warcraftlogs.com/zone/statistics/3001?boss=251084`, `https://forever.warcraftlogs.com/zone/rankings/3002`, `https://forever.warcraftlogs.com/zone/rankings/3003`.
- Live GraphQL probe of `www`, `classic`, `fresh`, `vanilla`, and `sod` zone/expansion IDs (2026-12-16).

---

## 3. Events, timelines, and Midnight-era combat log fidelity

### Primary findings

1. **Midnight / WoW Forever addon restrictions do NOT break combat logging or WCL `events`.**
   - Blizzard's Midnight (12.0) "Secret Values" API lockdown blocks *in-game Lua addons* from reading combat state during active encounters (`docs/research/r1-wow-forever-addon-policy.md`, §2).
   - Native disk combat logging (`/combatlog` + Advanced Combat Logging → `WoWCombatLog.txt`) is written by the game client itself and remains **unrestricted** for post-combat and external-uploader parsing.
   - Warcraft Logs supports automated live and post-raid uploading on WoW Forever via the **Archon App** + `ArchonLogger` addon, which toggles Advanced Combat Logging on entering raids and leveling dungeons.
2. **Live verification on the Midnight retail client (same client codebase as `wow:forever`):**
   Because `forever.warcraftlogs.com/api/v2/client` is gated behind the profile opt-in, we verified the exact `src/services/wcl.ts` queries against a live Midnight retail raid kill on `www.warcraftlogs.com` — report `cM29amAxQ3zd7Rjb`, fight #6 (`Nek'zali the Soulcoiler`, Zone 53 *The Venomous Abyss*, encounter `3470`, Difficulty 5 / Mythic):
   - **`REPORT_PROBE_QUERY` + phase/HP fields**: returned `307` actors, `2,289` abilities, `bossPercentage: 0.01`, `fightPercentage: 0.01`, `lastPhase: 2`, three `phaseTransitions` (`[{id:1, startTime:930435}, {id:2, startTime:1016426}, {id:3, startTime:1078815}]`), and `report.phases` with named stages & intermissions (`Stage One: Soulcoiler Initiation`, `Intermission: Ritual of Awakening` with `isIntermission: true`, `Stage Two: Uncoiling`).
   - **`events(dataType: Casts, hostilityType: Enemies)`**: returned `248` enemy cast events (`begincast` and `cast`, with `timestamp`, `sourceID`, `targetID`, `abilityGameID`), `nextPageTimestamp: null`.
   - **`events(dataType: DamageTaken, hostilityType: Friendlies)`**: returned `10,001` damage events on page 1 (`timestamp`, `sourceID`, `targetID`, `abilityGameID`, `amount`, `mitigated`, `unmitigatedAmount`, `isAoE`) with `nextPageTimestamp: 1158891` for pagination.
   - **`events(dataType: Casts, hostilityType: Friendlies)`**: returned `6,539` friendly cast events (`timestamp`, `sourceID`, `targetID`, `abilityGameID`), `nextPageTimestamp: null`.
   - **Zero Database Points consumed:** per live `rateLimitData.currentRequest`, `REPORT_PROBE_QUERY` cost `2` user-eligible points (`0` DB points), Enemy Casts cost `1` point (`0` DB points), Friendly DamageTaken cost `1.66` points (`0` DB points), and Friendly Casts cost `1` point (`0` DB points).
3. **Practical caveats & gaps to account for:**
   - **Phase markers & health % are NOT currently queried by `src/services/wcl.ts`:** `REPORT_PROBE_QUERY` (lines 173–186) only selects `fights { id name startTime endTime encounterID kill difficulty }`. Adding `bossPercentage fightPercentage lastPhase phaseTransitions { id startTime }` on `fights` and `phases { encounterID separatesWipes phases { id name isIntermission } }` on `report` gives phase transitions at **zero extra point cost** (confirmed by WCL schema description on `Report.phases`: *"This requires loading fight data, but does not double-charge API points if you load fights and phases."*).
   - **`begincast` vs. `cast`:** WCL `Casts` returns both `type: "begincast"` and `type: "cast"`. `src/services/wcl.ts:574` filters strictly to `e.type === 'cast'` (cast completion); for long channeled/cast-time raid mechanics where healers need to pre-ramp before the hit, exposing `begincast` or noting the offset is worth keeping in mind.
   - **Early Phase 1 tuning churn (Dec 2026):** Blizzard shipped immediate hotfixes after the Dec 9 launch — including a 25% melee damage reduction and further boss health/damage nerfs announced **December 16, 2026** — so week-1 logs mix pre-nerf and post-nerf damage magnitudes.

**Sources**
- Live GraphQL probe on `www.warcraftlogs.com` report `cM29amAxQ3zd7Rjb` fight #6 and WCL GraphQL schema introspection for `Report`, `ReportFight`, and `EventDataType` (2026-12-16).
- Archon / Warcraft Logs: ["How to Upload Logs for WoW Forever on Warcraft Logs"](https://www.archon.gg/wow-forever/articles/help/how-to-upload-logs-for-wow-forever-on-warcraft-logs).
- Blizzard Forums (Midnight combat-addon vs. combat-log discussion): ["Combat Addons: Consequences Explained and What the Future Entails"](https://us.forums.blizzard.com/en/wow/t/combat-addons-consequences-explained-and-what-the-future-entails/2176701).
- Blizzard Forums (WoW Forever raid tuning): ["WoW Forever — Additional Raid Adjustments (December 16)"](https://us.forums.blizzard.com/en/wow/t/wow-forever-additional-raid-adjustments-december-16/2452302).
- `docs/research/r1-wow-forever-addon-policy.md` (§2).

---

## 4. Community pulls / rankings lane

### Primary findings

The existing community-pull lane in `src/services/wcl.ts` (`_resolveEncounterId` → `SEARCH_QUERY` (`characterRankings`) → `_probeReport` → enemy `Casts` + friendly `Casts` filtered by `COOLDOWN_IDS` → aligned timeline) is **structurally compatible with WCL v2 on `forever.warcraftlogs.com`**, and **public Phase 1 logs & rankings are already live** for Onyxia's Lair (`3001`), Hyjal Summit (`3002`), and the first 5 bosses of The Barrow Deeps (`3003`).

However, **three concrete issues** affect it on `wow:forever`:

1. **Hardcoded MoP cooldown filter (`src/data/mop_skills.json`) — functional blocker:**
   `src/services/wcl.ts` lines 138–146 and 758–759 load `src/data/mop_skills.json` at module import time and filter every community pull's friendly casts strictly through `COOLDOWN_IDS.has(e.abilityGameID)`. That JSON contains Mists of Pandaria raid cooldown IDs (e.g., Healing Tide Totem `108280`, Spirit Link Totem `98008`, Demoralizing Banner `114203`, Rallying Cry `97462`, Devotion Aura `31821`). On a level-60 WoW Forever raid toolkit, most MoP cooldowns do not exist (or use different spell IDs), so `getCommunityPulls` will silently return empty or severely under-populated `events[]` arrays unless the spell list is parameterized for WoW Forever.
2. **New `[Database Points]` rate limit on `characterRankings` — operational risk:**
   On **October 20, 2026**, Archon launched a major API point-system overhaul (driven by a surge from ~200 to ~10,000 API keys and AI-generated scrapers around the WoW Forever launch), splitting rate limits into **Application Points** and a stricter **Database Points** sub-budget:
   - Live GraphQL schema introspection (2026-12-16) confirms `Encounter.characterRankings` (plus `Report.rankings` and `ReportData.reports`) carries the **`[Database Points]`** tag.
   - Live `rateLimitData` on our key shows **`databaseLimitPerHour: 250`** alongside `limitPerHour: 3600`.
   - In our live probe on `www`, cached `characterRankings` page 1 and page 5 each spent `{"application": 1.01, "database": 1, "total": 1.01}` (1 DB point per page), while Archon's docs warn that Database Point costs **scale dynamically with query execution time** on uncached/deeply filtered pages.
   - `src/services/wcl.ts` currently only queries and enforces `pointsSpentThisHour / limitPerHour` (`RATE_LIMIT_FIELD`, line 117; `_trackRateLimit`, lines 344–353). It is completely blind to `databasePointsSpentThisHour / databaseLimitPerHour`. If `COMMUNITY_RANKS=100-500` paginates across several bosses, hitting the 250/hr DB cap will throw errors on `characterRankings` even while App Points appear green.
   - **Note:** `Encounter.fightRankings` is **not** tagged `[Database Points]` in the current schema description (verified via introspection on `www.warcraftlogs.com`), though it returns fight-level rather than per-character entries — worth noting as a lower-cost fallback if DB points ever tighten further.
3. **Realmless characters (`rulesets`) — already safe, minor label quirk:**
   WoW Forever replaces traditional realms with region-scoped rulesets (characters have first name + surname unique per region; WCL models rulesets as server entries such as `forever.warcraftlogs.com/server/id/15005`). Because `SEARCH_QUERY` in `src/services/wcl.ts:656-660` passes `serverRegion: null, serverSlug: null` and `_fetchRankedEntries` safely falls back via `r.server?.name ?? 'Unknown'` (line 669), realmless characters will **not** crash the parser. (Do not add hardcoded realm-slug filters without checking Forever's ruleset server slugs first.)
4. **Week-1 data sparsity on gated bosses:**
   Because Phase 1 opened December 9, 2026 and 3 of 8 bosses in The Barrow Deeps (`3003`) are locked behind *The Watchers* reputation, `getCommunityPulls` for those gated bosses will return `0` rankings (empty array or low-N pulls) until guilds unlock them.

**Sources**
- Archon official API overhaul docs: ["Archon API Updates Beta"](https://www.archon.gg/wow/articles/help/archon-api-updates-beta) and ["API Updates Are on the Way"](https://www.archon.gg/wow/articles/news/api-updates-are-on-the-way).
- Industry coverage of the AI/Forever API surge behind the change: [404 Media](https://www.404media.co/world-of-warcraft-forever-is-already-overrun-with-ai-slop/) and [Blackwings.dev](https://blackwings.dev/en/blog/warcraft-logs-api-ai-addons).
- Blizzard Developer Forums (Forever realmless/ruleset API architecture): ["WoW Forever API — what works so far"](https://us.forums.blizzard.com/en/blizzard/t/wow-forever-api-what-works-so-far-plus-a-ts-client/60334).
- Warcraft Logs Forever ruleset server page: `https://forever.warcraftlogs.com/server/id/15005`.
- Live GraphQL schema introspection of `RateLimitData` and `Encounter` (`www.warcraftlogs.com`, 2026-12-16).
- `src/services/wcl.ts` lines 117, 138–146, 213–223, 344–367, 648–790.

---

## 5. Auth & OAuth client-credentials flow

### Primary findings

1. **Same OAuth2 `client_credentials` flow and `Authorization: Bearer <token>` header:**
   Live probe (2026-12-16) using `.env`'s existing `WCL_CLIENT_ID` and `WCL_CLIENT_SECRET`:
   - `POST https://www.warcraftlogs.com/oauth/token` (`application/x-www-form-urlencoded`, `grant_type=client_credentials`) → **HTTP `200`**, `token_type: "Bearer"`, `expires_in: 31104000` (360 days).
   - `POST https://forever.warcraftlogs.com/oauth/token` (same payload) → **HTTP `200`**, `token_type: "Bearer"`, `expires_in: 31104000`.
   - Both tokens authenticate identically against `https://forever.warcraftlogs.com/api/v2/client` (passing OAuth verification and reaching the exact same application-level opt-in check). `src/services/wcl.ts` line 105 (`TOKEN_URL = 'https://www.warcraftlogs.com/oauth/token'`) does **not** need a separate OAuth client or new credentials, though deriving or keeping `www.warcraftlogs.com/oauth/token` both work identically.
2. **Mandatory one-time manual prerequisite — opt into new API rate limits:**
   Both the `www`-minted and `forever`-minted Bearer tokens received:
   ```json
   HTTP 401
   {"status":401,"error":"To use the WoW Forever API, the API key must be opted into the new API rate limits. See https://forever.warcraftlogs.com/profile for opt-in."}
   ```
   This applies to every GraphQL query on `forever.warcraftlogs.com/api/v2/client`, including `__schema` introspection and `rateLimitData`.
   - **Operational note:** Opting the shared API key in activates the Application Points (`3,600/hr`) + Database Points (`250/hr`) limits on that key. For this repo's usage pattern (disk-cached 7d reports/events at 0 DB points; 1h-cached `characterRankings` at ~1 DB point/page), `250` DB points/hr is well within headroom even if the opt-in applies across both `classic.warcraftlogs.com` (remaining SoO weeks) and `forever.warcraftlogs.com`. If Sean wants zero risk to SoO during the transition, creating a second WCL API client for `forever` and opting only that key in is also an option.
3. **Current error handling gap in `src/services/wcl.ts`:**
   In `WCLService._request()` (lines 418–421), HTTP `401` falls into the generic `!res.ok` branch and throws `GRAPHQL_ERROR` with `HTTP 401: ...` (no actionable `hint` and no `NOT_AUTHENTICATED` code). Adding an explicit `res.status === 401` check will surface the opt-in URL cleanly to CLI users and the WCL Explorer agent.

**Sources**
- Live OAuth & GraphQL probe against `https://www.warcraftlogs.com/oauth/token`, `https://forever.warcraftlogs.com/oauth/token`, and `https://forever.warcraftlogs.com/api/v2/client` (2026-12-16).
- Official Warcraft Logs API docs: `https://www.warcraftlogs.com/api/docs`.
- `src/services/wcl.ts` lines 105, 260–313, 418–421.

---

## 6. Practical Code-Change Recommendations

Ranked by priority for bringing `wow:forever` logs online cleanly:

| Priority | File & Location | Change Needed | Why |
|---|---|---|---|
| **P0 (Manual)** | `https://forever.warcraftlogs.com/profile` | Opt the WCL API key into the new API rate limits (or mint a dedicated Forever client key and opt it in). | Unblocks HTTP `401` on `forever.warcraftlogs.com/api/v2/client`. Once done, re-run `ENCOUNTER_LOOKUP_QUERY` to snapshot exact zone `3001`–`3003` encounter IDs. |
| **P0 (Code)** | `src/services/wcl.ts:109-115`<br>`src/cli.ts:12,46`<br>`.env.example:21-22` | Add `forever: 'https://forever.warcraftlogs.com'` to `INSTANCE_HOSTS` and `'forever'` to `INSTANCE_CHOICES` / CLI help / `.env.example`. | Required to target `forever.warcraftlogs.com/api/v2/client` via `--instance forever` or `WCL_INSTANCE=forever`. |
| **P0 (Code)** | `src/services/wcl.ts:138-146,758-759`<br>`src/index.ts:206` | Parameterize the assignable cooldown spell table instead of hardcoding `src/data/mop_skills.json` (e.g., load `forever_skills.json` when `instance === 'forever'`, or accept spell map via `WCLServiceOptions`). | Without a Forever spell table, `getCommunityPulls` filters friendly casts against MoP spell IDs and silently drops Forever raid cooldowns. |
| **P1 (Code)** | `src/services/wcl.ts:117,344-367,418-421` | 1. Extend `RATE_LIMIT_FIELD`, `RateLimit`, `_trackRateLimit`, and `_checkQuota` to track `databasePointsSpentThisHour` and `databaseLimitPerHour`.<br>2. Handle `res.status === 401` with `WCLServiceError('NOT_AUTHENTICATED', ...)` preserving the opt-in URL hint. | Prevents silent `Database Points` exhaustion during `getCommunityPulls` (`characterRankings` = `[Database Points]`, `250/hr`) and gives clear diagnostics on 401. |
| **P1 (Code)** | `src/agents/wcl-explorer.ts:22,59` | Replace hardcoded `classic.warcraftlogs.com — Mists of Pandaria Classic` in tool/system prompts with the active `WCL_INSTANCE` host/description. | Ensures the WCL Explorer agent knows which game flavor and encounter ID space it is querying. |
| **P2 (Enhancement)** | `src/services/wcl.ts:173-186,555-642` | Add `bossPercentage fightPercentage lastPhase phaseTransitions { id startTime }` to `fights` and `phases { encounterID separatesWipes phases { id name isIntermission } }` to `REPORT_PROBE_QUERY` (0 extra API points). | Gives phase markers and HP thresholds directly from WCL for bootstrapping Forever tier event vocabularies without a WeakAura sheet lookup table. |

### Does existing code work as-is?

**No** — three minimal blockers prevent existing code from working out of the box for `wow:forever`:
1. **`forever` is missing from `INSTANCE_HOSTS` / `INSTANCE_CHOICES`**, so `WCL_INSTANCE=forever` throws `BAD_INPUT`.
2. **Our API key gets HTTP `401`** from `forever.warcraftlogs.com/api/v2/client` until opted into the new rate limits at `https://forever.warcraftlogs.com/profile`.
3. **`getCommunityPulls` hardcodes `src/data/mop_skills.json`**, so even after (1) and (2), friendly cooldown extraction on Forever raids will silently miss Forever-era spells until a Forever spell table is wired in.

Once those three items are addressed (plus Database Point tracking for safety), the entire WCL v2 analysis lane (`getEncounterEvents`, `_resolveEncounterId`, `getCommunityPulls`, and `WCLExplorer`) carries over cleanly to `wow:forever`.
