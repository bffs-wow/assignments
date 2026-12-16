/**
 * WoW Forever `CombatantInfo.talentTree` (`{ id, rank, nodeID }[]`) spec
 * classifier (Issue #96 / T17).
 *
 * Background:
 *   In WoW Forever logs on `forever.warcraftlogs.com`, `CombatantInfo` sets
 *   `talents: []` and uses the Dragonflight-style `talentTree` array of
 *   `{ id, rank, nodeID }` entries summing 51 ranks, while `specID` is a
 *   per-class constant (e.g. `1485` for ALL Hunters regardless of spec).
 *   When a player is absent from `report.rankings` (e.g. Ragorog Deathweaver
 *   in `mjWkZ4rXxyM6FBdK` / `RZWGBdhMTckxmJ6n`, or any wipe fight), legacy
 *   3-tree `ci.talents` decoding cannot classify them.
 *
 * Strategy:
 *   1. Calibrate per-class per-spec `nodeID -> rank` profiles dynamically from
 *      ranked players (or `table(Summary)` players) in the same fight / night
 *      whose `specName` is known.
 *   2. Merge with a small documented static WoW Forever `nodeID -> spec` seed
 *      table (captured from live 2026-12-16 `forever.warcraftlogs.com` raid
 *      logs across all 9 classes) so even a solo-class unranked player or a
 *      fight with only one spec of a class represented classifies accurately.
 *   3. Score candidate `talentTree` vectors using specificity-weighted cosine
 *      similarity (nodes shared across multiple specs of the same class — e.g.
 *      5-point cross-tree dips — are down-weighted relative to deep tree nodes
 *      unique to one spec) with a minimum confidence & margin guard so unknown
 *      specs degrade cleanly to `null` instead of guessing wildly.
 */

export interface TalentTreeNode {
  id?: number;
  rank?: number;
  nodeID: number;
}

export interface TalentTreeClassification {
  specName: string;
  confidence: number;
  margin: number;
  source: 'calibrated' | 'seed' | 'hybrid';
  scores: Record<string, number>;
}

/**
 * Documented static WoW Forever Phase 1 `nodeID -> average rank` seed table,
 * captured from live `forever.warcraftlogs.com` raid logs (2026-12-16,
 * `mjWkZ4rXxyM6FBdK` 40-man Onyxia).
 *
 * Keys are normalized lowercase class names (non-alpha stripped).
 * Values map canonical spec name -> `{ [nodeID]: weight }`.
 * Live-calibrated observations from the active fight/night always override
 * or reinforce these seed profiles.
 */
export const FOREVER_TALENT_NODE_SPEC_SEED: Readonly<
  Record<string, Readonly<Record<string, Readonly<Record<number, number>>>>>
