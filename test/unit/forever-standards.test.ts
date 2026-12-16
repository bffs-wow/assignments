/**
 * Unit tests for WoW Forever standards catalog + guild enforcement policy
 * (T10 / issue #81 — derived from R4 and G3 #70).
 */
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  StandardsError,
  checkStandardsFreshness,
  getAcceptedEnchantRefsForSlot,
  getEffectivePolicyContext,
  getPolicyFlag,
  isFlaskRequiredForRole,
  listSpecsByRole,
  loadForeverPolicy,
  loadForeverStandards,
  lookupSpecStandard,
  parseForeverPolicy,
  parseForeverStandards,
} from '../../src/shared/forever-standards.ts';

test('T10: loadForeverStandards loads and validates src/data/forever-standards.json with R4 §6 metadata and all 28 specs', () => {
  const standards = loadForeverStandards();

  assert.equal(standards.schemaVersion, '1.0.0');
  assert.equal(standards.standardsVersion, '2026-12-16');
  assert.match(standards.gamePhase, /Phase 1/);
  assert.equal(standards.gamePatch, '1.60.1');
  assert.equal(standards.reviewedBy, 'seanmarthur');
  assert.equal(standards.refreshAfter, '2027-01-16');
  assert.ok(standards.sources.length >= 3, 'must list primary R4 sources');

  // All 9 classes / 28 specs present
  assert.equal(Object.keys(standards.specs).length, 28);
  assert.equal(listSpecsByRole(standards, 'tank').length, 3);
  assert.equal(listSpecsByRole(standards, 'healer').length, 5);
  assert.equal(listSpecsByRole(standards, 'dps').length, 20);

  // Explicit no-gems invariant anywhere in the file
  assert.equal('gems' in (standards as Record<string, unknown>), false);
  for (const spec of Object.values(standards.specs)) {
    assert.equal('gems' in (spec as Record<string, unknown>), false);
    assert.equal(spec.enchants.shoulders?.requiredAtMinimum, false, `${spec.displayName} shoulders exempt at min`);
    assert.equal(spec.enchants.head?.requiredAtMinimum, false, `${spec.displayName} head exempt at min`);
    assert.equal(spec.consumables.food.feastSatisfiesMinimum, true);
  }
});

test('T10: parseForeverStandards rejects a gems key and malformed metadata with StandardsError', () => {
  const standards = loadForeverStandards();

  assert.throws(
    () => parseForeverStandards({ ...standards, gems: [] }),
    (err: unknown) => err instanceof StandardsError && err.code === 'INVALID_STANDARDS',
    'strictObject must reject any gems field',
  );

  assert.throws(
    () => parseForeverStandards({ ...standards, refreshAfter: 'next-month' }),
    (err: unknown) => err instanceof StandardsError && err.code === 'INVALID_STANDARDS' && err.issues.some((i) => i.includes('refreshAfter')),
  );

  assert.throws(
    () => loadForeverStandards('/nonexistent/forever-standards.json'),
    (err: unknown) => err instanceof StandardsError && err.code === 'LOAD_ERROR',
  );
});

test('T10: lookupSpecStandard resolves class/spec/role aliases including Feral Tank vs DPS and Hunter scopes', () => {
  const standards = loadForeverStandards();

  // Exact + alias lookups
  const protPal = lookupSpecStandard(standards, { className: 'Paladin', specName: 'Protection' });
  assert.ok(protPal.found, 'Paladin/Protection must resolve');
  assert.equal(protPal.specKey, 'paladin:protection');
  assert.equal(protPal.standard.role, 'tank');
  assert.equal(protPal.standard.applicability.shieldApplicable, true);
  assert.ok(protPal.standard.enchants.weapon?.minimum.some((e) => e.id === 13898 && /Fiery/.test(e.name)));

  // Feral Druid disambiguates Tank vs DPS via role hint
  const bear = lookupSpecStandard(standards, { className: 'Druid', specName: 'Feral', role: 'Tank' });
  assert.ok(bear.found);
  assert.equal(bear.specKey, 'druid:feral-tank');
  assert.equal(bear.standard.role, 'tank');

  const cat = lookupSpecStandard(standards, { className: 'Druid', specName: 'Feral Combat', role: 'DPS' });
  assert.ok(cat.found);
  assert.equal(cat.specKey, 'druid:feral-dps');
  assert.equal(cat.standard.role, 'dps');

  // Hunter BM has ranged scope required, weapon oil/stone NOT applicable; Survival adds weapon stone
  const bm = lookupSpecStandard(standards, { className: 'Hunter', specName: 'Beast Mastery' });
  assert.ok(bm.found);
  assert.equal(bm.standard.applicability.rangedScopeApplicable, true);
  assert.equal(bm.standard.applicability.weaponBuffApplicable, false);
  assert.ok(bm.standard.enchants.ranged?.minimum.some((e) => e.id === 10548));

  const surv = lookupSpecStandard(standards, { className: 'Hunter', specName: 'Survival' });
  assert.ok(surv.found);
  assert.equal(surv.standard.applicability.weaponBuffApplicable, true);
  assert.ok(surv.standard.consumables.weaponBuff.minimum.some((e) => e.id === 12404));

  // Caster off-hand enchant applicability (Discipline Priest alias)
  const disc = lookupSpecStandard(standards, { className: 'Priest', specName: 'Disc' });
  assert.ok(disc.found);
  assert.equal(disc.specKey, 'priest:discipline');
  assert.equal(disc.standard.applicability.offHandEnchantApplicable, true);
  assert.ok(disc.standard.enchants.offHand?.minimum.some((e) => e.id === 1219579));
});

