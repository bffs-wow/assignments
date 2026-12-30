--[[
  BFFS Raid Snapshot — WoW: Forever (Interface 16001 / 16002, camelot)
  Issue #123 (T31), grounded in R5 (docs/research/r5-addon-live-consumable-tracking.md).

  STRICTLY OUT-OF-COMBAT PRE-PULL SNAPSHOTS ONLY:
    - NO COMBAT_LOG_EVENT_UNFILTERED (CLEU).
    - NO in-combat C_UnitAuras / NotifyInspect / SendAddonMessage calls.
    - Every WoW API return value is guarded with issecretvalue / canaccessvalue
      plus C_Secrets.ShouldAurasBeSecret() pre-checks and pcall around throwing
      getters. Unknown/secret fields are omitted and flagged as partial — never
      recorded as missing.

  Triggers (priority order):
    1. READY_CHECK / READY_CHECK_CONFIRM / READY_CHECK_FINISHED
    2. Periodic OOC raid poll (every 4s while in raid & unrestricted)
    3. ADDON_RESTRICTION_STATE_CHANGED (Combat|Encounter + Activating)
    4. PLAYER_REGEN_DISABLED / ENCOUNTER_START (freeze last cached OOC snapshot;
       zero restricted API reads)

  Slash commands:
    /bffs snap          — capture and store an immediate OOC snapshot
    /bffs status        — print addon state, queue progress, and stored counts
    /bffs clear [night] — clear all stored snapshots (or one YYYY-MM-DD night)
    /bffs export        — open copyable JSON popup for the latest snapshot
]]

local ADDON_NAME = ...
local ADDON_VERSION = "0.2.0"
local SCHEMA_VERSION = 1
local ADDON_PREFIX = "BFFSSNAP"

local MAX_SNAPSHOTS = 200
local POLL_INTERVAL_SEC = 4.0
local INSPECT_THROTTLE_SEC = 1.25
local INSPECT_CACHE_TTL_SEC = 300
local INSPECT_FAIL_BACKOFF_BASE_SEC = 30
local INSPECT_FAIL_BACKOFF_MAX_SEC = 120
local INSPECT_RETRY_RESET_SEC = 300
local MAX_INSPECT_RETRIES = 3
local INSPECT_TIMEOUT_SEC = 5
local SELF_BROADCAST_COOLDOWN_SEC = 10
local PEER_CACHE_TTL_SEC = 600
local RECENT_PULL_COMMIT_WINDOW_SEC = 6

-- Class names that WoW: Forever's GetInspectSpecialization / GetSpecializationInfo
-- erroneously return instead of real specialization names. Never accept these as specs.
local CLASS_ONLY_NAMES = {
  warrior = true,
  paladin = true,
  hunter = true,
  rogue = true,
  priest = true,
  shaman = true,
  mage = true,
  warlock = true,
  druid = true,
  deathknight = true,
  monk = true,
  demonhunter = true,
  evoker = true,
}

-- Compact WoW: Forever Phase 1 C_Traits nodeID -> spec centroids
-- (synced from src/performance/talent-tree.ts FOREVER_TALENT_NODE_SPEC_SEED).
local FOREVER_TALENT_NODE_SPEC_SEED = {
  hunter = {
    Marksmanship = {
      [104960] = 5, [104996] = 5, [104997] = 1, [104998] = 5, [104999] = 2, [105001] = 2,
      [105002] = 5, [105004] = 1, [105005] = 2, [105006] = 4, [105007] = 1, [105008] = 5,
      [105009] = 5, [105011] = 5, [110870] = 3,
    },
    Survival = {
      [104960] = 5, [104966] = 1, [104969] = 5, [104975] = 2, [104976] = 3, [104981] = 1,
      [104983] = 1, [104985] = 2, [104987] = 3, [104991] = 2, [104993] = 2, [104995] = 3,
      [104996] = 5, [105008] = 5, [105011] = 5, [110860] = 1, [110861] = 5,
    },
  },
  druid = {
    Balance = {
      [104917] = 2, [104920] = 3, [104922] = 5, [104923] = 5, [104924] = 5, [104925] = 3,
      [104927] = 2, [104928] = 1, [104929] = 2, [104930] = 1, [104931] = 2, [104932] = 5,
      [104934] = 1, [104935] = 3, [104936] = 5, [104937] = 1, [104957] = 5, [104958] = 1,
    },
    Feral = {
      [104922] = 5, [104924] = 3, [104938] = 5, [104940] = 3, [104942] = 2, [104943] = 2,
      [104944] = 1, [104945] = 3, [104946] = 2, [104947] = 2, [104948] = 2, [104950] = 2,
      [104951] = 1, [104952] = 3, [104953] = 5, [104954] = 2, [104955] = 1, [104958] = 5,
      [113563] = 1,
    },
    Restoration = {
      [104910] = 1, [104911] = 3, [104912] = 1, [104913] = 5, [104914] = 3, [104915] = 1,
      [104916] = 5, [104918] = 1, [104920] = 3, [104921] = 1, [104922] = 5, [104924] = 5,
      [104925] = 2, [104927] = 2, [104928] = 1, [104929] = 2, [104957] = 5, [104958] = 5,
    },
  },
  paladin = {
    Holy = {
      [105320] = 1, [105321] = 5, [105323] = 1, [105324] = 2, [105325] = 1, [105327] = 1,
      [105329] = 5, [105330] = 1, [105332] = 5, [105333] = 3, [105335] = 5, [105632] = 2,
      [105699] = 2, [105701] = 3, [105703] = 3, [105706] = 5, [110871] = 2, [110873] = 2,
      [113631] = 2,
    },
    Protection = {
      [105625] = 1, [105626] = 5, [105627] = 5, [105628] = 1, [105630] = 3, [105632] = 2,
      [105634] = 3, [105636] = 5, [105638] = 3, [105699] = 2, [105700] = 1, [105701] = 3,
      [105703] = 3, [105705] = 2, [105707] = 5, [110874] = 2, [110875] = 1, [110878] = 1,
      [110879] = 3,
    },
    Retribution = {
      [105331] = 1, [105332] = 5, [105334] = 5, [105638] = 3, [105692] = 1, [105693] = 3,
      [105694] = 1, [105696] = 1, [105697] = 3, [105699] = 2, [105700] = 1, [105701] = 3,
      [105703] = 3, [105704] = 2, [105705] = 2, [105706] = 5, [110882] = 5, [113630] = 5,
    },
  },
  priest = {
    Holy = {
      [105837] = 5, [105842] = 1, [105843] = 3, [105844] = 1, [105846] = 2, [105848] = 1,
      [105849] = 5, [105851] = 1, [105852] = 3, [105853] = 5, [105854] = 1, [105855] = 1,
      [105856] = 1, [105858] = 3, [105860] = 3, [105863] = 4, [105866] = 3, [105867] = 1,
      [110855] = 5,
    },
    Shadow = {
      [105817] = 1, [105818] = 5, [105819] = 2, [105820] = 1, [105821] = 3, [105823] = 5,
      [105824] = 1, [105825] = 2, [105826] = 1, [105829] = 2, [105830] = 2, [105831] = 5,
      [105837] = 4, [105843] = 3, [105844] = 1, [105848] = 2, [105849] = 5, [105867] = 2,
      [110851] = 5, [110854] = 1,
    },
  },
  shaman = {
    Elemental = {
      [104728] = 1, [104729] = 5, [104732] = 1, [104734] = 3, [104735] = 5, [104736] = 1,
      [104753] = 4, [104758] = 1, [104759] = 3, [104760] = 1, [104762] = 1, [104763] = 3,
      [104764] = 2, [104766] = 5, [104768] = 1, [104770] = 3, [104771] = 3, [104772] = 5,
      [104773] = 3,
    },
    Enhancement = {
      [104740] = 1, [104741] = 5, [104742] = 2, [104743] = 1, [104744] = 2, [104745] = 1,
      [104747] = 5, [104749] = 1, [104750] = 2, [104752] = 2, [104753] = 5, [104755] = 3,
      [104756] = 4, [104764] = 2, [104767] = 3, [104768] = 1, [104769] = 3, [104770] = 3,
      [104772] = 5,
    },
    Restoration = {
      [104724] = 1, [104725] = 5, [104726] = 1, [104727] = 3, [104728] = 1, [104729] = 4,
      [104731] = 3, [104732] = 1, [104733] = 3, [104734] = 3, [104737] = 1, [104738] = 5,
      [104739] = 3, [104749] = 1, [104752] = 2, [104753] = 5, [104754] = 2, [104755] = 2,
      [104756] = 5, [104757] = 1,
    },
  },
  warrior = {
    Arms = {
      [105932] = 2, [105937] = 5, [105938] = 5, [105939] = 5, [105941] = 1, [105944] = 5,
      [105945] = 1, [105947] = 2, [105948] = 3, [105949] = 1, [105950] = 3, [105951] = 1,
      [105952] = 2, [105954] = 3, [105956] = 3, [105958] = 3, [105974] = 2, [110524] = 2,
      [110858] = 2,
    },
    Fury = {
      [105927] = 1, [105928] = 3, [105930] = 1, [105931] = 4, [105932] = 2, [105933] = 5,
      [105937] = 5, [105939] = 5, [105947] = 2, [105950] = 3, [105951] = 1, [105952] = 2,
      [105953] = 3, [105954] = 3, [105956] = 3, [105958] = 3, [105977] = 2, [105978] = 2,
      [113636] = 1,
    },
    Protection = {
      [105931] = 5, [105937] = 5, [105939] = 5, [105957] = 4, [105959] = 1, [105961] = 3,
      [105962] = 5, [105964] = 2, [105965] = 1, [105966] = 1, [105969] = 3, [105970] = 1,
      [105971] = 2, [105975] = 5, [105976] = 5, [110856] = 3,
    },
  },
  mage = {
    Arcane = {
      [105778] = 3, [105786] = 1, [105790] = 1, [105794] = 4, [105795] = 3, [105796] = 5,
      [105797] = 2, [105798] = 1, [105799] = 3, [105800] = 5, [105801] = 1, [105803] = 3,
      [105806] = 1, [105807] = 3, [105809] = 2, [105810] = 5, [105812] = 2, [105813] = 5,
      [113627] = 1,
    },
  },
  rogue = {
    Combat = {
      [105708] = 3, [105714] = 1, [105715] = 1, [105716] = 2, [105720] = 2, [105721] = 3,
      [105722] = 5, [105726] = 2, [105727] = 4, [105728] = 1, [105730] = 3, [105732] = 2,
      [105736] = 2, [105737] = 3, [105739] = 3, [105740] = 5, [105741] = 2, [105759] = 2,
      [108100] = 1, [113635] = 2,
    },
  },
  warlock = {
    Affliction = {
      [105889] = 5, [105900] = 1, [105902] = 2, [105903] = 3, [105907] = 5, [105909] = 1,
      [105910] = 5, [105911] = 3, [105912] = 1, [105914] = 2, [105916] = 1, [105917] = 3,
      [105919] = 2, [105921] = 2, [105924] = 5, [105925] = 5, [110876] = 5,
    },
  },
}

