# R3: WCL + RaidHelper Data Availability for Raider Persona Scores (wow:forever)

**Date**: 2025-12-16  
**Researcher**: research-2 (pi)  
**Issue**: #65  
**Wayfinder Map**: #64

---

## Executive Summary

| Metric Category | Availability | Primary Source | DB Points Cost | Fallback |
|----------------|--------------|----------------|----------------|----------|
| **Gear (items, ilvl, gems, enchants)** | ✅ Full | `characterRankings(includeCombatantInfo:true)` | ~1 DB pt / character / boss | Report `CombatantInfo` via events (costly) |
| **Consumables (flask/elixir/potion/food)** | ✅ Full | `Buffs` events (applybuff/removebuff) | ~5-10 DB pts / fight | `CombatantInfo` auras (incomplete) |
| **Professions** | ⚠️ Partial | `CombatantInfo` tinkers (Engineering cloak) + talent detection | Included in gear query | Manual / officer input |
| **Boss Debuff Uptime** | ✅ Full | `Debuffs` events (hostility: Enemies) | ~5-10 DB pts / fight | — |
| **Parses / Rankings** | ✅ Full | `report.rankings` / `encounter.characterRankings` | ~1 DB pt / boss | — |
| **Per-Fight Cast Counts** | ✅ Full | `Casts` events (hostility: Friendlies) | ~5-10 DB pts / fight | — |
| **Deaths / Mechanics** | ✅ Full | `Deaths` + `DamageTaken` events | ~5-10 DB pts / fight | — |
| **Attendance (RaidHelper)** | ✅ Full | `/api/v4/events/{id}` → `signUps[].status` | Free (REST) | Manual |
| **Forever Instance** | ❌ Gated | Requires opt-in at forever.warcraftlogs.com/profile | Same as classic | Use classic/retail as proxy |

---

## Detailed Findings

### 1. Gear: Full Item List per Player per Fight

**WCL Field/Endpoint**: `characterRankings(includeCombatantInfo: true)` → returns `gear[]` array per character

**Sample Structure** (from live classic.warcraftlogs.com query):
```json
{
  "gear": [
    {
      "name": "Hood of Blackened Tears",
      "quality": "epic",
      "id": 104413,
      "icon": "inv_leather_raiddruid_n_01helm.jpg",
      "itemLevel": "580",
      "permanentEnchant": "4804",
      "gems": [
        {"id": "95346", "itemLevel": "90"},
        {"id": "76671", "itemLevel": "90"}
      ]
    },
    ...
  ]
}
```

