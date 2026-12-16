# Raid-Night Runbook (WoW Forever)

Operational command chain and recovery procedures for the raid leader on raid nights for **World of Warcraft: Forever** (`wow:forever`).

> **Note (2026-12-16, #72):** Updated for the WoW Forever baseline. The retired MoP `SOO-Assigns-Import` / COUNT-block `push` flow and WeakAura import box have been removed; the Forever per-tier live-follow sheet writer (#47) will plug in here once implemented.

---

## 1. Prerequisites

### Environment & Toolchain
- **Node.js**: `>= 22.19.0` (`node -v`)
- **Dependencies & Build**:
  ```bash
  npm install
  npm run build
  ```

### `.env` Configuration
Ensure `.env` in the repository root has all required tokens:

```env
# AI Agent Providers (at least one required for generate/refine)
GEMINI_API_KEY=your_gemini_api_key
OPENCODE_API_KEY=your_opencode_api_key

# Roster & Warcraft Logs (WoW Forever)
RAID_HELPER_API_KEY=your_raid_helper_token
WCL_CLIENT_ID=your_wcl_client_id
WCL_CLIENT_SECRET=your_wcl_client_secret
WCL_INSTANCE=forever

# Google Sheets OAuth (for upcoming Forever live-follow sheet sync)
GOOGLE_CLIENT_ID=your_oauth_client_id
GOOGLE_CLIENT_SECRET=your_oauth_client_secret
GOOGLE_REFRESH_TOKEN=your_oauth_refresh_token
GOOGLE_SHEET_ID=your_raid_workbook_id
GOOGLE_SHEET_TAB=target_tab_title
```

> **WCL Forever Opt-In:** Ensure your WCL API key has opted in at `https://forever.warcraftlogs.com/profile`.

### Google OAuth Token Refresh
If Google Sheets authentication fails with `NOT_AUTHENTICATED` (expired or missing refresh token):
```bash
bash scripts/google-oauth-wizard.sh
```
*Note for headless/remote servers*: forward the printed loopback port before opening the auth URL in your browser:
```bash
ssh -L <PORT>:127.0.0.1:<PORT> <remote-host>
```

---

## 2. Full Pipeline Command Chain

All commands run from the repository root. Artifacts persist in `.cache/cli/` (override with `--state <dir>`).

### Step 1: Ingest Raid-Helper Roster
Resolves player signups to canonical roster role tags (`PROTWARR1`, `PRIEST1`, `RDRUID1`, etc.):
```bash
node dist/src/index.js mappings -R <raidhelper-event-id> -e "<encounter-name>"
```
*Output*: `.cache/cli/rolemappings.json`

### Step 2: Fetch Community Kill Strategy
Pulls defensive rotation and cooldown patterns from `forever.warcraftlogs.com` community kills:
```bash
node dist/src/index.js community -e "<encounter-name>"
```
*Output*: `.cache/cli/community.json`

### Step 3: (Optional) Ingest Encounter Timeline
*Optional — generation works report-lessly from roster + community alone.* When logs exist from prep or previous pulls, ingesting the timeline supplies real encounter events for the canonical event whitelist:
```bash
node dist/src/index.js timeline -r <wcl-report-code> -f <fight-id>
```
*Output*: `.cache/cli/timeline.json`

### Step 4: Generate Assignments
Generates the assignment matrix against `src/data/forever_skills.json`, the live roster, and any timeline/community artifacts:
```bash
node dist/src/index.js generate -e "<encounter-name>" -R <raidhelper-event-id>
```
*Outputs*:
- `.cache/cli/committed.json` (canonical assignment state + event list)
- `.cache/cli/assignments.tsv` (tab-separated assignment table)

### Step 5: Review & Refine

#### Review current committed plan:
```bash
node dist/src/index.js review
```
Re-writes `.cache/cli/assignments.tsv` and prints it to stdout.

#### Refine with tactical adjustments:
```bash
node dist/src/index.js refine --feedback "<instructions>"
```
*Examples*:
```bash
node dist/src/index.js refine --feedback "Assign Shield Wall on Wrath of Ragnaros count 2 to PROTWARR1"
```
*Outputs*: Updates `.cache/cli/committed.json` and `.cache/cli/assignments.tsv`.

---

## 3. Single-Shot & Interactive Alternatives

### One-Command Pipeline (`run`)
Runs mappings, optional timeline, community analysis, and generation in one pass:
```bash
node dist/src/index.js run -R <raidhelper-event-id> -e "<encounter-name>"
```

### Interactive Menu
Interactive TTY wizard for step-by-step execution:
```bash
npm start
```

---

## 4. Known Gotchas & Operational Pitfalls

1. **WCL Forever Opt-In**:
   - Requests to `forever.warcraftlogs.com` return HTTP 401 if the WCL API client has not opted in at `https://forever.warcraftlogs.com/profile`.
2. **Refresh Token Expiry / Invalidation**:
   - Google refresh tokens are per-clone. Re-run `bash scripts/google-oauth-wizard.sh` if Google Sheets auth returns `NOT_AUTHENTICATED` / `invalid_grant`.
3. **Loopback Redirect URI Mismatch**:
   - Google Desktop OAuth clients require `127.0.0.1:<port>/`. Never rewrite `127.0.0.1` to a LAN IP in the auth URL.
4. **Role Tag Aliases**:
   - When community strategies mention reference roles that differ from the live roster, `resolveToLiveRoster` emits warnings and remaps known aliases.