-- Core gear slots checked during OOC NotifyInspect (WoW 1-indexed INVSLOT_* IDs:
-- 1=Head, 2=Neck, 3=Shoulder, 5=Chest, 7=Legs, 8=Feet, 9=Wrist, 10=Hands,
-- 15=Back, 16=MainHand, 17=SecondaryHand/Shield, 18=Ranged)
local INSPECT_SLOTS = { 1, 2, 3, 5, 7, 8, 9, 10, 15, 16, 17, 18 }

-- Tracked bag consumable item IDs (self-only C_Item.GetItemCount OOC):
-- Flasks, Elixirs, Potions, Runes, Healthstones, Weapon Buffs, Poisons, Food.
local TRACKED_BAG_ITEMS = {
  -- Classic + Forever Flasks
  13510, -- Flask of the Titans
  13511, -- Flask of Distilled Wisdom
  13512, -- Flask of Supreme Power
  13513, -- Flask of Chromatic Resistance
  -- Elixirs & Buffs
  13452, -- Elixir of the Mongoose
  13454, -- Greater Arcane Elixir
  9264,  -- Elixir of Shadow Power
  9206,  -- Elixir of Giants / Greater Strength
  13447, -- Elixir of the Sages
  13445, -- Elixir of Superior Defense
  12820, -- Winterfall Firewater
  20007, -- Mageblood Elixir / Potion
  21546, -- Elixir of Greater Firepower
  6373,  -- Elixir of Fire Power
  17708, -- Elixir of Frost Power
  12451, -- Juju Power
  12460, -- Juju Might
  -- Potions (informational per T29)
  13444, -- Major Mana Potion
  13446, -- Major Healing Potion
  13442, -- Mighty Rage Potion
  13455, -- Greater Stoneshield Potion
  3387,  -- Limited Invulnerability Potion
  5634,  -- Free Action Potion
  -- Resource Recovery (informational per T29)
  12662, -- Demonic Rune
  20520, -- Dark Rune
  7676,  -- Thistle Tea
  19013, -- Major Healthstone
  -- Weapon Oils / Stones / Poisons
  20749, -- Brilliant Wizard Oil
  20748, -- Brilliant Mana Oil
  20750, -- Wizard Oil
  20747, -- Lesser Mana Oil
  20746, -- Lesser Wizard Oil
  18262, -- Elemental Sharpening Stone
  12404, -- Dense Sharpening Stone
  12643, -- Dense Weightstone
  8928,  -- Instant Poison VI
  20844, -- Deadly Poison IV
  -- Explosives (informational)
  10646, -- Goblin Sapper Charge
  18641, -- Dense Dynamite
  -- Food
  20452, -- Smoked Desert Dumplings
  13928, -- Grilled Squid
  13931, -- Nightfin Soup
  18254, -- Runn Tum Tuber Surprise
  21023, -- Dirge's Kickin' Chimaerok Chops
}

-- ---------------------------------------------------------------------------
-- Secret-value & restriction guards (Midnight / WoW: Forever 16001+)
-- ---------------------------------------------------------------------------

local function IsSecret(v)
  if v == nil then return false end
  if issecretvalue ~= nil then
    local ok, res = pcall(issecretvalue, v)
    if ok and res then return true end
  end
  if canaccessvalue ~= nil then
    local ok, accessible = pcall(canaccessvalue, v)
    if ok and not accessible then return true end
  end
  return false
end

local function SafeString(v)
  if v == nil or IsSecret(v) then return nil end
  if type(v) ~= "string" then return nil end
  if v == "" then return nil end
  return v
end

local function SafeNumber(v)
  if v == nil or IsSecret(v) then return nil end
  if type(v) ~= "number" then return nil end
  return v
end

local function SafeBool(v)
  if v == nil or IsSecret(v) then return nil end
  if type(v) ~= "boolean" then return nil end
  return v
end

local function IsInCombat()
  if InCombatLockdown and InCombatLockdown() then return true end
  if UnitAffectingCombat then
    local ok, inC = pcall(UnitAffectingCombat, "player")
    if ok and not IsSecret(inC) and inC then return true end
  end
  return false
end

local function IsEncounterActive()
  if C_InstanceEncounter and C_InstanceEncounter.IsEncounterInProgress then
    local ok, active = pcall(C_InstanceEncounter.IsEncounterInProgress)
    if ok and not IsSecret(active) and active then return true end
  end
  if IsEncounterInProgress then
    local ok, active = pcall(IsEncounterInProgress)
    if ok and not IsSecret(active) and active then return true end
  end
  return false
end

local function IsRestrictionActive(restrictionName)
  if not (C_RestrictedActions and C_RestrictedActions.IsAddOnRestrictionActive and Enum and Enum.AddOnRestrictionType) then
    return false
  end
  local enumVal = Enum.AddOnRestrictionType[restrictionName]
  if enumVal == nil then return false end
  local ok, active = pcall(C_RestrictedActions.IsAddOnRestrictionActive, enumVal)
  return ok and not IsSecret(active) and active == true
end

local function IsAurasRestricted()
  if IsInCombat() or IsEncounterActive() then return true end
  if C_Secrets and C_Secrets.ShouldAurasBeSecret then
    local ok, secret = pcall(C_Secrets.ShouldAurasBeSecret)
    if ok and not IsSecret(secret) and secret then return true end
  end
  if IsRestrictionActive("Combat") or IsRestrictionActive("Encounter") then
    return true
  end
  return false
end

local function IsChatLocked()
  if IsInCombat() or IsEncounterActive() then return true end
  if C_ChatInfo and C_ChatInfo.InChatMessagingLockdown then
    local ok, locked = pcall(C_ChatInfo.InChatMessagingLockdown)
    if ok and not IsSecret(locked) and locked then return true end
  end
  if IsRestrictionActive("Chat") or IsRestrictionActive("Encounter") then
    return true
  end
  return false
end

-- ---------------------------------------------------------------------------
-- Utility helpers
-- ---------------------------------------------------------------------------

