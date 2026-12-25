import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

import { init } from '@flue/runtime';
import { start, sqlite } from '@flue/runtime/node';

import { fileURLToPath } from 'node:url';

import RaidHelperService from './services/raidhelper.ts';
import WCLService from './services/wcl.ts';
import CSVFormatter from './utils/csv_formatter.ts';
import { createProgram } from './cli.ts';
import type { Handlers, CliOptions } from './cli.ts';
import { resolveRoleMappings } from './shared/roster-roles.ts';
import type { RoleMappings } from './shared/roster-roles.ts';
import { REFERENCE_ALIASES, diffReferenceRoster } from './shared/reference-role-map.ts';
import type { TimelineEvent } from './services/wcl.ts';
import type { Assignment } from './shared/assignments-schema.ts';
import { CommunityAnalyst } from './agents/community-analyst.ts';
import { AssignmentGenerator } from './agents/assignment-generator.ts';
import { AssignmentRefiner } from './agents/assignment-refiner.ts';
import { WCLExplorer } from './agents/wcl-explorer.ts';
import { discoverReports } from './performance/discovery.ts';
import { runExtractionFromDiscovery } from './performance/extract-runner.ts';
import { addRaider, listRaiders } from './performance/raiders.ts';
import { readLatestSnapshots } from './performance/snapshot-store.ts';
import { buildEligibilityFromState, loadReportMetaFromState, scoreSnapshots } from './performance/scoring.ts';
import {
  ReviewSheetWriter,
  writeDryRunArtifacts,
} from './performance/review-sheet-writer.ts';
import type { DryRunFormat } from './performance/review-sheet-writer.ts';
import {
  PolicyDiscrepanciesSheetWriter,
  evaluatePolicyCompliance,
  writePolicyComplianceDryRunArtifacts,
} from './performance/policy-compliance.ts';
import { ARTIFACTS, artifactPath } from './state.ts';

// ---------------------------------------------------------------------------
// State dir + small JSON helpers (artifacts land in .cache/cli by default)
// ---------------------------------------------------------------------------
const DEFAULT_STATE = path.join(process.cwd(), '.cache', 'cli');
const resolveState = (dir: string | undefined): string => dir || DEFAULT_STATE;
const readJSON = (dir: string, file: string): any => {
  try { return JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')); } catch { return null; }
};
const writeJSON = (dir: string, file: string, data: unknown): void => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, file), JSON.stringify(data, null, 2));
};
const isPlaceholder = (v: string | undefined): boolean => !v || /your_/i.test(v);

// ---------------------------------------------------------------------------
// Prompt plumbing (works for interactive terminals AND piped stdin)
// ---------------------------------------------------------------------------
let rl: readline.Interface | null = null;
const inputLines: string[] = [];
let inputDone = false;
let pendingPrompt: ((line: string | null) => void) | null = null;

function ensureReadline(): readline.Interface {
  if (!rl) {
    rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.on('line', (line) => {
      if (pendingPrompt) { const r = pendingPrompt; pendingPrompt = null; r(line); } else inputLines.push(line);
    });
    rl.on('close', () => {
      inputDone = true;
      if (pendingPrompt) { const r = pendingPrompt; pendingPrompt = null; r(null); }
    });
  }
  return rl;
}

// null => EOF (piped run had no more input)
function promptUser(query: string): Promise<string | null> {
  ensureReadline();
  process.stdout.write(query);
  if (inputLines.length > 0) return Promise.resolve(inputLines.shift() ?? null);
  if (inputDone) return Promise.resolve(null);
  return new Promise((resolve) => { pendingPrompt = resolve; });
}

// ---------------------------------------------------------------------------
// Services + Flue runtime
// ---------------------------------------------------------------------------
const rhService = () => new RaidHelperService(process.env.RAID_HELPER_API_KEY);
const wclService = (instance?: string) => new WCLService(
  process.env.WCL_CLIENT_ID, process.env.WCL_CLIENT_SECRET, { instance },
);

export type AgentRunner = (handle: any, message: string, initialData?: unknown) => Promise<any>;

const defaultAgentRunner: AgentRunner = async (handle: any, message: string, initialData?: unknown): Promise<any> => {
  const receipt = await handle.dispatch(initialData === undefined ? message : { message, initialData });
  return handle.read(receipt);
};

