import { rosterInvestment } from '../investment';
import {
  AscensionRank,
  CollectionCatalogItem,
  CollectionInventoryItem,
  Hero,
  Investment,
  ModeConfig,
  ModeEventCoverage,
  Pet,
  PetRosterEntry,
  RecommendationCategory,
  RosterEntry,
  Submission,
  displayHeroName,
} from '../models';
import {
  COLLECTION_EQUIP_CAPACITY,
  collectionLevelFromNodes,
  desiredStatsFromSnapshot,
  resolveCatalogItem,
  targetLevelFromSnapshot,
} from './collection-matcher';
import { HERO_OPTIMAL_BREAKPOINTS } from './hero-breakpoints.data';
import {
  buildInvestmentModel,
  classifyHeroCategory,
  computeSubmissionWeight,
  evaluateHeroAgainstTarget,
  HeroInvestmentTarget,
  snapToBreakpoint,
  weightedQuantile,
  WeightedSample,
} from './meta-model';

export type Si40Strategy = 'epic-focus' | 'split-305-380' | 'split-405-300' | 'balanced' | 'red-focus';

export interface Si40StrategyOption {
  readonly key: Si40Strategy;
  readonly label: string;
  readonly summary: string;
}

export const SI40_STRATEGY_OPTIONS: readonly Si40StrategyOption[] = [
  { key: 'epic-focus', label: '225R / 445E', summary: 'Epic focus (Red on 32–35)' },
  { key: 'split-305-380', label: '305R / 380E', summary: 'Lean Epic (Red on 32–36)' },
  { key: 'split-405-300', label: '405R / 300E', summary: 'Mid split (Red on 32–36, 38)' },
  { key: 'balanced', label: '495R / 230E', summary: 'Balanced (Red on 32–38)' },
  { key: 'red-focus', label: '660R / 110E', summary: 'Red focus (Red on 31–39)' },
];

export interface InvestmentRecommenderV2Input {
  readonly selectedModeSlugs: readonly string[];
  readonly modes: readonly ModeConfig[];
  readonly submissions: readonly Submission[];
  readonly roster: Readonly<Record<string, RosterEntry>>;
  readonly petRoster: Readonly<Record<string, PetRosterEntry>>;
  readonly collections: readonly CollectionInventoryItem[];
  readonly collectionCatalog: readonly CollectionCatalogItem[];
  readonly heroes: readonly Hero[];
  readonly pets: readonly Pet[];
  readonly si40Strategy?: Si40Strategy;
}

export interface ImpactTeamEntry {
  readonly submissionId: number;
  readonly modeSlug: string;
  readonly target: string;
  readonly slotLabel: string;
  readonly heroIds: readonly number[];
  readonly completesTeam: boolean;
}

export interface HeroInvestmentRecV2 {
  readonly heroId: number;
  readonly stepKey: string;
  readonly heroName: string;
  readonly iconUrl?: string;
  readonly category: RecommendationCategory;
  readonly kind: 'build' | 'invest';
  readonly score: number;
  readonly completeCount: number;
  readonly nearCount: number;
  readonly ownedAscension: AscensionRank | null;
  readonly ownedInv: Investment | null;
  readonly targetAscension: AscensionRank | null;
  readonly targetInv: Investment | null;
  readonly minViableInv: Investment | null;
  readonly missingMajorBreakpoints: readonly string[];
  readonly byModeEvents: Readonly<Record<string, ModeEventCoverage>>;
  readonly sampleCount: number;
  readonly submissionIds: readonly number[];
  readonly impactTeams: readonly ImpactTeamEntry[];
}

export interface PetInvestmentRecV2 {
  readonly petId: number;
  readonly stepKey: string;
  readonly petName: string;
  readonly iconUrl?: string;
  readonly petKind: 'standard' | 'awakened';
  readonly kind: 'build' | 'upgrade';
  readonly score: number;
  readonly ownedLevel: number | null;
  readonly targetLevel: number;
  readonly minViableLevel: number;
  readonly completeCount: number;
  readonly byMode: Readonly<Record<string, number>>;
  readonly impactTeams: readonly ImpactTeamEntry[];
}

export interface CollectionRecastCandidate {
  readonly ownedName: string;
  readonly matchedMythicCount: number;
  readonly matchedLegendaryCount: number;
  readonly targetMythicCount: number;
  readonly slotsRemaining: number;
  readonly estimatedElixirs: number;
}

export interface CollectionInvestmentRecV2 {
  readonly buildKey: string;
  readonly catalogId: number;
  readonly name: string;
  readonly collectionClass: CollectionCatalogItem['class'];
  readonly action: 'craft' | 'recast';
  readonly recastCandidate: CollectionRecastCandidate | null;
  readonly score: number;
  readonly targetLevel: number;
  readonly ownedMatchingCount: number;
  readonly maxCopiesInRun: number;
  readonly desiredStats: readonly string[];
  readonly topHeroIds: readonly number[];
  readonly demandCount: number;
  readonly impactTeams: readonly ImpactTeamEntry[];
}

export interface Si40Recommendation {
  readonly strategy: Si40Strategy;
  readonly missingSi30Count: number;
  readonly missingSi40Count: number;
  readonly reason: string;
}

export interface InvestmentRecommendationsV2Result {
  readonly overallHeroes: readonly HeroInvestmentRecV2[];
  readonly heroesByCategory: Readonly<Record<RecommendationCategory, readonly HeroInvestmentRecV2[]>>;
  readonly pets: readonly PetInvestmentRecV2[];
  readonly collections: readonly CollectionInvestmentRecV2[];
  readonly activeModeSlugs: readonly string[];
  readonly recommendedSi40: Si40Recommendation;
  readonly activeSi40Strategy: Si40Strategy;
}

const DEFAULT_OVERALL_MODES = ['nightmare-corridor', 'cursed-realm', 'treasure-scramble'] as const;
const NEAR_MISS_DECAY = 0.4;
const GAP_CAP = 8;
const BREADTH_BONUS = 0.15;
const BREADTH_MIN_SHARE = 0.10;
const COST_EXPONENT = 0.55;
const LUXURY_ONLY_URGENCY_MULTIPLIER = 0.78;
/** Multiplier applied to upgrade steps beyond a hero's curated community optimal breakpoint. */
const ABOVE_OPTIMAL_BREAKPOINT_MULTIPLIER = 0.45;
const PET_BREAKPOINTS = [6, 9, 12, 15, 18, 21, 24, 27, 30, 33, 36] as const;
const PET_STEP_COST_EXPONENT = 0.80;
const STEP_MIN_SUPPORT_SHARE = 0.22;

/**
 * Realistic AFK Arena pet copy/bait cost curve from `fromLevel` to `toLevel`,
 * normalized so 0 -> 18 = 1.0 unit (each 3 levels above 18 grows progressively steeper).
 */
export function computePetUpgradeCostFactor(fromLevel: number, toLevel: number): number {
  const start = Math.max(0, Math.floor(fromLevel));
  const end = Math.max(start, Math.floor(toLevel));
  if (end <= start) return 1;
  let copies = 0;
  for (let lvl = start + 1; lvl <= end; lvl += 1) {
    if (lvl === 1) copies += 1;
    else if (lvl <= 6) copies += 2;
    else if (lvl <= 9) copies += 3;
    else if (lvl <= 12) copies += 3;
    else if (lvl <= 15) copies += 4;
    else if (lvl <= 18) copies += 5;
    else if (lvl <= 21) copies += 5;
    else if (lvl <= 24) copies += 6;
    else if (lvl <= 27) copies += 7;
    else if (lvl <= 30) copies += 8;
    else if (lvl <= 33) copies += 9;
    else copies += 10;
  }
  // 0 -> 18 = 56 copies = 1.0 normalized unit.
  const units = copies / 56;
  return Math.max(0.35, Math.pow(units, PET_STEP_COST_EXPONENT));
}

function invKey(inv: Investment): string {
  return `${inv.si ?? -1}/${inv.furn ?? -1}/${inv.eng ?? -1}`;
}

function isStrictlyHigherInv(cand: Investment, base: Investment | null): boolean {
  const bSi = base?.si ?? 0;
  const bFurn = base?.furn ?? 0;
  const bEng = base?.eng ?? 0;
  return (cand.si ?? 0) > bSi || (cand.furn ?? 0) > bFurn || (cand.eng ?? 0) > bEng;
}

