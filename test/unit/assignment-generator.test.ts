/**
 * Unit tests for AssignmentGenerator prompt steering (WoW Forever baseline).
 *
 * Verifies:
 * - Canonical event whitelist embedding and exact-name instruction
 * - Guard against hallucinated events from community-strategy prose
 * - First-occurrence-only pre-call offset rule (no fixed offsets on irregular 2+ casts)
 * - World of Warcraft: Forever raid leader framing
 */
import { test } from 'node:test';
import assert from 'node:assert';

import { AssignmentGenerator, buildGeneratorPrompt } from '../../src/agents/assignment-generator.ts';
import * as v from 'valibot';

const baseOpts = {
  timeline: [[17, 'ENCOUNTER_START', 'Ragnaros']],
  roleMappings: { PRIEST1: { name: 'Sjue' }, PROTWARR1: { name: 'omo' } },
  skillsData: { roles: {}, spells: {} },
  communityStrategy: 'Pop Tranquility on Magma Burst.',
  canonicalEvents: [
    'Encounter Start (Ragnaros)',
    'Wrath of Ragnaros',
    'Submerge',
    'Phase 1',
    'Phase 2',
  ],
};

test('buildGeneratorPrompt targets World of Warcraft: Forever and embeds the canonical event whitelist verbatim', () => {
  const prompt = buildGeneratorPrompt(baseOpts);
  assert.ok(prompt.includes('World of Warcraft: Forever'));
  assert.ok(prompt.includes('Canonical Event Whitelist:'));
  assert.ok(prompt.includes(JSON.stringify(baseOpts.canonicalEvents)));
});

test('buildGeneratorPrompt keeps EVENT NAMES MUST BE EXACT and maps numbered variants', () => {
  const prompt = buildGeneratorPrompt(baseOpts);
  assert.ok(prompt.includes('EVENT NAMES MUST BE EXACT:'));
  assert.ok(prompt.includes('"Phase 1".."Phase 3"'), 'numbered-variant mapping hint present');
});

test('buildGeneratorPrompt warns that community-strategy events may not exist in the timeline', () => {
  const prompt = buildGeneratorPrompt(baseOpts);
  assert.ok(prompt.includes('COMMUNITY-STRATEGY EVENTS MAY NOT EXIST'));
  assert.ok(prompt.includes('inapplicable'));
});

test('buildGeneratorPrompt handles missing canonicalEvents gracefully', () => {
  const prompt = buildGeneratorPrompt({ ...baseOpts, canonicalEvents: undefined });
  assert.ok(prompt.includes('Event Whitelist:\n[]'));
});

test('buildGeneratorPrompt notes pre-call offsets are first-occurrence-only', () => {
  const prompt = buildGeneratorPrompt(baseOpts);
  assert.ok(prompt.includes('PRE-CALL OFFSETS ARE FIRST-OCCURRENCE-ONLY'));
  assert.ok(prompt.includes('irregular gaps'), 'explains irregular later-occurrence gaps');
});

test('buildGeneratorPrompt keeps rules 8 and 9 separate', () => {
  const prompt = buildGeneratorPrompt(baseOpts);
  const rule8 = prompt.match(/8\. COMMUNITY-STRATEGY[^\n]*/)?.[0] ?? '';
  const rule9 = prompt.match(/9\. PRE-CALL[^\n]*/)?.[0] ?? '';
  assert.ok(rule8.length > 0 && rule9.length > 0, 'both rules present');
});

test('AssignmentGenerator.initialData schema accepts the expected shape', () => {
  const ok = { ...baseOpts };
  const parse = v.safeParse(AssignmentGenerator.initialData, ok);
  assert.ok(parse.success, 'initialData validates');
});
