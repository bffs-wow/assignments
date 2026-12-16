# [RETIRED] Baked SOO event vocabulary

> **Status: RETIRED (2026-12-16, #72 / T6).** Mists of Pandaria / Siege of Orgrimmar support was removed when the repo moved to a **WoW Forever-only** baseline. `src/data/soo-encounters.json` and `src/serializer/*` have been deleted; WoW Forever event vocabularies are bootstrapped from Warcraft Logs (`forever.warcraftlogs.com`). Kept for historical reference only.

The raid sheet holds the canonical per-boss event vocabulary (MoP-Data-Assigns,
the display-name side of the event key lookups). We decided to bake a snapshot
of it into `src/data/soo-encounters.json` instead of reading it from the sheet
at generation time: the generator and any event validation stay deterministic
and offline, matching the plan's static per-encounter allowlist, and WCL lookup
already resolves encounters dynamically so no extra sheet reads are needed.

The snapshot was generated verbatim from the live sheet (2025-08-25), preserving
sheet order and exact spelling — including quirks like `Death From Above (BLA)`
vs `Death from Above (PAR)`, suffix-less Garrosh phase starts, and `SPOILS OF
PANDAREN` in the sheet header vs WCL's "Spoils of Pandaria".

**Frozen snapshot (2026-09-23)**

The vocabulary is now frozen as a versioned snapshot (the `_frozenSnapshot`
metadata block in `soo-encounters.json`, T1/issue #49) pending the wow:forever
transition. All 14 boss entries and their events arrays are locked for the
duration of SoO progression work. Proposals to add, rename, or remove any
event must go through a new ADR first — the snapshot is not auto-refreshed
from the sheet.

**Considered options**

- *Read from the sheet at runtime*: single source of truth and self-validating,
  but couples generation to sheet access, needs the vocabulary before any
  offline runs, and adds a failure mode on a human-maintained document.

**Consequences**

- The sheet stays the source of truth; if the owner adds or renames events, the
  snapshot drifts until refreshed. Refresh by re-exporting the SOO display-name
  column from MoP-Data-Assigns and regenerating the file.
- `docs/tot-assigns-csv-format.md` compresses Blackfuse overloads to `Overload
  1..10`; the baked file expands them to ten distinct events.