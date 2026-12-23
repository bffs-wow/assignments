/**
 * Commander.js CLI definition — the single source of truth for how this tool
 * is invoked. The bare program opens the main menu; every operation is a
 * one-shot subcommand declaring exactly the options it needs.
 *
 * Handlers are injected so index.ts can wire real operations and unit tests
 * can spy on dispatch. Tests build fresh programs via createProgram() so
 * option/env state never leaks between cases.
 */
import { Command, Option, InvalidArgumentError } from 'commander';

const INSTANCE_CHOICES = ['forever', 'retail', 'classic', 'fresh', 'vanilla', 'sod'];

/** Options as dispatched to a handler (commander's parsed option bag). */
export type CliOptions = Record<string, any>;

/** One handler per subcommand; wired by the entry point, spied on by tests. */
export interface Handlers {
  /** Bare invocation — the entry point's menu (not dispatched by the program itself). */
  menu?: () => void | Promise<void>;
  timeline: (opts: CliOptions) => void | Promise<void>;
  mappings: (opts: CliOptions) => void | Promise<void>;
  community: (opts: CliOptions) => void | Promise<void>;
  generate: (opts: CliOptions) => void | Promise<void>;
  run: (opts: CliOptions) => void | Promise<void>;
  review: (opts: CliOptions) => void | Promise<void>;
  refine: (opts: CliOptions) => void | Promise<void>;
  explore: (opts: CliOptions) => void | Promise<void>;
  discover: (opts: CliOptions) => void | Promise<void>;
  extract: (opts: CliOptions) => void | Promise<void>;
  raidersList: (opts: CliOptions) => void | Promise<void>;
  raidersAdd: (opts: CliOptions) => void | Promise<void>;
  improve: (opts: CliOptions) => void | Promise<void>;
  policyCheck?: (opts: CliOptions) => void | Promise<void>;
}

// Strict integer coercion: rejects "1.5" and "abc" outright instead of letting
// parseInt silently produce NaN/truncation (the old manual parser turned such
// values into a misleading "missing required input" error).
function parseStrictInt(value: string): number {
  const n = Number.parseInt(value, 10);
  if (Number.isNaN(n) || String(n) !== value.trim()) {
    throw new InvalidArgumentError('must be an integer');
  }
  return n;
}

function parsePositiveInt(value: string): number {
  const n = parseStrictInt(value);
  if (n <= 0) {
    throw new InvalidArgumentError('must be a positive integer');
  }
  return n;
}

const parseFightId = parseStrictInt;

// Fresh Option per command: a shared Option instance is stateful in commander.
function instanceOption(): Option {
  return new Option('-i, --instance <x>', 'WCL instance: forever | retail | classic | fresh | vanilla | sod')
    .env('WCL_INSTANCE')
    .choices(INSTANCE_CHOICES)
    .default('forever');
}

function stateOption(): Option {
  return new Option('--state <dir>', 'state directory for artifacts (default: .cache/cli)');
}

function raidhelperEventOption(): Option {
  return new Option('-R, --raidhelper-event <id>', 'RaidHelper event id for the roster (no WCL report needed)');
}