function clampCandidateInv(
  raw: Investment,
  owned: Investment | null,
  cap: Investment | null,
): Investment | null {
  const minSi = owned?.si ?? 0;
  const minFurn = owned?.furn ?? 0;
  const minEng = owned?.eng ?? 0;
  const maxSi = cap?.si ?? raw.si ?? minSi;
  const maxFurn = cap?.furn ?? raw.furn ?? minFurn;
  const maxEng = cap?.eng ?? raw.eng ?? minEng;

  const si = Math.min(Math.max(raw.si ?? minSi, minSi), Math.max(minSi, maxSi));
  const furn = Math.min(Math.max(raw.furn ?? minFurn, minFurn), Math.max(minFurn, maxFurn));
  const eng = Math.min(Math.max(raw.eng ?? minEng, minEng), Math.max(minEng, maxEng));
  const cand: Investment = { si, furn, eng };
  return isStrictlyHigherInv(cand, owned) ? cand : null;
}

// Exact AFK Arena per-level SI emblem costs (SI 21-30 = 300 Red = 1.0 SI30-unit).
const SI_21_30_RED = [10, 20, 20, 20, 30, 30, 40, 40, 40, 50] as const;
const SI_31_40_RED = [40, 45, 50, 60, 70, 80, 90, 100, 125, 160] as const;
const SI_31_40_EPIC = [30, 40, 50, 55, 60, 65, 70, 80, 90, 110] as const;
const SI_41_50_EPIC = [50, 60, 70, 80, 120, 140, 180, 200, 220, 240] as const;

interface Si40CostProfile {
  /** Which SI 31-40 levels (0-based index: 0 = SI31 .. 9 = SI40) are paid with Red emblems. */
  readonly redLevels: ReadonlySet<number>;
  /** Effective weight of 1 Red emblem in SI30-red equivalents. */
  readonly redWeight: number;
  /** Effective weight of 1 Epic emblem in SI30-red equivalents. */
  readonly epicWeight: number;
}

const SI40_COST_PROFILES: Readonly<Record<Si40Strategy, Si40CostProfile>> = {
  // 225 Red (32-35) + 445 Epic (31, 36-40) -> ~4.61 SI30-units (saving Reds for SI30s).
  'epic-focus': { redLevels: new Set([1, 2, 3, 4]), redWeight: 1.0, epicWeight: 2.6 },
  // 305 Red (32-36) + 380 Epic (31, 37-40) -> ~4.28 SI30-units.
  'split-305-380': { redLevels: new Set([1, 2, 3, 4, 5]), redWeight: 1.0, epicWeight: 2.58 },
  // 405 Red (32-36, 38) + 300 Epic (31, 37, 39, 40) -> ~3.90 SI30-units.
  'split-405-300': { redLevels: new Set([1, 2, 3, 4, 5, 7]), redWeight: 1.0, epicWeight: 2.55 },
  // 495 Red (32-38) + 230 Epic (31, 39, 40) -> ~3.57 SI30-units (balanced endgame split).
  balanced: { redLevels: new Set([1, 2, 3, 4, 5, 6, 7]), redWeight: 1.0, epicWeight: 2.5 },
  // 660 Red (31-39) + 110 Epic (40) -> ~2.60 SI30-units (surplus Reds, pushing SI40s).
  'red-focus': { redLevels: new Set([0, 1, 2, 3, 4, 5, 6, 7, 8]), redWeight: 0.85, epicWeight: 2.0 },
};

const CATEGORY_BUILD_COST: Readonly<Record<RecommendationCategory, number>> = {
  'standard-4f': 1.0,
  dimensional: 1.2,
  'drago-lite': 1.8,
  'cele-hypo': 2.6,
  awakened: 3.4,
  'dragon-highborn': 4.4,
};

function computeSiUpgradeUnits(haveSi: number, targetSi: number, strategy: Si40Strategy): number {
  if (targetSi <= haveSi) return 0;
  let units = 0;

  // SI 0 -> 20: Purple + Gold emblems (cheap, farmable).
  const si20From = Math.max(0, haveSi);
  const si20To = Math.min(20, targetSi);
  if (si20To > si20From) {
    units += (si20To - si20From) * 0.015;
  }

  // SI 21 -> 30: exact Red emblem curve (300 Red = 1.0 unit).
  const si30From = Math.max(20, haveSi);
  const si30To = Math.min(30, targetSi);
  for (let lvl = si30From + 1; lvl <= si30To; lvl += 1) {
    units += SI_21_30_RED[lvl - 21] / 300;
  }

  // SI 31 -> 40: exact Red/Epic split curve for the chosen strategy.
  const profile = SI40_COST_PROFILES[strategy];
  const si40From = Math.max(30, haveSi);
  const si40To = Math.min(40, targetSi);
  for (let lvl = si40From + 1; lvl <= si40To; lvl += 1) {
    const idx = lvl - 31;
    const redEq = profile.redLevels.has(idx)
      ? SI_31_40_RED[idx] * profile.redWeight
      : SI_31_40_EPIC[idx] * profile.epicWeight;
    units += redEq / 300;
  }

  // SI 41 -> 50: Epic emblems only (1,360 Epics).
  const si50From = Math.max(40, haveSi);
  const si50To = Math.min(50, targetSi);
  for (let lvl = si50From + 1; lvl <= si50To; lvl += 1) {
    units += (SI_41_50_EPIC[lvl - 41] * profile.epicWeight) / 300;
  }

  return units;
}

export function recommendSi40Strategy(
  missingSi30Count: number,
  missingSi40Count: number,
): Si40Recommendation {
  if (missingSi30Count >= 10) {
    return {
      strategy: 'epic-focus',
      missingSi30Count,
      missingSi40Count,
      reason: `${missingSi30Count} owned meta heroes still need SI30 — save Reds`,
    };
  }
  if (missingSi30Count >= 6) {
    return {
      strategy: 'split-305-380',
      missingSi30Count,
      missingSi40Count,
      reason: `${missingSi30Count} owned meta heroes still need SI30 — lean Epic`,
    };
  }
  if (missingSi30Count >= 3) {
    return {
      strategy: 'split-405-300',
      missingSi30Count,
      missingSi40Count,
      reason: `${missingSi30Count} owned meta heroes still need SI30 — moderate Red/Epic split`,
    };
  }
  if (missingSi30Count >= 1) {
    return {
      strategy: 'balanced',
      missingSi30Count,
      missingSi40Count,
      reason: `Only ${missingSi30Count} owned meta ${missingSi30Count === 1 ? 'hero needs' : 'heroes need'} SI30 — balanced split`,
    };
  }
  return {
    strategy: 'red-focus',
    missingSi30Count,
    missingSi40Count,
    reason: missingSi40Count > 0
      ? `All owned meta SI30s done (${missingSi40Count} SI40 targets) — push with Reds`
      : 'All owned meta SI30s done — Red focus',
  };
}

export function computeInvestmentCostFactor(
  category: RecommendationCategory,
  kind: 'build' | 'invest',
  ownedInv: Investment | null,
  targetInv: Investment | null,
  si40Strategy: Si40Strategy = 'balanced',
): number {
  const baseCost = kind === 'build' ? CATEGORY_BUILD_COST[category] : 0.55;
  let upgradeCost = 0;
  if (targetInv) {
    const haveSi = ownedInv?.si ?? 0;
    const haveFurn = ownedInv?.furn ?? 0;
    const haveEng = ownedInv?.eng ?? 0;

    if (targetInv.si && targetInv.si > haveSi) {
      upgradeCost += computeSiUpgradeUnits(haveSi, targetInv.si, si40Strategy);
    }

    if (targetInv.furn && targetInv.furn > haveFurn) {
      const f3 = Math.max(0, Math.min(3, targetInv.furn) - haveFurn);
      const f9 = Math.max(0, Math.min(9, targetInv.furn) - Math.max(3, haveFurn));
      const fOver = Math.max(0, targetInv.furn - Math.max(9, haveFurn));
      upgradeCost += f3 * 0.12 + f9 * 0.15 + fOver * 0.25;
    }

    if (targetInv.eng && targetInv.eng > haveEng) {
      // E0->E30: 3,750 Shards (cheap); E30->E60: 4,500 Cores (scarce); E60->E80+: 6,000+ Cores (luxury).
      const e30 = Math.max(0, Math.min(30, targetInv.eng) - haveEng);
      const e60 = Math.max(0, Math.min(60, targetInv.eng) - Math.max(30, haveEng));
      const e80 = Math.max(0, targetInv.eng - Math.max(60, haveEng));
      upgradeCost += e30 * 0.014 + e60 * 0.08 + e80 * 0.16;
    }
  }
  const totalCost = Math.max(0.55, baseCost + upgradeCost);
  return Math.pow(totalCost, COST_EXPONENT);
}