local function Print(msg)
  if DEFAULT_CHAT_FRAME and DEFAULT_CHAT_FRAME.AddMessage then
    DEFAULT_CHAT_FRAME:AddMessage("|cff64b5f6[BFFS Snap]|r " .. tostring(msg))
  end
end

local function StripRealm(fullName)
  local s = SafeString(fullName)
  if not s then return nil end
  local dash = string.find(s, "-", 1, true)
  if dash and dash > 1 then
    return string.sub(s, 1, dash - 1)
  end
  return s
end

-- Shift by -4h so late-night pulls after midnight stay on the same raid night.
local function ComputeRaidNight(epochSec)
  local ts = epochSec or time()
  return date("%Y-%m-%d", ts - (4 * 3600))
end

local function DeepCopy(tbl)
  if type(tbl) ~= "table" then return tbl end
  local copy = {}
  for k, v in pairs(tbl) do
    copy[k] = DeepCopy(v)
  end
  return copy
end

local function ParsePermanentEnchantFromLink(link)
  local s = SafeString(link)
  if not s then return nil end
  local enchantStr = string.match(s, "item:%d+:(%d*):")
  if enchantStr and enchantStr ~= "" then
    local id = tonumber(enchantStr)
    if id and id > 0 then return id end
  end
  return 0
end

