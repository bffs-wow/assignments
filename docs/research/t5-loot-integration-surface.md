# T5: Loot Site Integration Surface

**Date**: 2025-12-16  
**Researcher**: research-2 (pi)  
**Issue**: #71  
**Sibling Repo**: `/home/sean/homelab/herdr/projects/loot` (Angular, bffs-wow.github.io/loot)

---

## TL;DR

**Recommendation**: Start with a **portable Google Sheet + link from loot site**. Add a native module only if adoption warrants it.

**Rough Effort**:
- Google Sheet + link: ~30 min (add tab to raider page, add sheet URL to environment)
- Native Angular module: ~2-3 days (new component, service, routing, integration with EPGP computation, deploy)

---

## (a) Data Model / Hooks Available in loot Repo

### Core Data Sources (Published to gh-pages `assets/`)

| Asset | Source | Refresh | Schema |
|-------|--------|---------|--------|
| `tmb-data.json` | TMB export (attendance + receipts) | Post-raid publish | `Raider[]` with `received[]`, `wishlist[]`, `attendance_percentage`, `raid_count`, `credits` |
| `tmb-item-notes.csv` | TMB item notes (officer note = price override) | On officer edit | `ItemNote { id, name, officerNote }` |
| `epgp-prices.json` | Committed slot price table | On merge to main | `PriceConfig { slotPrices, tokenPrice }` |

### Computed View Models (Client-Side Only)

| Service / Model | Location | Output |
|-----------------|----------|--------|
| `EpgpDataService` | `src/app/epgp/epgp-data.service.ts` | `EpgpData { standings: RaiderStanding[], standingsByName: Map, notes: Map, imported: string, payload: string, overrideCsv: string, unpriced: [], prices: PriceConfig }` |
| `computeStandings()` | `src/app/epgp/epgp.math.ts` | Pure function: `RaiderInput[] → RaiderStanding[]` (EP/GP/PR over 35-day window) |
| `RaiderStanding` | `src/app/epgp/epgp.math.ts` | `{ name, className, credits, ep, gp, pr, pricedItems, freeItems, unpriced[] }` |
| `TmbService` | `src/app/tmb/tmb.service.ts` | `raiders$: Observable<Raider[]>` (filtered: `is_alt===0 && raid_group_id>0`) |
| `StateService` | `src/app/state/state.service.ts` | Global `BehaviorSubject<AppState>` with `raiders$`, `selectedRaider$`, `maxAttendancePoints$` |

### Existing Per-Raider Page (`/raider/:name`)

**Component**: `RaiderPageComponent` (`src/app/raider-page/raider-page.component.ts`)
- Injects: `EpgpDataService`, `StateService`, `ActivatedRoute`
- Shows: EP/GP/PR tags, raid credits, loot history with per-receipt GP (via `receiptPrice()`), attendance points/percentage, ThatsMyBis link, Warcraft Logs link
- Already combines TMB raider data + EPGP standing via `combineLatest([raider$, epgpData.load()])`

**Routes** (`src/app/app-routing.module.ts`):
```
/home          → DashboardComponent
/roster        → RosterPageComponent
/raider/:name  → RaiderPageComponent
/epgp          → EpgpPageComponent (standings + GP costs)
/statistics    → StatisticsPageComponent (attendance + loot distribution stats)
/item/:id      → ItemPageComponent
/admin         → AdminPageComponent
```

### Extension Points for Improvement Points

| Hook | Type | How to Use |
|------|------|------------|
| `raider-page` tabs | HTML | Add a new `<li>` in the `.tabs` block linking to `/improvement/:name` or external URL |
| `EpgpDataService.load()` | Observable | Already emits `standingsByName` Map — can subscribe for EP/GP/PR/credits |
| `StateService.raiders$` | Observable | Global roster with `attendance_points`, `attendance_percentage`, `raid_count` |
| `environment.ts` | Config | Add `improvementSheetUrl` or `improvementApiBase` for link-out |
| `EpgpPageComponent` tabs | Component | Add "Improvement" tab alongside "Standings" / "GP Costs" |
| `receiptPrice()` / `priceFor()` | Pure fns | Reusable for any GP-based scoring |

---

## (b) Rough Effort to Add a Per-Raider Points Page

### Option 1: Native Angular Module (`/improvement/:name`)

| Task | Est. Effort |
|------|-------------|
| Create `ImprovementPageComponent` (template + styles + TS) | 4-6 hrs |
| Create `ImprovementDataService` (compute points from EP/GP + custom metrics) | 4-6 hrs |
| Add route `/improvement/:name` to `app-routing.module.ts` | 15 min |
| Add tab/link in `raider-page.component.html` | 30 min |
| Integrate with `EpgpDataService` / `StateService` for data | 2-4 hrs |
| Add unit tests + self-check (like `epgp-selfcheck.ts`) | 3-4 hrs |
| Build + deploy to GitHub Pages | 15 min |
| **Total** | **~2-3 days** |

**Complexity Factors**:
- Improvement points formula not yet defined (needs domain decision)
- Must decide: windowed like EPGP (35 days)? All-time? Per-tier?
- If sheet-backed: need a parser service (like `GoogleSheetsService` in `loot-list/`)
- If computed from logs: needs WCL integration (separate service, auth, quota)