let customAgentRunner: AgentRunner | null = null;

export function setAgentRunner(runner: AgentRunner | null): void {
  customAgentRunner = runner;
}

const runAgent = async (handle: any, message: string, initialData?: unknown): Promise<any> => {
  if (customAgentRunner) return customAgentRunner(handle, message, initialData);
  return defaultAgentRunner(handle, message, initialData);
};

// COMMUNITY_RANKS env: "100-500" => mid-tier average-guild kills.
function communityRanks(): { rankStart: number | null; rankEnd: number | null } {
  const v = process.env.COMMUNITY_RANKS;
  if (!v) return { rankStart: null, rankEnd: null };
  const m = v.match(/^(\d*)\s*-\s*(\d+)$/);
  return m ? { rankStart: m[1] ? Number(m[1]) : null, rankEnd: Number(m[2]) } : { rankStart: null, rankEnd: null };
}

// ---------------------------------------------------------------------------
// Artifact-producing steps (shared by subcommands, `run` and the bare menu)
// ---------------------------------------------------------------------------
async function stepMappings(opts: { encounter?: string; raidhelperEvent?: string; state?: string }): Promise<RoleMappings> {
  const { encounter, state } = opts;
  // Precedence: explicit -R > RAID_HELPER_EVENT_ID env > prompt (the menu).
  // An encounter NAME (-e) is never interpreted as a RaidHelper event id.
  const rosterEventId = opts.raidhelperEvent ?? process.env.RAID_HELPER_EVENT_ID ?? null;
  if (!rosterEventId) throw new Error('no RaidHelper event id — pass -R/--raidhelper-event or set RAID_HELPER_EVENT_ID');
  const roster = await rhService().getEventRoster(rosterEventId);
  const { mappings, unmapped } = resolveRoleMappings(roster);
  writeJSON(resolveState(state), 'rolemappings.json', { eventId: rosterEventId, mappings, roster });
  console.log(`Mapped ${Object.keys(mappings).length} players to sheet roles (RaidHelper event ${rosterEventId}):`);
  for (const [tag, info] of Object.entries(mappings)) {
    console.log(`  ${tag.padEnd(12)} ${info.name}  (${info.className || '?'}/${info.specName || '?'})`);
  }
  const unresolved = unmapped.filter((p) => !['Bench', 'Absence', 'Tentative'].includes(p.className ?? '') && p.status !== 'Absence');
  if (unresolved.length) {
    console.log('\nUnresolved (in roster, not mapped) — add a pin in src/shared/roster-roles.ts ROSTER_RULE_TUPLES:');
    for (const p of unresolved) {
      console.log(`  ${p.name}  (${p.className || '?'}/${p.specName || '?'})  [${p.status || ''}]`);
    }
  }
  console.log(`\n  -> ${path.join(resolveState(state), 'rolemappings.json')}`);
  return mappings;
}

async function stepTimeline(opts: { report?: string; fight?: string | number; instance?: string; state?: string }): Promise<TimelineEvent[]> {
  const { report, fight, instance, state } = opts;
  if (!report || !fight) throw new Error('timeline needs -r/--report and -f/--fight');
  const wcl = wclService(instance);
  const timeline = await wcl.getEncounterEvents(report, fight);
  writeJSON(resolveState(state), 'timeline.json', { report, fight, timeline });
  console.log(`Fetched ${timeline.length} encounter events (${timeline.filter(e => e.type === 'cast').length} boss casts).`);
  return timeline;
}

async function stepCommunity(opts: { encounter?: string; instance?: string; state?: string }): Promise<string> {
  const { encounter, instance, state } = opts;
  if (!encounter) throw new Error('community needs -e/--encounter');
  const { rankStart, rankEnd } = communityRanks();
  const wcl = wclService(instance);
  const communityLogs = await wcl.getCommunityPulls(encounter, { rankStart, rankEnd, maxPulls: 6 });
  const band = rankEnd ? ` (ranks ${rankStart ?? 1}..${rankEnd})` : '';
  console.log(`Analysing ${communityLogs.length} community kill pull(s)${band}...`);
  const community = init(CommunityAnalyst, { id: `community-${encounter}-${Date.now()}` });
  const reply = await runAgent(community, JSON.stringify(communityLogs));
  writeJSON(resolveState(state), 'community.json', { encounter, communityLogs, communityStrategy: reply.text });
  console.log(`\nCommunity strategy:\n${reply.text}\n`);
  return reply.text;
}