interface NormalizedFormationRow {
  readonly submission: Submission;
  readonly formation: Submission['forms'][number];
  readonly modeSlug: string;
  readonly eventKey: string;
  readonly weight: number;
  readonly compHeroSig: string;
}

export function computeInvestmentRecommendationsV2(
  input: InvestmentRecommenderV2Input,
): InvestmentRecommendationsV2Result {
  const {
    selectedModeSlugs,
    submissions,
    roster,
    petRoster,
    collections,
    collectionCatalog,
    heroes,
    pets,
    si40Strategy,
  } = input;

  const activeModeSlugs = selectedModeSlugs.length > 0
    ? [...selectedModeSlugs]
    : [...DEFAULT_OVERALL_MODES];
  const activeModeSet = new Set(activeModeSlugs);

  const heroById = new Map<number, Hero>(heroes.map((h) => [h.id, h]));
  const petById = new Map<number, Pet>(pets.map((p) => [p.id, p]));
  const hasRoster = Object.keys(roster).length > 0;

  // Build global investment consensus model across ALL submissions so missing investments are imputed.
  const investmentModel = buildInvestmentModel(submissions);

  const scopedSubs = submissions.filter((s) => activeModeSet.has(s.mode));

  // Precompute max upvotes / best NC time / max CR damage per target & slot for scoring.
  const maxUpvotesByTarget = new Map<string, number>();
  const bestTimeBySlot = new Map<string, number>();
  const maxDamageBySlot = new Map<string, number>();

  for (const sub of scopedSubs) {
    const tKey = `${sub.mode}|${sub.target}`;
    maxUpvotesByTarget.set(tKey, Math.max(maxUpvotesByTarget.get(tKey) ?? 0, sub.up));
    for (const form of sub.forms) {
      const sKey = `${tKey}|${form.key}`;
      if (sub.mode === 'nightmare-corridor' && form.timeSeconds && form.timeSeconds > 0) {
        const prev = bestTimeBySlot.get(sKey);
        if (prev === undefined || form.timeSeconds < prev) bestTimeBySlot.set(sKey, form.timeSeconds);
      }
      const dmg = form.damage ?? (typeof sub.result['damage'] === 'number' ? sub.result['damage'] : null);
      if (dmg && dmg > 0) {
        maxDamageBySlot.set(sKey, Math.max(maxDamageBySlot.get(sKey) ?? 0, dmg));
      }
    }
  }

  // Build raw weighted formation rows and normalize each mode to 100 total weight split evenly by event.
  const rawRows: {
    submission: Submission;
    formation: Submission['forms'][number];
    modeSlug: string;
    eventKey: string;
    rawWeight: number;
    compHeroSig: string;
  }[] = [];

  const eventsByMode = new Map<string, Set<string>>();
  const slotsByModeEvent = new Map<string, Set<string>>();
  const weightSumByModeEventSlot = new Map<string, number>();

  for (const sub of scopedSubs) {
    const tKey = `${sub.mode}|${sub.target}`;
    const maxUp = maxUpvotesByTarget.get(tKey) ?? 0;
    const formCount = Math.max(1, sub.forms.filter((f) => f.heroes.length > 0).length);

    for (const form of sub.forms) {
      if (form.heroes.length === 0) continue;
      const sKey = `${tKey}|${form.key}`;
      const eventKey = sub.mode === 'nightmare-corridor' ? form.key : sub.target;
      // Equalize per (mode, event, slot) for slotted modes (CR rounds & NC bosses);
      // keep TS unordered within each debuff event.
      const slotBucket = sub.mode === 'cursed-realm' ? (form.parentSlotKey ?? form.key) : '__all__';
      const compHeroSig = [...form.heroes].map((h) => h.hid).sort((a, b) => a - b).join(',');
      const rawWeight = computeSubmissionWeight(
        sub,
        form,
        maxUp,
        bestTimeBySlot.get(sKey) ?? null,
        maxDamageBySlot.get(sKey) ?? null,
      ) / Math.sqrt(formCount);

      rawRows.push({
        submission: sub,
        formation: form,
        modeSlug: sub.mode,
        eventKey,
        rawWeight,
        compHeroSig,
      });

      let evSet = eventsByMode.get(sub.mode);
      if (!evSet) {
        evSet = new Set<string>();
        eventsByMode.set(sub.mode, evSet);
      }
      evSet.add(eventKey);

      const meKey = `${sub.mode}|${eventKey}`;
      let slSet = slotsByModeEvent.get(meKey);
      if (!slSet) {
        slSet = new Set<string>();
        slotsByModeEvent.set(meKey, slSet);
      }
      slSet.add(slotBucket);

      const mesKey = `${meKey}|${slotBucket}`;
      weightSumByModeEventSlot.set(mesKey, (weightSumByModeEventSlot.get(mesKey) ?? 0) + rawWeight);
    }
  }

  const normalizedRows: NormalizedFormationRow[] = rawRows.map((row) => {
    const eventCount = Math.max(1, eventsByMode.get(row.modeSlug)?.size ?? 1);
    const meKey = `${row.modeSlug}|${row.eventKey}`;
    const slotBucket = row.modeSlug === 'cursed-realm' ? (row.formation.parentSlotKey ?? row.formation.key) : '__all__';
    const slotCount = Math.max(1, slotsByModeEvent.get(meKey)?.size ?? 1);
    const mesKey = `${meKey}|${slotBucket}`;
    const bucketWeight = 100 / (eventCount * slotCount);
    const weight = (row.rawWeight / Math.max(1e-6, weightSumByModeEventSlot.get(mesKey) ?? 1)) * bucketWeight;
    return {
      submission: row.submission,
      formation: row.formation,
      modeSlug: row.modeSlug,
      eventKey: row.eventKey,
      weight,
      compHeroSig: row.compHeroSig,
    };
  });

  // ---- 1. HERO INVESTMENT RECOMMENDATIONS ----
  interface ImpactAccEntry {
    readonly entry: ImpactTeamEntry;
    readonly weight: number;
  }

  const recordImpact = (
    map: Map<string, ImpactAccEntry>,
    row: NormalizedFormationRow,
    completesTeam: boolean,
    weight: number,
  ): void => {
    const k = `${row.modeSlug}|${row.submission.target}|${row.formation.label}`;
    const existing = map.get(k);
    const rankScore = weight + (completesTeam ? 1000 : 0);
    if (!existing || rankScore > existing.weight) {
      map.set(k, {
        weight: rankScore,
        entry: {
          submissionId: row.submission.id,
          modeSlug: row.modeSlug,
          target: row.submission.target,
          slotLabel: row.formation.label,
          heroIds: row.formation.heroes.map((h) => h.hid),
          completesTeam,
        },
      });
    }
  };

  const topImpactTeams = (map: Map<string, ImpactAccEntry>, limit = 5): readonly ImpactTeamEntry[] =>
    [...map.values()]
      .sort((a, b) => b.weight - a.weight)
      .slice(0, limit)
      .map((item) => item.entry);

  interface HeroStepObs {
    readonly reqTarget: HeroInvestmentTarget;
    readonly observedInv: Investment | null;
    readonly baseWeight: number;
    readonly gapPenalty: number;
    readonly row: NormalizedFormationRow;
    readonly teamGapCount: number;
  }

  interface HeroAcc {
    heroId: number;
    category: RecommendationCategory;
    isMissing: boolean;
    completeCount: number;
    nearCount: number;
    modePts: Map<string, number>;
    modeEvents: Map<string, Set<string>>;
    submissionIds: Set<number>;
    gapSeveritySum: number;
    gapWeightSum: number;
    impacts: Map<string, ImpactAccEntry>;
    stepObs: HeroStepObs[];
  }

  const heroAccMap = new Map<number, HeroAcc>();

  for (const row of normalizedRows) {
    // Resolve every hero's modeled investment target for this formation (imputing null investments!).
    const heroStates = row.formation.heroes
      .filter((pick) => !pick.merc)
      .map((pick) => {
        const target = investmentModel.resolve(
          row.modeSlug,
          row.submission.target,
          row.formation.key,
          row.compHeroSig,
          pick.hid,
        );
        const gap = hasRoster
          ? evaluateHeroAgainstTarget(pick.hid, target, roster)
          : { status: 'missing' as const, belowMinViable: true, penalty: 100, missingMajorBreakpoints: [] };
        return { pick, target, gap };
      });

    const teamGapCount = heroStates.filter((s) => s.gap.status !== 'ok').length;
    if (teamGapCount === 0) continue;

    // Weight each teammate's blocker severity so teams where allies are already viable
    // (only missing luxury SI40/E60/E80) aren't heavily decayed as if those allies were unowned.
    const isLuxuryOnlyGap = (g: ReturnType<typeof evaluateHeroAgainstTarget>): boolean =>
      g.status === 'under'
      && !g.belowMinViable
      && g.missingMajorBreakpoints.length > 0
      && g.missingMajorBreakpoints.every((bp) => bp === 'SI40' || bp === 'E60' || bp === 'E80');

    const blockerWeights: number[] = heroStates.map(({ gap }): number => {
      if (gap.status === 'ok') return 0;
      if (gap.status === 'missing' || gap.belowMinViable) return 1.0;
      return isLuxuryOnlyGap(gap) ? 0.2 : 0.5;
    });
    const totalBlockerWeight = blockerWeights.reduce((sum, w) => sum + w, 0);

    for (let stateIdx = 0; stateIdx < heroStates.length; stateIdx += 1) {
      const { pick, target, gap } = heroStates[stateIdx];
      if (gap.status === 'ok') continue;
      const heroMeta = heroById.get(pick.hid);
      const category = classifyHeroCategory(heroMeta);
      if (!category) continue;

      const otherBlockers = Math.max(0, totalBlockerWeight - blockerWeights[stateIdx]);
      const decayFactor = hasRoster
        ? Math.pow(NEAR_MISS_DECAY, Math.min(otherBlockers, GAP_CAP - 1))
        : 1;

      // Weight upgrade urgency by breakpoint severity (missing hero = 1.0, below min viable = 0.9,
      // core gaps = 0.35-0.85, luxury-only SI40/E60/E80 gaps discounted slightly).
      const isLuxuryOnly = isLuxuryOnlyGap(gap);
      const baseSeverity = gap.status === 'missing'
        ? 1.0
        : gap.belowMinViable
          ? 0.9
          : Math.min(0.85, 0.35 + gap.penalty / 120);
      const severity = isLuxuryOnly ? baseSeverity * LUXURY_ONLY_URGENCY_MULTIPLIER : baseSeverity;

      const pts = row.weight * decayFactor * severity;

      let acc = heroAccMap.get(pick.hid);
      if (!acc) {
        acc = {
          heroId: pick.hid,
          category,
          isMissing: gap.status === 'missing',
          completeCount: 0,
          nearCount: 0,
          modePts: new Map(),
          modeEvents: new Map(),
          submissionIds: new Set(),
          gapSeveritySum: 0,
          gapWeightSum: 0,
          impacts: new Map(),
          stepObs: [],
        };
        heroAccMap.set(pick.hid, acc);
      }

      acc.stepObs.push({
        reqTarget: target,
        observedInv: pick.inv ?? target.inv,
        baseWeight: pts,
        gapPenalty: Math.max(1, gap.penalty),
        row,
        teamGapCount,
      });

      if (gap.status === 'missing') acc.isMissing = true;
      if (teamGapCount === 1) acc.completeCount += 1;
      else if (teamGapCount > 1 && teamGapCount < 99) acc.nearCount += 1;

      acc.modePts.set(row.modeSlug, (acc.modePts.get(row.modeSlug) ?? 0) + pts);
      let evs = acc.modeEvents.get(row.modeSlug);
      if (!evs) {
        evs = new Set<string>();
        acc.modeEvents.set(row.modeSlug, evs);
      }
      evs.add(row.eventKey);
      acc.submissionIds.add(row.submission.id);
      acc.gapSeveritySum += severity * row.weight;
      acc.gapWeightSum += row.weight;
      recordImpact(acc.impacts, row, teamGapCount === 1, pts);
    }
  }

  // Max mode pts per mode (for thresholded multi-mode breadth bonus).
  const maxHeroPtsByMode = new Map<string, number>();
  for (const acc of heroAccMap.values()) {
    for (const [modeSlug, pts] of acc.modePts.entries()) {
      maxHeroPtsByMode.set(modeSlug, Math.max(maxHeroPtsByMode.get(modeSlug) ?? 0, pts));
    }
  }

  // Recommend an SI40 Red/Epic split based on how many owned meta heroes still need SI30 vs SI40.
  const singleMode = activeModeSlugs.length === 1 ? activeModeSlugs[0] : undefined;
  let missingSi30Count = 0;
  let missingSi40Count = 0;
  if (hasRoster) {
    for (const acc of heroAccMap.values()) {
      if (acc.isMissing) continue;
      const owned = roster[acc.heroId];
      const ownedInv = rosterInvestment(owned);
      const consensusTarget = investmentModel.resolveForHero(acc.heroId, singleMode);
      const targetSi = consensusTarget.inv?.si ?? 0;
      const haveSi = ownedInv?.si ?? 0;
      if (targetSi >= 30 && haveSi < 30) missingSi30Count += 1;
      if (targetSi >= 40 && haveSi < 40) missingSi40Count += 1;
    }
  }
  const recommendedSi40: Si40Recommendation = hasRoster
    ? recommendSi40Strategy(missingSi30Count, missingSi40Count)
    : {
        strategy: 'balanced',
        missingSi30Count: 0,
        missingSi40Count: 0,
        reason: 'Default balanced split (add your roster for a personalized split)',
      };
  const activeSi40Strategy: Si40Strategy = si40Strategy ?? recommendedSi40.strategy;

  const allHeroRecs: HeroInvestmentRecV2[] = [];
  for (const acc of heroAccMap.values()) {
    const heroMeta = heroById.get(acc.heroId);
    const owned = roster[acc.heroId];
    const ownedInv = rosterInvestment(owned);
    const consensusTarget = investmentModel.resolveForHero(acc.heroId, singleMode);
    const gapEval = evaluateHeroAgainstTarget(acc.heroId, consensusTarget, roster);

    // If user owns the hero and already meets the global/mode consensus target, skip noise.
    if (hasRoster && !acc.isMissing && gapEval.status === 'ok') continue;

    let rawScore = 0;
    let activeModes = 0;
    const byModeEvents: Record<string, ModeEventCoverage> = {};

    for (const [modeSlug, pts] of acc.modePts.entries()) {
      rawScore += pts;
      const modeMax = maxHeroPtsByMode.get(modeSlug) ?? 0;
      if (modeMax > 0 && pts >= modeMax * BREADTH_MIN_SHARE) {
        activeModes += 1;
      }
      const totalEvs = modeSlug === 'nightmare-corridor'
        ? Math.min(6, eventsByMode.get(modeSlug)?.size ?? 6)
        : (eventsByMode.get(modeSlug)?.size ?? 1);
      byModeEvents[modeSlug] = {
        used: Math.min(acc.modeEvents.get(modeSlug)?.size ?? 0, totalEvs),
        total: totalEvs,
      };
    }

    const breadthMultiplier = 1 + BREADTH_BONUS * Math.max(0, activeModes - 1);
    const kind: 'build' | 'invest' = acc.isMissing ? 'build' : 'invest';
    const baseHeroFields = {
      heroId: acc.heroId,
      heroName: heroMeta ? displayHeroName(heroMeta) : `Hero #${acc.heroId}`,
      iconUrl: heroMeta?.iconUrl,
      category: acc.category,
      kind,
      completeCount: acc.completeCount,
      nearCount: acc.nearCount,
      ownedAscension: owned?.ascension ?? null,
      targetAscension: consensusTarget.ascension,
      minViableInv: consensusTarget.minViableInv,
      byModeEvents,
      sampleCount: consensusTarget.sampleCount,
      submissionIds: [...acc.submissionIds].slice(0, 6),
      impactTeams: topImpactTeams(acc.impacts, 5),
    };

    // Data-driven multi-step upgrade queue for owned heroes:
    // Repeatedly pick the highest marginal-ROI observed step from currentInv -> nextInv
    // until reaching consensusTarget.inv, emitting each step into the ranked queue.
    if (kind === 'invest' && hasRoster && owned && consensusTarget.inv && acc.stepObs.length > 0) {
      let currentInv: Investment | null = ownedInv;
      let prevStepScore = Number.POSITIVE_INFINITY;
      let emitted = 0;
      const MAX_HERO_STEPS = 3;

      while (emitted < MAX_HERO_STEPS) {
        const clampedConsensus = clampCandidateInv(consensusTarget.inv, currentInv, consensusTarget.inv);
        if (!clampedConsensus) break;

        const currentRoster: Record<string, RosterEntry> = {
          [acc.heroId]: {
            ...owned,
            ascension: emitted === 0 ? owned.ascension : (consensusTarget.ascension ?? owned.ascension),
            si: currentInv?.si ?? null,
            furn: currentInv?.furn ?? null,
            eng: currentInv?.eng ?? null,
          },
        };

        // Remaining observations still unsatisfied at currentInv
        const remainingObs: { obs: HeroStepObs; penaltyBefore: number; belowMinBefore: boolean }[] = [];
        for (const obs of acc.stepObs) {
          const before = evaluateHeroAgainstTarget(acc.heroId, obs.reqTarget, currentRoster);
          if (before.status !== 'ok') {
            remainingObs.push({
              obs,
              penaltyBefore: Math.max(1, before.penalty),
              belowMinBefore: before.belowMinViable,
            });
          }
        }
        if (remainingObs.length === 0) break;

        const candidateMap = new Map<string, Investment>();
        const consensusKey = invKey(clampedConsensus);
        candidateMap.set(consensusKey, clampedConsensus);
        const clampedMinViable = consensusTarget.minViableInv
          ? clampCandidateInv(consensusTarget.minViableInv, currentInv, consensusTarget.inv)
          : null;
        const minViableKey = clampedMinViable ? invKey(clampedMinViable) : null;
        if (clampedMinViable && minViableKey) {
          candidateMap.set(minViableKey, clampedMinViable);
        }
        const curatedBp = HERO_OPTIMAL_BREAKPOINTS[acc.heroId]?.optimal ?? null;
        const clampedCurated = curatedBp
          ? clampCandidateInv(curatedBp, currentInv, consensusTarget.inv)
          : null;
        const curatedKey = clampedCurated ? invKey(clampedCurated) : null;
        if (clampedCurated && curatedKey) {
          candidateMap.set(curatedKey, clampedCurated);
        }
        const meetsInv = (have: Investment | null, req: Investment): boolean =>
          (have?.si ?? 0) >= (req.si ?? 0)
          && (have?.furn ?? 0) >= (req.furn ?? 0)
          && (have?.eng ?? 0) >= (req.eng ?? 0);
        const alreadyMeetsCurated = curatedBp !== null && meetsInv(currentInv, curatedBp);
        for (const { obs } of remainingObs) {
          if (!obs.observedInv) continue;
          const cand = clampCandidateInv(obs.observedInv, currentInv, consensusTarget.inv);
          if (cand) candidateMap.set(invKey(cand), cand);
        }

        const totalRemWeight = remainingObs.reduce((s, r) => s + r.obs.baseWeight, 0);
        let bestStep: { inv: Investment; score: number } | null = null;

        for (const [key, candInv] of candidateMap.entries()) {
          const nextRoster: Record<string, RosterEntry> = {
            [acc.heroId]: {
              ...owned,
              ascension: consensusTarget.ascension ?? owned.ascension,
              si: candInv.si,
              furn: candInv.furn,
              eng: candInv.eng,
            },
          };
          const reachesCuratedNow = curatedBp !== null && !alreadyMeetsCurated && meetsInv(candInv, curatedBp);
          let closedWeight = 0;
          let strictSatisfiedWeight = 0;
          for (const { obs, penaltyBefore, belowMinBefore } of remainingObs) {
            const after = evaluateHeroAgainstTarget(acc.heroId, obs.reqTarget, nextRoster);
            if (after.status === 'ok') {
              closedWeight += obs.baseWeight;
              strictSatisfiedWeight += obs.baseWeight;
            } else {
              const frac = Math.max(0, Math.min(1, (penaltyBefore - after.penalty) / penaltyBefore));
              // Crossing from belowMinViable -> viable (or reaching the curated optimal breakpoint)
              // unlocks most of the hero's real utility even when whale guides sit higher.
              const credit = (belowMinBefore && !after.belowMinViable) || reachesCuratedNow
                ? Math.max(0.82, frac)
                : frac * 0.75;
              closedWeight += obs.baseWeight * credit;
            }
          }

          const isConsensus = key === consensusKey;
          const isMinViable = minViableKey !== null && key === minViableKey;
          const isCurated = curatedKey !== null && key === curatedKey;
          if (!isConsensus && !isMinViable && !isCurated && totalRemWeight > 0 && strictSatisfiedWeight < totalRemWeight * STEP_MIN_SUPPORT_SHARE) {
            continue;
          }
          if (closedWeight <= 0) continue;

          const stepCost = computeInvestmentCostFactor(
            acc.category,
            'invest',
            currentInv,
            candInv,
            activeSi40Strategy,
          );
          const aboveOptimalMult = alreadyMeetsCurated ? ABOVE_OPTIMAL_BREAKPOINT_MULTIPLIER : 1.0;
          const stepScore = (closedWeight * breadthMultiplier * aboveOptimalMult) / stepCost;
          if (!bestStep || stepScore > bestStep.score + 1e-6) {
            bestStep = { inv: candInv, score: stepScore };
          }
        }

        if (!bestStep) break;
        const clampedScore = Math.min(prevStepScore - 0.01, Math.round(bestStep.score * 100) / 100);
        const stepGap = evaluateHeroAgainstTarget(
          acc.heroId,
          { ...consensusTarget, inv: bestStep.inv },
          currentRoster,
        );

        // Compute per-step counts, mode coverage, and impacted teams strictly from
        // formations unlocked (or improved) by this specific upgrade step.
        const nextStepRoster: Record<string, RosterEntry> = {
          [acc.heroId]: {
            ...owned,
            ascension: consensusTarget.ascension ?? owned.ascension,
            si: bestStep.inv.si,
            furn: bestStep.inv.furn,
            eng: bestStep.inv.eng,
          },
        };
        const unlockedObs = remainingObs.filter(({ obs }) =>
          evaluateHeroAgainstTarget(acc.heroId, obs.reqTarget, nextStepRoster).status === 'ok',
        );
        const stepSource = unlockedObs.length > 0 ? unlockedObs : remainingObs;
        let stepComplete = 0;
        let stepNear = 0;
        const stepModeEvents = new Map<string, Set<string>>();
        const stepSubIds = new Set<number>();
        const stepImpacts = new Map<string, ImpactAccEntry>();
        for (const { obs } of stepSource) {
          if (obs.teamGapCount === 1) stepComplete += 1;
          else if (obs.teamGapCount > 1 && obs.teamGapCount < 99) stepNear += 1;
          let evs = stepModeEvents.get(obs.row.modeSlug);
          if (!evs) {
            evs = new Set<string>();
            stepModeEvents.set(obs.row.modeSlug, evs);
          }
          evs.add(obs.row.eventKey);
          stepSubIds.add(obs.row.submission.id);
          recordImpact(stepImpacts, obs.row, obs.teamGapCount === 1, obs.baseWeight);
        }
        const stepByModeEvents: Record<string, ModeEventCoverage> = {};
        for (const [modeSlug, evs] of stepModeEvents.entries()) {
          const totalEvs = modeSlug === 'nightmare-corridor'
            ? Math.min(6, eventsByMode.get(modeSlug)?.size ?? 6)
            : (eventsByMode.get(modeSlug)?.size ?? 1);
          stepByModeEvents[modeSlug] = {
            used: Math.min(evs.size, totalEvs),
            total: totalEvs,
          };
        }

        allHeroRecs.push({
          ...baseHeroFields,
          stepKey: `${acc.heroId}:${invKey(bestStep.inv)}`,
          score: Math.max(0.01, Math.round(clampedScore * 100) / 100),
          completeCount: stepComplete,
          nearCount: stepNear,
          byModeEvents: stepByModeEvents,
          submissionIds: [...stepSubIds].slice(0, 6),
          impactTeams: topImpactTeams(stepImpacts, 5),
          ownedInv: currentInv,
          targetInv: bestStep.inv,
          missingMajorBreakpoints: stepGap.missingMajorBreakpoints,
        });

        prevStepScore = clampedScore;
        currentInv = bestStep.inv;
        emitted += 1;
        if (invKey(bestStep.inv) === consensusKey) break;
      }

      if (emitted > 0) continue;
    }

    const costFactor = computeInvestmentCostFactor(
      acc.category,
      kind,
      ownedInv,
      consensusTarget.inv,
      activeSi40Strategy,
    );
    const fallbackScore = Math.round(((rawScore * breadthMultiplier) / costFactor) * 100) / 100;

    allHeroRecs.push({
      ...baseHeroFields,
      stepKey: `${acc.heroId}:${consensusTarget.inv ? invKey(consensusTarget.inv) : 'build'}`,
      score: fallbackScore,
      ownedInv,
      targetInv: consensusTarget.inv,
      missingMajorBreakpoints: gapEval.missingMajorBreakpoints,
    });
  }

  allHeroRecs.sort((a, b) => b.score - a.score);

  const heroesByCategory: Record<RecommendationCategory, HeroInvestmentRecV2[]> = {
    'standard-4f': [],
    dimensional: [],
    'cele-hypo': [],
    'drago-lite': [],
    awakened: [],
    'dragon-highborn': [],
  };
  for (const rec of allHeroRecs) {
    if (heroesByCategory[rec.category].length < 8) {
      heroesByCategory[rec.category].push(rec);
    }
  }

  // ---- 2. PET RECOMMENDATIONS V2 ----
  // Pass 1: build a data-driven pet level consensus model from explicit pet_level observations
  // across ALL submissions (byMode -> byGlobal), down-weighting screenshot-OCR'd owned levels
  // (non-breakpoint values like 19/22/28 or whale levels > 30) so they don't override real
  // breakpoint requirements like 18/21/24/27.
  const isScreenshotOwnedPetLevel = (lvl: number): boolean => lvl > 30 || lvl % 3 !== 0;

  const petModeLevelSamples = new Map<string, WeightedSample[]>();
  const petGlobalLevelSamples = new Map<number, WeightedSample[]>();

  const pushPetSample = <K>(map: Map<K, WeightedSample[]>, key: K, value: number, weight: number): void => {
    let list = map.get(key);
    if (!list) {
      list = [];
      map.set(key, list);
    }
    list.push({ value, weight });
  };

  for (const sub of submissions) {
    const recency = Math.pow(0.5, Math.max(0, sub.days) / 30);
    const subW = recency * (1 + Math.log1p(Math.max(0, sub.up)) * 0.25);
    for (const form of sub.forms) {
      if (form.petId === null || form.petLevel === null) continue;
      const lvl = form.petLevel;
      const reliability = isScreenshotOwnedPetLevel(lvl) ? 0.25 : 1.0;
      const w = subW * reliability;
      pushPetSample(petModeLevelSamples, `${sub.mode}|${form.petId}`, lvl, w);
      pushPetSample(petGlobalLevelSamples, form.petId, lvl, w);
    }
  }

  const inferPetLevel = (modeSlug: string, petId: number): number => {
    const modeSamples = petModeLevelSamples.get(`${modeSlug}|${petId}`);
    if (modeSamples && modeSamples.length >= 2) {
      const q = weightedQuantile(modeSamples, 0.6);
      if (q !== null) return snapToBreakpoint(q, PET_BREAKPOINTS);
    }
    const globalSamples = petGlobalLevelSamples.get(petId);
    if (globalSamples && globalSamples.length > 0) {
      const q = weightedQuantile(globalSamples, 0.6);
      if (q !== null) return snapToBreakpoint(q, PET_BREAKPOINTS);
    }
    return 18;
  };

  interface PetStepObs {
    readonly reqLevel: number;
    readonly weight: number;
    readonly boostedWeight: number;
    readonly modeSlug: string;
    readonly row: (typeof normalizedRows)[number];
    readonly crossing18: boolean;
  }

  interface PetAcc {
    petId: number;
    petKind: 'standard' | 'awakened';
    levels: WeightedSample[];
    observations: PetStepObs[];
    pts: number;
    completeCount: number;
    byMode: Record<string, number>;
    impacts: Map<string, ImpactAccEntry>;
  }
  const petAccMap = new Map<number, PetAcc>();

  for (const row of normalizedRows) {
    const pid = row.formation.petId;
    if (pid === null) continue;
    const petMeta = petById.get(pid);
    if (!petMeta || petMeta.kind === 'basic') continue;

    const ownedPet = petRoster[pid];
    const hasExplicitLevel = row.formation.petLevel !== null;
    const rawReqLevel = hasExplicitLevel ? row.formation.petLevel! : inferPetLevel(row.modeSlug, pid);
    const reqLevel = hasExplicitLevel && isScreenshotOwnedPetLevel(rawReqLevel)
      ? Math.min(27, snapToBreakpoint(rawReqLevel, PET_BREAKPOINTS))
      : rawReqLevel;
    if (ownedPet && ownedPet.level >= reqLevel) continue;

    const crossing18 = !ownedPet || (ownedPet.level < 18 && reqLevel >= 18);
    const priorityBoost = crossing18 ? 1.35 : 0.75;
    const obsConfidence = hasExplicitLevel
      ? (isScreenshotOwnedPetLevel(rawReqLevel) ? 0.35 : 1.0)
      : 0.7;
    const boostedWeight = row.weight * priorityBoost * obsConfidence;
    const levelWeight = row.weight * obsConfidence;

    let acc = petAccMap.get(pid);
    if (!acc) {
      acc = {
        petId: pid,
        petKind: petMeta.kind,
        levels: [],
        observations: [],
        pts: 0,
        completeCount: 0,
        byMode: {},
        impacts: new Map(),
      };
      petAccMap.set(pid, acc);
    }
    acc.levels.push({ value: reqLevel, weight: levelWeight });
    acc.observations.push({ reqLevel, weight: levelWeight, boostedWeight, modeSlug: row.modeSlug, row, crossing18 });
    acc.pts += boostedWeight;
    acc.completeCount += 1;
    acc.byMode[row.modeSlug] = (acc.byMode[row.modeSlug] ?? 0) + 1;
    recordImpact(acc.impacts, row, crossing18, boostedWeight);
  }

  const petRecs: PetInvestmentRecV2[] = [];
  for (const acc of petAccMap.values()) {
    const petMeta = petById.get(acc.petId)!;
    const owned = petRoster[acc.petId];
    const initialOwnedLevel = owned?.level ?? 0;
    const consensusRaw = weightedQuantile(acc.levels, 0.6) ?? 18;
    const consensusLevel = snapToBreakpoint(consensusRaw, PET_BREAKPOINTS);
    const minRaw = weightedQuantile(acc.levels, 0.25) ?? 18;
    const minViableLevel = snapToBreakpoint(minRaw, PET_BREAKPOINTS);

    if (owned && initialOwnedLevel >= consensusLevel) continue;

    // Data-driven multi-step upgrade queue for pets:
    // Repeatedly pick the highest marginal-ROI observed level from currentLevel -> nextLevel
    // until reaching consensusLevel, so the same pet can appear at successive steps in the queue.
    let currentLevel = initialOwnedLevel;
    let prevStepScore = Number.POSITIVE_INFINITY;
    let emitted = 0;
    const MAX_PET_STEPS = 4;

    while (currentLevel < consensusLevel && emitted < MAX_PET_STEPS) {
      const remainingObs = acc.observations.filter((o) => o.reqLevel > currentLevel);
      if (remainingObs.length === 0) break;

      const candidateLevels = new Set<number>([consensusLevel]);
      for (const obs of remainingObs) {
        if (obs.reqLevel > currentLevel && obs.reqLevel <= consensusLevel) {
          candidateLevels.add(obs.reqLevel);
        }
      }

      const totalRemBoosted = remainingObs.reduce((s, o) => s + o.boostedWeight, 0);
      let bestLevel = consensusLevel;
      let bestScore = -1;

      for (const candLevel of [...candidateLevels].sort((a, b) => a - b)) {
        if (candLevel <= currentLevel) continue;
        let unlocked = 0;
        let strictUnlocked = 0;
        for (const obs of remainingObs) {
          if (obs.reqLevel <= candLevel) {
            unlocked += obs.boostedWeight;
            strictUnlocked += obs.boostedWeight;
          } else {
            const progress = Math.max(0, Math.min(1, (candLevel - currentLevel) / Math.max(1, obs.reqLevel - currentLevel)));
            unlocked += obs.boostedWeight * progress * 0.25;
          }
        }

        const isConsensus = candLevel === consensusLevel;
        if (!isConsensus && totalRemBoosted > 0 && strictUnlocked < totalRemBoosted * STEP_MIN_SUPPORT_SHARE) {
          continue;
        }
        const costFactor = computePetUpgradeCostFactor(currentLevel, candLevel);
        const stepScore = unlocked / costFactor;
        if (stepScore > bestScore + 1e-6) {
          bestScore = stepScore;
          bestLevel = candLevel;
        }
      }

      if (bestLevel <= currentLevel) break;
      const rawStepScore = bestScore > 0
        ? Math.round(bestScore * 100) / 100
        : Math.round((totalRemBoosted / computePetUpgradeCostFactor(currentLevel, bestLevel)) * 100) / 100;
      const clampedScore = Math.max(0.01, Math.round(Math.min(prevStepScore - 0.01, rawStepScore) * 100) / 100);

      const stepUnlockedObs = remainingObs.filter((o) => o.reqLevel <= bestLevel);
      const stepSourceObs = stepUnlockedObs.length > 0 ? stepUnlockedObs : remainingObs;
      const stepByMode: Record<string, number> = {};
      const stepImpacts = new Map<string, ImpactAccEntry>();
      for (const obs of stepSourceObs) {
        stepByMode[obs.modeSlug] = (stepByMode[obs.modeSlug] ?? 0) + 1;
        recordImpact(stepImpacts, obs.row, obs.crossing18, obs.boostedWeight);
      }

      petRecs.push({
        petId: acc.petId,
        stepKey: `${acc.petId}:${bestLevel}`,
        petName: petMeta.name,
        iconUrl: petMeta.iconUrl,
        petKind: acc.petKind,
        kind: (owned || emitted > 0 ? 'upgrade' : 'build') as 'build' | 'upgrade',
        score: clampedScore,
        ownedLevel: owned || emitted > 0 ? currentLevel : null,
        targetLevel: bestLevel,
        minViableLevel,
        completeCount: stepSourceObs.length,
        byMode: stepByMode,
        impactTeams: topImpactTeams(stepImpacts, 5),
      });

      prevStepScore = clampedScore;
      currentLevel = bestLevel;
      emitted += 1;
    }
  }

  petRecs.sort((a, b) => b.score - a.score);
  const topPetRecs = petRecs.slice(0, 16);

  // ---- 3. COLLECTION RECOMMENDATIONS V2 ----
  // Group by distinct build: (catalogId, exact level, mythic stat build).
  // Models Ghoulish Gallery Recasting Elixir economics:
  // - Exact level is required (Skill Level +1 cannot be recast).
  // - Recasting L->M costs ~400 Elixirs per slot (and requires >=3 unlocked stat nodes).
  // - Owned copies already close to the target (e.g. 2/3 Mythics, 1 slot away) are strongly
  //   weighted toward Recast, while 0-match copies recommend a fresh Craft.
  const NON_RECASTABLE_STATS = new Set<string>(['skill_level', 'err']);

  interface OwnedColSummary {
    readonly id: string;
    readonly name: string;
    readonly catalogId: number;
    readonly level: number;
    readonly totalStatNodes: number;
    readonly mythicStatCounts: ReadonlyMap<string, number>;
    readonly legendaryStatCounts: ReadonlyMap<string, number>;
  }

  const ownedColsByCatalog = new Map<number, OwnedColSummary[]>();
  for (const item of collections) {
    const resolved = resolveCatalogItem(collectionCatalog, item.catalogId, item.name);
    const cid = item.catalogId ?? resolved?.id;
    if (cid === undefined) continue;
    const level = collectionLevelFromNodes(item.nodes);
    const mythicStatCounts = new Map<string, number>();
    const legendaryStatCounts = new Map<string, number>();
    let totalStatNodes = 0;

    for (const node of item.nodes) {
      if (node.stat === 'skill_level') continue;
      totalStatNodes += 1;
      if (node.tier === 'mythic') {
        mythicStatCounts.set(node.stat, (mythicStatCounts.get(node.stat) ?? 0) + 1);
      } else if (node.tier === 'legendary') {
        legendaryStatCounts.set(node.stat, (legendaryStatCounts.get(node.stat) ?? 0) + 1);
      }
    }

    let list = ownedColsByCatalog.get(cid);
    if (!list) {
      list = [];
      ownedColsByCatalog.set(cid, list);
    }
    list.push({
      id: item.id,
      name: item.name,
      catalogId: cid,
      level,
      totalStatNodes,
      mythicStatCounts,
      legendaryStatCounts,
    });
  }

  const normalizeStatBuild = (stats: readonly string[]): readonly string[] =>
    [...new Set(stats)].sort().slice(0, 3);

  const makeBuildKey = (catalogId: number, level: number, stats: readonly string[]): string =>
    `${catalogId}|${level}|${stats.join(',')}`;

  // Lv.3 uses 2 slots for +1 Skill Level nodes, so 2 target Mythics is already a strong build;
  // Lv.1 and Lv.2 have more open slots so 3 target Mythics is the full-build benchmark.
  const targetMythicBenchmark = (reqLevel: number): number => (reqLevel >= 3 ? 2 : 3);

  const countMatchingNodes = (
    counts: ReadonlyMap<string, number>,
    desiredStats: readonly string[],
  ): number => desiredStats.reduce((sum, st) => sum + (counts.get(st) ?? 0), 0);

  // Pass 1: learn consensus mythic stat builds across ALL submissions for imputation,
  // scoped by mode first ((mode, hero, col, lvl) -> (mode, col, lvl)) before falling back
  // globally so TS-heavy stat coverage (HP/Erosion) does not overwrite NC/CR F.ATK/CDA builds.
  const modeHeroColBuildVotes = new Map<string, Map<string, number>>();
  const modeColLevelBuildVotes = new Map<string, Map<string, number>>();
  const heroColBuildVotes = new Map<string, Map<string, number>>();
  const colLevelBuildVotes = new Map<string, Map<string, number>>();

  const recordStatVote = (
    outer: Map<string, Map<string, number>>,
    outerKey: string,
    statsKey: string,
    weight: number,
  ): void => {
    let inner = outer.get(outerKey);
    if (!inner) {
      inner = new Map<string, number>();
      outer.set(outerKey, inner);
    }
    inner.set(statsKey, (inner.get(statsKey) ?? 0) + weight);
  };

  for (const sub of submissions) {
    const w = Math.pow(0.5, Math.max(0, sub.days) / 45) * (1 + Math.log1p(Math.max(0, sub.up)));
    for (const form of sub.forms) {
      for (const pick of form.heroes) {
        if (!pick.collection) continue;
        const resolved = resolveCatalogItem(collectionCatalog, pick.collection.catalogId, pick.collection.name);
        const cid = pick.collection.catalogId ?? resolved?.id;
        if (cid === undefined) continue;
        const lvl = targetLevelFromSnapshot(pick.collection);
        const stats = normalizeStatBuild(desiredStatsFromSnapshot(pick.collection));
        if (stats.length === 0) continue;
        const statsKey = stats.join(',');
        recordStatVote(modeHeroColBuildVotes, `${sub.mode}|${pick.hid}|${cid}|${lvl}`, statsKey, w);
        recordStatVote(modeColLevelBuildVotes, `${sub.mode}|${cid}|${lvl}`, statsKey, w);
        recordStatVote(heroColBuildVotes, `${pick.hid}|${cid}|${lvl}`, statsKey, w);
        recordStatVote(colLevelBuildVotes, `${cid}|${lvl}`, statsKey, w);
      }
    }
  }

  const bestVotedStats = (votes: Map<string, number> | undefined): readonly string[] => {
    if (!votes || votes.size === 0) return [];
    let bestKey = '';
    let bestW = -1;
    for (const [k, w] of votes.entries()) {
      if (w > bestW) {
        bestW = w;
        bestKey = k;
      }
    }
    return bestKey ? bestKey.split(',') : [];
  };

  const resolveBuildStats = (
    modeSlug: string,
    heroId: number,
    cid: number,
    lvl: number,
    rawStats: readonly string[],
  ): readonly string[] => {
    const normalized = normalizeStatBuild(rawStats);
    if (normalized.length > 0) return normalized;
    const fromModeHero = bestVotedStats(modeHeroColBuildVotes.get(`${modeSlug}|${heroId}|${cid}|${lvl}`));
    if (fromModeHero.length > 0) return fromModeHero;
    const fromModeCol = bestVotedStats(modeColLevelBuildVotes.get(`${modeSlug}|${cid}|${lvl}`));
    if (fromModeCol.length > 0) return fromModeCol;
    const fromHero = bestVotedStats(heroColBuildVotes.get(`${heroId}|${cid}|${lvl}`));
    if (fromHero.length > 0) return fromHero;
    return bestVotedStats(colLevelBuildVotes.get(`${cid}|${lvl}`));
  };

  const evaluateOwnedCollectionBuild = (
    catalogId: number,
    reqLevel: number,
    desiredStats: readonly string[],
  ): {
    readonly fullMatchingCount: number;
    readonly bestRecast: CollectionRecastCandidate | null;
    readonly closenessMultiplier: number;
  } => {
    const ownedList = ownedColsByCatalog.get(catalogId) ?? [];
    const targetMythics = targetMythicBenchmark(reqLevel);
    const canRecastTarget = desiredStats.some((st) => !NON_RECASTABLE_STATS.has(st));

    let fullMatchingCount = 0;
    let bestRecast: CollectionRecastCandidate | null = null;
    let bestProximity = -1;

    for (const owned of ownedList) {
      // Collections at different levels are completely distinct builds (Skill Level cannot be recast).
      if (owned.level !== reqLevel) continue;
      const mCount = countMatchingNodes(owned.mythicStatCounts, desiredStats);
      const lCount = countMatchingNodes(owned.legendaryStatCounts, desiredStats);

      if (mCount >= targetMythics) {
        fullMatchingCount += 1;
        continue;
      }

      // Evaluate as a Recast candidate if it already has >=1 matching Mythic stat and >=3 unlocked nodes.
      if (canRecastTarget && owned.totalStatNodes >= 3 && mCount >= 1) {
        const slotsRemaining = Math.max(1, targetMythics - mCount);
        const proximity = mCount * 10 + lCount * 3 - slotsRemaining * 2;
        if (proximity > bestProximity) {
          bestProximity = proximity;
          // L->M recast costs ~400 Elixirs; if fewer L matches than slotsRemaining, non-L slots cost more (~500).
          const lUpgrades = Math.min(lCount, slotsRemaining);
          const otherUpgrades = slotsRemaining - lUpgrades;
          const estimatedElixirs = lUpgrades * 400 + otherUpgrades * 500;
          bestRecast = {
            ownedName: owned.name,
            matchedMythicCount: mCount,
            matchedLegendaryCount: lCount,
            targetMythicCount: targetMythics,
            slotsRemaining,
            estimatedElixirs,
          };
        }
      }
    }

    // Weight recasting strongly by closeness:
    // - 1 slot away (e.g. 2/3 Mythic Erosion) -> strong boost (1.45x, +0.1x if an L match is ready)
    // - 2 slots away (e.g. 1/3 Mythic Erosion) -> modest weight (1.05x if L match, 0.92x otherwise)
    // - 0 matches (fresh craft) -> standard 1.0x
    let closenessMultiplier = 1.0;
    if (bestRecast) {
      if (bestRecast.slotsRemaining === 1) {
        closenessMultiplier = bestRecast.matchedLegendaryCount > 0 ? 1.55 : 1.45;
      } else {
        closenessMultiplier = bestRecast.matchedLegendaryCount > 0 ? 1.05 : 0.92;
      }
    }

    return { fullMatchingCount, bestRecast, closenessMultiplier };
  };

  // Track max concurrent copies of each distinct (catalogId, level, statBuild) used within a single run.
  const maxCopiesPerRun = new Map<string, number>();
  for (const sub of scopedSubs) {
    const runCounts = new Map<string, number>();
    for (const form of sub.forms) {
      for (const pick of form.heroes) {
        if (!pick.collection) continue;
        const resolved = resolveCatalogItem(collectionCatalog, pick.collection.catalogId, pick.collection.name);
        const cid = pick.collection.catalogId ?? resolved?.id;
        if (cid === undefined) continue;
        const lvl = targetLevelFromSnapshot(pick.collection);
        const stats = resolveBuildStats(sub.mode, pick.hid, cid, lvl, desiredStatsFromSnapshot(pick.collection));
        if (stats.length === 0) continue;
        const key = makeBuildKey(cid, lvl, stats);
        runCounts.set(key, (runCounts.get(key) ?? 0) + 1);
      }
    }
    for (const [key, count] of runCounts.entries()) {
      maxCopiesPerRun.set(key, Math.max(maxCopiesPerRun.get(key) ?? 0, count));
    }
  }

  interface ColAcc {
    buildKey: string;
    catalogId: number;
    targetLevel: number;
    desiredStats: readonly string[];
    name: string;
    collectionClass: CollectionCatalogItem['class'];
    heroWeights: Map<number, number>;
    pts: number;
    demandCount: number;
    impacts: Map<string, ImpactAccEntry>;
  }
  const colAccMap = new Map<string, ColAcc>();

  for (const row of normalizedRows) {
    for (const pick of row.formation.heroes) {
      if (!pick.collection) continue;
      const resolved = resolveCatalogItem(collectionCatalog, pick.collection.catalogId, pick.collection.name);
      const cid = pick.collection.catalogId ?? resolved?.id;
      if (cid === undefined) continue;
      const cls = pick.collection.class ?? resolved?.class ?? 'Support';
      const reqLvl = targetLevelFromSnapshot(pick.collection);
      const rawStats = desiredStatsFromSnapshot(pick.collection);
      const desired = resolveBuildStats(row.modeSlug, pick.hid, cid, reqLvl, rawStats);
      // Skip stat-less entries that have no mythic stat nodes anywhere in the DB.
      if (desired.length === 0) continue;

      const key = makeBuildKey(cid, reqLvl, desired);
      const evalOwned = evaluateOwnedCollectionBuild(cid, reqLvl, desired);
      const copiesNeeded = Math.ceil((maxCopiesPerRun.get(key) ?? 1) / COLLECTION_EQUIP_CAPACITY);
      if (evalOwned.fullMatchingCount >= copiesNeeded) continue;

      let acc = colAccMap.get(key);
      if (!acc) {
        acc = {
          buildKey: key,
          catalogId: cid,
          targetLevel: reqLvl,
          desiredStats: desired,
          name: resolved?.name ?? pick.collection.name,
          collectionClass: cls,
          heroWeights: new Map(),
          pts: 0,
          demandCount: 0,
          impacts: new Map(),
        };
        colAccMap.set(key, acc);
      }

      const statConfidence = rawStats.length > 0 ? 1.0 : 0.75;
      const gapMult = evalOwned.fullMatchingCount === 0 ? 1.25 : 0.7;
      acc.pts += row.weight * gapMult * statConfidence * evalOwned.closenessMultiplier;
      acc.demandCount += 1;
      acc.heroWeights.set(pick.hid, (acc.heroWeights.get(pick.hid) ?? 0) + row.weight);
      recordImpact(acc.impacts, row, false, row.weight * gapMult);
    }
  }

  const colRecs: CollectionInvestmentRecV2[] = [...colAccMap.values()]
    .map((acc) => {
      const topHeroIds = [...acc.heroWeights.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([id]) => id);

      const evalOwned = evaluateOwnedCollectionBuild(acc.catalogId, acc.targetLevel, acc.desiredStats);
      const maxCopiesInRun = maxCopiesPerRun.get(acc.buildKey) ?? 1;
      // Recommend Recast when we have an eligible close candidate (e.g. 1 slot away, or 1M+1L);
      // otherwise recommend a fresh Craft.
      const action: 'craft' | 'recast' = evalOwned.bestRecast !== null ? 'recast' : 'craft';

      return {
        buildKey: acc.buildKey,
        catalogId: acc.catalogId,
        name: acc.name,
        collectionClass: acc.collectionClass,
        action,
        recastCandidate: evalOwned.bestRecast,
        score: Math.round(acc.pts * 100) / 100,
        targetLevel: acc.targetLevel,
        ownedMatchingCount: evalOwned.fullMatchingCount,
        maxCopiesInRun,
        desiredStats: acc.desiredStats,
        topHeroIds,
        demandCount: acc.demandCount,
        impactTeams: topImpactTeams(acc.impacts, 5),
      };
    })
    .filter((c) => c.ownedMatchingCount * COLLECTION_EQUIP_CAPACITY < c.maxCopiesInRun)
    .sort((a, b) => b.score - a.score)
    .slice(0, 40);

  return {
    overallHeroes: allHeroRecs.slice(0, 10),
    heroesByCategory,
    pets: topPetRecs,
    collections: colRecs,
    activeModeSlugs,
    recommendedSi40,
    activeSi40Strategy,
  };
}