local function GetUnitList()
  local units = {}
  if IsInRaid and IsInRaid() then
    local n = GetNumGroupMembers and GetNumGroupMembers() or 0
    for i = 1, n do
      units[#units + 1] = "raid" .. i
    end
  elseif IsInGroup and IsInGroup() then
    units[1] = "player"
    local n = GetNumSubgroupMembers and GetNumSubgroupMembers() or 0
    for i = 1, n do
      units[#units + 1] = "party" .. i
    end
  else
    units[1] = "player"
  end
  return units
end

local function GetAddonChannel()
  if IsInRaid and IsInRaid() then return "RAID" end
  if IsInGroup and IsInGroup() then return "PARTY" end
  return nil
end

-- ---------------------------------------------------------------------------
-- Runtime state
-- ---------------------------------------------------------------------------

local state = {
  initialized = false,
  latestOocSnapshot = nil,
  activeReadyCheckSnap = nil,
  pullFrozen = false,
  lastPullCommitTs = 0,
  lastSelfBroadcastTs = 0,
  -- inspectCache[shortName] = { spec = string|nil, rawSpecId = number|nil, talentTabs = {...}|nil, talentNodes = {...}|nil, gearEnchants = {[slot]=id}, ts = number }
  inspectCache = {},
  -- inspectAttempts[shortName] = { failCount = number, nextRetryTs = number, lastReason = string|nil, lastAttemptTs = number, attemptedInRange = boolean }
  inspectAttempts = {},
  -- inspectQueue = { { unit = "raid1", name = "Foo" }, ... }
  inspectQueue = {},
  inspectPendingUnit = nil,
  inspectPendingName = nil,
  inspectPendingSince = 0,
  lastInspectRequestTs = 0,
  -- peerCache[shortName] = { spec = string|nil, imbues = {...}, bagCounts = {...}, ts = number }
  peerCache = {},
  pollTicker = nil,
  exportFrame = nil,
}

-- ---------------------------------------------------------------------------
-- SavedVariables management
-- ---------------------------------------------------------------------------

local function EnsureDB()
  if type(BFFSRaidSnapshotDB) ~= "table" then
    BFFSRaidSnapshotDB = {}
  end
  BFFSRaidSnapshotDB.schemaVersion = SCHEMA_VERSION
  BFFSRaidSnapshotDB.addonVersion = ADDON_VERSION
  if type(BFFSRaidSnapshotDB.maxSnapshots) ~= "number" or BFFSRaidSnapshotDB.maxSnapshots < 10 then
    BFFSRaidSnapshotDB.maxSnapshots = MAX_SNAPSHOTS
  end
  if type(BFFSRaidSnapshotDB.snapshots) ~= "table" then
    BFFSRaidSnapshotDB.snapshots = {}
  end
end

local function PruneSnapshots()
  EnsureDB()
  local snaps = BFFSRaidSnapshotDB.snapshots
  local limit = BFFSRaidSnapshotDB.maxSnapshots or MAX_SNAPSHOTS
  while #snaps > limit do
    table.remove(snaps, 1)
  end
end

local function CommitSnapshot(snap)
  if not snap then return nil end
  EnsureDB()
  local stored = DeepCopy(snap)
  local snaps = BFFSRaidSnapshotDB.snapshots
  snaps[#snaps + 1] = stored
  PruneSnapshots()
  return stored
end

-- ---------------------------------------------------------------------------
-- Spec & talent detection (WoW: Forever safe — rejects class-only spec names)
-- ---------------------------------------------------------------------------

local function NormalizeAlphaLower(str)
  local s = SafeString(str)
  if not s then return "" end
  return string.lower((s:gsub("[^%a]", "")))
end

local function IsClassOnlySpecName(specName, classFile)
  local norm = NormalizeAlphaLower(specName)
  if norm == "" or norm == "unknown" then return true end
  if CLASS_ONLY_NAMES[norm] then return true end
  local clsNorm = NormalizeAlphaLower(classFile)
  if clsNorm ~= "" and norm == clsNorm then return true end
  return false
end

local function SanitizeSpecName(specName, classFile)
  local s = SafeString(specName)
  if not s then return nil end
  s = s:match("^%s*(.-)%s*$")
  if s == "" then return nil end
  if s == "Feral Combat" then s = "Feral" end
  if IsClassOnlySpecName(s, classFile) then return nil end
  return s
end

-- Classic / Wrath 3-tab talent API fallback (handles both Classic & Cata/MoP return shapes)
local function ReadTalentTabs(isInspect, classFile)
  if not (GetNumTalentTabs and GetTalentTabInfo) then return nil, nil end
  local okNum, numTabs = pcall(GetNumTalentTabs, isInspect)
  local n = okNum and SafeNumber(numTabs) or nil
  if not n or n <= 0 then return nil, nil end

  local tabs = {}
  local bestName, bestPts, tie = nil, 0, false

  for i = 1, n do
    local okT, r1, r2, r3, r4, r5 = pcall(GetTalentTabInfo, i, isInspect)
    if okT then
      local tabName, pts = nil, nil
      if type(r1) == "string" and type(r3) == "number" then
        -- Classic / TBC / Wrath: (name, iconTexture, pointsSpent, fileName)
        tabName = SafeString(r1)
        pts = SafeNumber(r3)
      elseif type(r2) == "string" and type(r5) == "number" then
        -- Cata / MoP: (id, name, description, iconTexture, pointsSpent, ...)
        tabName = SafeString(r2)
        pts = SafeNumber(r5)
      end
      if tabName and pts ~= nil then
        tabs[#tabs + 1] = { name = tabName, points = pts }
        if pts > bestPts then
          bestPts = pts
          bestName = tabName
          tie = false
        elseif pts > 0 and pts == bestPts then
          tie = true
        end
      end
    end
  end

  if #tabs == 0 then return nil, nil end
  local derived = (not tie and bestPts > 0) and SanitizeSpecName(bestName, classFile) or nil
  return tabs, derived
end

-- Forever / Midnight C_Traits talent node capture (self or inspect config)
local function ReadTalentNodes(isInspect)
  if not (C_Traits and C_Traits.GetConfigInfo and C_Traits.GetTreeNodes and C_Traits.GetNodeInfo) then
    return nil
  end

  local configId = nil
  if isInspect then
    if Constants and Constants.TraitConsts and Constants.TraitConsts.INSPECT_TRAIT_CONFIG_ID then
      configId = Constants.TraitConsts.INSPECT_TRAIT_CONFIG_ID
    else
      configId = -1
    end
  elseif C_ClassTalents and C_ClassTalents.GetActiveConfigID then
    local okId, cid = pcall(C_ClassTalents.GetActiveConfigID)
    configId = okId and SafeNumber(cid) or nil
  end

  if not configId then return nil end
  local okCfg, cfgInfo = pcall(C_Traits.GetConfigInfo, configId)
  if not okCfg or type(cfgInfo) ~= "table" or IsSecret(cfgInfo) then return nil end
  local treeIDs = cfgInfo.treeIDs
  if type(treeIDs) ~= "table" or IsSecret(treeIDs) or #treeIDs == 0 then return nil end

  local nodes = {}
  local count = 0
  for tIdx = 1, #treeIDs do
    local treeId = SafeNumber(treeIDs[tIdx])
    if treeId then
      local okNodes, nodeIds = pcall(C_Traits.GetTreeNodes, treeId)
      if okNodes and type(nodeIds) == "table" and not IsSecret(nodeIds) then
        for i = 1, #nodeIds do
          local nid = SafeNumber(nodeIds[i])
          if nid then
            local okInfo, nInfo = pcall(C_Traits.GetNodeInfo, configId, nid)
            if okInfo and type(nInfo) == "table" and not IsSecret(nInfo) then
              local rank = SafeNumber(nInfo.ranksPurchased)
                or SafeNumber(nInfo.currentRank)
                or SafeNumber(nInfo.activeRank)
                or 0
              if rank > 0 then
                nodes[nid] = rank
                count = count + 1
              end
            end
          end
        end
      end
    end
  end

  if count == 0 then return nil end
  return nodes
end

-- Specificity-weighted cosine similarity against FOREVER_TALENT_NODE_SPEC_SEED
local function ClassifyTalentNodes(classFile, nodes)
  if type(nodes) ~= "table" then return nil end
  local classKey = NormalizeAlphaLower(classFile)
  local classSeed = FOREVER_TALENT_NODE_SPEC_SEED[classKey]
  if not classSeed then return nil end

  local specCount = 0
  local docFreq = {}
  for _, centroid in pairs(classSeed) do
    specCount = specCount + 1
    for nid in pairs(centroid) do
      docFreq[nid] = (docFreq[nid] or 0) + 1
    end
  end
  if specCount == 0 then return nil end

  local function weight(nid)
    if specCount <= 1 then return 1 end
    return 1 / (docFreq[nid] or 1)
  end

  local bestSpec, bestScore, secondScore = nil, -1, -1
  for specName, centroid in pairs(classSeed) do
    local dot, normCand, normProf = 0, 0, 0
    for nid, rank in pairs(nodes) do
      local w = weight(nid)
      local wr = rank * w
      normCand = normCand + (wr * wr)
      local pv = centroid[nid]
      if pv then dot = dot + (wr * (pv * w)) end
    end
    for nid, pv in pairs(centroid) do
      local w = weight(nid)
      local wp = pv * w
      normProf = normProf + (wp * wp)
    end
    local sim = (normCand > 0 and normProf > 0) and (dot / (math.sqrt(normCand) * math.sqrt(normProf))) or 0
    if sim > bestScore then
      secondScore = bestScore
      bestScore = sim
      bestSpec = specName
    elseif sim > secondScore then
      secondScore = sim
    end
  end

  if not bestSpec or bestScore < 0.55 then return nil end
  if specCount > 1 and secondScore >= 0 and (bestScore - secondScore) < 0.08 then
    return nil
  end
  return bestSpec
end

local function ResolveUnitSpecData(unit, isInspect, classFile)
  local specName = nil
  local rawSpecId = nil

  if not isInspect and GetSpecialization and GetSpecializationInfo then
    local ok, idx = pcall(GetSpecialization)
    if ok and SafeNumber(idx) then
      local ok2, sid, name = pcall(GetSpecializationInfo, idx)
      if ok2 then
        rawSpecId = SafeNumber(sid)
        specName = SanitizeSpecName(name, classFile)
      end
    end
  end

  if GetInspectSpecialization then
    local okS, sid = pcall(GetInspectSpecialization, unit)
    local safeSid = okS and SafeNumber(sid) or nil
    if safeSid and safeSid > 0 then
      if not rawSpecId then rawSpecId = safeSid end
      if not specName and GetSpecializationInfoByID then
        local okInfo, _, sName = pcall(GetSpecializationInfoByID, safeSid)
        if okInfo then
          specName = SanitizeSpecName(sName, classFile)
        end
      end
    end
  end

  local talentTabs, tabSpec = ReadTalentTabs(isInspect, classFile)
  if not specName and tabSpec then
    specName = tabSpec
  end

  local talentNodes = ReadTalentNodes(isInspect)
  if not specName and talentNodes then
    specName = ClassifyTalentNodes(classFile, talentNodes)
  end

  return {
    spec = specName,
    rawSpecId = rawSpecId,
    talentTabs = talentTabs,
    talentNodes = talentNodes,
  }
end

-- ---------------------------------------------------------------------------
-- Self weapon imbues, spec, and bag counts (OOC, player-only APIs)
-- ---------------------------------------------------------------------------

local function ReadSelfSpecData()
  local classFile = nil
  if UnitClass then
    local okC, _, cFile = pcall(UnitClass, "player")
    classFile = okC and SafeString(cFile) or nil
  end
  return ResolveUnitSpecData("player", false, classFile)
end

local function ReadSelfWeaponImbues()
  local imbues = { mh = nil, oh = nil }

  -- Prefer WoW: Forever / Midnight C_Item.GetWeaponEnchantInfo(slot) when present
  if C_Item and C_Item.GetWeaponEnchantInfo then
    local function readSlot(slotId)
      local ok, info = pcall(C_Item.GetWeaponEnchantInfo, slotId)
      if not ok or type(info) ~= "table" or IsSecret(info) then return nil end
      local hasEnch = SafeBool(info.hasEnchant)
      if not hasEnch then return nil end
      local enchId = SafeNumber(info.enchantID)
      local timeLeftMs = SafeNumber(info.timeLeft) or 0
      local charges = SafeNumber(info.charges) or 0
      if not enchId or enchId <= 0 then return nil end
      return {
        enchantId = enchId,
        remSec = math.floor(timeLeftMs / 1000),
        charges = charges,
      }
    end
    imbues.mh = readSlot(16)
    imbues.oh = readSlot(17)
    if imbues.mh or imbues.oh then return imbues end
  end

  -- Fallback to legacy GetWeaponEnchantInfo()
  if GetWeaponEnchantInfo then
    local ok, hasMH, mhExp, mhChg, mhId, hasOH, ohExp, ohChg, ohId = pcall(GetWeaponEnchantInfo)
    if ok then
      if SafeBool(hasMH) and SafeNumber(mhId) and mhId > 0 then
        imbues.mh = {
          enchantId = mhId,
          remSec = math.floor((SafeNumber(mhExp) or 0) / 1000),
          charges = SafeNumber(mhChg) or 0,
        }
      end
      if SafeBool(hasOH) and SafeNumber(ohId) and ohId > 0 then
        imbues.oh = {
          enchantId = ohId,
          remSec = math.floor((SafeNumber(ohExp) or 0) / 1000),
          charges = SafeNumber(ohChg) or 0,
        }
      end
    end
  end

  return imbues
end

local function ReadSelfBagCounts()
  local counts = {}
  local getCount = (C_Item and C_Item.GetItemCount) or GetItemCount
  if not getCount then return counts end

  for i = 1, #TRACKED_BAG_ITEMS do
    local itemId = TRACKED_BAG_ITEMS[i]
    local ok, qty = pcall(getCount, itemId, false, false, false)
    local n = ok and SafeNumber(qty) or nil
    if n and n > 0 then
      counts[itemId] = n
    end
  end
  return counts
end

local function ReadSelfGearEnchants()
  local enchants = {}
  if not GetInventoryItemLink then return enchants end
  for i = 1, #INSPECT_SLOTS do
    local slot = INSPECT_SLOTS[i]
    local ok, link = pcall(GetInventoryItemLink, "player", slot)
    if ok and SafeString(link) then
      local enchId = ParsePermanentEnchantFromLink(link)
      if enchId ~= nil then
        enchants[slot] = enchId
      end
    end
  end
  return enchants
end

local function CollectSelfTelemetry()
  local myName = StripRealm(UnitName and UnitName("player"))
  if not myName then return nil end
  local specData = ReadSelfSpecData()
  local report = {
    name = myName,
    spec = specData.spec,
    rawSpecId = specData.rawSpecId,
    talentTabs = specData.talentTabs,
    talentNodes = specData.talentNodes,
    imbues = ReadSelfWeaponImbues(),
    bagCounts = ReadSelfBagCounts(),
    gearEnchants = ReadSelfGearEnchants(),
    ts = time(),
  }
  state.peerCache[myName] = {
    spec = report.spec,
    imbues = report.imbues,
    bagCounts = report.bagCounts,
    ts = report.ts,
  }
  state.inspectCache[myName] = {
    spec = report.spec,
    rawSpecId = report.rawSpecId,
    talentTabs = report.talentTabs,
    talentNodes = report.talentNodes,
    gearEnchants = report.gearEnchants,
    ts = report.ts,
  }
  return report
end

-- Wire format (plain non-secret ASCII, strictly < 255 bytes):
--   SELF\tv1\t<spec>\t<mhId>:<mhRem>:<mhChg>\t<ohId>:<ohRem>:<ohChg>\t<id:qty,...>
local function EncodeSelfReport(report)
  local spec = (report.spec or ""):gsub("[\t\r\n]", "")
  local function encImbue(im)
    if not im then return "0:0:0" end
    return string.format("%d:%d:%d", im.enchantId or 0, im.remSec or 0, im.charges or 0)
  end
  local bagParts = {}
  for itemId, qty in pairs(report.bagCounts or {}) do
    bagParts[#bagParts + 1] = string.format("%d:%d", itemId, qty)
  end
  table.sort(bagParts)
  local header = string.format("SELF\tv1\t%s\t%s\t%s\t", spec, encImbue(report.imbues and report.imbues.mh), encImbue(report.imbues and report.imbues.oh))
  local maxBagLen = 250 - #header
  local bagStr = ""
  for i = 1, #bagParts do
    local candidate = (bagStr == "") and bagParts[i] or (bagStr .. "," .. bagParts[i])
    if #candidate > maxBagLen then break end
    bagStr = candidate
  end
  return header .. bagStr
end

local function DecodeSelfReport(payload)
  local safe = SafeString(payload)
  if not safe then return nil end
  local tag, ver, spec, mhStr, ohStr, bagStr = string.match(safe, "^([^\t]+)\t([^\t]+)\t([^\t]*)\t([^\t]+)\t([^\t]+)\t(.*)$")
  if tag ~= "SELF" or ver ~= "v1" then return nil end

  local function decImbue(str)
    local id, rem, chg = string.match(str, "^(%d+):(%d+):(%d+)$")
    local nId = tonumber(id)
    if not nId or nId <= 0 then return nil end
    return {
      enchantId = nId,
      remSec = tonumber(rem) or 0,
      charges = tonumber(chg) or 0,
    }
  end

  local bagCounts = {}
  if bagStr and bagStr ~= "" then
    for itemIdStr, qtyStr in string.gmatch(bagStr, "(%d+):(%d+)") do
      local itemId = tonumber(itemIdStr)
      local qty = tonumber(qtyStr)
      if itemId and qty and qty > 0 then
        bagCounts[itemId] = qty
      end
    end
  end

  return {
    spec = SanitizeSpecName(spec, nil),
    imbues = { mh = decImbue(mhStr), oh = decImbue(ohStr) },
    bagCounts = bagCounts,
    ts = time(),
  }
end

local function BroadcastSelfReport(force)
  if IsChatLocked() then return false end
  local channel = GetAddonChannel()
  if not channel then return false end
  local now = time()
  if not force and (now - state.lastSelfBroadcastTs) < SELF_BROADCAST_COOLDOWN_SEC then
    return false
  end
  local report = CollectSelfTelemetry()
  if not report then return false end

  local sendFn = (C_ChatInfo and C_ChatInfo.SendAddonMessage) or SendAddonMessage
  if not sendFn then return false end
  local payload = EncodeSelfReport(report)
  local ok = pcall(sendFn, ADDON_PREFIX, payload, channel)
  if ok then
    state.lastSelfBroadcastTs = now
  end
  return ok
end

-- ---------------------------------------------------------------------------
-- Throttled OOC NotifyInspect queue (spec + talents + permanent gear enchants)
-- Includes backoff & retry cap for offline / out-of-range / CanInspect-fail units
-- ---------------------------------------------------------------------------

local function RecordInspectFailure(shortName, reason, wasInRange)
  if not shortName then return end
  local now = time()
  local rec = state.inspectAttempts[shortName] or {
    failCount = 0,
    nextRetryTs = 0,
    lastReason = nil,
    lastAttemptTs = 0,
    attemptedInRange = false,
  }
  rec.failCount = rec.failCount + 1
  local delay = math.min(
    INSPECT_FAIL_BACKOFF_MAX_SEC,
    INSPECT_FAIL_BACKOFF_BASE_SEC * (2 ^ math.min(rec.failCount - 1, 3))
  )
  rec.nextRetryTs = now + delay
  rec.lastReason = reason
  rec.lastAttemptTs = now
  if wasInRange then rec.attemptedInRange = true end
  state.inspectAttempts[shortName] = rec
end

local function IsInspectBackedOff(shortName, now)
  local rec = state.inspectAttempts[shortName]
  if not rec then return false end
  if now < (rec.nextRetryTs or 0) then return true end
  if (rec.failCount or 0) >= MAX_INSPECT_RETRIES then
    if (now - (rec.lastAttemptTs or 0)) < INSPECT_RETRY_RESET_SEC then
      return true
    end
    -- Retry window elapsed; reset failure counter for a fresh pass
    rec.failCount = 0
  end
  return false
end

local function ResetInspectBackoffs()
  state.inspectAttempts = {}
end

local function EnqueueRaidInspects()
  if IsInCombat() or IsEncounterActive() then return end
  local now = time()
  local myName = StripRealm(UnitName and UnitName("player"))
  local queuedSet = {}
  for i = 1, #state.inspectQueue do
    queuedSet[state.inspectQueue[i].name] = true
  end

  local units = GetUnitList()
  for i = 1, #units do
    local unit = units[i]
    local okName, rawName = pcall(UnitName, unit)
    local shortName = okName and StripRealm(rawName) or nil
    if shortName and shortName ~= myName and not queuedSet[shortName] then
      local cached = state.inspectCache[shortName]
      local needsInspect = (not cached) or ((now - cached.ts) > INSPECT_CACHE_TTL_SEC)
      if needsInspect and not IsInspectBackedOff(shortName, now) then
        local okConn, connected = pcall(UnitIsConnected, unit)
        if not (okConn and SafeBool(connected)) then
          RecordInspectFailure(shortName, "offline", false)
        elseif CanInspect then
          local okCan, canInsp = pcall(CanInspect, unit, false)
          if okCan and SafeBool(canInsp) then
            state.inspectQueue[#state.inspectQueue + 1] = { unit = unit, name = shortName }
            queuedSet[shortName] = true
          else
            RecordInspectFailure(shortName, "out_of_range", false)
          end
        end
      end
    end
  end
end

local function StepInspectQueue()
  if IsInCombat() or IsEncounterActive() then return end
  if not (NotifyInspect and CanInspect) then return end

  local nowMono = GetTime and GetTime() or time()

  -- Recover if a prior NotifyInspect never received INSPECT_READY
  if state.inspectPendingName and (nowMono - (state.inspectPendingSince or 0)) >= INSPECT_TIMEOUT_SEC then
    RecordInspectFailure(state.inspectPendingName, "timeout", true)
    state.inspectPendingUnit = nil
    state.inspectPendingName = nil
    state.inspectPendingSince = 0
  end

  if #state.inspectQueue == 0 then return end
  if (nowMono - state.lastInspectRequestTs) < INSPECT_THROTTLE_SEC then return end

  while #state.inspectQueue > 0 do
    local nextItem = table.remove(state.inspectQueue, 1)
    local unit = nextItem.unit
    local shortName = nextItem.name
    local okConn, connected = pcall(UnitIsConnected, unit)
    if not (okConn and SafeBool(connected)) then
      RecordInspectFailure(shortName, "offline", false)
    else
      local okCan, canInsp = pcall(CanInspect, unit, false)
      if okCan and SafeBool(canInsp) then
        local rec = state.inspectAttempts[shortName] or {
          failCount = 0,
          nextRetryTs = 0,
          lastReason = nil,
          lastAttemptTs = 0,
          attemptedInRange = false,
        }
        rec.attemptedInRange = true
        rec.lastAttemptTs = time()
        state.inspectAttempts[shortName] = rec

        state.inspectPendingUnit = unit
        state.inspectPendingName = shortName
        state.inspectPendingSince = nowMono
        state.lastInspectRequestTs = nowMono
        pcall(NotifyInspect, unit)
        return
      else
        RecordInspectFailure(shortName, "out_of_range", false)
      end
    end
  end
end

local function ApplyInspectDataToSnapshot(snap, shortName, inspectData)
  if not snap or not snap.players or not inspectData then return end
  local p = snap.players[shortName]
  if not p then return end
  if inspectData.spec and not p.spec then
    p.spec = inspectData.spec
  end
  if inspectData.rawSpecId and not p.rawSpecId then
    p.rawSpecId = inspectData.rawSpecId
  end
  if inspectData.talentTabs and not p.talentTabs then
    p.talentTabs = DeepCopy(inspectData.talentTabs)
  end
  if inspectData.talentNodes and not p.talentNodes then
    p.talentNodes = DeepCopy(inspectData.talentNodes)
  end
  if inspectData.gearEnchants then
    p.gearEnchants = DeepCopy(inspectData.gearEnchants)
  end
end

local function HandleInspectReady(inspectGUID)
  if IsInCombat() or IsEncounterActive() then return end
  local safeGuid = SafeString(inspectGUID)
  if not safeGuid then return end

  local matchedUnit, matchedName = nil, nil
  local units = GetUnitList()
  for i = 1, #units do
    local u = units[i]
    local okG, uGuid = pcall(UnitGUID, u)
    if okG and SafeString(uGuid) == safeGuid then
      matchedUnit = u
      local okN, rawN = pcall(UnitName, u)
      matchedName = okN and StripRealm(rawN) or nil
      break
    end
  end

  if not matchedUnit or not matchedName then return end

  local classFile = nil
  if UnitClass then
    local okC, _, cFile = pcall(UnitClass, matchedUnit)
    classFile = okC and SafeString(cFile) or nil
  end

  local specData = ResolveUnitSpecData(matchedUnit, true, classFile)

  local gearEnchants = {}
  if GetInventoryItemLink then
    for i = 1, #INSPECT_SLOTS do
      local slot = INSPECT_SLOTS[i]
      local okL, link = pcall(GetInventoryItemLink, matchedUnit, slot)
      if okL and SafeString(link) then
        local enchId = ParsePermanentEnchantFromLink(link)
        if enchId ~= nil then
          gearEnchants[slot] = enchId
        end
      end
    end
  end

  local entry = {
    spec = specData.spec,
    rawSpecId = specData.rawSpecId,
    talentTabs = specData.talentTabs,
    talentNodes = specData.talentNodes,
    gearEnchants = gearEnchants,
    ts = time(),
  }
  state.inspectCache[matchedName] = entry
  state.inspectAttempts[matchedName] = nil

  if state.latestOocSnapshot then
    ApplyInspectDataToSnapshot(state.latestOocSnapshot, matchedName, entry)
  end
  if state.activeReadyCheckSnap then
    ApplyInspectDataToSnapshot(state.activeReadyCheckSnap, matchedName, entry)
  end

  if ClearInspectPlayer then
    pcall(ClearInspectPlayer)
  end
  state.inspectPendingUnit = nil
  state.inspectPendingName = nil
  state.inspectPendingSince = 0
end

-- ---------------------------------------------------------------------------
-- Helpful aura capture (OOC only, ShouldAurasBeSecret + pcall + issecretvalue)
-- ---------------------------------------------------------------------------

local function ReadUnitHelpfulAuras(unit)
  if IsAurasRestricted() then
    return nil, true
  end
  if not (C_UnitAuras and C_UnitAuras.GetAuraDataByIndex) then
    return {}, false
  end

  local auras = {}
  local sawPartial = false
  local nowGetTime = GetTime and GetTime() or 0

  for idx = 1, 60 do
    local ok, aura = pcall(C_UnitAuras.GetAuraDataByIndex, unit, idx, "HELPFUL")
    if not ok then
      sawPartial = true
      break
    end
    if aura == nil then
      break
    end
    if IsSecret(aura) or type(aura) ~= "table" then
      sawPartial = true
    else
      local spellId = SafeNumber(aura.spellId)
      local name = SafeString(aura.name)
      local expTime = SafeNumber(aura.expirationTime) or 0
      local duration = SafeNumber(aura.duration) or 0
      if spellId and spellId > 0 then
        local remSec = nil
        if expTime > 0 and nowGetTime > 0 then
          remSec = math.max(0, math.floor(expTime - nowGetTime))
        end
        auras[#auras + 1] = {
          spellId = spellId,
          name = name or ("Spell " .. tostring(spellId)),
          expirationTime = expTime,
          duration = duration,
          remSec = remSec,
        }
      else
        -- Aura existed but spellId was secret/masked; never assume missing.
        sawPartial = true
      end
    end
  end

  return auras, sawPartial
end

-- ---------------------------------------------------------------------------
-- Full OOC Raid Snapshot Builder
-- ---------------------------------------------------------------------------

local function AddPartialReason(reasons, reason)
  for i = 1, #reasons do
    if reasons[i] == reason then return end
  end
  reasons[#reasons + 1] = reason
end

local function CaptureOocSnapshot(trigger, meta)
  if IsAurasRestricted() then
    return nil
  end

  CollectSelfTelemetry()
  local now = time()
  local units = GetUnitList()
  local players = {}
  local partial = false
  local partialReasons = {}
  local groupSize = 0
  local inspectPendingCount = 0
  local inspectUnreachableCount = 0
  local attemptedMissingCacheCount = 0

  for i = 1, #units do
    local unit = units[i]
    local okExists, exists = pcall(UnitExists, unit)
    if okExists and SafeBool(exists) then
      local okName, rawName = pcall(UnitName, unit)
      local shortName = okName and StripRealm(rawName) or nil
      if not shortName then
        partial = true
        AddPartialReason(partialReasons, "secret_unit_name")
      else
        groupSize = groupSize + 1
        local classFile = nil
        if UnitClass then
          local okC, _, cFile = pcall(UnitClass, unit)
          classFile = okC and SafeString(cFile) or nil
        end

        local auras, aurasPartial = ReadUnitHelpfulAuras(unit)
        if aurasPartial then
          partial = true
          AddPartialReason(partialReasons, "secret_or_blocked_auras")
        end

        local insp = state.inspectCache[shortName]
        local attempt = state.inspectAttempts[shortName]
        local peer = state.peerCache[shortName]
        local peerFresh = peer and ((now - peer.ts) <= PEER_CACHE_TTL_SEC) or false
        local spec = (peerFresh and SanitizeSpecName(peer.spec, classFile))
          or (insp and SanitizeSpecName(insp.spec, classFile))
          or nil

        local hasInspectCache = (insp ~= nil)
        if not hasInspectCache then
          inspectPendingCount = inspectPendingCount + 1
          if attempt and attempt.attemptedInRange then
            attemptedMissingCacheCount = attemptedMissingCacheCount + 1
          elseif attempt and (attempt.lastReason == "offline" or attempt.lastReason == "out_of_range") then
            inspectUnreachableCount = inspectUnreachableCount + 1
          end
        elseif (now - insp.ts) > INSPECT_CACHE_TTL_SEC then
          inspectPendingCount = inspectPendingCount + 1
        end

        players[shortName] = {
          class = classFile or "UNKNOWN",
          spec = spec,
          rawSpecId = insp and insp.rawSpecId or nil,
          talentTabs = insp and insp.talentTabs and DeepCopy(insp.talentTabs) or nil,
          talentNodes = insp and insp.talentNodes and DeepCopy(insp.talentNodes) or nil,
          auras = auras or {},
          aurasPartial = aurasPartial and true or false,
          gearEnchants = insp and DeepCopy(insp.gearEnchants) or {},
          imbues = peerFresh and DeepCopy(peer.imbues) or {},
          bagCounts = peerFresh and DeepCopy(peer.bagCounts) or {},
          reported = peerFresh,
        }
      end
    end
  end

  -- Only flag inspect_queue_incomplete when players actually attempted in-range still lack
  -- cached spec/gear data; routine queue lag with existing cache is informational only.
  if attemptedMissingCacheCount > 0 then
    partial = true
    AddPartialReason(partialReasons, "inspect_queue_incomplete")
  end

  local zoneName = nil
  if GetInstanceInfo then
    local okZ, zName = pcall(GetInstanceInfo)
    zoneName = okZ and SafeString(zName) or nil
  end

  local snap = {
    ts = now,
    raidNight = ComputeRaidNight(now),
    trigger = trigger or "OOC_POLL",
    initiator = meta and meta.initiator or nil,
    initiatorSecret = (meta and meta.initiatorSecret) and true or false,
    encounterId = meta and meta.encounterId or nil,
    encounterName = meta and meta.encounterName or nil,
    zoneName = zoneName,
    groupSize = groupSize,
    inspectQueuePending = #state.inspectQueue,
    inspectPendingCount = inspectPendingCount,
    inspectUnreachableCount = inspectUnreachableCount,
    partial = partial,
    partialReasons = partialReasons,
    players = players,
  }

  state.latestOocSnapshot = snap
  return snap
end

-- Freeze the freshest OOC snapshot on pull/combat/restriction transition (ZERO restricted reads)
local function FreezePullSnapshot(trigger, encounterId, encounterName, groupSize)
  local now = time()

  -- If we already committed a snapshot seconds ago for this pull (e.g. RESTRICTION_ACTIVATING
  -- followed immediately by PLAYER_REGEN_DISABLED and ENCOUNTER_START), enrich that record in place.
  EnsureDB()
  local snaps = BFFSRaidSnapshotDB.snapshots
  local last = snaps[#snaps]
  if state.pullFrozen and last and (now - (last.ts or 0)) <= RECENT_PULL_COMMIT_WINDOW_SEC then
    if encounterId and not last.encounterId then last.encounterId = encounterId end
    if encounterName and not last.encounterName then last.encounterName = encounterName end
    if groupSize and groupSize > 0 then last.groupSize = groupSize end
    return last
  end

  local base = state.latestOocSnapshot
  if not base then
    -- No OOC baseline existed before combat began; record a minimal partial marker without calling secret APIs.
    base = {
      ts = now,
      raidNight = ComputeRaidNight(now),
      trigger = trigger,
      groupSize = groupSize or (GetNumGroupMembers and GetNumGroupMembers()) or 1,
      partial = true,
      partialReasons = { "no_ooc_snapshot_before_combat" },
      players = {},
    }
  else
    base = DeepCopy(base)
    base.trigger = trigger
    base.snapshotAgeSec = math.max(0, now - (base.ts or now))
    base.ts = now
    base.raidNight = ComputeRaidNight(now)
    -- Report queue lag as informational without forcing partial=true when cached data exists
    base.inspectQueuePending = #state.inspectQueue
  end

  if encounterId then base.encounterId = encounterId end
  if encounterName then base.encounterName = encounterName end
  if groupSize and groupSize > 0 then base.groupSize = groupSize end

  state.pullFrozen = true
  state.lastPullCommitTs = now
  return CommitSnapshot(base)
end

-- ---------------------------------------------------------------------------
-- Copyable JSON Export Modal (mitigates WoW: Forever 16001 cold-restart SV bug)
-- ---------------------------------------------------------------------------

local function EscapeJsonString(s)
  return (tostring(s)
    :gsub("\\", "\\\\")
    :gsub('"', '\\"')
    :gsub("\n", "\\n")
    :gsub("\r", "\\r")
    :gsub("\t", "\\t"))
end

local function ToJson(val)
  local t = type(val)
  if val == nil then return "null" end
  if t == "boolean" then return val and "true" or "false" end
  if t == "number" then
    if val ~= val or val == math.huge or val == -math.huge then return "null" end
    return tostring(val)
  end
  if t == "string" then return '"' .. EscapeJsonString(val) .. '"' end
  if t == "table" then
    -- Detect sequential array
    local count = 0
    local maxIdx = 0
    local isArray = true
    for k in pairs(val) do
      if type(k) ~= "number" or k < 1 or math.floor(k) ~= k then
        isArray = false
        break
      end
      count = count + 1
      if k > maxIdx then maxIdx = k end
    end
    if isArray and count == maxIdx then
      local parts = {}
      for i = 1, maxIdx do
        parts[i] = ToJson(val[i])
      end
      return "[" .. table.concat(parts, ",") .. "]"
    end
    local keys = {}
    for k in pairs(val) do keys[#keys + 1] = k end
    table.sort(keys, function(a, b) return tostring(a) < tostring(b) end)
    local parts = {}
    for i = 1, #keys do
      local k = keys[i]
      parts[i] = '"' .. EscapeJsonString(tostring(k)) .. '":' .. ToJson(val[k])
    end
    return "{" .. table.concat(parts, ",") .. "}"
  end
  return "null"
end

local function ShowExportModal(text)
  if not CreateFrame then
    Print("Export frame unavailable.")
    return
  end
  if not state.exportFrame then
    local f = CreateFrame("Frame", "BFFSRaidSnapshotExportFrame", UIParent, "BasicFrameTemplateWithInset")
    f:SetSize(640, 420)
    f:SetPoint("CENTER")
    f:SetMovable(true)
    f:EnableMouse(true)
    f:RegisterForDrag("LeftButton")
    f:SetScript("OnDragStart", f.StartMoving)
    f:SetScript("OnDragStop", f.StopMovingOrSizing)
    if f.TitleText then
      f.TitleText:SetText("BFFS Raid Snapshot — Export JSON (Ctrl+C to copy)")
    end

    local scroll = CreateFrame("ScrollFrame", nil, f, "UIPanelScrollFrameTemplate")
    scroll:SetPoint("TOPLEFT", 14, -34)
    scroll:SetPoint("BOTTOMRIGHT", -34, 14)

    local edit = CreateFrame("EditBox", nil, scroll)
    edit:SetMultiLine(true)
    edit:SetFontObject(ChatFontNormal)
    edit:SetWidth(580)
    edit:SetAutoFocus(true)
    edit:SetScript("OnEscapePressed", function() f:Hide() end)
    scroll:SetScrollChild(edit)
    f.editBox = edit
    state.exportFrame = f
  end

  state.exportFrame:Show()
  state.exportFrame.editBox:SetText(text)
  state.exportFrame.editBox:HighlightText()
  state.exportFrame.editBox:SetFocus()
end

-- ---------------------------------------------------------------------------
-- Event dispatcher (strictly OOC reads; ZERO CLEU)
-- ---------------------------------------------------------------------------

local frame = CreateFrame("Frame", "BFFSRaidSnapshotFrame")

frame:RegisterEvent("ADDON_LOADED")
frame:RegisterEvent("PLAYER_ENTERING_WORLD")
frame:RegisterEvent("GROUP_ROSTER_UPDATE")
frame:RegisterEvent("READY_CHECK")
frame:RegisterEvent("READY_CHECK_CONFIRM")
frame:RegisterEvent("READY_CHECK_FINISHED")
frame:RegisterEvent("INSPECT_READY")
frame:RegisterEvent("CHAT_MSG_ADDON")
frame:RegisterEvent("ADDON_RESTRICTION_STATE_CHANGED")
frame:RegisterEvent("PLAYER_REGEN_DISABLED")
frame:RegisterEvent("PLAYER_REGEN_ENABLED")
frame:RegisterEvent("ENCOUNTER_START")

local function StartOocPollTicker()
  if state.pollTicker or not (C_Timer and C_Timer.NewTicker) then return end
  state.pollTicker = C_Timer.NewTicker(POLL_INTERVAL_SEC, function()
    if IsAurasRestricted() then return end
    if IsInRaid and IsInRaid() then
      EnqueueRaidInspects()
      StepInspectQueue()
      BroadcastSelfReport(false)
      CaptureOocSnapshot("OOC_POLL")
    end
  end)
end

local function HandleReadyCheck(initiator)
  local safeInit = SafeString(initiator)
  local initSecret = (initiator ~= nil) and (safeInit == nil)

  if not IsAurasRestricted() then
    ResetInspectBackoffs()
    BroadcastSelfReport(true)
    EnqueueRaidInspects()
    StepInspectQueue()
    local snap = CaptureOocSnapshot("READY_CHECK", {
      initiator = safeInit,
      initiatorSecret = initSecret,
    })
    if snap then
      snap.readyCheck = {
        startedAt = time(),
        finishedAt = nil,
        confirms = {},
      }
      state.activeReadyCheckSnap = CommitSnapshot(snap)
      Print(string.format(
        "READY_CHECK snapshot captured (%d players, initiator=%s%s).",
        snap.groupSize or 0,
        safeInit or (initSecret and "<secret>" or "<unknown>"),
        snap.partial and ", partial" or ""
      ))
    end
  else
    Print("READY_CHECK fired while restricted — kept last OOC snapshot.")
  end
end

local function HandleReadyCheckConfirm(unit, isReady)
  if not state.activeReadyCheckSnap then return end
  if type(state.activeReadyCheckSnap.readyCheck) ~= "table" then return end

  local okN, rawName = pcall(UnitName, unit)
  local shortName = okN and StripRealm(rawName) or nil
  if not shortName then return end

  local readyBool = SafeBool(isReady)
  if readyBool == nil then
    state.activeReadyCheckSnap.readyCheck.confirms[shortName] = {
      status = "arrived",
      secret = true,
      ts = time(),
    }
  else
    state.activeReadyCheckSnap.readyCheck.confirms[shortName] = {
      status = readyBool and "ready" or "not_ready",
      secret = false,
      ts = time(),
    }
  end
end

local function HandleReadyCheckFinished(preempted)
  if not state.activeReadyCheckSnap then return end
  if type(state.activeReadyCheckSnap.readyCheck) == "table" then
    state.activeReadyCheckSnap.readyCheck.finishedAt = time()
    local safePre = SafeBool(preempted)
    if safePre ~= nil then
      state.activeReadyCheckSnap.readyCheck.preempted = safePre
    end
  end

  -- Refresh once more while still OOC so late peer reports / inspects merge in
  if not IsAurasRestricted() then
    local fresh = CaptureOocSnapshot("READY_CHECK_FINISHED", {
      initiator = state.activeReadyCheckSnap.initiator,
      initiatorSecret = state.activeReadyCheckSnap.initiatorSecret,
    })
    if fresh then
      state.activeReadyCheckSnap.players = DeepCopy(fresh.players)
      state.activeReadyCheckSnap.partial = fresh.partial
      state.activeReadyCheckSnap.partialReasons = DeepCopy(fresh.partialReasons)
      state.activeReadyCheckSnap.groupSize = fresh.groupSize
      state.activeReadyCheckSnap.inspectQueuePending = fresh.inspectQueuePending
      state.activeReadyCheckSnap.inspectPendingCount = fresh.inspectPendingCount
      state.activeReadyCheckSnap.inspectUnreachableCount = fresh.inspectUnreachableCount
    end
  end

  state.activeReadyCheckSnap = nil
end

local function HandleAddonMessage(prefix, text, channel, sender)
  if SafeString(prefix) ~= ADDON_PREFIX then return end
  local senderName = StripRealm(sender)
  if not senderName then return end

  local decoded = DecodeSelfReport(text)
  if not decoded then return end
  state.peerCache[senderName] = decoded

  -- Merge into latestOocSnapshot & activeReadyCheckSnap immediately
  local function mergePeer(snap)
    if not snap or not snap.players then return end
    local p = snap.players[senderName]
    if not p then return end
    if decoded.spec and not p.spec then p.spec = decoded.spec end
    p.imbues = DeepCopy(decoded.imbues)
    p.bagCounts = DeepCopy(decoded.bagCounts)
    p.reported = true
  end
  mergePeer(state.latestOocSnapshot)
  mergePeer(state.activeReadyCheckSnap)
end

local function HandleRestrictionStateChanged(restrictionType, restrictionState)
  if not (Enum and Enum.AddOnRestrictionType and Enum.AddOnRestrictionState) then return end
  local safeType = SafeNumber(restrictionType)
  local safeState = SafeNumber(restrictionState)
  if not safeType or not safeState then return end

  local isCombatOrEnc = (safeType == Enum.AddOnRestrictionType.Combat)
    or (safeType == Enum.AddOnRestrictionType.Encounter)
  local isActivating = (safeState == Enum.AddOnRestrictionState.Activating)

  if isCombatOrEnc and isActivating then
    -- Activating fires right before enforcement; refresh if still readable, then freeze.
    if not IsAurasRestricted() then
      CaptureOocSnapshot("RESTRICTION_ACTIVATING")
    end
    FreezePullSnapshot("RESTRICTION_ACTIVATING", nil, nil, nil)
  end
end

frame:SetScript("OnEvent", function(_, event, ...)
  if event == "ADDON_LOADED" then
    local loadedName = ...
    if SafeString(loadedName) == ADDON_NAME then
      EnsureDB()
      if C_ChatInfo and C_ChatInfo.RegisterAddonMessagePrefix then
        pcall(C_ChatInfo.RegisterAddonMessagePrefix, ADDON_PREFIX)
      end
      state.initialized = true
      StartOocPollTicker()
      Print("v" .. ADDON_VERSION .. " loaded (OOC pre-pull mode; /bffs status).")
    end
  elseif event == "PLAYER_ENTERING_WORLD" or event == "GROUP_ROSTER_UPDATE" then
    if not IsAurasRestricted() and IsInRaid and IsInRaid() then
      EnqueueRaidInspects()
      StepInspectQueue()
    end
  elseif event == "READY_CHECK" then
    local initiator = ...
    HandleReadyCheck(initiator)
  elseif event == "READY_CHECK_CONFIRM" then
    local unit, isReady = ...
    HandleReadyCheckConfirm(unit, isReady)
  elseif event == "READY_CHECK_FINISHED" then
    local preempted = ...
    HandleReadyCheckFinished(preempted)
  elseif event == "INSPECT_READY" then
    local guid = ...
    HandleInspectReady(guid)
  elseif event == "CHAT_MSG_ADDON" then
    local prefix, text, channel, sender = ...
    HandleAddonMessage(prefix, text, channel, sender)
  elseif event == "ADDON_RESTRICTION_STATE_CHANGED" then
    local rType, rState = ...
    HandleRestrictionStateChanged(rType, rState)
  elseif event == "PLAYER_REGEN_DISABLED" then
    FreezePullSnapshot("PLAYER_REGEN_DISABLED", nil, nil, nil)
  elseif event == "ENCOUNTER_START" then
    local encId, encName, _, groupSize = ...
    FreezePullSnapshot(
      "ENCOUNTER_START",
      SafeNumber(encId),
      SafeString(encName),
      SafeNumber(groupSize)
    )
  elseif event == "PLAYER_REGEN_ENABLED" then
    state.pullFrozen = false
    if not IsAurasRestricted() and IsInRaid and IsInRaid() then
      EnqueueRaidInspects()
    end
  end
end)

-- ---------------------------------------------------------------------------
-- Slash commands: /bffs snap | status | clear [YYYY-MM-DD] | export
-- ---------------------------------------------------------------------------

SLASH_BFFSRAIDSNAPSHOT1 = "/bffs"
SlashCmdList["BFFSRAIDSNAPSHOT"] = function(rawMsg)
  EnsureDB()
  local msg = (rawMsg or ""):match("^%s*(.-)%s*$")
  local cmd, arg = msg:match("^(%S+)%s*(.*)$")
  cmd = (cmd or "status"):lower()

  if cmd == "snap" then
    if IsAurasRestricted() then
      Print("Cannot capture live snapshot during combat/encounter restriction (OOC only).")
      return
    end
    BroadcastSelfReport(true)
    EnqueueRaidInspects()
    StepInspectQueue()
    local snap = CaptureOocSnapshot("MANUAL")
    if snap then
      CommitSnapshot(snap)
      Print(string.format(
        "Manual snapshot stored (%d players, night=%s, total=%d%s).",
        snap.groupSize or 0,
        snap.raidNight or "?",
        #BFFSRaidSnapshotDB.snapshots,
        snap.partial and ", partial" or ""
      ))
    end
  elseif cmd == "status" then
    local snaps = BFFSRaidSnapshotDB.snapshots
    local last = snaps[#snaps]
    local peerCount = 0
    for _ in pairs(state.peerCache) do peerCount = peerCount + 1 end
    local inspCount = 0
    for _ in pairs(state.inspectCache) do inspCount = inspCount + 1 end
    local backedOffCount = 0
    local nowSec = time()
    for name in pairs(state.inspectAttempts) do
      if IsInspectBackedOff(name, nowSec) then backedOffCount = backedOffCount + 1 end
    end
    Print(string.format(
      "v%s | snapshots=%d/%d | restricted=%s | inspectQueue=%d (cached=%d, backedOff=%d) | addonPeers=%d | last=%s",
      ADDON_VERSION,
      #snaps,
      BFFSRaidSnapshotDB.maxSnapshots or MAX_SNAPSHOTS,
      tostring(IsAurasRestricted()),
      #state.inspectQueue,
      inspCount,
      backedOffCount,
      peerCount,
      last and (tostring(last.trigger) .. " @" .. tostring(last.raidNight) .. " (" .. tostring(last.groupSize) .. "p)") or "none"
    ))
  elseif cmd == "clear" then
    local nightFilter = (arg and arg ~= "") and arg or nil
    if nightFilter then
      local kept = {}
      local removed = 0
      for i = 1, #BFFSRaidSnapshotDB.snapshots do
        local s = BFFSRaidSnapshotDB.snapshots[i]
        if s.raidNight == nightFilter then
          removed = removed + 1
        else
          kept[#kept + 1] = s
        end
      end
      BFFSRaidSnapshotDB.snapshots = kept
      Print(string.format("Cleared %d snapshot(s) for %s (%d remaining).", removed, nightFilter, #kept))
    else
      local count = #BFFSRaidSnapshotDB.snapshots
      BFFSRaidSnapshotDB.snapshots = {}
      Print(string.format("Cleared all %d stored snapshot(s).", count))
    end
  elseif cmd == "export" then
    local snaps = BFFSRaidSnapshotDB.snapshots
    if #snaps == 0 then
      Print("No snapshots stored yet. Run /bffs snap out of combat first.")
      return
    end
    ShowExportModal(ToJson(BFFSRaidSnapshotDB))
  else
    Print("Usage: /bffs snap | /bffs status | /bffs clear [YYYY-MM-DD] | /bffs export")
  end
end
