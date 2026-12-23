# AGENTS.md

## Agent skills

### Issue tracker

Issues live as GitHub issues, driven via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five canonical roles map 1:1 to default labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout: one `CONTEXT.md` + `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### Raider performance review

Weekly WCL raid scans (`discover` → `extract` → `improve`), consumables policy derivation (`All Consumables` → `Required Consumables`), standards refresh, and sheet/WCL troubleshooting. See `.agents/skills/raid-performance-review/SKILL.md` and `docs/performance-review-runbook.md`.