async function stepGenerate(opts: { state?: string; encounter?: string; raidhelperEvent?: string }, { initial = null }: { initial?: unknown } = {}): Promise<Assignment[]> {
  const dir = resolveState(opts.state);
  // RaidHelper roster is the only hard requirement for generation. If no
  // rolemappings are in state yet, build them from -R/--raidhelper-event
  // (or RAID_HELPER_EVENT_ID env) on the spot — report/fight are optional.
  let roleMappings = readJSON(dir, 'rolemappings.json')?.mappings ?? {};
  if (!Object.keys(roleMappings).length) {
    const rosterEventId = opts.raidhelperEvent ?? process.env.RAID_HELPER_EVENT_ID;
    if (!rosterEventId) throw new Error('no rolemappings — run `mappings -R <raidhelper event>` first, or pass -R here');
    roleMappings = await stepMappings({ raidhelperEvent: rosterEventId, state: opts.state });
  }
  const timeline: TimelineEvent[] | null = readJSON(dir, 'timeline.json')?.timeline ?? null;
  const community = readJSON(dir, 'community.json');
  const resolvedEncounter = opts.encounter ?? process.env.RAID_HELPER_ENCOUNTER ?? '';
  if (!timeline) console.warn('[generate] no timeline in state — refining from the roster/community only (report lane is optional)');

  const skillsData = JSON.parse(fs.readFileSync(new URL('./data/forever_skills.json', import.meta.url), 'utf8'));
  const canonicalEvents = timeline?.length
    ? Array.from(new Set(timeline.map((e) => e.name).filter(Boolean)))
    : [];
  if (community?.communityStrategy) {
    const mentioned = Object.keys(REFERENCE_ALIASES).filter((tag) =>
      community.communityStrategy.includes(tag),
    );
    if (mentioned.length) {
      const diff = diffReferenceRoster(mentioned, roleMappings);
      for (const w of diff.warnings) console.warn(`[generate] ${w}`);
    }
  }

  let assignments: Assignment[];
  if (Array.isArray(initial)) {
    assignments = initial as Assignment[];
  } else {
    const generator = init(AssignmentGenerator, { id: `generate-${Date.now()}` });
    const reply = await runAgent(generator, 'Generate the raid cooldown assignment matrix for this encounter.', {
      timeline, roleMappings, skillsData, communityStrategy: community?.communityStrategy ?? '',
      canonicalEvents,
    });
    const agentAssignments = reply.data?.assignments?.[0];
    if (!Array.isArray(agentAssignments)) throw new Error('AssignmentGenerator did not submit assignments');
    assignments = agentAssignments;
  }

  writeJSON(dir, 'committed.json', {
    assignments,
    roleMappings,
    encounter: resolvedEncounter || undefined,
    canonicalEvents,
    generatedAt: new Date().toISOString(),
  });
  const tsv = `${CSVFormatter.formatToTSV(assignments, roleMappings)}\n`;
  fs.writeFileSync(path.join(dir, 'assignments.tsv'), tsv);
  console.log(`Generated ${assignments.length} assignments.\n-> ${path.join(dir, 'assignments.tsv')}`);
  console.log(tsv);

  return assignments;
}

