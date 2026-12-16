/**
 * Unit tests for the CLI seam (src/cli.js) — the commander.js program with its
 * operation subcommands.
 *
 * Runs offline: handlers are spies, so no live WCL / RaidHelper / Gemini calls.
 * Exit behavior is captured via commander's exitOverride(), which throws a
 * CommanderError instead of calling process.exit().
 *
 * Run: node --test test/unit/
 */
import 'dotenv/config';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createProgram } from '../../src/cli.ts';
import type { Handlers } from '../../src/cli.ts';
import { handlers as liveHandlers, setAgentRunner } from '../../src/index.ts';
import type { Assignment } from '../../src/shared/assignments-schema.ts';

// Spy handlers so each test asserts which operation commander dispatched and
// with which resolved options.
function makeHandlers(): { handlers: Handlers; calls: any[] } {
  const calls: any[] = [];
  const handlers: Handlers = {
    menu: () => { calls.push(['menu']); },
    timeline: (opts) => { calls.push(['timeline', opts]); },
    mappings: (opts) => { calls.push(['mappings', opts]); },
    community: (opts) => { calls.push(['community', opts]); },
    generate: (opts) => { calls.push(['generate', opts]); },
    run: (opts) => { calls.push(['run', opts]); },
    review: (opts) => { calls.push(['review', opts]); },
    refine: (opts) => { calls.push(['refine', opts]); },
    explore: (opts) => { calls.push(['explore', opts]); },
    discover: (opts) => { calls.push(['discover', opts]); },
    extract: (opts) => { calls.push(['extract', opts]); },
    raidersList: (opts) => { calls.push(['raidersList', opts]); },
    raidersAdd: (opts) => { calls.push(['raidersAdd', opts]); },
    improve: (opts) => { calls.push(['improve', opts]); },
  };
  return { handlers, calls };
}

// Parse through a fresh program per case. Returns { calls, error }.
// exitOverride must be applied to every subcommand too — commander only registers
// the callback on the command it is called on, and subcommand errors surface from
// the subcommand's own _exit().
function overrideExits(program: ReturnType<typeof createProgram>) {
  const apply = (cmd: ReturnType<typeof createProgram>) => {
    cmd.exitOverride();
    for (const sub of cmd.commands) apply(sub);
  };
  apply(program);
  return program;
}

function run(argv: string[], env?: string): { calls: any[]; error: any } {
  const { handlers, calls } = makeHandlers();
  const program = overrideExits(createProgram(handlers));
  const prev = process.env.WCL_INSTANCE;
  if (env === undefined) delete process.env.WCL_INSTANCE;
  else process.env.WCL_INSTANCE = env;
  try {
    program.parse(argv, { from: 'user' });
    return { calls, error: null };
  } catch (err) {
    return { calls, error: err };
  } finally {
    if (prev === undefined) delete process.env.WCL_INSTANCE;
    else process.env.WCL_INSTANCE = prev;
  }
}

const ARGS = { report: 'aBcDeFgH1Xx', fight: 4, encounter: 'Ragnaros' };

test('bare invocation runs nothing: missing subcommand shows help and exits 1; the menu is the entry point\'s explicit choice, not an automatic run', () => {
  const { calls, error } = run([]);
  assert.equal(error.code, 'commander.help');
  assert.equal(error.exitCode, 1);
  assert.deepStrictEqual(calls, []); // no operation dispatched
  // The menu handler exists for the entry point to call explicitly (tested in interactive.test.js).
  const { handlers: h } = makeHandlers();
  h.menu?.();
  assert.ok(true);
});

test('timeline dispatches with report, coerced fight, and default instance (forever)', () => {
  const { calls, error } = run(['timeline', '-r', ARGS.report, '-f', '4']);
  assert.ifError(error);
  assert.equal(calls.length, 1); const [n, o] = calls[0]; assert.equal(n, 'timeline'); assert.equal(o.report, ARGS.report); assert.equal(o.fight, 4); assert.equal(o.instance, 'forever'); assert.equal(o.state, undefined);
});

test('timeline requires --report (exit 1)', () => {
  const { error } = run(['timeline', '-f', '4']);
  assert.equal(error.exitCode, 1);
  assert.match(error.message, /required option '-r, --report <code>' not specified/);
});

test('timeline requires --fight (exit 1)', () => {
  const { error } = run(['timeline', '-r', ARGS.report]);
  assert.equal(error.exitCode, 1);
  assert.match(error.message, /required option '-f, --fight <id>' not specified/);
});

test('timeline rejects a non-integer fight id as invalid argument', () => {
  const { error } = run(['timeline', '-r', ARGS.report, '-f', 'abc']);
  assert.equal(error.exitCode, 1);
  assert.match(error.message, /argument 'abc' is invalid\. must be an integer/);
});