test('T10: lookupSpecStandard handles missing/unknown class or spec gracefully with FLAGGED_FOR_REVIEW (never crashes)', () => {
  const standards = loadForeverStandards();

  const unknownSpec = lookupSpecStandard(standards, { className: 'Shaman', specName: 'Tank', role: 'tank' });
  assert.ok(!unknownSpec.found);
  assert.equal(unknownSpec.flaggedForReview, true);
  assert.equal(unknownSpec.flag, 'FLAGGED_FOR_REVIEW');
  assert.equal(unknownSpec.fallback?.role, 'tank');
  assert.match(unknownSpec.reason, /unknown class\/spec/);

  const missingSpec = lookupSpecStandard(standards, { className: 'Mage' });
  assert.ok(!missingSpec.found);
  assert.equal(missingSpec.flaggedForReview, true);
  assert.equal(missingSpec.fallback?.role, 'dps');

  const totallyUnknown = lookupSpecStandard(standards, { className: 'DeathKnight', specName: 'Blood' });
  assert.ok(!totallyUnknown.found);
  assert.equal(totallyUnknown.flaggedForReview, true);
  assert.equal(totallyUnknown.fallback, null);
});

test('T10: getAcceptedEnchantRefsForSlot includes Armor Kits on kit-eligible slots and excludes them on Neck/Weapon', () => {
  const standards = loadForeverStandards();
  const mage = lookupSpecStandard(standards, { className: 'Mage', specName: 'Fire' });
  assert.ok(mage.found);

  const legs = getAcceptedEnchantRefsForSlot(standards, mage.standard, 'legs', { tier: 'minimum', armorKitsAccepted: true });
  assert.equal(legs.requiredAtMinimum, true);
  assert.equal(legs.acceptsArmorKit, true);
  assert.ok(legs.ids.includes(252487), 'Mystic Rugged Armor Kit (252487) accepted on Mage legs');
  assert.ok(legs.ids.includes(18330), 'Arcanum of Focus (18330) also accepted at minimum');

  const neck = getAcceptedEnchantRefsForSlot(standards, mage.standard, 'neck', { tier: 'minimum', armorKitsAccepted: true });
  assert.equal(neck.acceptsArmorKit, false);
  assert.ok(neck.ids.includes(1249057), 'Enchant Necklace - Spell Power (1249057)');
  assert.equal(neck.ids.includes(252487), false, 'Armor Kits not included on Neck');
});

