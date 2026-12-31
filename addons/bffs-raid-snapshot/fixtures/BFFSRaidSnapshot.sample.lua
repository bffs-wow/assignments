-- Sample WoW: Forever SavedVariables fixture for BFFS Raid Snapshot (Issue #123 / T31)
-- Mirrors the exact Lua SavedVariables schema written by BFFSRaidSnapshot.lua.
-- Used by: node scripts/import-addon-snapshots.mjs --self-check
BFFSRaidSnapshotDB = {
	["schemaVersion"] = 1,
	["addonVersion"] = "0.2.0",
	["maxSnapshots"] = 200,
	["snapshots"] = {
		[1] = {
			["ts"] = 1798506000,
			["raidNight"] = "2026-12-28",
			["trigger"] = "READY_CHECK",
			["initiator"] = "Sokr",
			["initiatorSecret"] = false,
			["zoneName"] = "Hyjal Summit",
			["groupSize"] = 5,
			["partial"] = true,
			["partialReasons"] = {
				[1] = "secret_or_blocked_auras",
			},
			["readyCheck"] = {
				["startedAt"] = 1798506000,
				["finishedAt"] = 1798506018,
				["preempted"] = false,
				["confirms"] = {
					["Sokr"] = {
						["status"] = "ready",
						["secret"] = false,
						["ts"] = 1798506001,
					},
					["Apple Pi"] = {
						["status"] = "ready",
						["secret"] = false,
						["ts"] = 1798506003,
					},
					["Thunder Mage"] = {
						["status"] = "arrived",
						["secret"] = true,
						["ts"] = 1798506005,
					},
					["Miyo Xd"] = {
						["status"] = "ready",
						["secret"] = false,
						["ts"] = 1798506006,
					},
					["Ragorog"] = {
						["status"] = "not_ready",
						["secret"] = false,
						["ts"] = 1798506010,
					},
				},
			},
			["players"] = {
				["Sokr"] = {
					["class"] = "WARRIOR",
					["spec"] = "Protection",
					["aurasPartial"] = false,
					["reported"] = true,
					["auras"] = {
						[1] = {
							["spellId"] = 17626,
							["name"] = "Flask of the Titans",
							["expirationTime"] = 18500.5,
							["duration"] = 7200,
							["remSec"] = 6120,
						},
						[2] = {
							["spellId"] = 17538,
							["name"] = "Elixir of the Mongoose",
							["expirationTime"] = 15800.0,
							["duration"] = 3600,
							["remSec"] = 3420,
						},
						[3] = {
							["spellId"] = 1249520,
							["name"] = "Well Fed",
							["expirationTime"] = 14180.0,
							["duration"] = 1800,
							["remSec"] = 1800,
						},
						[4] = {
							["spellId"] = 1243969,
							["name"] = "Well Fed XP Boost",
							["expirationTime"] = 14180.0,
							["duration"] = 1800,
							["remSec"] = 1800,
						},
					},
					["gearEnchants"] = {
						[2] = 1249060,
						[5] = 20026,
						[7] = 15564,
						[8] = 13890,
						[9] = 13945,
						[10] = 13948,
						[15] = 20015,
						[16] = 1900,
						[17] = 1894,
					},
					["imbues"] = {
						["mh"] = {
							["enchantId"] = 2506,
							["remSec"] = 1620,
							["charges"] = 0,
						},
					},
					["bagCounts"] = {
						[13455] = 4, -- Greater Stoneshield Potion (informational per T29)
						[13442] = 5, -- Mighty Rage Potion (informational per T29)
					},
				},
				["Apple Pi"] = {
					["class"] = "PALADIN",
					["spec"] = "Protection",
					["aurasPartial"] = false,
					["reported"] = true,
					["auras"] = {
						[1] = {
							["spellId"] = 17539,
							["name"] = "Greater Arcane Elixir",
							["expirationTime"] = 15200.0,
							["duration"] = 3600,
							["remSec"] = 2820,
						},
						[2] = {
							["spellId"] = 1249520,
							["name"] = "Well Fed",
							["expirationTime"] = 14100.0,
							["duration"] = 1800,
							["remSec"] = 1720,
						},
					},
					["gearEnchants"] = {
						[2] = 1249060,
						[5] = 20026,
						[16] = 2504,
					},
					["imbues"] = {
						["mh"] = {
							["enchantId"] = 2627,
							["remSec"] = 1500,
							["charges"] = 4,
						},
					},
					["bagCounts"] = {
						[13444] = 5, -- Major Mana Potion (informational per T29)
					},
				},
				["Thunder Mage"] = {
					["class"] = "MAGE",
					["spec"] = "Fire",
					["aurasPartial"] = false,
					["reported"] = true,
					["auras"] = {
						[1] = {
							["spellId"] = 1243969,
							["name"] = "Well Fed XP Boost",
							["expirationTime"] = 14000.0,
							["duration"] = 1800,
							["remSec"] = 1620,
						},
					},
					["gearEnchants"] = {
						[5] = 20025,
						[16] = 2504,
					},
					["imbues"] = {
						["mh"] = {
							["enchantId"] = 2627,
							["remSec"] = 1440,
							["charges"] = 3,
						},
					},
					["bagCounts"] = {
						[13444] = 5, -- Major Mana Potion (informational per T29)
						[12662] = 3, -- Demonic Rune (informational per T29)
					},
				},
				["Miyo Xd"] = {
					["class"] = "ROGUE",
					["spec"] = "Combat",
					["aurasPartial"] = false,
					["reported"] = false, -- single-client capture: imbues must be unreported, NOT missing
					["auras"] = {
						[1] = {
							["spellId"] = 17538,
							["name"] = "Elixir of the Mongoose",
							["expirationTime"] = 15400.0,
							["duration"] = 3600,
							["remSec"] = 3020,
						},
						[2] = {
							["spellId"] = 1249520,
							["name"] = "Well Fed",
							["expirationTime"] = 14050.0,
							["duration"] = 1800,
							["remSec"] = 1670,
						},
					},
					["gearEnchants"] = {
						[5] = 20025,
						[16] = 1900,
						[17] = 1900,
					},
					["imbues"] = {},
					["bagCounts"] = {},
				},
				["Ragorog"] = {
					["class"] = "HUNTER",
					["spec"] = "Marksmanship",
					["aurasPartial"] = true, -- secret/blocked aura read: must be PARTIAL, zero false violations
					["reported"] = false,
					["auras"] = {},
					["gearEnchants"] = {},
					["imbues"] = {},
					["bagCounts"] = {},
				},
				["BrokenSpecPal"] = {
					["class"] = "PALADIN",
					["spec"] = "Paladin", -- Forever class-only spec bug (T32): must stay UNRESOLVED without talents/WCL
					["rawSpecId"] = 1451,
					["aurasPartial"] = false,
					["reported"] = false,
					["auras"] = {
						[1] = {
							["spellId"] = 17539,
							["name"] = "Greater Arcane Elixir",
							["expirationTime"] = 15200.0,
							["duration"] = 3600,
							["remSec"] = 2820,
						},
						[2] = {
							["spellId"] = 1249520,
							["name"] = "Well Fed",
							["expirationTime"] = 14100.0,
							["duration"] = 1800,
							["remSec"] = 1720,
						},
					},
					["gearEnchants"] = {
						[16] = 2504,
					},
					["imbues"] = {},
					["bagCounts"] = {},
				},
				["TalentNodePal"] = {
					["class"] = "PALADIN",
					["spec"] = "Paladin", -- Class-only spec recovered via Forever C_Traits Protection nodeIDs
					["rawSpecId"] = 1451,
					["talentNodes"] = {
						[105625] = 1,
						[105626] = 5,
						[105627] = 5,
						[105628] = 1,
						[105630] = 3,
						[105634] = 3,
						[105636] = 5,
						[105707] = 5,
						[110874] = 2,
						[110875] = 1,
						[110879] = 3,
					},
					["aurasPartial"] = false,
					["reported"] = false,
					["auras"] = {
						[1] = {
							["spellId"] = 17539,
							["name"] = "Greater Arcane Elixir",
							["expirationTime"] = 15200.0,
							["duration"] = 3600,
							["remSec"] = 2820,
						},
						[2] = {
							["spellId"] = 1249520,
							["name"] = "Well Fed",
							["expirationTime"] = 14100.0,
							["duration"] = 1800,
							["remSec"] = 1720,
						},
					},
					["gearEnchants"] = {
						[16] = 2504,
					},
					["imbues"] = {},
					["bagCounts"] = {},
				},
				["TalentTabSham"] = {
					["class"] = "SHAMAN",
					["spec"] = "Shaman", -- Class-only spec recovered via Classic talentTabs
					["talentTabs"] = {
						[1] = { ["name"] = "Elemental", ["points"] = 10 },
						[2] = { ["name"] = "Enhancement", ["points"] = 31 },
						[3] = { ["name"] = "Restoration", ["points"] = 10 },
					},
					["aurasPartial"] = false,
					["reported"] = false,
					["auras"] = {
						[1] = {
							["spellId"] = 17628,
							["name"] = "Flask of Supreme Power",
							["expirationTime"] = 19500.0,
							["duration"] = 7200,
							["remSec"] = 7100,
						},
						[2] = {
							["spellId"] = 17538,
							["name"] = "Elixir of the Mongoose",
							["expirationTime"] = 15400.0,
							["duration"] = 3600,
							["remSec"] = 3020,
						},
						[3] = {
							["spellId"] = 1249520,
							["name"] = "Well Fed",
							["expirationTime"] = 14100.0,
							["duration"] = 1800,
							["remSec"] = 1720,
						},
					},
					["gearEnchants"] = {
						[16] = 1900,
					},
					["imbues"] = {},
					["bagCounts"] = {},
				},
			},
		},
		[2] = {
			["ts"] = 1798506042,
			["raidNight"] = "2026-12-28",
			["trigger"] = "ENCOUNTER_START",
			["encounterId"] = 3337,
			["encounterName"] = "Bandalar, Summit Guardian",
			["zoneName"] = "Hyjal Summit",
			["groupSize"] = 20,
			["snapshotAgeSec"] = 3,
			["inspectQueuePending"] = 3,
			["inspectPendingCount"] = 1,
			["inspectUnreachableCount"] = 1,
			["partial"] = false,
			["partialReasons"] = {},
			["players"] = {
				["Sokr"] = {
					["class"] = "WARRIOR",
					["spec"] = "Protection",
					["aurasPartial"] = false,
					["reported"] = true,
					["auras"] = {
						[1] = {
							["spellId"] = 17626,
							["name"] = "Flask of the Titans",
							["expirationTime"] = 18500.5,
							["duration"] = 7200,
							["remSec"] = 6078,
						},
						[2] = {
							["spellId"] = 17538,
							["name"] = "Elixir of the Mongoose",
							["expirationTime"] = 15800.0,
							["duration"] = 3600,
							["remSec"] = 3378,
						},
						[3] = {
							["spellId"] = 1249520,
							["name"] = "Well Fed",
							["expirationTime"] = 14180.0,
							["duration"] = 1800,
							["remSec"] = 1758,
						},
					},
					["gearEnchants"] = {
						[16] = 1900,
					},
					["imbues"] = {
						["mh"] = {
							["enchantId"] = 2506,
							["remSec"] = 1578,
							["charges"] = 0,
						},
					},
					["bagCounts"] = {
						[13455] = 4,
					},
				},
				["Apple Pi"] = {
					["class"] = "PALADIN",
					["spec"] = "Protection",
					["aurasPartial"] = false,
					["reported"] = true,
					["auras"] = {
						[1] = {
							["spellId"] = 17539,
							["name"] = "Greater Arcane Elixir",
							["expirationTime"] = 15200.0,
							["duration"] = 3600,
							["remSec"] = 2778,
						},
						[2] = {
							["spellId"] = 1249520,
							["name"] = "Well Fed",
							["expirationTime"] = 14100.0,
							["duration"] = 1800,
							["remSec"] = 1678,
						},
					},
					["gearEnchants"] = {
						[16] = 2504,
					},
					["imbues"] = {
						["mh"] = {
							["enchantId"] = 2627,
							["remSec"] = 1458,
							["charges"] = 4,
						},
					},
					["bagCounts"] = {
						[13444] = 5,
					},
				},
				["Thunder Mage"] = {
					["class"] = "MAGE",
					["spec"] = "Fire",
					["aurasPartial"] = false,
					["reported"] = true,
					["auras"] = {
						[1] = {
							["spellId"] = 17628,
							["name"] = "Flask of Supreme Power",
							["expirationTime"] = 19500.0,
							["duration"] = 7200,
							["remSec"] = 7078,
						},
						[2] = {
							["spellId"] = 17539,
							["name"] = "Greater Arcane Elixir",
							["expirationTime"] = 15900.0,
							["duration"] = 3600,
							["remSec"] = 3478,
						},
						[3] = {
							["spellId"] = 1249520,
							["name"] = "Well Fed",
							["expirationTime"] = 14200.0,
							["duration"] = 1800,
							["remSec"] = 1778,
						},
					},
					["gearEnchants"] = {
						[16] = 2504,
					},
					["imbues"] = {
						["mh"] = {
							["enchantId"] = 2627,
							["remSec"] = 1398,
							["charges"] = 3,
						},
					},
					["bagCounts"] = {
						[13444] = 5,
						[12662] = 3,
					},
				},
			},
		},
	},
}