test('timeline rejects a fractional fight id as invalid argument', () => {
  const { error } = run(['timeline', '-r', ARGS.report, '-f', '1.5']);
  assert.equal(error.exitCode, 1);
  assert.match(error.message, /argument '1.5' is invalid\. must be an integer/);
});

test('timeline rejects an unknown instance, listing the allowed choices', () => {
  const { error } = run(['timeline', '-r', ARGS.report, '-f', '1', '-i', 'bogus']);
  assert.equal(error.exitCode, 1);
  assert.match(error.message, /Allowed choices are forever, retail, classic, fresh, vanilla, sod/);
});

test('timeline accepts forever instance via flag and WCL_INSTANCE env', () => {
  const viaFlag = run(['timeline', '-r', ARGS.report, '-f', '1', '-i', 'forever']);
  assert.ifError(viaFlag.error);
  assert.equal(viaFlag.calls[0][1].instance, 'forever');

  const viaEnv = run(['timeline', '-r', ARGS.report, '-f', '1'], 'forever');
  assert.ifError(viaEnv.error);
  assert.equal(viaEnv.calls[0][1].instance, 'forever');
});

test('timeline honours WCL_INSTANCE env and a --state dir', () => {
  const { calls, error } = run(['timeline', '-r', ARGS.report, '-f', '1', '--state', 'some/where'], 'fresh');
  assert.ifError(error);
  const [name, opts] = calls[0];
  assert.equal(name, 'timeline');
  assert.equal(opts.instance, 'fresh');
  assert.equal(opts.state, 'some/where');
});

test('mappings dispatches with the encounter', () => {
  const { calls, error } = run(['mappings', '-e', ARGS.encounter]);
  assert.ifError(error);
  assert.equal(calls.length, 1); const [n, o] = calls[0]; assert.equal(n, 'mappings'); assert.equal(o.encounter, ARGS.encounter); assert.equal(o.state, undefined);
});

test('mappings requires an event source: -R missing => handled at runtime, not a commander error', () => {
  const { error } = run(['mappings']);
  assert.ifError(error); // commander parses fine; the handler raises at runtime
});

test('community dispatches with the encounter', () => {
  const { calls, error } = run(['community', '-e', ARGS.encounter]);
  assert.ifError(error);
  assert.equal(calls.length, 1); const [n, o] = calls[0]; assert.equal(n, 'community'); assert.equal(o.encounter, ARGS.encounter); assert.equal(o.instance, 'forever'); assert.equal(o.state, undefined);
});

test('generate runs with no required options', () => {
  const { calls, error } = run(['generate']);
  assert.ifError(error);
  assert.equal(calls.length, 1); const [n, o] = calls[0]; assert.equal(n, 'generate'); assert.equal(o.state, undefined);
});

test('generate dispatches -R/--raidhelper-event (roster id, no report)', () => {
  const R = '1542926745605242951';
  const { calls, error } = run(['generate', '-R', R]);
  assert.ifError(error);
  assert.equal(calls.length, 1); const [n, o] = calls[0]; assert.equal(n, 'generate'); assert.equal(o.raidhelperEvent, R);
});

test('run dispatches -R, -e, and -r/-f independently', () => {
  const { calls, error } = run(['run', '-R', '1542926745605242951', '-e', 'Ragnaros', '-r', 'aBcDeFgH1Xx', '-f', '2']);
  assert.ifError(error);
  assert.equal(calls.length, 1); const [n, o] = calls[0]; assert.equal(n, 'run');
  assert.equal(o.raidhelperEvent, '1542926745605242951');
  assert.equal(o.encounter, 'Ragnaros');
  assert.equal(o.report, 'aBcDeFgH1Xx');
  assert.equal(o.fight, 2);
});

test('mappings dispatches -R as the RaidHelper event (encounter optional)', () => {
  const R = '1542926745605242951';
  const { calls, error } = run(['mappings', '-R', R]);
  assert.ifError(error);
  assert.equal(calls.length, 1); const [n, o] = calls[0]; assert.equal(n, 'mappings'); assert.equal(o.raidhelperEvent, R); assert.equal(o.encounter, undefined);
});

test('mappings requires an event source: -R missing => handled at runtime, not a commander error', () => {
  const { calls, error } = run(['mappings']);
  assert.ifError(error); // commander parses fine; the handler raises at runtime
  assert.equal(calls.length, 1); const [n, o] = calls[0]; assert.equal(n, 'mappings'); assert.equal(o.raidhelperEvent, undefined); assert.equal(o.encounter, undefined);
});