> = {
  hunter: {
    // 5/41/5 Marksmanship (Lorien Windreaver / Ragorog Deathweaver live nodeIDs)
    // Marksmanship tree spans nodeIDs 104996..105011 + 110870
    Marksmanship: {
      104960: 5, 104996: 5, 104997: 1, 104998: 5, 104999: 2, 105001: 2,
      105002: 5, 105004: 1, 105005: 2, 105006: 4, 105007: 1, 105008: 5,
      105009: 5, 105011: 5, 110870: 3,
    },
    // Survival (Ngn Hunt live nodeIDs: 104966..104995 + 110860..110861)
    Survival: {
      104960: 5, 104966: 1, 104969: 5, 104975: 2, 104976: 3, 104981: 1,
      104983: 1, 104985: 2, 104987: 3, 104991: 2, 104993: 2, 104995: 3,
      104996: 5, 105008: 5, 105011: 5, 110860: 1, 110861: 5,
    },
  },
  druid: {
    Balance: {
      104917: 2, 104920: 3, 104922: 5, 104923: 5, 104924: 5, 104925: 3,
      104927: 2, 104928: 1, 104929: 2, 104930: 1, 104931: 2, 104932: 5,
      104934: 1, 104935: 3, 104936: 5, 104937: 1, 104957: 5, 104958: 1,
    },
    Feral: {
      104922: 5, 104924: 3, 104938: 5, 104940: 3, 104942: 2, 104943: 2,
      104944: 1, 104945: 3, 104946: 2, 104947: 2, 104948: 2, 104950: 2,
      104951: 1, 104952: 3, 104953: 5, 104954: 2, 104955: 1, 104958: 5,
      113563: 1,
    },
    Restoration: {
      104910: 1, 104911: 3, 104912: 1, 104913: 5, 104914: 3, 104915: 1,
      104916: 5, 104918: 1, 104920: 3, 104921: 1, 104922: 5, 104924: 5,
      104925: 2, 104927: 2, 104928: 1, 104929: 2, 104957: 5, 104958: 5,
    },
  },
  paladin: {
    Holy: {
      105320: 1, 105321: 5, 105323: 1, 105324: 2, 105325: 1, 105327: 1,
      105329: 5, 105330: 1, 105332: 5, 105333: 3, 105335: 5, 105632: 2,
      105699: 2, 105701: 3, 105703: 3, 105706: 5, 110871: 2, 110873: 2,
      113631: 2,
    },
    Protection: {
      105625: 1, 105626: 5, 105627: 5, 105628: 1, 105630: 3, 105632: 2,
      105634: 3, 105636: 5, 105638: 3, 105699: 2, 105700: 1, 105701: 3,
      105703: 3, 105705: 2, 105707: 5, 110874: 2, 110875: 1, 110878: 1,
      110879: 3,
    },
    Retribution: {
      105331: 1, 105332: 5, 105334: 5, 105638: 3, 105692: 1, 105693: 3,
      105694: 1, 105696: 1, 105697: 3, 105699: 2, 105700: 1, 105701: 3,
      105703: 3, 105704: 2, 105705: 2, 105706: 5, 110882: 5, 113630: 5,
    },
  },
  priest: {
    Holy: {
      105837: 5, 105842: 1, 105843: 3, 105844: 1, 105846: 2, 105848: 1,
      105849: 5, 105851: 1, 105852: 3, 105853: 5, 105854: 1, 105855: 1,
      105856: 1, 105858: 3, 105860: 3, 105863: 4, 105866: 3, 105867: 1,
      110855: 5,
    },
    Shadow: {
      105817: 1, 105818: 5, 105819: 2, 105820: 1, 105821: 3, 105823: 5,
      105824: 1, 105825: 2, 105826: 1, 105829: 2, 105830: 2, 105831: 5,
      105837: 4, 105843: 3, 105844: 1, 105848: 2, 105849: 5, 105867: 2,
      110851: 5, 110854: 1,
    },
  },
  shaman: {
    Elemental: {
      104728: 1, 104729: 5, 104732: 1, 104734: 3, 104735: 5, 104736: 1,
      104753: 4, 104758: 1, 104759: 3, 104760: 1, 104762: 1, 104763: 3,
      104764: 2, 104766: 5, 104768: 1, 104770: 3, 104771: 3, 104772: 5,
      104773: 3,
    },
    Enhancement: {
      104740: 1, 104741: 5, 104742: 2, 104743: 1, 104744: 2, 104745: 1,
      104747: 5, 104749: 1, 104750: 2, 104752: 2, 104753: 5, 104755: 3,
      104756: 4, 104764: 2, 104767: 3, 104768: 1, 104769: 3, 104770: 3,
      104772: 5,
    },
    Restoration: {
      104724: 1, 104725: 5, 104726: 1, 104727: 3, 104728: 1, 104729: 4,
      104731: 3, 104732: 1, 104733: 3, 104734: 3, 104737: 1, 104738: 5,
      104739: 3, 104749: 1, 104752: 2, 104753: 5, 104754: 2, 104755: 2,
      104756: 5, 104757: 1,
    },
  },
  warrior: {
    Arms: {
      105932: 2, 105937: 5, 105938: 5, 105939: 5, 105941: 1, 105944: 5,
      105945: 1, 105947: 2, 105948: 3, 105949: 1, 105950: 3, 105951: 1,
      105952: 2, 105954: 3, 105956: 3, 105958: 3, 105974: 2, 110524: 2,
      110858: 2,
    },
    Fury: {
      105927: 1, 105928: 3, 105930: 1, 105931: 4, 105932: 2, 105933: 5,
      105937: 5, 105939: 5, 105947: 2, 105950: 3, 105951: 1, 105952: 2,
      105953: 3, 105954: 3, 105956: 3, 105958: 3, 105977: 2, 105978: 2,
      113636: 1,
    },
    Protection: {
      105931: 5, 105937: 5, 105939: 5, 105957: 4, 105959: 1, 105961: 3,
      105962: 5, 105964: 2, 105965: 1, 105966: 1, 105969: 3, 105970: 1,
      105971: 2, 105975: 5, 105976: 5, 110856: 3,
    },
  },
  mage: {
    Arcane: {
      105778: 3, 105786: 1, 105790: 1, 105794: 4, 105795: 3, 105796: 5,
      105797: 2, 105798: 1, 105799: 3, 105800: 5, 105801: 1, 105803: 3,
      105806: 1, 105807: 3, 105809: 2, 105810: 5, 105812: 2, 105813: 5,
      113627: 1,
    },
  },
  rogue: {
    Combat: {
      105708: 3, 105714: 1, 105715: 1, 105716: 2, 105720: 2, 105721: 3,
      105722: 5, 105726: 2, 105727: 4, 105728: 1, 105730: 3, 105732: 2,
      105736: 2, 105737: 3, 105739: 3, 105740: 5, 105741: 2, 105759: 2,
      108100: 1, 113635: 2,
    },
  },
  warlock: {
    Affliction: {
      105889: 5, 105900: 1, 105902: 2, 105903: 3, 105907: 5, 105909: 1,
      105910: 5, 105911: 3, 105912: 1, 105914: 2, 105916: 1, 105917: 3,
      105919: 2, 105921: 2, 105924: 5, 105925: 5, 110876: 5,
    },
  },
};