export function createProgram(handlers: Handlers): Command {
  const program = new Command();
  program
    .name('index.js')
    .description('WoW Forever Raid Assignment Automation');
  // No root action: bare invocation is the entry point's job (it calls the
  // menu directly). Without an action handler, commander errors on unknown
  // commands instead of letting them fall through to a menu.

  program
    .command('timeline')
    .description('Fetch the encounter timeline for a report/fight into state')
    .requiredOption('-r, --report <code>', 'Warcraft Logs report code')
    .requiredOption('-f, --fight <id>', 'Fight ID within the report', parseFightId)
    .addOption(instanceOption())
    .addOption(stateOption())
    .action((opts) => handlers.timeline(opts));

  program
    .command('mappings')
    .description('Fetch the RaidHelper role mappings for an encounter into state')
    .option('-e, --encounter <name|id>', 'Encounter name or id for community pulls')
    .addOption(raidhelperEventOption())
    .addOption(stateOption())
    .action((opts) => handlers.mappings(opts));

  program
    .command('community')
    .description('Fetch community pulls and analyse the strategy into state')
    .requiredOption('-e, --encounter <name|id>', 'Encounter name or id for community pulls')
    .addOption(raidhelperEventOption())
    .addOption(instanceOption())
    .addOption(stateOption())
    .action((opts) => handlers.community(opts));

  program
    .command('generate')
    .description('Generate assignments from the artifacts in state (no WCL report needed)')
    .option('-e, --encounter <name|id>', 'Encounter name or id')
    .addOption(raidhelperEventOption())
    .addOption(stateOption())
    .action((opts) => handlers.generate(opts));

  program
    .command('run')
    .description('Full pipeline: mappings + (timeline) + community + generate')
    .option('-r, --report <code>', 'Warcraft Logs report code (optional — generation can run from the roster alone)')
    .option('-f, --fight <id>', 'Fight ID within the report (only with -r)', parseFightId)
    .option('-R, --raidhelper-event <id>', 'RaidHelper event id for the roster (no WCL report needed)')
    .option('-e, --encounter <name|id>', 'Encounter name or id (prompted if missing)')
    .addOption(instanceOption())
    .addOption(stateOption())
    .action((opts) => handlers.run(opts));

  program
    .command('review')
    .description('Review the committed assignments from state')
    .addOption(stateOption())
    .action((opts) => handlers.review(opts));

  program
    .command('refine')
    .description('Refine the committed assignments with feedback')
    .requiredOption('--feedback <text>', 'Instruction describing the changes to make')
    .addOption(stateOption())
    .action((opts) => handlers.refine(opts));

  program
    .command('explore')
    .description('Ask the WCL Explorer a question about a report')
    .requiredOption('-q, --query <text>', 'Question for the WCL Explorer')
    .addOption(instanceOption())
    .addOption(stateOption())
    .action((opts) => handlers.explore(opts));

  program
    .command('discover')
    .description('Discover WCL raid reports across known raiders and select the most-complete logs per night/boss/split')
    .option('-r, --report <code>', 'Manual override: target a specific report code, bypassing raider union & selection')
    .option('-n, --night <YYYY-MM-DD>', 'Restrict selection to a single raid night')
    .option('--limit <n>', 'Max recentReports fetched per raider (default: 20)', parsePositiveInt)
    .option('--guild-id <id>', 'WCL guild ID for raider eligibility (default: 835626)', parsePositiveInt)
    .option('--include-dungeons', 'Include 5-man dungeon logs (excluded by default)')
    .option('--no-cache', 'Bypass WCL disk cache and fetch fresh responses')
    .addOption(instanceOption())
    .addOption(stateOption())
    .action((opts) => handlers.discover(opts));

  program
    .command('extract')
    .description('Extract per-fight raider facts from discovery.json (or --report) into append-only snapshots')
    .option('-n, --night <YYYY-MM-DD>', 'Restrict extraction to a single raid night')
    .option('-r, --report <code>', 'Filter to (or target) a specific WCL report code')
    .option('-f, --fight <id>', 'Restrict extraction to a single fight ID', parseFightId)
    .option('-b, --boss <name|id>', 'Filter by boss name substring or numeric encounter ID')
    .option('--all-pulls', 'Extract every pull per split (default: kill fights, or last pull on wipe-only bosses)')
    .option('--include-dungeons', 'Include 5-man dungeon encounters (excluded by default)')
    .option('--dry-run', 'List planned extraction targets without calling WCL extract or writing snapshots')
    .option('--force', 'Re-extract fights even when snapshots already exist (appends new revision)')
    .option('--no-cache', 'Bypass WCL disk cache and fetch fresh responses')
    .addOption(instanceOption())
    .addOption(stateOption())
    .action((opts) => handlers.extract(opts));

  const raiders = program
    .command('raiders')
    .description('Manage known raiders in raiders.json used for WCL report discovery and eligibility');

  raiders
    .command('list')
    .description('List known raiders (seeds raiders.json from defaults if absent)')
    .addOption(stateOption())
    .action((opts) => handlers.raidersList(opts));

  raiders
    .command('add')
    .description('Add or update a known raider in raiders.json (omit --id for name-only eligibility)')
    .option('--id <id>', 'Warcraft Logs character id (optional; omit for name-only eligibility)', parsePositiveInt)
    .requiredOption('--name <name>', 'Character name')
    .option('--class <className>', 'Character class (optional)')
    .option('--spec <spec>', 'Character spec (optional)')
    .addOption(stateOption())
    .action((opts) => handlers.raidersAdd(opts));

  program
    .command('improve')
    .description('Score snapshots against Forever standards/policy and publish Roster + Fix list to Google Sheets (or --dry-run JSON/CSV)')
    .option('-r, --report <code|night>', 'Filter snapshots by WCL report code or raid night (YYYY-MM-DD)')
    .option('-n, --night <YYYY-MM-DD>', 'Explicit raid night filter (YYYY-MM-DD)')
    .option('-c, --context <name>', 'Policy context (baseline | progression)', 'baseline')
    .option('--include-pugs', 'Include non-guild personal-log-only participants on the review sheet (excluded by default)')
    .option('--dry-run', 'Skip Google Sheets write and output local JSON/CSV preview')
    .addOption(new Option('--format <fmt>', 'Preview format for --dry-run (json | csv | both)').choices(['json', 'csv', 'both']).default('both'))
    .option('--roster-tab <name>', 'Target Google Sheet tab for the officer roster roll-up', 'Roster')
    .option('--fix-list-tab <name>', 'Target Google Sheet tab for the per-raider fix list', 'Fix list')
    .addOption(stateOption())
    .action((opts) => handlers.improve(opts));

  program
    .command('policy-check')
    .description('Evaluate raid snapshots against the official Required Consumables policy and publish the Policy Discrepancies tab (or --dry-run JSON/CSV)')
    .option('-r, --report <code|night>', 'Filter snapshots by WCL report code or raid night (YYYY-MM-DD)')
    .option('-n, --night <YYYY-MM-DD>', 'Explicit raid night filter (YYYY-MM-DD); omit to analyze all snapshot nights')
    .option('--include-pugs', 'Include non-guild personal-log-only participants (excluded by default)')
    .option('--dry-run', 'Skip Google Sheets write and output local JSON/CSV preview')
    .addOption(new Option('--format <fmt>', 'Preview format for --dry-run (json | csv | both)').choices(['json', 'csv', 'both']).default('both'))
    .option('--tab <name>', 'Target Google Sheet tab for policy discrepancies', 'Policy Discrepancies')
    .addOption(stateOption())
    .action((opts) => {
      if (!handlers.policyCheck) {
        throw new Error('policy-check handler not wired');
      }
      return handlers.policyCheck(opts);
    });

  return program;
}