test('T10: loadForeverPolicy validates G3 guild policy (tank flask hard, non-tank optional, 50th pct ilvl-avg parse, flag separation)', () => {
  const policy = loadForeverPolicy();

  assert.equal(policy.policyVersion, '2026-12-17');
  assert.equal(policy.approvedBy, 'seanmarthur');
  assert.equal(policy.defaultContext, 'baseline');

  // G3: tanks must have flask (hard); non-tanks optional
  assert.equal(isFlaskRequiredForRole(policy, 'tank'), true);
  assert.equal(isFlaskRequiredForRole(policy, 'healer'), false);
  assert.equal(isFlaskRequiredForRole(policy, 'dps'), false);

  const baseline = getEffectivePolicyContext(policy);
  assert.equal(baseline.enchantTier, 'minimum');
  assert.equal(baseline.consumableTier, 'minimum');
  assert.equal(baseline.armorKitsAccepted, true);
  assert.ok(baseline.exemptSlots.includes('shoulders'));
  assert.equal(baseline.headLegArcanumExempt, true);
  assert.equal(baseline.consumableRequirements.feastSatisfiesFood, true);

  // G3: ~50th percentile ilvl-average bracket parse target
  assert.equal(policy.performance.parseMetric, 'ilvl-average-bracket');
  assert.equal(policy.performance.parseTargetPercentile, 50);

  // Hard flags vs displayed metrics
  assert.equal(getPolicyFlag(policy, 'TANK_MISSING_FLASK')?.severity, 'hard');
  assert.equal(getPolicyFlag(policy, 'TANK_MISSING_FLASK')?.countsAsViolation, true);
  assert.equal(getPolicyFlag(policy, 'MISSING_CORE_ENCHANT')?.severity, 'hard');
  assert.equal(getPolicyFlag(policy, 'ATTENDANCE_TREND')?.severity, 'display');
  assert.equal(getPolicyFlag(policy, 'ATTENDANCE_TREND')?.countsAsViolation, false);
  assert.equal(getPolicyFlag(policy, 'FLAGGED_FOR_REVIEW')?.countsAsViolation, false);
});

test('T10: parseForeverPolicy rejects unknown defaultContext and invalid policy shapes', () => {
  const policy = loadForeverPolicy();
  assert.throws(
    () => parseForeverPolicy({ ...policy, defaultContext: 'mythic' }),
    (err: unknown) => err instanceof StandardsError && err.code === 'INVALID_POLICY',
  );
  assert.throws(
    () => getEffectivePolicyContext(policy, 'nonexistent'),
    (err: unknown) => err instanceof StandardsError && err.code === 'INVALID_POLICY',
  );
});

test('T10: checkStandardsFreshness evaluates refreshAfter without throwing and formats §6.5 warning when stale', () => {
  const standards = loadForeverStandards();

  const fresh = checkStandardsFreshness(standards, '2027-01-16');
  assert.equal(fresh.stale, false);
  assert.equal(fresh.warning, undefined);

  const stale = checkStandardsFreshness(standards, '2027-01-17');
  assert.equal(stale.stale, true);
  assert.equal(stale.warning, 'standards stale (v2026-12-16, refreshAfter 2027-01-16): re-verify');
});

test('T10: every tank spec lists minimum flasks (G3 hard requirement) and every spec defines required core slots', () => {
  const standards = loadForeverStandards();

  for (const tank of listSpecsByRole(standards, 'tank')) {
    assert.ok(tank.consumables.flask.minimum.length >= 1, `${tank.displayName} must list minimum tank flask(s)`);
  }

  for (const spec of Object.values(standards.specs)) {
    for (const slot of spec.applicability.requiredCoreSlots) {
      assert.ok(spec.enchants[slot], `${spec.displayName} missing enchant definition for required slot ${slot}`);
      assert.equal(spec.enchants[slot]?.requiredAtMinimum, true, `${spec.displayName} slot ${slot} must be requiredAtMinimum`);
    }
    assert.ok(spec.consumables.elixirs.minimum.length >= 1, `${spec.displayName} must define minimum elixirs`);
    assert.ok(spec.consumables.food.minimum.length >= 1, `${spec.displayName} must define minimum food`);
  }
});

test('T10: custom fixture files load cleanly through loadForeverStandards and loadForeverPolicy', (t: TestContext) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forever-standards-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const standards = loadForeverStandards();
  const policy = loadForeverPolicy();

  const customStandardsPath = path.join(dir, 'standards.json');
  const customPolicyPath = path.join(dir, 'policy.json');
  fs.writeFileSync(customStandardsPath, JSON.stringify({ ...standards, standardsVersion: '2026-12-20', refreshAfter: '2027-01-20' }));
  fs.writeFileSync(customPolicyPath, JSON.stringify({ ...policy, policyVersion: '2026-12-20', defaultContext: 'progression' }));

  const loadedStandards = loadForeverStandards(customStandardsPath);
  const loadedPolicy = loadForeverPolicy(customPolicyPath);
  assert.equal(loadedStandards.standardsVersion, '2026-12-20');
  assert.equal(getEffectivePolicyContext(loadedPolicy).enchantTier, 'good');
  assert.equal(getEffectivePolicyContext(loadedPolicy).consumableRequirements.minElixirs, 2);
});
