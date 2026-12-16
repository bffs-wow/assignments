# WoW Forever Raid Assignment Automation

Node.js CLI application designed to automate raid cooldown assignments for **World of Warcraft: Forever** (`wow:forever`). It bridges signups from Raid-Helper and combat timelines from Warcraft Logs (`forever.warcraftlogs.com`), leveraging Flue/AI agents to generate and refine cooldown plans for the guild's per-tier live-follow raid sheet.

> **MoP / SoO Retirement (2026-12-16, #72):** All Mists of Pandaria / Siege of Orgrimmar data, serializer, and WeakAura import-box sheet-writer paths have been removed. Historical MoP-era docs remain under `docs/` marked retired; full history is preserved in git.

---

## Architecture & Flow

The pipeline executes through state-persisted operational steps:

1. **Roster Mapping (`mappings`)**: Ingests signups from Raid-Helper and resolves individual players to canonical roster role tags (e.g., `PROTWARR1`, `PRIEST1`, `RDRUID1`).
2. **Timeline Ingestion (`timeline`)**: Extracts boss ability timelines and encounter events from Warcraft Logs (`forever.warcraftlogs.com` by default).
3. **Community Strategy Analysis (`community`)**: Analyzes community kill logs to extract defensive rotations and cooldown patterns.
4. **Plan Generation (`generate`)**: Prompts the `AssignmentGenerator` agent against the roster, the WoW Forever spell catalog (`src/data/forever_skills.json`), community strategy, and WCL-derived encounter events.
5. **Interactive & Directed Refinement (`refine`)**: Applies natural-language raid-leader feedback through the `AssignmentRefiner` agent.
6. **Review (`review`)**: Prints the committed assignment table (`assignments.tsv`) from state.
7. **Log Exploration (`explore`)**: Ad-hoc questions answered by the `WCLExplorer` agent via Warcraft Logs v2 GraphQL queries.

---

## Local Artifacts

Artifacts land in `.cache/cli/` by default (override with `--state <dir>`):

- `rolemappings.json` — Raid-Helper roster mapped to canonical role tags.
- `timeline.json` — Encounter boss-cast timeline from Warcraft Logs.
- `community.json` — Community pulls and synthesized strategy notes.
- `committed.json` — Canonical generated/refined assignment matrix, role mappings, encounter, and event list.
- `assignments.tsv` — Tab-separated assignment table emitted by `generate`, `run`, `refine`, and `review`.

*(The WoW Forever per-tier live-follow Google Sheets writer is tracked under #47 and will build on the OAuth client in `src/services/google-sheets.ts`.)*

---

## CLI Usage

Build first (`npm run build`), then run directly or inspect commands:

```bash
# Interactive menu
npm start

# Standalone subcommands
node dist/src/index.js mappings -R <raidhelper-event-id> -e "Ragnaros"
node dist/src/index.js timeline -r <wcl-report-code> -f <fight-id>
node dist/src/index.js community -e "Ragnaros"
node dist/src/index.js generate -e "Ragnaros"
node dist/src/index.js refine --feedback "add shield wall for tank on wrath"
node dist/src/index.js review
node dist/src/index.js explore -q "What boss abilities dealt the most raid damage?"
```

---

## Environment Setup

Copy `.env.example` to `.env` in the repo root:

```env
OPENCODE_API_KEY=your_key_here
GEMINI_API_KEY=your_key_here
WCL_CLIENT_ID=your_client_id
WCL_CLIENT_SECRET=your_client_secret
WCL_INSTANCE=forever
RAID_HELPER_API_KEY=your_token
GOOGLE_CLIENT_ID=your_google_oauth_client_id
GOOGLE_CLIENT_SECRET=your_google_oauth_client_secret
GOOGLE_REFRESH_TOKEN=your_google_oauth_refresh_token
GOOGLE_SHEET_ID=your_raid_workbook_id
GOOGLE_SHEET_TAB=target_tab_title
```

> **WCL Forever API Note:** Your Warcraft Logs API key must be opted in at `https://forever.warcraftlogs.com/profile` before querying `forever.warcraftlogs.com`.

#### Refreshing Google OAuth tokens

Google refresh tokens are **per-clone**: each checkout has its own `.env`, so a token minted for one clone does not refresh the others. When Google Sheets calls fail with `NOT_AUTHENTICATED` (`invalid_grant`), re-run the wizard:

```bash
bash scripts/google-oauth-wizard.sh
```

Key facts the wizard handles:

- Callback listener auto-picks a **free loopback port** (`8790–8890`, override `OAUTH_PORT=<n>`).
- Redirect stays `127.0.0.1:<port>/`: Google's Desktop-type OAuth client accepts only loopback. Do **not** rewrite the redirect to a LAN IP in the auth URL.
- Headless box? Forward the loopback port first (`ssh -L <port>:127.0.0.1:<port> <this-host>`) before opening the auth URL in a local browser.
- Result files (`oauth-url.txt`, `oauth-refresh.txt`, `oauth-result.txt`) land in `.cache/`; the refresh token persists in `.env`.