async function stepRefine(opts: { state?: string }, feedback: string, { initial = null }: { initial?: unknown } = {}): Promise<Assignment[]> {
  const dir = resolveState(opts.state);
  const committed = readJSON(dir, 'committed.json');
  if (!committed) throw new Error('no committed assignments — run `generate` first');
  const canonicalEvents: string[] = Array.isArray(committed.canonicalEvents) ? committed.canonicalEvents : [];

  let assignments: Assignment[];
  if (Array.isArray(initial)) {
    assignments = initial as Assignment[];
  } else {
    const refiner = init(AssignmentRefiner, { id: `refine-${Date.now()}` });
    const reply = await runAgent(refiner, 'Apply the raid leader feedback.', {
      currentAssignments: committed.assignments, humanFeedback: feedback,
      canonicalEvents, roleMappings: committed.roleMappings,
    });
    const refinedAssignments = reply.data?.assignments?.[0];
    if (!Array.isArray(refinedAssignments)) throw new Error('Refiner did not submit assignments');
    assignments = refinedAssignments;
  }

  writeJSON(dir, 'committed.json', {
    assignments,
    roleMappings: committed.roleMappings,
    encounter: committed.encounter,
    canonicalEvents,
    generatedAt: new Date().toISOString(),
  });
  const tsv = `${CSVFormatter.formatToTSV(assignments, committed.roleMappings)}\n`;
  fs.writeFileSync(path.join(dir, 'assignments.tsv'), tsv);
  console.log(`Refined to ${assignments.length} assignments.\n-> ${path.join(dir, 'assignments.tsv')}`);
  console.log(tsv);

  return assignments;
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// ---------------------------------------------------------------------------
// CLI handlers (createProgram contracts)
// ---------------------------------------------------------------------------
const handlers: Handlers = {
  mappings: async (opts: CliOptions) => { try { await stepMappings({ encounter: opts.encounter, raidhelperEvent: opts.raidhelperEvent, state: opts.state }); } catch (e) { console.error('mappings failed:', errMsg(e)); process.exitCode = 1; } },
  timeline: async (opts: CliOptions) => { try { await stepTimeline(opts); } catch (e) { console.error('timeline failed:', errMsg(e)); process.exitCode = 1; } },
  community: async (opts: CliOptions) => { try { await stepCommunity(opts); } catch (e) { console.error('community failed:', errMsg(e)); process.exitCode = 1; } },
  generate: async (opts: CliOptions) => { try { await stepGenerate({ state: opts.state, encounter: opts.encounter, raidhelperEvent: opts.raidhelperEvent }); } catch (e) { console.error('generate failed:', errMsg(e)); process.exitCode = 1; } },
  run: async (opts: CliOptions) => {
    try {
      const { report, fight, encounter, instance, state, raidhelperEvent } = opts;
      const rosterEventId = raidhelperEvent ?? process.env.RAID_HELPER_EVENT_ID;
      if (!rosterEventId) throw new Error('run needs the raid roster — pass -R/--raidhelper-event or set RAID_HELPER_EVENT_ID');
      await stepMappings({ raidhelperEvent: rosterEventId, state });
      if (report) {
        if (!fight) throw new Error('run --report requires --fight');
        await stepTimeline({ report, fight, instance, state });
      }
      if (encounter) await stepCommunity({ encounter, instance, state });
      await stepGenerate({ state, encounter, raidhelperEvent: rosterEventId });
    } catch (err) { console.error('run failed:', err); process.exitCode = 1; }
  },
  review: async (opts: CliOptions) => {
    const dir = resolveState(opts.state);
    const committed = readJSON(dir, 'committed.json');
    if (!committed || !Array.isArray(committed.assignments)) { console.error('no committed assignments'); process.exitCode = 1; return; }
    const tsv = `${CSVFormatter.formatToTSV(committed.assignments, committed.roleMappings ?? {})}\n`;
    fs.writeFileSync(path.join(dir, 'assignments.tsv'), tsv);
    console.log(tsv);
  },
  refine: async (opts: CliOptions) => { try { await stepRefine(opts, opts.feedback); } catch (e) { console.error('refine failed:', errMsg(e)); process.exitCode = 1; } },
  explore: async (opts: CliOptions) => {
    try {
      const explorer = init(WCLExplorer, { id: `explorer-${Date.now()}` });
      const reply = await runAgent(explorer, opts.query);
      console.log(`\n[WCL Explorer Answer]:\n${reply.text}\n`);
    } catch (e) { console.error('explore failed:', errMsg(e)); process.exitCode = 1; }
  },
  discover: async (opts: CliOptions) => {
    try {
      const dir = resolveState(opts.state);
      const wcl = wclService(opts.instance);
      const selection = await discoverReports(wcl, {
        stateDir: dir,
        reportCode: opts.report,
        night: opts.night,
        recentReportsLimit: opts.limit,
        guildId: opts.guildId,
        includeDungeons: Boolean(opts.includeDungeons),
        useCache: opts.cache !== false,
      });
      const outPath = artifactPath(dir, ARTIFACTS.discovery);
      console.log(
        `Discovered ${selection.discoveredReportCodes.length} raid report(s) across ${selection.nights.length} night(s) ` +
        `[mode=${selection.mode}, instance=${selection.instance}, eligible=${selection.eligibleRaiders.length}` +
        `${selection.excludedDungeonReports.length ? `, excludedDungeons=${selection.excludedDungeonReports.length}` : ''}] -> ${outPath}`,
      );
      for (const n of selection.nights) {
        console.log(`  ${n.night}: ${n.bossCount} boss(es)`);
        for (const b of n.bosses) {
          const splits = b.splits
            .map(s => `S${s.splitIndex}:${s.reportCode}(${s.completeness.pulls}p/${s.completeness.kills}k${s.guild ? '' : ',personal'})`)
            .join(', ');
          console.log(`    ${b.bossName} [${b.encounterID} / ${b.zoneName}]: ${splits}`);
        }
      }
      if (selection.rateLimit) {
        const rl = selection.rateLimit;
        const db = rl.databaseLimit !== null ? `, DB ${rl.databasePointsSpent}/${rl.databaseLimit}` : '';
        console.log(`  WCL quota: app ${rl.pointsSpent}/${rl.limit}${db}`);
      }
    } catch (e) { console.error('discover failed:', errMsg(e)); process.exitCode = 1; }
  },
  extract: async (opts: CliOptions) => {
    try {
      const dir = resolveState(opts.state);
      const wcl = wclService(opts.instance);
      await runExtractionFromDiscovery(wcl, {
        stateDir: dir,
        night: opts.night,
        reportCode: opts.report,
        fightId: opts.fight,
        boss: opts.boss,
        allPulls: Boolean(opts.allPulls),
        includeDungeons: Boolean(opts.includeDungeons),
        dryRun: Boolean(opts.dryRun),
        force: Boolean(opts.force),
        useCache: opts.cache !== false,
      });
    } catch (e) { console.error('extract failed:', errMsg(e)); process.exitCode = 1; }
  },
  raidersList: async (opts: CliOptions) => {
    try {
      const dir = resolveState(opts.state);
      const raiders = listRaiders(dir);
      console.log(`Known raiders (${raiders.length}) in ${artifactPath(dir, ARTIFACTS.raiders)}:`);
      for (const r of raiders) {
        const meta = [r.className, r.spec].filter(Boolean).join('/');
        const idCol = r.id !== undefined ? String(r.id) : '(name-only)';
        console.log(`  ${idCol.padEnd(12)} ${r.name}${meta ? ` (${meta})` : ''}`);
      }
    } catch (e) { console.error('raiders list failed:', errMsg(e)); process.exitCode = 1; }
  },
  raidersAdd: async (opts: CliOptions) => {
    try {
      const dir = resolveState(opts.state);
      const { added, raider, raiders } = addRaider(dir, {
        ...(opts.id !== undefined ? { id: opts.id } : {}),
        name: opts.name,
        className: opts.class,
        spec: opts.spec,
      });
      const verb = added ? 'Added' : 'Updated';
      const idLabel = raider.id !== undefined ? String(raider.id) : 'name-only';
      console.log(`${verb} raider ${raider.name} (${idLabel}); total ${raiders.length} in ${artifactPath(dir, ARTIFACTS.raiders)}`);
    } catch (e) { console.error('raiders add failed:', errMsg(e)); process.exitCode = 1; }
  },
  improve: async (opts: CliOptions) => {
    try {
      const dir = resolveState(opts.state);
      const filter: { raidNight?: string; reportCode?: string } = {};
      if (opts.night) {
        filter.raidNight = String(opts.night).trim();
      } else if (opts.report) {
        const raw = String(opts.report).trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) filter.raidNight = raw;
        else filter.reportCode = raw;
      }

      const snapshots = readLatestSnapshots(dir, filter);
      if (snapshots.length === 0) {
        const scope = filter.raidNight
          ? `night ${filter.raidNight}`
          : filter.reportCode
            ? `report ${filter.reportCode}`
            : dir;
        throw new Error(`no snapshots found for ${scope} — run extraction first`);
      }

      const eligibility = buildEligibilityFromState(dir, {
        excludeIneligible: !opts.includePugs,
      });

      const report = scoreSnapshots(snapshots, {
        policyContext: opts.context ?? 'baseline',
        eligibility,
        reportMeta: loadReportMetaFromState(dir),
      });

      for (const w of report.warnings) console.warn(`[improve] WARNING: ${w}`);
      if (report.excludedPugs.length > 0) {
        console.log(
          `[improve] excluded ${report.excludedPugs.length} non-guild pug(s): ` +
          report.excludedPugs.map(p => p.raiderName).join(', '),
        );
      }

      const format = (opts.format ?? 'both') as DryRunFormat;
      const preview = writeDryRunArtifacts(dir, report, format);

      const hardTotal = report.fixList.filter(p => p.severity === 'HARD').length;
      const softTotal = report.fixList.filter(p => p.severity === 'SOFT').length;
      console.log(
        `Scored ${report.raiders.length} raider(s) across ${report.snapshotCount} snapshot(s) ` +
        `[standards v${report.standardsVersion}, policy v${report.policyVersion}/${report.policyContext}]: ` +
        `${hardTotal} HARD flag(s), ${softTotal} SOFT point(s).`,
      );
      if (preview.jsonPath) console.log(`  -> ${preview.jsonPath}`);
      if (preview.rosterCsvPath) console.log(`  -> ${preview.rosterCsvPath}`);
      if (preview.fixListCsvPath) console.log(`  -> ${preview.fixListCsvPath}`);

      if (opts.dryRun) {
        if (format === 'json') {
          console.log(JSON.stringify(report, null, 2));
        } else {
          console.log('\n--- Roster (CSV) ---');
          console.log(preview.rosterCsv.trimEnd());
          console.log('\n--- Fix list (CSV) ---');
          console.log(preview.fixListCsv.trimEnd());
        }
        return;
      }

      const writer = new ReviewSheetWriter({
        rosterTab: opts.rosterTab,
        fixListTab: opts.fixListTab,
      });
      const pushRes = await writer.push(report);
      if (!pushRes.ok && !pushRes.skipped) {
        console.warn('[improve] Google Sheets push failed — local JSON/CSV artifacts remain available above.');
      }
    } catch (e) { console.error('improve failed:', errMsg(e)); process.exitCode = 1; }
  },
  policyCheck: async (opts: CliOptions) => {
    try {
      const dir = resolveState(opts.state);
      const filter: { raidNight?: string; reportCode?: string } = {};
      if (opts.night) {
        filter.raidNight = String(opts.night).trim();
      } else if (opts.report) {
        const raw = String(opts.report).trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) filter.raidNight = raw;
        else filter.reportCode = raw;
      }

      const snapshots = readLatestSnapshots(dir, filter);
      if (snapshots.length === 0) {
        const scope = filter.raidNight
          ? `night ${filter.raidNight}`
          : filter.reportCode
            ? `report ${filter.reportCode}`
            : dir;
        throw new Error(`no snapshots found for ${scope} — run extraction first`);
      }

      const eligibility = buildEligibilityFromState(dir, {
        excludeIneligible: !opts.includePugs,
      });

      const report = evaluatePolicyCompliance(snapshots, { eligibility });

      const format = (opts.format ?? 'both') as DryRunFormat;
      const preview = writePolicyComplianceDryRunArtifacts(dir, report, format);

      console.log(
        `Policy compliance [policy v${report.policyVersion}, nights: ${report.raidNights.join(', ')}]: ` +
        `${report.raiderNightsEvaluated} raider-night(s), ${report.snapshotCount} snapshot(s) -> ` +
        `${report.counts.hard} HARD, ${report.counts.soft} SOFT, ${report.counts.ok} clean (log-enforced); ` +
        `${report.counts.informational} required/informational (situational), ` +
        `${report.counts.notObservedItems} not-observed item(s), ${report.counts.skippedUndetectable} undetectable skipped.`,
      );
      if (preview.jsonPath) console.log(`  -> ${preview.jsonPath}`);
      if (preview.csvPath) console.log(`  -> ${preview.csvPath}`);

      if (report.notObservedItems.length > 0) {
        console.log(
          `[policy-check] Not observed in guild logs or top-100 Forever (verify availability): ` +
          report.notObservedItems.map(i => i.requirement).join(', '),
        );
      }

      if (opts.dryRun) {
        if (format === 'json') {
          console.log(JSON.stringify(report, null, 2));
        } else {
          console.log('\n--- Policy Discrepancies (CSV) ---');
          console.log(preview.discrepanciesCsv.trimEnd());
        }
        return;
      }

      const writer = new PolicyDiscrepanciesSheetWriter({
        tabTitle: opts.tab,
      });
      const pushRes = await writer.push(report);
      if (!pushRes.ok && !pushRes.skipped) {
        console.warn('[policy-check] Google Sheets push failed — local JSON/CSV artifacts remain available above.');
      }
    } catch (e) { console.error('policy-check failed:', errMsg(e)); process.exitCode = 1; }
  },
};