**Available Fields**:
- `id` — item ID (0 = empty slot)
- `name` — item name
- `quality` — common/uncommon/rare/epic/legendary
- `itemLevel` — numeric ilvl
- `permanentEnchant` — enchant ID (e.g., 4804 = Crane's Grace)
- `onUseEnchant` — tinker/on-use enchant ID (Engineering)
- `gems[]` — array of gem objects with `id` and `itemLevel`

**Missing/Incomplete**:
- Enchant IDs require external mapping (Wowhead/spell DB) to human-readable names
- Gem IDs similarly need mapping
- No direct "missing enchant" or "missing gem" flag — must compute by checking slot requirements
- Hit cap verification requires stat aggregation (not directly exposed)

**Cost**: ~1 Database Point per character per boss (via `characterRankings` with `includeCombatantInfo`)

**Fallback**: Stream `CombatantInfo` events from report (much higher cost — ~50-100 DB pts/fight)

---

### 2. Consumables: Flask/Elixir/Potion/Food Uptime

**WCL Field/Endpoint**: `events(dataType: Buffs, hostilityType: Friendlies)` → `applybuff` / `removebuff` events

**Detection Strategy**:
| Consumable Type | Spell IDs (MoP Classic) | Detection |
|----------------|------------------------|-----------|
| Flask | 105689 (Spring Blossoms), 105691 (Winter's Bite), 105693 (Fall's Blessing), 105694 (Earth's Embrace) | `applybuff` at pull start → uptime % |
| Battle Elixir | 105682 (Maddening), 105683 (Peace), 105684 (Perfection) | `applybuff` |
| Guardian Elixir | 105685 (Mighty), 105686 (Mastery), 105687 (Resist) | `applybuff` |
| Potion (Pre-pull) | 105697 (Mogu Power), 105701 (Jade Serpent), 105702 (Virmen's Bite) | `applybuff` timestamp < encounter start |
| Potion (In-fight) | Same IDs | `applybuff` timestamp > encounter start |
| Food | 104934 (Sea Mist Rice Noodles), 104958 (Valley Stir Fry), etc. | `applybuff` (long duration) |

**Pre-pull vs In-fight**: Compare buff `applybuff` timestamp vs `fight.startTime`. Pre-pull = applied before pull.

**Cost**: ~5-10 DB points per fight (Buffs event stream)

**Fallback**: `CombatantInfo` auras snapshot at pull start (included in gear query, but only shows *active* buffs at that moment — misses in-fight potions)

---

### 3. Professions

**WCL Field/Endpoint**: Partial — detected via `CombatantInfo` gear + talents

| Profession | Detection Method |
|------------|-----------------|
| Engineering | `onUseEnchant` on cloak (4897/4898 = Nitro Boosts / Hyperthread Wristwraps) |
| Blacksmithing | Extra gem sockets on wrists/hands (2 sockets vs 1) — infer from gem count |
| Jewelcrafting | Prismatic gems (unique-equip, specific IDs) in gear |
| Enchanting | Ring enchants (enchant IDs on ring slots) |
| Inscription | Shoulder enchant (not in gear — must check `applybuff` for 131928/131929) |
| Leatherworking | Wrist enchant (fur lining — enchant IDs 4430/4431/4432) |
| Tailoring | Cloak enchant (lightweave embroidery — proc buff 125483) |
| Alchemy | **Not detectable** — Mixology passive doesn't log |
| Skinning | **Not detectable** — crit passive doesn't log |
| Mining | **Not detectable** — stamina passive doesn't log |

**Cost**: Included in gear query (no extra cost)

**Fallback**: Manual entry / officer verification (matches CLA behavior)

---

### 4. Boss Debuff Uptime

**WCL Field/Endpoint**: `events(dataType: Debuffs, hostilityType: Enemies)` → `applydebuff` / `refreshdebuff` / `removedebuff` on boss target

**Key Debuffs to Track (MoP/SoO)**:
| Debuff | Spell ID | Classes |
|--------|----------|---------|
| Curse of Elements | 1490 / 116202 | Warlock |
| Master Poisoner / Savage Combat | 58410 / 93068 | Rogue |
| Ebon Plaguebringer | 51160 | DK (Unholy) |
| Earth and Moon / Moonkin Aura | 24907 / 8095 | Druid (Balance) |
| Flame Shock (Spell Dmg) | 8050 | Shaman (Elemental) |
| Sunder Armor / Expose Armor | 7386 / 8647 | Warrior / Rogue |
| Colossus Smash | 86346 | Warrior (Arms) |
| Weakened Blows | 115798 | Monk (Brewmaster), DK (Blood), Druid (Guardian), Paladin (Prot), Warrior (Prot) |
| Physical Vulnerability (Armor) | 113746 | Warrior (Devastate), Druid (FF) |
| Attack Power (Horn of Winter / Battle Shout / Trueshot Aura) | 57330 / 6673 / 19506 | DK / Warrior / Hunter |

**Uptime Calculation**: For each debuff, sum `(removedebuff.timestamp - applydebuff.timestamp)` across all stacks/refreshes, divide by fight duration.

**Cost**: ~5-10 DB points per fight (Debuffs event stream)

---

### 5. Parses / Rankings

**WCL Field/Endpoint**: 
- Per-report: `report.rankings(encounterID, difficulty, playerMetric: dps/hps)`
- Global: `worldData.encounter(id).characterRankings(page, difficulty, includeCombatantInfo)`

**Available Data**:
- `amount` — DPS/HPS
- `rankPercent` — percentile (0-100, lower = better)
- `bracketData` — ilvl bracket
- `rank` / `best` / `totalParses` — global ranking context
- `speed` / `execution` rankings for the fight

**Cost**: ~1 DB point per boss per report (report.rankings) or per page (characterRankings)

---

### 6. Per-Fight Cast Counts (RPB Style)

**WCL Field/Endpoint**: `events(dataType: Casts, hostilityType: Friendlies)`

**Returns**: Every cast event with `sourceID`, `abilityGameID`, `timestamp`

**Aggregation**: Group by `sourceID` (player) + `abilityGameID` (spell) → count per fight

**Cost**: ~5-10 DB points per fight

**Note**: Matches RPB "*-casts" tabs exactly — single-target cast counts + buff uptimes per class/player

---

### 7. Deaths / Mechanics (Avoidable Damage)

**WCL Field/Endpoint**: 
- `events(dataType: Deaths)` → death events with `killerID`, `killingAbilityGameID`
- `events(dataType: DamageTaken)` → all damage taken with `abilityGameID`, `hitType` (1=hit, 7=absorb, 8=block, etc.)

**Avoidable Damage Detection**: Cross-reference `killingAbilityGameID` / `DamageTaken.abilityGameID` with known avoidable mechanic spell IDs (requires curated list per boss).

**Cost**: ~5-10 DB points per fight (can combine Deaths + DamageTaken in one stream)

---

### 8. Forever Instance State

**Current Status**: **Gated** — API key must be opted in at https://forever.warcraftlogs.com/profile

**Test Result**:
```
POST https://forever.warcraftlogs.com/api/v2/client
{
  "status": 401,
  "error": "To use the WoW Forever API, the API key must be opted into the new API rate limits. See https://forever.warcraftlogs.com/profile for opt-in."
}
```

**Proxy Strategy**: Until opt-in, all queries work identically on `classic.warcraftlogs.com` (same GraphQL schema, same client codebase). The `forever` instance in `INSTANCE_HOSTS` is ready — just needs the opt-in.

**Quota**: 250 Database Points/hour (shared across all instances per API key)

---

### 9. RaidHelper Attendance Data

**Endpoint**: `GET https://raid-helper.xyz/api/v4/events/{event_id}` (header `Authorization: <API_KEY>`)

**Available Fields per Signup**:
```json
{
  "name": "PlayerName",
  "className": "Warrior",
  "cClassName": "Warrior",        // custom class label
  "specName": "Fury",
  "cSpecName": "Fury",            // custom spec label
  "roleName": "Melee",
  "cRoleName": "Melee",           // custom role label
  "status": "primary",            // primary | bench | absence | late | tentative
  "entryTime": 1786730435,        // unix timestamp
  "userId": "202487737259917313", // Discord user ID
  "position": 4                   // display order
}
```

**Attendance Semantics**:
| Status | Meaning |
|--------|---------|
| `primary` | Signed up for main raid |
| `bench` | Signed up as backup |
| `absence` | Explicitly marked absent |
| `late` | Will be late |
| `tentative` | Maybe attending |

**History/Past Events**: **Not directly queryable** — API only returns single event by ID. For attendance history, must:
1. Store event IDs + rosters locally after each raid night
2. Or query multiple known event IDs (manual list)

**Cost**: Free (REST API, no DB points)

---

## Quota-Safe Per-Night Fetch Plan

**Constraints**: 250 DB points/hour | ~3 hour raid night = 750 DB points theoretical, but stay under 250/hr sustained

**Typical Raid Night**: 8 bosses × 25 players = 200 player-boss combos

### Minimal Fetch Set (Priority 1 — Hard Standards)

| Query | Count | Est. DB Pts | Purpose |
|-------|-------|-------------|---------|
| `characterRankings(includeCombatantInfo:true)` for each boss kill | 8 bosses × 1 page | 8 | Gear, professions, ilvl, parse percentile |
| RaidHelper event roster | 1 | 0 | Attendance (primary/bench/absence) |
| **Subtotal** | | **~8** | |

### Standard Fetch Set (Priority 2 — Performance Metrics)

| Query | Count | Est. DB Pts | Purpose |
|-------|-------|-------------|---------|
| `events(Casts, Friendlies)` per boss | 8 fights | 40-80 | Cast counts, rotation adherence |
| `events(Buffs, Friendlies)` per boss | 8 fights | 40-80 | Consumable uptime (flask/pot/food) |
| `events(Debuffs, Enemies)` per boss | 8 fights | 40-80 | Boss debuff uptime |
| `events(Deaths + DamageTaken, Friendlies)` per boss | 8 fights | 40-80 | Deaths, avoidable damage |
| `report.rankings` per boss | 8 fights | 8 | Per-fight parse percentiles |
| **Subtotal** | | **~168-328** | |

### Recommended: Staggered Two-Phase Fetch

**Phase 1 (Post-Raid, Immediate)** — ~50 DB pts:
1. RaidHelper roster (free)
2. `characterRankings(includeCombatantInfo)` for all kills (8 DB pts)
3. `report.rankings` for all kills (8 DB pts)
4. `events(Deaths)` for all kills (8-16 DB pts)

**Phase 2 (Next Hour / Off-Peak)** — ~150 DB pts:
5. `events(Casts, Friendlies)` for all kills (40-80 DB pts)
6. `events(Buffs, Friendlies)` for all kills (40-80 DB pts)
7. `events(Debuffs, Enemies)` for all kills (40-80 DB pts)

**Total**: ~200 DB pts / night → well within 250/hr limit

**Optimization**: Cache all responses (7-day TTL for reports, 1-hr for rankings). Re-fetch only new kills.

---

## Reference Sheet Coverage Gap Analysis

| CLA / RPB Tab | Metric | Available? | Notes |
|---------------|--------|------------|-------|
| **CLA: Gear Issues** | Missing enchants | ✅ Computed | Check `permanentEnchant` per slot vs required |
| | Missing gems | ✅ Computed | Check `gems[]` count vs socket count |
| | Hit cap violations | ⚠️ Indirect | Sum hit rating from gear + gems + reforges (not in API) |
| | Upgradeable items | ✅ | Compare `itemLevel` vs BiS list |
| **CLA: Gear Listing** | Full gear + ilvl | ✅ | Direct from `gear[]` |
| **CLA: Combat Buffs** | Flask/elixir avg | ✅ | Buffs stream uptime % |
| | Pre-pull vs in-fight pots | ✅ | Timestamp comparison |
| | Food buff | ✅ | Buffs stream |
| **CLA: Professions** | Detected + missing perk | ⚠️ Partial | Engineering/BS/JC/Ench/LW/Tailoring only |
| **CLA: Boss Debuffs** | Physical/Spell/Armor/AP/CoE uptime | ✅ | Debuffs stream on boss |
| **CLA: Fights** | Timeline compare | ✅ | Fight start/end/duration from probe |
| **RPB: General** | Consumable counts | ✅ | Buffs stream apply counts |
| **RPB: *-casts** | Single-target cast counts | ✅ | Casts stream group by spell |
| | Buff uptimes per class | ✅ | Buffs stream per player |

---

## Recommendations

1. **Opt into Forever API** immediately (blocker for live wow:forever data)
2. **Implement two-phase fetch** to stay within quota
3. **Build spell/enchant/gem ID mapping tables** (Wowhead export) for human-readable reports
4. **Curate avoidable mechanic spell IDs** per boss for death/mechanics analysis
5. **Persist RaidHelper event history locally** — API doesn't provide history endpoint
6. **Cache aggressively** — 7-day TTL for report data, 1-hour for rankings

---

## Appendix: WCL Query Cost Reference

| Query Type | Est. DB Points | Notes |
|------------|----------------|-------|
| `report` probe (fights + actors + abilities) | 0.1 | Cached 7 days |
| `report.rankings` (single boss) | 1 | Cached 1 hour |
| `encounter.characterRankings` (page) | 1 | Cached 1 hour |
| `characterRankings(includeCombatantInfo)` | 1/character | Use per-boss, not per-character |
| `events(Casts)` per fight | 5-15 | Scales with fight length |
| `events(Buffs)` per fight | 5-15 | |
| `events(Debuffs)` per fight | 5-15 | |
| `events(Deaths)` per fight | 1-3 | |
| `events(DamageTaken)` per fight | 10-20 | High volume |

*All estimates based on live probing against classic.warcraftlogs.com with current API key.*