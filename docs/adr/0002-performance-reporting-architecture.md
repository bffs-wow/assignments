# Performance reporting architecture

Raider performance/preparedness reporting for WoW Forever (approved by Sean,
2026-12-16; measured against live BFFs reports in T7 prototype).

## Decision

A single pipeline: **discovery → per-fight extraction → derived snapshots →
improvement points → Google Sheet projection**.

1. **Discovery by known-raider character union.** Keep a curated `raiders.json`
   (high-attendance character ids). For each, poll
   `characterData.character(id) { recentReports { data { code … } } }`; union
   the report codes; pull `report { fights }` and group by per-fight
   `encounterID` (never `report.zone` — multi-zone nights report only one zone),
   by night and split. Pick the most complete report(s) per boss (max pulls,
   covering all splits); dedupe mirrors by roster Jaccard ≥ 0.65 + fight overlap
   so parallel 20m/10m splits both survive. No guild-reports-list API query
   exists; character polling is the route. Manual `--report <code>` override.
2. **Extraction from report events, not per-character rankings.** For selected
   fights: `events(CombatantInfo)` returns ALL players' gear/enchants in one
   query, `Casts` → consumables/casts, `Buffs`/`Debuffs` → uptime,
   `Deaths`/`DamageTaken` → mechanics, rankings → parse %. Avoid
   `characterRankings(includeCombatantInfo)` (~1 DB pt per character per boss —
   ~200 of the 250/hr cap for a 25×8 night). Measured (T7): 3 seed characters +
   16 report summaries = 21.6 app / 3 DB pts; one 20-man boss kill = 9 app /
   0 DB pts; weekly projected ~130 app (13% of 1000/hr) + 5 DB (2% of 250/hr).
   Cache raw WCL responses on disk (existing 7d cache pattern).
3. **History = our own derived snapshots.** Append an immutable per-(raid
   night, raider) snapshot of computed metrics + improvement flags + standards
   version to a local state store. Trends and sheet regeneration read snapshots;
   WCL history is never re-iterated except for an optional one-time backfill.
4. **Standards layer.** Versioned `forever-standards.json` from the per-spec
   research (R4, docs/research/r4-forever-consumable-standards.md): no gems in
   Forever; new Neck/Off-Hand enchanted slots; Armor Kits valid; cost tiers
   (minimum / good / luxury); refresh on phase launch or economy hotfixes.
   Improvement points = fixable flag checks against these standards plus
   class/spec-normalized performance and mechanics.
5. **Output.** Google Sheet projection: per-raider card (fixable points) +
   officer roll-up. No permissioned views; optional link from the loot site
   raider page. The future assignments sheet consumes the same report layer.

## Considered options

- **Per-character `characterRankings(includeCombatantInfo)` extraction**:
  neat per-raider, but Database-Points cost scales characters × bosses
  (~200 of 250/hr per night) — rejected for extraction.
- **Guild-level report listing**: does not exist in the WCL v2 API —
  character-union polling + manual report override chosen.
- **Re-querying WCL for historical trends**: wasteful and rate-limit-bound —
  rejected in favor of append-only derived snapshots.

## Consequences

- Weekly post-raid scan (Weds/Fri after Tue/Thu raids) fits comfortably in
  the API budget; re-analysis and backfill are cheap because raw cache +
  snapshots are local.
- The canonical event vocabulary for Forever comes from the same extraction
  layer; no WeakAura import-box dependency.
- `raiders.json` is a maintained artifact — its coverage directly determines
  discovery completeness; expand via RaidHelper signups.
