---
name: raid-performance-review
description: Run and maintain the WoW Forever weekly Raider Performance & Consumables Review pipeline — weekly post-raid WCL scans (discover -> extract -> improve), evolving guild consumables policy (All Consumables -> Required Consumables), refreshing Forever standards or top-parser data, and troubleshooting WCL/Google Sheets auth or quota issues.
---

# Raider Performance Review

Run weekly WoW: Forever (`forever.warcraftlogs.com`) raid performance scans, evolve guild consumables policy, and publish the *Best Friends Forever Raider Review* Google Sheet.

Full reference, architecture, derivation rules, credentials, and recovery steps live in [`docs/performance-review-runbook.md`](../../../docs/performance-review-runbook.md). Read the runbook when you need credential setup, derivation details, troubleshooting, or session recovery.

## Quick-Start: Weekly Post-Raid Review (Tue/Thu raids → Wed/Fri scan)

Build once before running CLI commands (`npm run build`). Always run with `WCL_INSTANCE=forever` (default).

1. **Verify known raiders** (optional; add new regulars or name-only guildies):
   ```bash
   node dist/src/index.js raiders list
   node dist/src/index.js raiders add --name "<Name>" [--id <wclCharId>] [--class <Class>] [--spec <Spec>]
   ```
2. **Discover raid reports** (excludes 5-man dungeons; builds guild `835626` eligibility):
   ```bash
   node dist/src/index.js discover --night <YYYY-MM-DD>
   ```
   Manual single-report override: `node dist/src/index.js discover --report <code>`.
   **Done when:** `.cache/cli/discovery.json` lists every expected boss and split for the night, with `eligible` count > 0 and 0 dungeon reports leaked.
3. **Preview & extract per-fight snapshots** (idempotent; skips already-extracted fights):
   ```bash
   node dist/src/index.js extract --night <YYYY-MM-DD> --dry-run
   node dist/src/index.js extract --night <YYYY-MM-DD>
   ```
   Wide split nights spend ~175–250 WCL Database Points (`250/hr` cap). If quota approaches 95%, wait for `pointsResetIn` and re-run the exact same `extract` command — completed fights are skipped with 0 API calls.
   **Done when:** all target fights report `OK` or `SKIP` and `.cache/cli/snapshots/<YYYY-MM-DD>.jsonl` contains every split.
4. **Score & preview, then publish to Google Sheets:**
   ```bash
   node dist/src/index.js improve --night <YYYY-MM-DD> --dry-run
   node dist/src/index.js improve --night <YYYY-MM-DD>
   ```
   **Done when:** dry-run Roster/Fix list shows expected guild raiders (no pugs, no surprise unknown-spec `REVIEW` rows), and live push updates `Summary`, `Roster`, and `Fix list` tabs cleanly.

## Evolving Guild Consumables Policy

- **Where officers edit tiers:** the live **`All Consumables`** tab in the Raider Review sheet (`Column I: Guild Expectation` dropdown — `Required`, `Nice to Have`, `Low Priority`, `Ignore`, `TBD`). Never hand-edit `Required Consumables`.
- **Re-derive official policy after officer edits** (requires PR #112 on branch/main):
  ```bash
  npm run build
  node scripts/publish-required-consumables.mjs
  ```
  This reads `All Consumables`, applies the deterministic derivation rules, updates the live **`Required Consumables`** tab, and writes `src/data/forever-consumables-policy.json`. Commit and open a PR for Sean's approval.
- **Refresh Wowhead / R4 catalog or empirical top-parser data:** see [`docs/performance-review-runbook.md`](../../../docs/performance-review-runbook.md#2-policy-evolution--sources-of-truth) and [`docs/research/r4-forever-consumable-standards.md`](../../../docs/research/r4-forever-consumable-standards.md) §6.

## Fast Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| WCL `401 NOT_AUTHENTICATED` | Stale cached token or key not opted into Forever rate limits | Re-run (T12 auto-clears stale token once); if persistent, opt API key into new rate limits at `https://forever.warcraftlogs.com/profile`. |
| Google Sheets `invalid_grant` | Expired/revoked OAuth refresh token | Run `bash scripts/google-oauth-wizard.sh` (use SSH tunnel `ssh -L 53682:127.0.0.1:53682 <host>` on headless Linux). |
| WCL DB quota hit (`>= 95%` of `250/hr`) | Batched `encounterRankings(byBracket: true)` across many kills/splits | Wait for `pointsResetIn` and re-run `extract --night <YYYY-MM-DD>`; already-extracted fights skip at 0 cost. |
| Guildie excluded as pug | Only appeared in personal logs (`guild: null`) | Add as name-only raider: `node dist/src/index.js raiders add --name "<Name>"`, then re-run `improve`. |
| Parse shows `— (unranked)` | Player genuinely unindexed on WCL (absent from `report.rankings` and `characterData`) | Expected behavior (T17); spec still resolves from `table(Summary)` / `talentTree`, 0 parse penalty. |
| `REVIEW` unknown spec / stale standards | New spec alias or `today > refreshAfter` | Zero penalty; inspect `docs/performance-review-runbook.md` §7 for refresh steps. |