// ---------------------------------------------------------------------------
// Bare invocation => interactive menu (run, then refine/explore/exit)
// ---------------------------------------------------------------------------
async function interactiveMenu() {
  const base = { state: DEFAULT_STATE };
  try {
    // Generation needs a RaidHelper roster (report/fight are the analysis lane).
    const rosterEventId = (process.env.RAID_HELPER_EVENT_ID || (await promptUser('RaidHelper event id (roster; blank = use existing state): '))) ?? null;
    if (!rosterEventId && !readJSON(resolveState(DEFAULT_STATE), 'rolemappings.json')) {
      console.log('No RaidHelper roster and no saved mappings — run `generate -R <event id> -e <encounter>` instead.');
      return;
    }
    if (rosterEventId) await stepMappings({ raidhelperEvent: rosterEventId, state: DEFAULT_STATE });
    const encounter = (process.env.RAID_HELPER_ENCOUNTER || (await promptUser('Encounter name/id (blank = use existing state): '))) ?? '';
    const report = (process.env.RAID_HELPER_REPORT || (await promptUser('Report code (blank = skip the report/analysis lane): '))) ?? '';
    if (report) {
      const fight = process.env.RAID_HELPER_FIGHT ? Number(process.env.RAID_HELPER_FIGHT) : Number(await promptUser('Fight id: '));
      await stepTimeline({ report, fight, instance: 'forever', state: DEFAULT_STATE });
      await stepCommunity({ encounter, instance: 'forever', state: DEFAULT_STATE });
    }
    await stepGenerate({ state: DEFAULT_STATE, encounter, raidhelperEvent: rosterEventId ?? undefined });

    while (true) {
      console.log('\n--- Interactive Mode ---');
      console.log('1. Refine assignments with feedback');
      console.log('2. Ask the WCL Explorer a question');
      console.log('3. Exit');
      const choice = (await promptUser('Select an option (1-3): ') ?? '3').trim();
      if (choice === '1') {
        const feedback = await promptUser('Enter your feedback/instructions: ');
        if (feedback) await stepRefine(base, feedback);
      } else if (choice === '2') {
        const query = await promptUser('Enter your WCL question: ');
        if (query) { const explorer = init(WCLExplorer, { id: `explorer-${Date.now()}` }); const r = await runAgent(explorer, query); console.log(`\n[Answer]:\n${r.text}\n`); }
      } else if (choice === '3' || /exit|quit/i.test(choice)) { console.log('Exiting. Final assignments are saved.'); break; }
    }
  } catch (e) { console.error('An error occurred:', errMsg(e)); }
}

