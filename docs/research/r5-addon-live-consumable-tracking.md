# R5 — Addon API Feasibility for Live Raid Consumable Tracking (`wow:forever` / Midnight)

- **Ticket:** [bffs-wow/assignments#121](https://github.com/bffs-wow/assignments/issues/121) (R5)
- **Builds on:** [`r1-wow-forever-addon-policy.md`](./r1-wow-forever-addon-policy.md) (R1) · [`r2-wow-forever-wcl-api.md`](./r2-wow-forever-wcl-api.md) (R2)
- **Date:** 2026-12-27
- **Client Baseline Verified Against:** Blizzard `Gethe/wow-ui-source` **`forever` branch** (`Blizzard_APIDocumentationGenerated`, WoW: Forever `1.60.x`, TOC interface `16001` / `16002`) and **Method Raid Tools (MRT) v5355** (`2026-12-22`, `curseforge-mirror/method-raid-tools` release `v2026.12.27.12.24`).

---

## Executive Verdict (Go / No-Go)

| Goal | Verdict | Primary-Source Reason |
|---|---|---|
| **Single-officer addon tracking other raiders' IN-COMBAT consumable casts** (potions, runes, healthstones, Thistle Tea) | **NO-GO** | `COMBAT_LOG_EVENT_UNFILTERED` is restricted (`C_CombatLogSecure` is `SecureOnly`); `UNIT_SPELLCAST_SUCCEEDED` is secret for non-player/non-pet units (`SecretWhenUnitSpellCastRestricted`); `C_UnitAuras` is secret during Combat/Encounter; `SendAddonMessage` is locked down in encounters (`SecretInChatMessagingLockdown`). MRT v5355 hard-disables both `ExCD2` and `RaidCheck` in-combat potion/HS tracking on Forever (`MRT.isMN = true`). **Keep WCL (`LoggingCombat(true)`) as the canonical source for raid-wide in-combat casts.** |
| **Officer-only addon capturing OUT-OF-COMBAT pre-pull raid snapshots** (Flasks, Elixirs, Food, Raid Buffs, roster/roles, permanent gear enchants, specs) | **GO** | `SecretWhenUnitAuraRestricted` applies to `Combat`, `Encounter`, `ChallengeMode`, and `PvPMatch` — **not** `Map`. Between pulls inside raids, `C_UnitAuras.GetAuraDataByIndex("raid"..i, idx, "HELPFUL")` and throttled `NotifyInspect` remain readable (proven live in `MRT/RaidCheck.lua` and `MRT/Inspect.lua` v5355-Forever). |
| **Guild-installed lightweight addon filling WCL gaps** (temporary weapon imbues like Rogue poisons / Warlock Major Spellstone / Oils / Sharpening Stones, bag consumable stock, and self-reported per-pull consumption) | **CONDITIONAL GO** | `GetWeaponEnchantInfo()` / `C_Item.GetWeaponEnchantInfo(weaponSlot)` and `C_Item.GetItemCount()` are **self-only (`"player"`)** and non-secret out-of-combat. Each raider's client can read their own imbues + bag counts out-of-combat and transmit via `C_ChatInfo.SendAddonMessage` on `READY_CHECK` / post-`ENCOUNTER_END` (outside chat lockdown). Bonus: `"player"` `UNIT_SPELLCAST_SUCCEEDED` is exempt from `SecretWhenUnitSpellCastRestricted`, and OOC pre/post bag-count deltas (`before - after`) provide a 100% secret-proof consumption count. Requires guild-wide addon install for complete coverage. |

**Bottom-line recommendation:** **Keep Warcraft Logs (`forever.warcraftlogs.com`) as the primary source of truth** for damage/HPS parses, deaths, mechanics, and raid-wide in-combat potion/rune/healthstone/explosive casts. **Build an optional, minimal (~250 LOC) companion addon** only if officers want: (1) live pre-pull ready-check consumable enforcement + automated `LoggingCombat(true)`, and/or (2) guild-installed out-of-combat imbue reporting (Rogue poisons / Warlock Major Spellstone / oils) and pre-pull aura snapshots merged into `snapshots/<YYYY-MM-DD>.jsonl` as supplemental provenance.

---

## 1. Midnight / `wow:forever` (`16001`) Addon API Restrictions

WoW: Forever (`1.60.x`, interface `16001` / `16002`) runs the **Midnight (12.0+)** client codebase and restriction engine — confirmed both by Blizzard's extracted `forever` API definitions (`Gethe/wow-ui-source`, branch `forever`) and by MRT v5355 (`MRT/core.lua:45-48`, which sets `MRT.isMN = true` and `MRT.isFE = true` whenever `16000 <= clientVersion < 20000`).

### 1.1 The Secret-Value Engine (`AddOnRestrictionType` & Predicates)

Blizzard's `RestrictedActionsConstantsDocumentation.lua` (on `Gethe/wow-ui-source/forever`) defines six discrete restriction scopes (`Enum.AddOnRestrictionType`):
- `Combat` — player is actively affecting combat
- `Encounter` — player is actively participating in an instance encounter
- `ChallengeMode` — active incomplete Mythic+/Challenge Mode
- `PvPMatch` — active incomplete PvP match
- `Map` — player is on an addon-restricted map (dungeon/raid)
- `Chat` — addon chat communications are locked down

State transitions fire `ADDON_RESTRICTION_STATE_CHANGED(type, state)` with `state` ∈ `{Inactive, Activating, Active}` (`RestrictedActionsDocumentation.lua`). Critically, `Activating` fires **before** the restriction is enforced, giving addons a deterministic hook right as restrictions turn on or off. Addons check live state with `C_RestrictedActions.IsAddOnRestrictionActive(type)`, `C_ChatInfo.InChatMessagingLockdown()`, `issecretvalue(v)`, and `canaccessvalue(v)`.

Secret values are opaque Lua objects: passing them to Blizzard display widgets (status bars, `C_CurveUtil`, `C_DurationUtil`) is permitted, but reading, comparing, indexing, or serializing them to `SavedVariables` or `SendAddonMessage` (`SecretArguments = "NotAllowed"`) throws a Lua protection error.

### 1.2 API-by-API Matrix (Verified from `Gethe/wow-ui-source/forever`)

| API / Event | Restriction Predicate (`forever` branch) | Out of Combat (in Raid) | In Combat / Active Encounter | Source File (`Blizzard_APIDocumentationGenerated/`) |
|---|---|---|---|---|
| `C_UnitAuras.GetAuraDataByIndex`, `GetBuffDataByIndex`, `GetDebuffDataByIndex`, `GetPlayerAuraBySpellID`, `GetUnitAuras` | `SecretWhenUnitAuraRestricted = true` (`GetUnitAuras`: `ConditionalSecretContents = true`) | **Readable** for all `raid1..raidN` (`spellId`, `name`, `expirationTime`, `duration`, `applications`). `Map` is *not* in this predicate. | **Secret** (combat/encounter restriction active; only spells flagged `NeverSecret` by Blizzard remain readable). | `UnitAuraDocumentation.lua`, `SecretPredicatesDocumentation.lua:80-83` |
| `UNIT_AURA` event | `SecretWhenAurasRestricted = true` | **Readable** (`unitTarget`, `updateInfo`). | **Secret** during combat/encounter. | `UnitAuraDocumentation.lua`, `SecretPredicatesDocumentation.lua:85-88` |
| `COMBAT_LOG_EVENT_UNFILTERED` / `CombatLogGetCurrentEventInfo` | `HasRestrictions = true`; `C_CombatLogSecure` is **`Environment = "SecureOnly"`** | **Blocked / Restricted** for addon (tainted) code (`C_CombatLog.IsCombatLogRestricted()`). | **Blocked / Inaccessible** to addons. `COMBAT_LOG_MESSAGE` delivers only `"A preformatted combat log message protected by a \|K string wrapper."` | `CombatLogDocumentation.lua:69-76,129-136`, `CombatLogSecureDocumentation.lua:1-52,127-139` |
| `UNIT_SPELLCAST_SUCCEEDED` / `UNIT_SPELLCAST_START` / `UnitCastingInfo` | `SecretWhenUnitSpellCastRestricted = true` (`castBarID` is `NeverSecret`) | **Player/pet:** Readable. **Other units (`raid1..N`):** Secret unless spell is flagged `NeverSecret`. | **Player/pet (`"player"`, `"pet"`):** **Readable** (unless a specific spell is flagged `AlwaysSecret` server-side). **Other raid members:** **Secret.** | `UnitDocumentation.lua`, `SecretPredicatesDocumentation.lua:115-118` |
| `C_Spell.GetSpellCooldown`, `C_Spell.GetSpellCharges` | `SecretWhenCooldownsRestricted = true` | **Readable** on `"player"`. | **Secret** during combat/encounter (except `NeverSecret` spells). | `SpellDocumentation.lua`, `SecretPredicatesDocumentation.lua:90-93` |
| `C_Item.GetItemCooldown`, `C_Container.GetContainerItemCooldown` | `SecretArguments = "AllowedWhenUntainted"` (no `SecretWhen*` return predicate in docs) | **Readable** on `"player"` bags/items. | **Readable** on `"player"` (note: verify against live 16001 hotfixes if any specific potion cooldown is flagged secret). | `ItemDocumentation.lua`, `ContainerDocumentation.lua` |
| `C_Item.GetItemCount`, `C_Container.GetContainerItemInfo` / `GetContainerItemID` | `SecretArguments = "AllowedWhenUntainted"` (no secret return predicate) | **Readable** on `"player"` bags only. | **Readable** on `"player"` bags only (cannot inspect other raiders' bags). | `ItemDocumentation.lua`, `ContainerDocumentation.lua` |
| `C_Item.GetWeaponEnchantInfo(weaponSlot)` & legacy `GetWeaponEnchantInfo()` | `SecretArguments = "AllowedWhenUntainted"` (returns `WeaponEnchantInfo`: `hasEnchant`, `enchantType`, `timeLeft`, `charges`, `enchantID`, `enchantIconID`) | **Readable** on **`"player"` only** (MH & OH). | **Readable** on **`"player"` only** (self-only API — cannot query `"raid1"`). | `ItemDocumentation.lua`, `MRT/RaidCheck.lua:4186` |
| `GetRaidRosterInfo`, `GetNumGroupMembers`, `IsInRaid`, `UnitName`, `UnitClass`, `UnitGUID` | `SecretWhenUnitIdentityRestricted` / `SecretWhenUnitNameIdentityRestricted` — **explicitly exempts player-controlled & party/raid units** | **Readable** for all raid members. | **Readable** for party/raid members (`SecretPredicatesDocumentation.lua:130-138` exempts party/raid allies; non-allies / compound tokens like `boss1target` are secret). | `UnitDocumentation.lua`, `PartyInfoDocumentation.lua`, `SecretPredicatesDocumentation.lua:130-138` |
| `NotifyInspect` / `INSPECT_READY` / `GetInventoryItemLink` / `GetInspectSpecialization` | `GetInspectSpecialization`: `SecretWhenUnitIdentityRestricted` (allies exempt); `NotifyInspect` subject to server rate throttling (~1–1.5s/unit) & combat lockdown | **Readable** out of combat (~20–30s to cycle a 20-man raid). Returns permanent enchants + item links + spec; **does NOT expose temporary weapon imbues** (poisons/oils/stones) on other players reliably. | **Unreliable / throttled / blocked** in combat (`MRT/Inspect.lua:232` gates on `not InCombatLockdown()`). | `PaperDollInfoDocumentation.lua`, `SpecializationInfoDocumentation.lua`, `MRT/Inspect.lua:232-240,895-962` |
| `C_ChatInfo.SendAddonMessage` / `CHAT_MSG_ADDON` | `SendAddonMessage`: `SecretArguments = "NotAllowed"`; chat lockdown via `SecretInChatMessagingLockdown` & `C_ChatInfo.InChatMessagingLockdown()` | **Allowed** between guild/raid members (`RAID` / `PARTY` channel) out of combat between pulls. | **Locked down** during active encounters on raid maps (`SecretPredicatesDocumentation.lua:65-68`, `MRT/MarksBar.lua:530`). | `ChatInfoDocumentation.lua`, `SecretPredicatesDocumentation.lua:65-68` |

---

## 2. Pre-Pull Out-of-Combat Snapshot Viability

### Timing Hook Choice (`READY_CHECK` / Pre-Pull vs `PLAYER_REGEN_DISABLED` / `ENCOUNTER_START`)

- **Do NOT wait until `ENCOUNTER_START` to read raid auras!** By the time `ENCOUNTER_START` fires, `AddOnRestrictionType.Encounter` is active and `C_UnitAuras` returns secret values.
- **Best capture hooks:**
  1. **`READY_CHECK`** (and periodic out-of-combat polling every 3–5s while in a raid instance, plus manual `/bffs snap` or DBM/BigWigs pull-timer start) — guaranteed out-of-combat, `not C_RestrictedActions.IsAddOnRestrictionActive(Enum.AddOnRestrictionType.Combat)` and `not C_InstanceEncounter.IsEncounterInProgress()`.
  2. **`ADDON_RESTRICTION_STATE_CHANGED`** when `type == Combat or Encounter` and `state == Enum.AddOnRestrictionState.Activating` — Blizzard's docs explicitly guarantee `Activating` is dispatched *before* the restriction is enforced (`RestrictedActionsConstantsDocumentation.lua`), making it the last possible clean pre-pull snapshot moment (fall back to the most recent cached OOC snapshot if any field still tests `issecretvalue(v)`).
  3. **`PLAYER_REGEN_DISABLED`** — treat as a fallback/freeze trigger (commit the freshest non-secret OOC snapshot taken within the last few seconds as the pull's pre-pull baseline, tagged with `ENCOUNTER_START`'s `(encounterID, encounterName, difficultyID, groupSize)`).

### What Can vs. Cannot Be Captured Pre-Pull

| Data Category | Officer-Only Addon | Guild-Installed Addon (Raiders Run It Too) | Notes |
|---|---|---|---|
| **Flask / Elixirs / Food / Blasted Lands / Alcohol / Raid Buffs** (all 20 raiders) | **YES (100%)** | **YES (100%)** | `C_UnitAuras.GetAuraDataByIndex("raid"..i, idx, "HELPFUL")` OOC, guarding with `if not issecretvalue(aura.spellId)`. Captures exact `spellId`, `name`, `duration`, `expirationTime` (so we even know if a flask has <5 min remaining!). |
| **Permanent Gear Enchants & Specs** (all 20 raiders) | **YES (throttled OOC)** | **YES (instant self-report)** | Officer-only cycles `NotifyInspect("raid"..i)` ~1 unit / 1.5s (~30s for 20-man) OOC; guild-installed avoids inspect queue latency completely. |
| **Temporary Weapon Imbues** (Rogue Poisons, Warlock Major Spellstone/Firestone, Wizard Oil, Sharpening Stones) | **NO** | **YES (100%)** | `C_Item.GetWeaponEnchantInfo` / `GetWeaponEnchantInfo()` is `"player"`-only. Inspected `GetInventoryItemLink("raid"..i, 16)` carries permanent enchant IDs, not temporary imbues. With guild install, each raider calls `GetWeaponEnchantInfo()` OOC and sends MH/OH `enchantID`, `timeLeft`, `charges` via `SendAddonMessage` on `READY_CHECK` / pull timer. |
| **Bag Consumable Stock** (e.g., how many Major Mana Potions / Demonic Runes / Stoneshields a raider brought) | **NO** | **YES (100%)** | `C_Item.GetItemCount(itemId)` is `"player"`-only; guild-installed raiders can report pre-raid/pre-pull stock OOC. |

---

## 3. In-Combat Event Viability for Consumables

1. **Raid-wide observation from one client is blocked by design:**
   - `COMBAT_LOG_EVENT_UNFILTERED` is dead for addons (`C_CombatLogSecure` is `SecureOnly`).
   - `UNIT_SPELLCAST_SUCCEEDED` for `raid1..raid20` produces secret values (`SecretWhenUnitSpellCastRestricted = true`).
   - `C_UnitAuras` and `UNIT_AURA` produce secret values during combat/encounters (`SecretWhenUnitAuraRestricted = true`).
   - `C_ChatInfo.SendAddonMessage` is locked down during encounters (`SecretInChatMessagingLockdown`) and rejects secret arguments (`SecretArguments = "NotAllowed"`).
2. **Self-only (`"player"`) tracking in combat IS technically possible (with guild-wide install):**
   - `SecretPredicatesDocumentation.lua:115-118` explicitly exempts `"player"` and `"pet"` from `SecretWhenUnitSpellCastRestricted`: a raider's own client receiving `UNIT_SPELLCAST_SUCCEEDED("player", castGUID, spellID)` can record timestamped local casts into memory (`if not issecretvalue(spellID)`) and **flush a compact summary via `SendAddonMessage` AFTER `ENCOUNTER_END` + `PLAYER_REGEN_ENABLED`** (once `not C_ChatInfo.InChatMessagingLockdown()`).
   - **Secret-proof fallback (zero in-combat API dependency):** Snapshot `C_Item.GetItemCount(itemId)` for tracked consumables right before pull (OOC) and again right after `ENCOUNTER_END` + `PLAYER_REGEN_ENABLED` (OOC). The delta `preCount - postCount` proves exact per-pull consumption (potions, runes, healthstones, Thistle Tea, explosives) using **100% out-of-combat APIs**, immune even if Blizzard ever flags a specific consumable spell `AlwaysSecret`!
3. **Blizzard-sanctioned raid-wide alternative already in production:**
   - **Native combat logging (`LoggingCombat(true)`)** writes full unredacted `COMBAT_LOG` + `COMBATANT_INFO` + `SPELL_CAST_SUCCESS` lines to `Logs/WoWCombatLog-*.txt` on disk for **post-fight** upload to Warcraft Logs (`forever.warcraftlogs.com`).
   - Our existing `src/performance/extract.ts` already extracts **100% of raid-wide in-combat potions, runes, healthstones, Thistle Tea, and explosives** from WCL `events(Casts, Friendlies)` — zero guild-wide addon install required!
   - *(Note: WCL's `CombatantInfo.gear[].temporaryEnchant` also already captures Wizard Oil, Mana Oil, Sharpening Stones, and Weightstones — as verified in T23/T26 where Fury Warriors showed 91.3% `Elemental Sharpening Stone`. The remaining gap WCL may miss or hide until after raid night is Rogue poisons / Warlock stones if unlogged on gear slots, plus real-time pre-pull warnings before pulling.)*

---

## 4. `wow:forever` TOC / Interface, Raid Loading & `SavedVariables`

1. **TOC Interface Number:**
   - WoW: Forever runs patch **`1.60.x`**, whose TOC interface number is **`16001`** (and **`16002`** for upcoming `1.60.2`, matching `MRT/MRT.toc:1`: `## Interface: 11509, 40402, 120107, 120200, 50504, 20506, 38002, 16001, 16002`).
   - `11509` is **Classic Era** (`1.15.9`), **not** WoW: Forever. Declaring only `11509` will flag the addon as out-of-date on Forever (`16001`) unless "Load out of date AddOns" is enabled.
   - Forever's internal game-type tag for conditional TOC lines is `camelot` (`## AllowLoadGameType: camelot`). For a Forever-only addon, `## Interface: 16001, 16002` is sufficient (with optional `## AllowLoadGameType: camelot`).
2. **Addon Loading in Raids:**
   - Addons are **fully allowed to load and run inside raid instances** on `wow:forever`. Only the Midnight combat/encounter/chat secret-value restrictions enforce what APIs return inside active combat/encounters (just as on Retail 12.x).
3. **`SavedVariables` Path & Operational Gotcha:**
   - Standard path on disk: `<WoW>/_forever_/WTF/Account/<ACCOUNT_NAME>/SavedVariables/<AddonName>.lua` (flushed by the client on `/reload`, logout, or clean exit).
   - **Known WoW: Forever 16001 Beta/Launch Bug (Forum reports, build `69913` / `16001`):** Multiple Forever players reported a client bug where `SavedVariables/*.lua` files *write* cleanly on `/reload`/exit, but fail to load back into `_G` on a **cold client restart** (`ADDON_LOADED` sees `nil`, causing naive `MyDB = MyDB or {}` initialization to overwrite prior history on the next exit).
   - **Required design mitigations:**
     1. Provide an **in-game `/bffs export` copyable text modal** (following `MRT/Functions.lua:1626` `Export2`) so officers can copy-paste a compact JSON/base64 raid dump immediately after raid night without relying solely on cold-restart persistence.
     2. Ingest the `WTF/.../SavedVariables/BFFSConsumables.lua` file immediately after raid logout (before the next cold client launch), or version/timestamp session tables so an empty launch never silently wipes prior exports on the host tool side.

---

## 5. Deep Dive: Method Raid Tools (MRT) v5355 Source Dissection

We downloaded and inspected the live **Method Raid Tools v5355** release (`2026-12-22`, mirrored at `github.com/curseforge-mirror/method-raid-tools/releases/tag/v2026.12.27.12.24`, `MRT5355.zip`). MRT is actively updated for **both** Midnight (`12.1` / `12.2`) and **WoW: Forever (`16001` / `16002`)** — its top changelog entries are literally `v.5355-Forever` (`Raid Check: added new missing flasks & elixirs`), `v.5350-Forever`, and `v.5335-Forever` (`MRT/Changelog.lua:4-22`).

### 5.1 How MRT Detects Midnight & WoW: Forever (`MRT/core.lua:33-81`)

```lua
-- MRT/core.lua:42-48, 79-81
if MRT.clientVersion < 16000 then
    MRT.isClassic = true
    MRT.T = "Classic"
elseif MRT.clientVersion < 20000 then
    MRT.isMN = true
    MRT.isFE = true
    MRT.T = "Forever"
...
elseif MRT.clientVersion >= 120000 then
    MRT.isMN = true
end
```

MRT treats WoW: Forever (`isFE`) identically to Retail Midnight (`isMN`) for **every** combat restriction guard.

### 5.2 Module-by-Module Survival Audit in MRT v5355

| MRT File | Status on Forever (`isMN` & `isFE`) | Exact Code Evidence (`MRT5355.zip`) |
|---|---|---|
| `MRT/core.lua` | **Adapted — CLEU globally skipped** | `L296-303`: `elseif MRT.isMN then --skip` inside `MRT.mod:RegisterEvents(...)` — prevents any module from registering `COMBAT_LOG_EVENT_UNFILTERED`. |
| `MRT/ExCD2.lua` (Raid Cooldowns) | **Hard-disabled** | `L33`: `ExRT:New("ExCD2", ExRT.L.cd2, ExRT.isMN and 2 or nil)`; `L4400`: `if ExRT.isMN then return end` in `Enable()`; `L4459`: `if ExRT.isMN then return end` in `ADDON_LOADED()`. |
| `MRT/RaidCheck.lua` (In-combat Potions & Healthstones) | **Hard-disabled** | `L1842-1854`: `function module.main:ENCOUNTER_START() if ExRT.isMN then return end ... module:RegisterEvents('COMBAT_LOG_EVENT_UNFILTERED')`. |
| `MRT/RaidCheck.lua` (Pre-pull Flasks, Elixirs, Food, Buffs) | **Active & updated for Forever (`v.5355-Forever`)** | `L76-80`: Forever-specific flask/elixir spell ID table (`1293740`–`1293743`, `1250889`–`1250989`); `L605-608, 691-694, 741-744, 854-857, 986-989, 1182-1185`: reads `C_UnitAuras.GetAuraDataByIndex(unit, i, "HELPFUL")` guarded by `elseif issecretvalue(auraData.spellId) then`! |
| `MRT/RaidCheck.lua` (Weapon Oils / Imbues & Kits) | **Disabled on `isFE` (legacy SL filter), uses self-read + `SendAddonMessage` on Retail** | `L3445-3456`: `SendConsumeData()` calls `OilCheck()` / `KitCheck()` / `DurabilityCheck()` on `"player"` and broadcasts via `ExRT.F.SendExMsgExt(..., "raidcheck", "DUR\t...\tOIL\t...")` on `READY_CHECK` (`L3482`). `L4186`: uses `GetWeaponEnchantInfo()` on `"player"` for its consumable bar; `L1812`: uses `C_TooltipInfo.GetInventoryItem("player", itemSlotID)` in `OilCheck()`, gated off by `if ExRT.isClassic or ExRT.isFE then return 0, 0 end` (`L1788`). |
| `MRT/Inspect.lua` & `MRT/InspectViewer.lua` | **Active (OOC inspect + secret guards)** | `Inspect.lua:232-240`: `NotifyInspect(name)` gated on `CanInspect` (and `not InCombatLockdown()` on classic); `L756, L1391`: guards `UnitName(arg)` with `issecretvalue()`; `L924, L946`: reads `GetInventoryItemLink` and `GetInspectSpecialization` on `INSPECT_READY`; `InspectViewer.lua:1439`: parses permanent `enchantID` from `item:(%d*):(%d*):`. |
| `MRT/BossWatcher.lua`, `Interrupts.lua`, `MarksSimple.lua`, `Coins.lua`, `WhoPulled.lua`, `WAChecker.lua` | **Disabled / Excluded** | Gated out in `MRT/MRT.toc:30,37,38,44,45,49` via `[AllowLoadGameType classic]` AND early `if ExRT.isMN then return end` at top of each file (`BossWatcher.lua:3`, `Interrupts.lua:3`, `Marks.lua:7`, `Pets.lua:3`, `WAChecker.lua:3`, `WhoPulled.lua:5`). |
| `MRT/MarksBar.lua` | **Adapted to SecureAction + Chat Lockdown check** | `L210`: uses `SecureActionButtonTemplate` on `isMN`; `L530`: `if ExRT.isMN and C_ChatInfo.InChatMessagingLockdown() then` guards chat sends. |
| `MRT/AutoLogging.lua` | **Active unchanged** | `L144, L205-210`: registers `ZONE_CHANGED_NEW_AREA` / `LOADING_SCREEN_DISABLED` and toggles `LoggingCombat(true)` inside raid zones — completely unaffected by Midnight restrictions. |
| `MRT/Note.lua`, `Timers.lua`, `Reminder.lua` | **Partial / Degraded** | `Note.lua:3170`: hides CLEU-triggered `{time:...,SCC:...}` syntax on `isMN`; `Timers.lua:793,861`: disables Time-to-Kill boss-HP math on `isMN`; `Reminder.lua:1993+`: flags CLEU/combat-log triggers `legacy = ExRT.isMN`. |

### 5.3 MRT `SavedVariables` & Import/Export Patterns Worth Reusing

- **Single root SavedVariable table (`MRT/MRT.toc:5`):** `## SavedVariables: VMRT`, initialized lazily on `ADDON_LOADED` (`MRT/core.lua:909-977`) with `VMRT.Addon.Version` schema versioning and per-character keys (`MRT.SDB.charKey = charName .. "-" .. realmKey`, `MRT/core.lua:86-91`).
- **Session log storage (`MRT/RaidAttendance.lua:52-101`):** Stores per-pull / per-kill raid snapshots keyed by raid/timestamp inside `VMRT.Attendance`.
- **Copyable Export Window + Compression (`MRT/Functions.lua:1578-1665`, `MRT/Profiles.lua:7`):** Uses `LibDeflate` (`CompressDeflate` + `EncodeForPrint`) or plain text inside a popup `EditBox` that auto-highlights on focus and auto-closes on `Ctrl+C` (`MRT/Functions.lua:1646-1659`) — ideal for a frictionless `/bffs export` workflow!

---

## 6. Recommended Minimal Addon Architecture & Pipeline Integration

### 6.1 Architectural Decision: Complement WCL, Don't Duplicate It

- **WCL remains canonical** for: boss kills/wipes, ilvl-bracket parses, deaths, avoidable mechanics, gear ilvl/permanent enchants, and **all raid-wide in-combat casts** (potions, runes, healthstones, Thistle Tea, explosives).
- **Minimal companion addon (`BFFSPrePull`, ~250–350 LOC Lua)** fills the **exact two things WCL cannot do**:
  1. **Live pre-pull officer readiness check** (before pulling!) + guaranteed `LoggingCombat(true)` auto-logging in Forever raid zones (`Hyjal Summit`, `Onyxia`, etc.).
  2. **Out-of-combat supplemental capture** exported to `SavedVariables` (`BFFSConsumablesDB`) and `/bffs export`:
     - Officer-side: exact pre-pull `C_UnitAuras` snapshot per raid member (including remaining flask/food/elixir durations) + roster/roles.
     - Optional guild-side client plugin (same addon installed by raiders): out-of-combat `C_Item.GetWeaponEnchantInfo` / `GetWeaponEnchantInfo()` (capturing **Rogue poisons, Warlock Major Spellstone/Firestone, Wizard Oil, Sharpening Stones**) + OOC bag consumable stock (`C_Item.GetItemCount`) + post-pull OOC bag-count delta (`prePullCount - postPullCount`) broadcast via `C_ChatInfo.SendAddonMessage("BFFSCONS", ...)` outside encounter lockdown!

### 6.2 TOC File (`BFFSPrePull.toc`)

```ini
## Interface: 16001, 16002
## Title: BFFS Pre-Pull Consumables
## Notes: Out-of-combat raid consumable & weapon imbue logger for BFFS (WoW: Forever)
## Author: BFFS
## Version: 0.1.0
## SavedVariables: BFFSConsumablesDB
## AllowLoadGameType: camelot

BFFSPrePull.lua
```

### 6.3 Event Lifecycle

1. **`ADDON_LOADED`**: Initialize `BFFSConsumablesDB` (guarded against wiping non-empty tables; store `schemaVersion = 1`). Register addon message prefix `C_ChatInfo.RegisterAddonMessagePrefix("BFFSCONS")`.
2. **`ZONE_CHANGED_NEW_AREA` / `PLAYER_ENTERING_WORLD`**: If `IsInInstance()` returns `instanceType == "raid"`, call `LoggingCombat(true)` so WCL always has full combat logs.
3. **`READY_CHECK` & periodic 5s OOC ticker (in raid, `not InCombatLockdown()` and `not C_InstanceEncounter.IsEncounterInProgress()`)**:
   - **Every client (self-telemetry):** Read own `GetWeaponEnchantInfo()` (MH/OH `enchantID`, `expirationMs`, `charges`) + `C_Item.GetItemCount(itemId)` for tracked consumables in `forever-consumables-policy.json`; if `not C_ChatInfo.InChatMessagingLockdown()`, send compact `"SELF\t<mhId>:<mhSec>\t<ohId>:<ohSec>\t<itemId>:<qty>,..."` to `"RAID"`.
   - **Officer/logger client:** Iterate `raid1..GetNumGroupMembers()`, read `GetRaidRosterInfo(i)` + `C_UnitAuras.GetAuraDataByIndex(unit, idx, "HELPFUL")` (skipping any entry where `issecretvalue(aura.spellId)`), merge received `SELF` imbue/bag packets, and keep the latest snapshot in memory (`latestOocSnapshot`).
4. **`ENCOUNTER_START(encounterID, encounterName, difficultyID, groupSize)`**:
   - Freeze `latestOocSnapshot` (captured seconds earlier while OOC!) into `activePull = { startedAt = time(), encounterID, encounterName, difficultyID, groupSize, prePull = latestOocSnapshot }`. Do **not** call secret combat APIs here.
   - *(Optional self-telemetry on each raider's client)*: record `UNIT_SPELLCAST_SUCCEEDED("player", ...)` into a local pull buffer if `not issecretvalue(spellID)`.
5. **`ENCOUNTER_END(encounterID, encounterName, difficultyID, groupSize, success)` → `PLAYER_REGEN_ENABLED`**:
   - Once `not InCombatLockdown()` and `not C_ChatInfo.InChatMessagingLockdown()`, each raider computes OOC bag deltas (`preCount - postCount` for potions/runes/Thistle Tea/explosives) + any non-secret self casts and sends `"POST\t<encounterID>\t<itemId>:<used>,..."` to `"RAID"`.
   - Officer commits the completed pull record into `BFFSConsumablesDB.nights[YYYY-MM-DD].pulls[#pulls + 1]`.
6. **Slash commands:**
   - `/bffs snap` — force immediate OOC raid snapshot & print missing-consumable summary locally.
   - `/bffs export [YYYY-MM-DD]` — open an auto-highlighted copyable modal (MRT `Export2` pattern) emitting compact JSON for immediate paste/import (immune to the 16001 cold-restart SavedVariables bug).
   - `/bffs clear [YYYY-MM-DD]` — prune old nights after ingestion.

### 6.4 `SavedVariables` Schema (`BFFSConsumablesDB`)

```lua
BFFSConsumablesDB = {
  schemaVersion = 1,
  addonVersion = "0.1.0",
  nights = {
    ["2026-12-27"] = {
      capturedBy = "OfficerName-Realm",
      zoneName = "Hyjal Summit",
      pulls = {
        {
          pullIndex = 1,
          encounterId = 3337,
          encounterName = "Bandalar, Summit Guardian",
          startedAt = 1798398000,   -- Unix epoch seconds (matches WCL fight startTime +/- 10s)
          endedAt = 1798398142,
          kill = true,
          snapshotAgeSec = 4,       -- seconds before ENCOUNTER_START that OOC snapshot ran
          raiders = {
            ["Rogueplayer"] = {
              class = "ROGUE",
              auras = {
                { id = 17538, remSec = 2840 },  -- Elixir of the Mongoose
                { id = 1249520, remSec = 1520 }, -- Well Fed
              },
              imbues = {                        -- populated if raider runs addon
                mh = { enchantId = 625, remSec = 1410, charges = 0 }, -- Instant Poison VI
                oh = { enchantId = 2643, remSec = 1380, charges = 0 }, -- Deadly Poison IV
              },
              bagDelta = {                      -- populated post-pull if raider runs addon
                [7676] = 1,                     -- Thistle Tea (1 used)
              },
            },
          },
        },
      },
    },
  },
}
```

### 6.5 Merging Into Our Existing Snapshot & Policy Pipeline

Our existing pipeline (`src/performance/snapshot-store.ts`, `src/performance/types.ts`, `src/performance/required-consumables-policy.ts`, `src/data/forever-consumables-policy.json`) requires **zero breaking schema changes** to accept addon data as an optional enrichment pass:
1. **Join key:** Match each addon pull to a WCL `RaiderNightSnapshot` (`<stateDir>/snapshots/<YYYY-MM-DD>.jsonl`) by `(raidNight, encounterId, |addon.startedAt - wcl.fightStartEpoch| <= 15s, normalizeRaiderKey(name))`.
2. **Additive enrichment (non-destructive, append-only):**
   - Add an optional `addonSupplement?: { source: 'bffs-addon'; snapshotAgeSec: number; weaponImbues?: Array<{ slot: 'MainHand' | 'OffHand'; enchantId: number; remainingSec: number }>; bagConsumableDeltas?: Record<number, number>; prePullAuras?: Array<{ abilityId: number; remainingSec: number }> }` field on `RaiderFacts` (or append a new `revision` via `appendSnapshots(..., { forceNewRevision: true })`).
   - When evaluating `src/data/forever-consumables-policy.json` (T25), WCL remains primary for flasks/elixirs/food/oils/stones/potions/runes, while `addonSupplement.weaponImbues` fills any WCL-blind temporary imbues (e.g., Rogue poisons or Warlock Major Spellstone/Firestone) and `bagConsumableDeltas` cross-checks Thistle Tea / rune / potion usage when raiders run the companion addon.
3. **Parser seam:** Either parse the `/bffs export` JSON directly (1-line `JSON.parse`) or parse `WTF/Account/.../SavedVariables/BFFSConsumables.lua` via a lightweight Node Lua-table parser (`npm run import-addon -- <path>`).

### 6.6 Prototype Verification Steps on Live `wow:forever` (`16001`)

Before building full pipeline ingestion, run a 10-minute live sanity check in a Forever raid:
1. Load a 50-line stub addon with `## Interface: 16001, 16002` inside Hyjal Summit / Onyxia.
2. Verify `C_UnitAuras.GetAuraDataByIndex("raid1", 1, "HELPFUL")` returns non-secret `spellId` out-of-combat and triggers `issecretvalue(spellId) == true` after `ENCOUNTER_START`.
3. Verify `GetWeaponEnchantInfo()` returns exact `mainHandEnchantID` / `offHandEnchantID` for a Rogue (Instant/Deadly Poison) and a Warlock (Major Spellstone/Firestone) on Forever `16001`.
4. Verify `UNIT_SPELLCAST_SUCCEEDED("player", ...)` on a Major Mana Potion / Thistle Tea during a boss pull returns `not issecretvalue(spellID)` (and confirm `C_Item.GetItemCount` pre/post delta matches).
5. Verify `SavedVariables` persistence across a cold client restart on the current Forever build (confirm whether Blizzard patched the 16001 cold-launch bug).

---

## 7. Legal / Terms of Service Sanity Check

**Compliant (Safe).** Under Blizzard's official **UI Add-On Development Policy** and EULA:
- Local data collection via standard Lua APIs and persistence to `SavedVariables` inside `WTF/` is Blizzard's officially sanctioned addon persistence mechanism (used by MRT, Details!, Raider.IO, SimulationCraft, etc.).
- Addon-to-addon communication via `C_ChatInfo.SendAddonMessage` within permitted channels/windows is officially supported and rate-limited by the client itself.
- **Compliance guardrails we must keep:**
  1. **100% free & open/un-obfuscated Lua source** (never monetize, paywall, or encrypt addon code; no in-game ads/donation prompts).
  2. **Read-only / observational only** — zero automated gameplay actions, zero protected-function bypasses, zero external memory reading or game-client injection.
  3. **Respect all Midnight secret-value and chat-lockdown boundaries** — never attempt to circumvent Blizzard's combat restrictions.

---

## Primary-Source Index

| # | Source | Type | Used For |
|---|---|---|---|
| 1 | `Gethe/wow-ui-source` (`forever` branch): `Interface/AddOns/Blizzard_APIDocumentationGenerated/SecretPredicatesDocumentation.lua` | Blizzard extracted client API docs (primary) | Exact definitions of `SecretWhenUnitAuraRestricted`, `SecretWhenAurasRestricted`, `SecretWhenUnitSpellCastRestricted`, `SecretWhenCooldownsRestricted`, `SecretWhenUnitIdentityRestricted`, `SecretInChatMessagingLockdown` |
| 2 | `Gethe/wow-ui-source` (`forever` branch): `CombatLogDocumentation.lua`, `CombatLogSecureDocumentation.lua` | Blizzard extracted client API docs (primary) | `C_CombatLogSecure` `Environment = "SecureOnly"`, `COMBAT_LOG_EVENT_UNFILTERED` `HasRestrictions = true`, `COMBAT_LOG_MESSAGE` `\|K` wrapper |
| 3 | `Gethe/wow-ui-source` (`forever` branch): `UnitAuraDocumentation.lua`, `UnitDocumentation.lua`, `SpellDocumentation.lua`, `ItemDocumentation.lua`, `ContainerDocumentation.lua`, `ChatInfoDocumentation.lua`, `PaperDollInfoDocumentation.lua`, `SpecializationInfoDocumentation.lua`, `TooltipInfoDocumentation.lua`, `RestrictedActionsDocumentation.lua`, `RestrictedActionsConstantsDocumentation.lua`, `InstanceEncounterDocumentation.lua` | Blizzard extracted client API docs (primary) | Exact per-API secrecy predicates, `WeaponEnchantInfo` struct, `AddOnRestrictionType` & `ADDON_RESTRICTION_STATE_CHANGED`, `SendAddonMessage` `SecretArguments = "NotAllowed"`, `InChatMessagingLockdown()` |
| 4 | **Method Raid Tools (MRT) v5355** (`2026-12-22`, `github.com/curseforge-mirror/method-raid-tools/releases/tag/v2026.12.27.12.24`, `MRT5355.zip`): `MRT/MRT.toc`, `MRT/Changelog.lua`, `MRT/core.lua`, `MRT/RaidCheck.lua`, `MRT/ExCD2.lua`, `MRT/Inspect.lua`, `MRT/InspectViewer.lua`, `MRT/AutoLogging.lua`, `MRT/MarksBar.lua`, `MRT/Functions.lua`, `MRT/Profiles.lua`, `MRT/RaidAttendance.lua`, `MRT/Note.lua`, `MRT/Timers.lua`, `MRT/Reminder.lua` | Live production addon source (primary) | Proof that Forever (`16001`/`16002`) sets `isMN = true` + `isFE = true`; disabled vs surviving modules; `issecretvalue()` guards; `GetWeaponEnchantInfo()` + `SendAddonMessage` pattern; `VMRT` SavedVariables & `Export2` modal |
| 5 | Blizzard official articles (via R1): "Combat Philosophy and Addon Disarmament in Midnight" (`worldofwarcraft.com/en-us/news/24246290`), "How Midnight's Upcoming Game Changes Will Impact Combat Addons" (`24244638`), "Macro Changes Now Live" (`us.forums.blizzard.com/en/wow/t/2261956`), and Blizzard UI Add-On Development Policy | Official Blizzard policy (primary) | Secret-value philosophy, encounter chat rules, ToS / SavedVariables compliance |
| 6 | Blizzard WoW: Forever community bug reports (build `16001` / `69913`) & Warcraft Wiki (`warcraft.wiki.gg` Patch 12.0.0 API changes) | Community / developer reports | `16001` cold-restart `SavedVariables` nil-on-load bug & `AllowLoadGameType: camelot` |
| 7 | Repo codebase: `src/performance/types.ts`, `src/performance/snapshot-store.ts`, `src/performance/required-consumables-policy.ts`, `docs/research/r1-wow-forever-addon-policy.md` | Local repository (primary) | Snapshot schema (`RaiderNightSnapshot`, `RaiderFacts`), T25 policy integration seam |

---

## Addendum — independent cross-checks (research-2, 2026-12-27)

Independent probe against the Forever API docs plus two mature Forever/Midnight-compatible addons and an older MRT source snapshot. No contradiction of the go/no-go; five practical corrections/caveats and extra reusable patterns.

### A. MRT v5335 source + the `ENCOUNTER_START + 1.5s` trap

No official MRT GitHub repo exists (`MethodRaidTools/MRT`, `godlike/MRT`, `tercioo/MethodRaidTools` are 404). Additional source snapshots checked:
- `MiliUIPackage/MiliUI@67b005d`, path `AddOns/MRT/` (v5335, `MRT.toc` includes `16001`), with a one-line MiliUI patch in `RaidCheck.lua:1660`;
- `luhao007/WoW-Addons@9d4f0fe`, path `AddOns/MRT/` (unpatched v5335, TOC `120105`).

Same `isMN`/`isFE` detection (`core.lua:42-50,79-80`), same `CLEU` skip (`core.lua:293-305`), same hard-disabled `ExCD2` (`:33,4399-4402,4459`), same `RaidCheck` `ENCOUNTER_START` early return (`RaidCheck.lua:1834-1836`) and CLEU potion counter (`:3500-3509`). **New finding:** official v5335 still schedules `CheckPotionsOnPull` at `ENCOUNTER_START + 1.5s` (`RaidCheck.lua:1655-1677`, unpatched in `luhao007`); MiliUI patched it with a **pre-call** `if C_Secrets and C_Secrets.ShouldAurasBeSecret() then return end`, because `C_UnitAuras.GetAuraDataByIndex` **throws** rather than returning a secret table in a restricted context. So the read must be skipped before the call — `pcall` or `ShouldAurasBeSecret()` guard; checking `issecretvalue(auraData.spellId)` afterward is not enough.

### B. Corrections / caveats to §1.2 and §3

- **`C_Item.GetItemCooldown`:** docs have no `SecretWhenCooldownsRestricted` flag, but in-game measurement on a 12.1 client reports it **throws** while cooldowns are secret (`zerbiniandrea/BuffReminders@1092394f4e92`, `docs/SecretValues.md` §3). Do not plan on item cooldown reads in combat.
- **Aura getters throw vs return secrets:** `C_UnitAuras.GetAuraDataByIndex`/`GetAuraDataByAuraInstanceID` throw while `ShouldAurasBeSecret()` true (BuffReminders measurement; ConsumableTracker `util.lua` wraps getters in `pcall`). `C_UnitAuras.GetUnitAuraBySpellID` never throws, but returns plain `nil` for a secret spell even when the aura is present — `nil` cannot distinguish "missing" from "secret". Prefer `ShouldAurasBeSecret()` pre-check + `pcall` + `issecretvalue`.
- **Out-of-combat-in-raid aura readability is STILL A MUST-TEST**, not a documented guarantee. BuffReminders measured a Forever **battleground** restricting auras out of combat (`ShouldAurasBeSecret()` true before/after match start); GuildOS's retail design doc explicitly lists *"whether raid members' auras are readable out of combat inside a raid instance"* as still to be read in game (`guildos/docs/superpowers/specs/2026-10-17-retail-design.md` §13). Open-world out-of-combat is readable; raid out-of-combat must be probed on 16001 before promising the officer pre-pull snapshot.
- **Roster names in combat:** GuildOS/ConsumableTracker/MRT code all guard names: MRT `RaidGroups.lua:280-297` checks `canaccessvalue(name)` and prints "Can't access raid names in combat"; GuildOS `Compat.UnitIdentity/UnitWholeName` returns nil on `issecretvalue`. Whether party/raid exemptions always apply in a raid encounter is not guaranteed by the docs; always `issecretvalue`/`canaccessvalue` guard before concatenating names.
- **TOC/install:** current Forever client folder is `_forever_` (`Luzenna/wow-forever-essentials-updater` `client_folder: "_forever_"`); TOC `## Interface: 16001` (add `16002` for 1.60.2); addons published for Forever list `16001` in TOC (MRT, GuildOS `20506,16001,120105`, ConsumableTracker `11509,20506,16001`).
- **SavedVariables path:** `_forever_/WTF/Account/<ACCOUNT>/SavedVariables/<Addon>.lua` (account-wide) or `.../<Realm>/<Character>/SavedVariables/` (per-character); written on `/reload` or logout. Addons have no general file/network I/O, so the export modal + SV file are the only, and sanctioned, ways out.

### C. Prior art worth copying (patterns, not code)

- **`nickdnk/consumable-tracker` v2.4.6** (Forever support): `ConsumableTracker.toc` `## Interface: 11509, 20506, 16001`; `util.lua` `ns.isForever = WOW_PROJECT_ID == WOW_PROJECT_CAMELOT (18)`; `ns.api.AurasHidden() = C_Secrets.ShouldAurasBeSecret()`; `GetPlayerAura()` wraps `C_UnitAuras` getter in `pcall`; uses `C_Item.GetWeaponEnchantInfo(weaponSlot)` on Forever (legacy `GetWeaponEnchantInfo()` only non-Forever); `core.lua` skips `COMBAT_LOG_EVENT_UNFILTERED` on Forever and listens to `ADDON_RESTRICTION_STATE_CHANGED` + `UNIT_AURA` with `issecretvalue` checks on `data.isFullUpdate/addedAuras/...`; when auras are hidden it keeps last known timers and shows `??` instead of marking missing. Direct proof the **per-player OOC/own-state** model works on Forever; not a raid-wide observer.
- **`danielcosta42/guildos`** (`Core/Compat.lua`, `Modules/ConsumableChecker.lua`, docs/forever): `Documented 4,025 Secret* fields on Forever vs 3 on Anniversary`; `Compat.UnitBuffIDs` returns nil if `inCombat()`, `ShouldAurasBeSecret()`, secret unit token, or no buffs; partial list can prove presence but never absence ("unknown never missing"); `ConsumableChecker` reads on `READY_CHECK`/`READY_CHECK_FINISHED` and persists a 600s reading for the in-combat pull snapshot; own `GetWeaponEnchantInfo` for self only; `C_Item.GetItemCount` self only. Also documents `WOW_PROJECT_CAMELOT = 18` and that Classic shims (`UnitBuff`, `GetTalentInfo`) do **not** load on Forever — use `C_UnitAuras`/`C_SpecializationInfo` paths.
- **MRT SavedVariables/export patterns confirmed in v5335:** `## SavedVariables: VMRT`; TSV exports via `ExRT.F:Export` (`RaidAttendance.lua:200-251`, `Encounter.lua:713-734`, `Coins.lua:577-643`); compressed import/export strings `"MRTP"+"0|1"+LibDeflate:EncodeForPrint(CompressDeflate(TableToText(...)))` (`Profiles.lua:371-410`; `Note.lua:2827-2888` uses `"MRTCDP"`); addon-message sync via throttled `SendExMsg` (`core.lua:1094-1190`) with only partial `InChatMessagingLockdown` guards — do not rely on live in-raid sync; collect out-of-combat or via SV file/export modal.

### D. Go/no-go refinement

Same verdict as §Executive: **NO-GO** for one officer client observing raid-wide in-combat consumables; **conditional GO** for a per-raider self-recorder + out-of-combat pre-pull snapshot. Preconditions now explicit:
1. Run `/probe` on live Forever 16001 inside a raid: check `C_Secrets.ShouldAurasBeSecret()` at ready check, `C_UnitAuras.GetBuffDataByIndex("raid1",1)` (pcall), `NotifyInspect("raid1")` → `INSPECT_READY` → `GetInspectSpecialization`, `UNIT_SPELLCAST_SUCCEEDED("player")` for a potion, `C_Item.GetWeaponEnchantInfo(16)`, `C_ChatInfo.InChatMessagingLockdown()`. If raid OOC auras are secret, cut the officer pre-pull snapshot to self-reported casts/imbues/bag deltas only.
2. Keep the secret-safe rule everywhere: pre-check predicates (`pcall` + `issecretvalue`), wrap throwing getters in `pcall`, treat partial/blocked reads as `unknown`, never `missing`; never call `C_UnitAuras` inside `ENCOUNTER_START + delay`.
3. Export via SV file + copyable modal; don't depend on cold-restart persistence (original §4 bug) or in-encounter addon chat.

### E. Added sources (with exact refs)

- `Gethe/wow-ui-source@forever`: `UnitAuraDocumentation.lua` (`GetAuraDataByIndex`/`GetBuffDataByIndex`/`GetUnitAuras`/`GetUnitAuraBySpellID`; `UNIT_AURA` `SecretWhenAurasRestricted`); `UnitDocumentation.lua` (`UNIT_SPELLCAST_*` `SecretWhenUnitSpellCastRestricted`); `SpellDocumentation.lua` (`GetSpellCooldown`/`GetSpellCharges` `SecretWhenCooldownsRestricted`); `ItemDocumentation.lua` (`GetWeaponEnchantInfo`, `GetItemCount`, `GetItemCooldown`); `SpecializationInfoDocumentation.lua` (`GetInspectSpecialization` `SecretWhenUnitIdentityRestricted`); `SecretPredicateAPIDocumentation.lua`, `FrameScriptDocumentation.lua` (`issecretvalue`, `canaccessvalue`, `canaccesstable`), `SecretAspectConstantsDocumentation.lua`.
- `zerbiniandrea/BuffReminders@1092394f4e92`: `docs/SecretValues.md` (in-game measurements: aura getters throw; `GetUnitAuraBySpellID` nil ambiguity; `C_Item.GetItemCooldown` throws; player casts plain; Forever open-world combat restricts; Forever battleground restricts out of combat).
- `danielcosta42/guildos@a3435fab`: `Core/Compat.lua`, `Modules/ConsumableChecker.lua`, `docs/forever/README.md`, `docs/superpowers/specs/2026-10-17-retail-design.md`, `tools/retail-consumables.lua`.
- `nickdnk/consumable-tracker` (main, v2.4.6): `README.md`, `CHANGELOG.md`, `ConsumableTracker.toc`, `util.lua`, `core.lua`.
- `MiliUIPackage/MiliUI@67b005d` (`AddOns/MRT/` v5335 incl. `RaidCheck.lua:1655-1663` patch) and `luhao007/WoW-Addons@9d4f0fe` (`AddOns/MRT/` unpatched v5335).
- `Schaka/wow-addon-agentic-workflow` `docs/migration/combat-log.md`, `docs/migration/secret-values.md`, `docs/migration/field-notes.md` (Forever 1.60.1 client field tests; CLEU restrictions; other-player cast secrets).
- `Luzenna/wow-forever-essentials-updater` `src/engine/addons-dir.ts`/README (`_forever_` folder), `korallis/KstyleUI` `Tools/dev/link-addons.ps1` (community `_forever_/Interface/AddOns` path).
- Blizzard, *UI Add-On Development Policy*: `https://us.forums.blizzard.com/en/wow/t/ui-add-on-development-policy/24534`.