const DEFAULT_MIN_CONFIDENCE = 0.55;
const DEFAULT_MIN_MARGIN = 0.08;

function normalizeClassKey(className: string): string {
  return className.toLowerCase().replace(/[^a-z]/g, '');
}

/** Normalize raw `CombatantInfo.talentTree` into a `{ nodeID -> totalRank }` map. */
export function parseTalentTreeVector(rawTree: unknown): Map<number, number> {
  const vec = new Map<number, number>();
  if (!Array.isArray(rawTree)) return vec;
  for (const item of rawTree) {
    if (!item || typeof item !== 'object') continue;
    const node = item as Record<string, unknown>;
    const nodeId = typeof node.nodeID === 'number'
      ? node.nodeID
      : (typeof node.nodeId === 'number' ? node.nodeId : NaN);
    if (!Number.isInteger(nodeId) || nodeId <= 0) continue;
    const rank = typeof node.rank === 'number' && Number.isFinite(node.rank) && node.rank > 0
      ? node.rank
      : 1;
    vec.set(nodeId, (vec.get(nodeId) ?? 0) + rank);
  }
  return vec;
}

interface SpecAccumulator {
  samples: number;
  nodeRankSums: Map<number, number>;
}

/**
 * Per-class `talentTree` `nodeID -> spec` classifier.
 *
 * Calibrates from ranked (or `table(Summary)`) players whose specs are known,
 * and optionally merges with `FOREVER_TALENT_NODE_SPEC_SEED` for solo-class
 * coverage.
 */
export class TalentTreeSpecClassifier {
  private readonly useSeed: boolean;
  private readonly minConfidence: number;
  private readonly minMargin: number;
  private readonly observed = new Map<string, Map<string, SpecAccumulator>>();

  constructor(options: {
    useSeed?: boolean;
    minConfidence?: number;
    minMargin?: number;
  } = {}) {
    this.useSeed = options.useSeed ?? true;
    this.minConfidence = options.minConfidence ?? DEFAULT_MIN_CONFIDENCE;
    this.minMargin = options.minMargin ?? DEFAULT_MIN_MARGIN;
  }

  /** Record a labeled `(className, specName, talentTree)` sample from a ranked player. */
  observe(className: string, specName: string, rawTree: unknown): boolean {
    const classKey = normalizeClassKey(className);
    const cleanSpec = specName.trim();
    if (!classKey || !cleanSpec || cleanSpec.toLowerCase() === 'unknown') return false;
    const vec = parseTalentTreeVector(rawTree);
    if (vec.size === 0) return false;

    let bySpec = this.observed.get(classKey);
    if (!bySpec) {
      bySpec = new Map();
      this.observed.set(classKey, bySpec);
    }
    let acc = bySpec.get(cleanSpec);
    if (!acc) {
      acc = { samples: 0, nodeRankSums: new Map() };
      bySpec.set(cleanSpec, acc);
    }
    acc.samples += 1;
    for (const [nodeId, rank] of vec.entries()) {
      acc.nodeRankSums.set(nodeId, (acc.nodeRankSums.get(nodeId) ?? 0) + rank);
    }
    return true;
  }

  /** Number of labeled players observed for a given class (for diagnostics/tests). */
  getObservedCount(className: string): number {
    const bySpec = this.observed.get(normalizeClassKey(className));
    if (!bySpec) return 0;
    let total = 0;
    for (const acc of bySpec.values()) total += acc.samples;
    return total;
  }

