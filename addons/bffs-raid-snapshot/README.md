# BFFS Raid Snapshot (WoW: Forever Addon)

Lightweight, **strictly out-of-combat (OOC)** WoW: Forever addon that captures pre-pull raid consumables, helpful auras, permanent gear enchants, and (opt-in) self-reported weapon imbues & bag counts on `READY_CHECK` and pull transitions, paired with a SavedVariables importer (`scripts/import-addon-snapshots.mjs`).

> **Scope boundary (Midnight / Forever `16001+`):** This addon **never** reads `COMBAT_LOG_EVENT_UNFILTERED` (CLEU) and **never** calls restricted aura, inspect, or addon-chat APIs in combat. **Warcraft Logs (`forever.warcraftlogs.com`) remains the canonical source of truth** for in-combat logs, parses, deaths, debuff uptime, and potion/rune casts.

---

## 1. Installation

Copy this folder into your WoW: Forever `_forever_` client directory so the folder name matches the `.toc` filename (`BFFSRaidSnapshot`):

- **Windows:**
  ```text
  C:\Program Files (x86)\World of Warcraft\_forever_\Interface\AddOns\BFFSRaidSnapshot\
    ├── BFFSRaidSnapshot.toc
    └── BFFSRaidSnapshot.lua
  ```
- **Linux (Wine / Lutris / Steam):**
  ```text
  <prefix>/drive_c/Program Files (x86)/World of Warcraft/_forever_/Interface/AddOns/BFFSRaidSnapshot/
    ├── BFFSRaidSnapshot.toc
    └── BFFSRaidSnapshot.lua
  ```

The TOC targets **WoW: Forever** (`## Interface: 16001, 16002`). Do **not** add `## AllowLoadGameType: camelot` — on some Forever builds it hides the addon from the AddOns list entirely.

### Who needs it installed?

| Deployment | What you get |
|---|---|
| **Single officer** (minimum viable) | Full raid helpful auras (flasks, elixirs, stat food), throttled OOC spec & permanent gear enchants, and the officer's own weapon imbues & bag counts. Other raiders' weapon imbues are recorded as `unreported` (never falsely flagged). |
| **Optional guild-wide install** | Raiders automatically broadcast their own OOC `C_Item.GetWeaponEnchantInfo` (oils/stones/poisons) and tracked bag counts over `CHAT_MSG_ADDON` (`BFFSSNAP`) during ready checks and OOC polling. |

---

## 2. Raid-Night Workflow

Once installed, the addon runs automatically while you are in a raid group out of combat:

1. **Ready Check (`READY_CHECK` / `READY_CHECK_CONFIRM` / `READY_CHECK_FINISHED`)** — Primary trigger. Captures a full OOC snapshot of all raid members' helpful auras, cached inspects, and addon peer reports, plus ready-check confirmations.
2. **Periodic OOC Poll (every 4s while in raid & unrestricted)** — Keeps a fresh OOC snapshot warm, advances the throttled `NotifyInspect` queue (`1.25s` interval), and rebroadcasts self weapon imbues out of combat.
3. **Pull Transition (`ADDON_RESTRICTION_STATE_CHANGED` `Combat`/`Encounter` `Activating`, `PLAYER_REGEN_DISABLED`, `ENCOUNTER_START`)** — Freezes and commits the freshest cached OOC snapshot with `encounterId`, `encounterName`, `groupSize`, and `snapshotAgeSec`. Performs **zero** restricted API reads during combat.

### Slash Commands

| Command | Action |
|---|---|
| `/bffs snap` | Capture and store an immediate OOC snapshot (refuses in combat/encounter lockdown). |
| `/bffs status` | Print version, stored snapshot count, restriction state, inspect queue progress, and peer count. |
| `/bffs clear [YYYY-MM-DD]` | Clear all stored snapshots, or only snapshots matching one raid night. |
| `/bffs export` | Open a copyable JSON popup of `BFFSRaidSnapshotDB` (Ctrl+C fallback). |

---

## 3. Exporting & Importing SavedVariables

WoW writes `BFFSRaidSnapshotDB` on `/reload` or logout to:

```text
<WoW>/_forever_/WTF/Account/<ACCOUNT>/SavedVariables/BFFSRaidSnapshot.lua
```

> **WoW: Forever `16001` cold-restart caveat:** Current `16001` builds have a known client bug where `SavedVariables` can be lost or rolled back on cold restarts. Copy or import `BFFSRaidSnapshot.lua` **right after logging out** (before relaunching the client), or use `/bffs export` in-game after raid to copy the JSON directly to a file.