### Option 2: Google Sheet + Link-Out

| Task | Est. Effort |
|------|-------------|
| Create Google Sheet with improvement points formula | 15 min (manual) |
| Add `improvementSheetUrl` to `environment.ts` | 5 min |
| Add "Improvement" tab in `raider-page.component.html` linking to `https://docs.google.com/spreadsheets/d/{ID}/edit#gid={raider_name_tab}` | 30 min |
| Document sheet ownership / update cadence | 10 min |
| **Total** | **~30-60 min** |

**Advantages**:
- Zero build/deploy cycle for formula changes
- Officers can edit formula in Sheets UI
- Portable — works for any guild, any system
- No Angular/TypeScript knowledge needed to maintain

---

## (c) Simplest Path: Google Sheet + Link from Loot Site

### Recommended Architecture

```
┌─────────────────────────────────────────────────────────────┐
│  Loot Site (bffs-wow.github.io/loot)                        │
│  ─────────────────────────────────────────────────────────  │
│  /raider/:name  ──►  "Improvement" tab  ──►  Google Sheet  │
│       │                                                │
│       │ EP/GP/PR/credits from EpgpDataService          │
│       ▼                                                ▼
│  RaiderStanding                                    Sheet tabs:
│  { name, ep, gp, pr,                                - Overview
│    credits, attendance }                            - Per-raider
│                                                      - Formulas
└─────────────────────────────────────────────────────────────┘
```

### Implementation Steps (30 min)

1. **Create the Sheet** (manual, one-time):
   - Columns: Raider, EP, GP, PR, Credits, Attendance %, [custom metric columns]
   - Formula: `IMPROVEMENT_POINTS = f(EP, GP, PR, attendance, ...)`
   - One tab per raider, or single tab with `FILTER()`

2. **Add to `environment.ts`** (`src/environments/environment.ts`):
   ```ts
   export const environment = {
     // ... existing
     improvementSheetUrl: 'https://docs.google.com/spreadsheets/d/{SHEET_ID}/edit',
   };
   ```

3. **Add Tab in `raider-page.component.html`**:
   ```html
   <li>
     <a [href]="makeImprovementUrl(raider)" target="_blank" title="Improvement Points">
       <span> Improvement </span>
     </a>
   </li>
   ```
   ```ts
   // In component:
   makeImprovementUrl(raider: Raider) {
     const sheet = environment.improvementSheetUrl;
     const tab = encodeURIComponent(raider.name);
     return `${sheet}#gid=${tab}`;
   }
   ```

4. **Deploy** (`npm run deploy` — pulls latest `tmb-data.json` from gh-pages, builds, pushes).

### When to Upgrade to Native Module

| Trigger | Action |
|---------|--------|
| Formula needs TMB receipt data (item-level) not in Sheet | Add `ImprovementDataService` reading `EpgpDataService` |
| Officers want in-site editing (no Sheets UI) | Build `AdminPageComponent` tab for improvement config |
| Real-time PR integration needed (live PR changes → points) | Subscribe to `EpgpDataService.load()` in component |
| Multiple guilds / multi-instance | Abstract config into `assets/improvement-config.json` |

---

## File References (loot Repo)

| File | Purpose |
|------|---------|
| `src/app/epgp/epgp.math.ts` | Pure EPGP math, `RaiderStanding`, `computeStandings`, `priceFor`, `receiptPrice` |
| `src/app/epgp/epgp-data.service.ts` | Loads published assets, derives `EpgpData` view |
| `src/app/raider-page/raider-page.component.ts` | Per-raider view, already merges TMB + EPGP |
| `src/app/raider-page/raider-page.component.html` | Tab bar with ThatsMyBis / Warcraft Logs links — add "Improvement" here |
| `src/app/state/state.service.ts` | Global `raiders$`, `selectedRaider$`, `maxAttendancePoints$` |
| `src/app/tmb/tmb.service.ts` | Loads `tmb-data.json`, filters roster, processes attendance points |
| `src/app/app-routing.module.ts` | Route definitions — add `/improvement/:name` if native |
| `src/environments/environment.ts` | Config — add `improvementSheetUrl` |
| `src/app/statistics/statistics-page.component.ts` | Example of standalone page reading `tmb-data.json` directly |
| `scripts/sync-published-assets.sh` | Pre-deploy guard — pulls latest `tmb-data.json` from gh-pages |
| `docs/adr/0003-windowed-epgp-with-live-charging.md` | Architecture decision: TMB = source of truth, site = windowed GP computer |

---

## Conclusion

**Start with Google Sheet + link**. The loot site already has:
- Per-raider page with EP/GP/PR display
- Tab-based external link pattern (ThatsMyBis, Warcraft Logs)
- Config-driven external URLs in `environment.ts`

Adding a native `/improvement/:name` page is ~2-3 days of Angular work and adds build/deploy coupling. The Sheet approach gives officers formula control without code changes and matches the "portable output" requirement.

**Next step if Sheet proves valuable**: Extract the formula into `epgp.math.ts` as a pure function (like `computeStandings`), then build a thin Angular component that consumes `EpgpDataService` — but only when the formula is stable and officers ask for in-site editing.