// ---------------------------------------------------------------------------
// Entry
// ---------------------------------------------------------------------------
export const isMain = Boolean(
  process.argv[1] && (
    process.argv[1] === fileURLToPath(import.meta.url) ||
    (fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)))
  )
);

if (isMain) {
  if (!isPlaceholder(process.env.OPENCODE_API_KEY) || !isPlaceholder(process.env.GEMINI_API_KEY)) {
    fs.mkdirSync(path.join(process.cwd(), '.cache'), { recursive: true });
    await start({ agents: [CommunityAnalyst, AssignmentGenerator, AssignmentRefiner, WCLExplorer], db: sqlite(path.join(process.cwd(), '.cache', 'flue.db')) });
  }

  const argv = process.argv;
  try {
    if (argv.length <= 2) {
      await interactiveMenu();
    } else {
      await createProgram(handlers).parseAsync(argv);
    }
  } finally {
    // Non-interactive shell: try to release the readline handle so the process
    // can exit after a subcommand. In a TTY the interface stays open (menu loop);
    // if stdin never closes, give the process a final nudge to exit.
    if (rl) (rl as readline.Interface).close();
    process.exitCode = process.exitCode ?? 0;
    if (!process.stdin.isTTY) setTimeout(() => process.exit(process.exitCode), 250);
  }
}

export { handlers, stepGenerate, stepRefine };