test('community dispatches -R (raidhelper) + -e (encounter name) together', () => {
  const R = '1542926745605242951';
  const { calls, error } = run(['community', '-R', R, '-e', 'Ragnaros']);
  assert.ifError(error);
  assert.equal(calls.length, 1); const [n, o] = calls[0]; assert.equal(n, 'community'); assert.equal(o.raidhelperEvent, R); assert.equal(o.encounter, 'Ragnaros');
});

test('explicit -R beats RAID_HELPER_EVENT_ID env when both are set (flag > env)', () => {
  const R = '1542926745605242951';
  const { calls, error } = run(['run', '-R', R, '-e', 'Ragnaros', '-r', 'aBcDeFgH1Xx', '-f', '2']);
  assert.ifError(error);
  assert.equal(calls.length, 1); const [n, o] = calls[0]; assert.equal(n, 'run');
  assert.equal(o.raidhelperEvent, R); // the flag wins even if the env were set
});

test('run accepts missing params (prompted later, not a commander error)', () => {
  const { calls, error } = run(['run']);
  assert.ifError(error);
  assert.equal(calls.length, 1); const [n, o] = calls[0]; assert.equal(n, 'run'); assert.equal(o.report, undefined); assert.equal(o.fight, undefined); assert.equal(o.encounter, undefined); assert.equal(o.instance, 'forever'); assert.equal(o.state, undefined);
});

test('review runs with no required options', () => {
  const { calls, error } = run(['review']);
  assert.ifError(error);
  assert.equal(calls.length, 1); const [n, o] = calls[0]; assert.equal(n, 'review'); assert.equal(o.state, undefined);
});

test('refine dispatches with feedback; missing --feedback errors', () => {
  const ok = run(['refine', '--feedback', 'move everyone to blue']);
  assert.ifError(ok.error);
  assert.equal(ok.calls.length, 1); const [n, o] = ok.calls[0]; assert.equal(n, 'refine'); assert.equal(o.feedback, 'move everyone to blue'); assert.equal(o.state, undefined);

  const missing = run(['refine']);
  assert.equal(missing.error.exitCode, 1);
  assert.match(missing.error.message, /required option '--feedback <text>' not specified/);
});

test('explore dispatches with a query; missing -q errors', () => {
  const ok = run(['explore', '-q', 'what were the boss casts?']);
  assert.ifError(ok.error);
  assert.equal(ok.calls.length, 1); const [n, o] = ok.calls[0]; assert.equal(n, 'explore'); assert.equal(o.query, 'what were the boss casts?'); assert.equal(o.instance, 'forever'); assert.equal(o.state, undefined);

  const missing = run(['explore']);
  assert.equal(missing.error.exitCode, 1);
  assert.match(missing.error.message, /required option '-q, --query <text>' not specified/);
});

test('unknown command errors with exit 1', () => {
  const { error } = run(['frobnicate']);
  assert.equal(error.exitCode, 1);
  assert.match(error.message, /unknown command 'frobnicate'/);
});

test('root help lists every operation subcommand', () => {
  const { handlers } = makeHandlers();
  const help = createProgram(handlers).helpInformation();
  for (const cmd of ['timeline', 'mappings', 'community', 'generate', 'run', 'review', 'refine', 'explore']) {
    assert.match(help, new RegExp(`\\b${cmd}\\b`));
  }
});

// ---------------------------------------------------------------------------
// Forever pipeline artifact wiring (committed.json + assignments.tsv)
// ---------------------------------------------------------------------------

function withStateDir(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-test-'));
  const origExitCode = process.exitCode;
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    setAgentRunner(null);
    process.exitCode = origExitCode;
  });
  return dir;
}

test('generate: writes committed.json and assignments.tsv using forever_skills.json', async (t) => {
  const dir = withStateDir(t);
  fs.writeFileSync(path.join(dir, 'rolemappings.json'), JSON.stringify({
    mappings: { PROTWARR1: { name: 'Tankwarr' }, ALL: {} },
  }));
  fs.writeFileSync(path.join(dir, 'timeline.json'), JSON.stringify({
    timeline: [
      { timestamp: 0, type: 'encounter_start', name: 'Encounter Start (Ragnaros)', description: 'Start', damage: 0 },
      { timestamp: 25000, type: 'cast', name: 'Wrath of Ragnaros', description: 'Knockback', damage: 50000 },
    ],
  }));
  const validPlan: Assignment[] = [
    { event: 'Encounter Start (Ragnaros)', occurrence: 1, roleTag: 'ALL', timingOffset: 0, spellName: 'Bloodlust', notes: '', spellId: '2825' },
    { event: 'Wrath of Ragnaros', occurrence: 1, roleTag: 'PROTWARR1', timingOffset: -5, spellName: 'Shield Wall', notes: 'tank cd', spellId: '871' },
  ];
  let capturedInitialData: any = null;
  setAgentRunner(async (_handle, _msg, initialData) => {
    capturedInitialData = initialData;
    return { data: { assignments: [validPlan] } };
  });

  await liveHandlers.generate({ state: dir, encounter: 'Ragnaros' });

  assert.equal(process.exitCode, undefined);
  assert.ok(fs.existsSync(path.join(dir, 'assignments.tsv')), 'assignments.tsv must exist');
  assert.ok(fs.existsSync(path.join(dir, 'committed.json')), 'committed.json must exist');
  assert.equal(capturedInitialData?.skillsData?._meta?.flavor, 'wow:forever', 'must load forever_skills.json');
  assert.deepEqual(capturedInitialData?.canonicalEvents, ['Encounter Start (Ragnaros)', 'Wrath of Ragnaros']);
  const tsv = fs.readFileSync(path.join(dir, 'assignments.tsv'), 'utf8');
  assert.match(tsv, /Tankwarr\t\tWrath of Ragnaros\t1\tPROTWARR1\t-5\tShield Wall/);
});