### Run the importer

```bash
# Import from an explicit SavedVariables Lua file (or a saved `/bffs export` JSON file)
node scripts/import-addon-snapshots.mjs --file "/path/to/_forever_/WTF/Account/<ACCOUNT>/SavedVariables/BFFSRaidSnapshot.lua"

# Or auto-locate from WoW directory + account name
node scripts/import-addon-snapshots.mjs --wow-dir "/mnt/c/Program Files (x86)/World of Warcraft" --account MYACCOUNT

# Filter to a single raid night
node scripts/import-addon-snapshots.mjs --file BFFSRaidSnapshot.lua --night 2026-12-28

# Enrich addon players with authoritative WCL spec/role from a specific night's JSONL
# (auto-checks .cache/cli/snapshots/<raidNight>.jsonl by default; pass --no-wcl-enrich to disable)
node scripts/import-addon-snapshots.mjs --file BFFSRaidSnapshot.lua --wcl-snapshots .cache/cli/snapshots/2026-12-29.jsonl

# Verify parser, talent/WCL spec resolution, and policy rules against the bundled fixture
node scripts/import-addon-snapshots.mjs --self-check
```

### Output & Policy Evaluation

- **Normalized JSON:** Written to `.cache/cli/addon-snapshots/<raidNight>.json` (override with `--out-dir`).
- **Pre-pull policy report:** Printed to stdout per snapshot, reusing `src/data/forever-consumables-policy.json` when present (or via `--policy <path>`) and falling back to `src/data/forever-standards.json` + `src/data/forever-policy.json`:
  - **Enforced pre-pull checks:** Tank Flask (or policy-required flask), Elixirs, Stat Food (`1243969 Well Fed XP Boost` is explicitly excluded), and Weapon Imbues (only when `reported = true`).
  - **Informational only (T29 #119):** Potions and Resource Recovery items (Demonic/Dark Runes, Thistle Tea, Healthstones) carried in bags are displayed for visibility only and **never** counted as violations.
  - **Secret / partial safety:** Any player whose auras hit a Midnight/Forever secret-value boundary (`aurasPartial = true`) is marked `[PARTIAL]` with zero false missing-consumable flags.
  - **Spec & role resolution (T32):** WoW: Forever's `GetInspectSpecialization` / `GetSpecializationInfo` return class names (`Paladin`, `Druid`, `Warrior`, etc.) instead of spec names. The addon rejects class-only names and falls back to `GetTalentTabInfo` + `C_Traits` node capture (`talentNodes` / `talentTabs` + `rawSpecId`). The importer further resolves specs via the Forever talent-node seed and optional WCL snapshot enrichment (`--wcl-snapshots <path>` or auto `.cache/cli/snapshots/<raidNight>.jsonl`, matching exact name then class-filtered first token). Any unresolved or ambiguous player is explicitly flagged `[UNRESOLVED]` (`role: unknown`) rather than silently defaulting to `dps`.
  - **Inspect queue lag vs `partial`:** Out-of-range / offline `CanInspect` failures back off exponentially (30s–120s, capped retries) instead of churning the queue. Queue lag is recorded separately as informational metadata (`inspectQueuePending`, `inspectPendingCount`, `inspectUnreachableCount`); `snapshot.partial` is only set for real data gaps (`aurasPartial`, `secret_unit_name`, or players attempted in-range who still lack cached inspect data).

---

## 4. Known Limitations

- **No in-combat tracking:** Midnight / Forever secret-value restrictions block in-combat aura, CLEU, and addon-chat reads. Use the weekly WCL pipeline (`npm run cli -- discover` → `extract` → `improve`) for in-combat analysis.
- **Weapon imbues are player-only in WoW:** Without the optional guild-wide addon install, other raiders' oils/stones/poisons are marked `unreported` (WCL `CombatantInfo` still captures temporary enchants post-raid).
- **Inspect throttling & Forever spec APIs:** `NotifyInspect` is server-throttled (`1.25s` per player) and Forever's inspect specialization IDs are class-level constants. Joining the raid ~30 seconds before the first ready check lets OOC talent/gear inspects populate; running the importer alongside `.cache/cli/snapshots/<raidNight>.jsonl` provides authoritative WCL spec/role enrichment for any uninspected or legacy v0.1.0 snapshots.