  /**
   * Classify an unranked player's `talentTree` into a spec name for `className`.
   * Returns `null` when confidence or margin over runner-up is insufficient.
   */
  classify(className: string, rawTree: unknown): TalentTreeClassification | null {
    const classKey = normalizeClassKey(className);
    if (!classKey) return null;
    const candidate = parseTalentTreeVector(rawTree);
    if (candidate.size === 0) return null;

    // Build per-spec centroid vectors combining live observations + static seed.
    const observedForClass = this.observed.get(classKey);
    const seedForClass = this.useSeed ? FOREVER_TALENT_NODE_SPEC_SEED[classKey] : undefined;

    const specNames = new Set<string>();
    if (observedForClass) {
      for (const s of observedForClass.keys()) specNames.add(s);
    }
    if (seedForClass) {
      for (const s of Object.keys(seedForClass)) specNames.add(s);
    }
    if (specNames.size === 0) return null;

    const profiles = new Map<string, Map<number, number>>();
    let usedCalibrated = false;
    let usedSeed = false;

    for (const spec of [...specNames].sort()) {
      const obs = observedForClass?.get(spec);
      const seed = seedForClass?.[spec];
      const centroid = new Map<number, number>();

      if (obs && obs.samples > 0) {
        usedCalibrated = true;
        for (const [nodeId, sum] of obs.nodeRankSums.entries()) {
          centroid.set(nodeId, sum / obs.samples);
        }
      } else if (seed) {
        usedSeed = true;
        for (const [nodeIdStr, weight] of Object.entries(seed)) {
          centroid.set(Number(nodeIdStr), weight);
        }
      }

      if (centroid.size > 0) profiles.set(spec, centroid);
    }

    if (profiles.size === 0) return null;

    // Specificity weight per nodeID across specs of this class:
    // nodes appearing in 1 spec get weight 1.0; nodes shared across k > 1 specs
    // (e.g. 5-point cross-tree dips) get down-weighted to 1 / k so deep tree
    // commitments drive the classification.
    const nodeDocFreq = new Map<number, number>();
    for (const centroid of profiles.values()) {
      for (const nodeId of centroid.keys()) {
        nodeDocFreq.set(nodeId, (nodeDocFreq.get(nodeId) ?? 0) + 1);
      }
    }
    const specWeight = (nodeId: number): number => {
      const df = nodeDocFreq.get(nodeId) ?? 1;
      return profiles.size > 1 ? 1 / df : 1;
    };

    const scores: Record<string, number> = {};
    const ranked: Array<{ spec: string; score: number }> = [];

    for (const [spec, centroid] of profiles.entries()) {
      let dot = 0;
      let normCand = 0;
      let normProf = 0;

      for (const [nodeId, rank] of candidate.entries()) {
        const w = specWeight(nodeId);
        const wRank = rank * w;
        normCand += wRank * wRank;
        const profVal = centroid.get(nodeId);
        if (profVal !== undefined) {
          dot += wRank * (profVal * w);
        }
      }
      for (const [nodeId, profVal] of centroid.entries()) {
        const w = specWeight(nodeId);
        const wProf = profVal * w;
        normProf += wProf * wProf;
      }

      const sim = normCand > 0 && normProf > 0
        ? dot / (Math.sqrt(normCand) * Math.sqrt(normProf))
        : 0;
      const rounded = Math.round(sim * 1000) / 1000;
      scores[spec] = rounded;
      ranked.push({ spec, score: rounded });
    }

    ranked.sort((a, b) => (b.score - a.score) || (a.spec < b.spec ? -1 : a.spec > b.spec ? 1 : 0));
    const best = ranked[0];
    const second = ranked[1];
    const margin = second ? Math.round((best.score - second.score) * 1000) / 1000 : best.score;

    if (best.score < this.minConfidence) return null;
    if (second && margin < this.minMargin) return null;

    const source: TalentTreeClassification['source'] = usedCalibrated && usedSeed
      ? 'hybrid'
      : (usedCalibrated ? 'calibrated' : 'seed');

    return {
      specName: best.spec,
      confidence: best.score,
      margin,
      source,
      scores,
    };
  }
}

/** Convenience pure helper for one-shot classification against optional labeled peers. */
export function classifyTalentTreeSpec(
  className: string,
  rawTree: unknown,
  options: {
    labeledPeers?: ReadonlyArray<{ className: string; specName: string; talentTree: unknown }>;
    useSeed?: boolean;
    minConfidence?: number;
    minMargin?: number;
  } = {},
): TalentTreeClassification | null {
  const classifier = new TalentTreeSpecClassifier({
    useSeed: options.useSeed,
    minConfidence: options.minConfidence,
    minMargin: options.minMargin,
  });
  for (const peer of options.labeledPeers ?? []) {
    classifier.observe(peer.className, peer.specName, peer.talentTree);
  }
  return classifier.classify(className, rawTree);
}