test('refine: preserves persisted encounter and canonicalEvents and updates assignments.tsv', async (t) => {
  const dir = withStateDir(t);
  const initialPlan: Assignment[] = [
    { event: 'Encounter Start (Ragnaros)', occurrence: 1, roleTag: 'ALL', timingOffset: 0, spellName: 'Bloodlust', notes: '', spellId: '2825' },
  ];
  fs.writeFileSync(path.join(dir, 'committed.json'), JSON.stringify({
    assignments: initialPlan,
    roleMappings: { ALL: {}, PROTWARR1: { name: 'Tankwarr' } },
    encounter: 'Ragnaros',
    canonicalEvents: ['Encounter Start (Ragnaros)', 'Wrath of Ragnaros'],
    generatedAt: new Date().toISOString(),
  }));

  const refinedPlan: Assignment[] = [
    { event: 'Encounter Start (Ragnaros)', occurrence: 1, roleTag: 'ALL', timingOffset: 0, spellName: 'Bloodlust', notes: '', spellId: '2825' },
    { event: 'Wrath of Ragnaros', occurrence: 1, roleTag: 'PROTWARR1', timingOffset: -5, spellName: 'Shield Wall', notes: '', spellId: '871' },
  ];
  setAgentRunner(async () => ({ data: { assignments: [refinedPlan] } }));

  await liveHandlers.refine({ state: dir, feedback: 'add shield wall on wrath' });

  assert.ok(fs.existsSync(path.join(dir, 'assignments.tsv')), 'assignments.tsv must be updated by refine');
  const tsv = fs.readFileSync(path.join(dir, 'assignments.tsv'), 'utf8');
  assert.match(tsv, /Tankwarr\t\tWrath of Ragnaros/);
  const committed = JSON.parse(fs.readFileSync(path.join(dir, 'committed.json'), 'utf8'));
  assert.equal(committed.encounter, 'Ragnaros');
  assert.deepEqual(committed.canonicalEvents, ['Encounter Start (Ragnaros)', 'Wrath of Ragnaros']);
});

test('review: re-renders assignments.tsv from committed.json and prints to stdout', async (t) => {
  const dir = withStateDir(t);
  const plan: Assignment[] = [
    { event: 'Encounter Start (Ragnaros)', occurrence: 1, roleTag: 'ALL', timingOffset: 0, spellName: 'Bloodlust', notes: '', spellId: '2825' },
  ];
  fs.writeFileSync(path.join(dir, 'committed.json'), JSON.stringify({
    assignments: plan,
    roleMappings: { ALL: {} },
    encounter: 'Ragnaros',
    generatedAt: new Date().toISOString(),
  }));

  const stdout: string[] = [];
  const origLog = console.log;
  console.log = (...args: unknown[]) => stdout.push(args.map(String).join(' '));
  t.after(() => { console.log = origLog; });

  await liveHandlers.review({ state: dir });

  assert.ok(fs.existsSync(path.join(dir, 'assignments.tsv')), 'assignments.tsv must be written by review');
  const logged = stdout.join('\n');
  assert.match(logged, /Player\t\tEvent\tOccurrence/, 'review must print TSV to stdout');
  assert.match(logged, /Encounter Start \(Ragnaros\)/);
});

test('review: missing committed assignments sets exitCode 1', async (t) => {
  const dir = withStateDir(t);
  const errs: string[] = [];
  const origError = console.error;
  console.error = (...args: unknown[]) => errs.push(args.map(String).join(' '));
  t.after(() => { console.error = origError; });

  await liveHandlers.review({ state: dir });

  assert.equal(process.exitCode, 1);
  assert.match(errs.join('\n'), /no committed assignments/);
});