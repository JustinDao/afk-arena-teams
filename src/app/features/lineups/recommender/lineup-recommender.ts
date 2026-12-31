import {
  CollectionCatalogItem,
  CollectionInventoryItem,
  Formation,
  Hero,
  HeroPick,
  HeroStatus,
  Investment,
  ModeConfig,
  Pet,
  PetRosterEntry,
  RosterEntry,
  Submission,
  displayHeroName,
} from '../models';
import {
  assignCollectionsToLineup,
  CollectionAssignmentRequest,
  CollectionAssignmentResult,
  estimateFormationCollectionFit,
  normalizeHeroClass,
} from './collection-matcher';
import { HERO_SKILL_SIMILARITY, HeroSkillMatch } from './hero-skill-similarity.data';
import {
  buildCollectionModel,
  buildInvestmentModel,
  buildModeledCompsForSlot,
  buildSpModel,
  evaluateHeroAgainstTarget,
  HeroCollectionModel,
  HeroInvestmentModel,
  HeroInvestmentTarget,
  InvestmentGapDetail,
  ModeledComp,
  ModeledCompHero,
  ModelInferenceSource,
} from './meta-model';

export const RECOMMENDED_LINEUP_MODE_SLUGS = [
  'nightmare-corridor',
  'cursed-realm',
  'treasure-scramble',
  'temporal-rift',
  'hunting-fields-contract',
  'abyssal-expedition',
] as const;

export type RecommendedLineupModeSlug = (typeof RECOMMENDED_LINEUP_MODE_SLUGS)[number];

export interface LineupRecommenderInput {
  readonly mode: ModeConfig;
  readonly target: string;
  readonly teamCount?: number;
  readonly strictInvestment: boolean;
  readonly allowMerc: boolean;
  readonly excludedHeroIds?: readonly number[];
  readonly excludedMercHeroIds?: readonly number[];
  readonly excludedCompKeys?: readonly string[];
  readonly submissions: readonly Submission[];
  readonly roster: Readonly<Record<string, RosterEntry>>;
  readonly petRoster: Readonly<Record<string, PetRosterEntry>>;
  readonly collections: readonly CollectionInventoryItem[];
  readonly collectionCatalog: readonly CollectionCatalogItem[];
  readonly heroes: readonly Hero[];
  readonly pets?: readonly Pet[];
}

export interface SuggestedHeroSubstitute {
  readonly heroId: number;
  readonly heroName: string;
  readonly overlapCount: number;
  readonly reason: string;
}

export interface RecommendedHeroSlot {
  readonly pick: HeroPick;
  readonly status: HeroStatus | 'merc';
  readonly isMerc: boolean;
  readonly ownedEntry: RosterEntry | null;
  readonly investmentTarget: HeroInvestmentTarget;
  readonly missingBreakpoints: readonly string[];
  readonly belowMinViable: boolean;
  readonly suggestedSubstitutes: readonly SuggestedHeroSubstitute[];
  readonly collectionAssignment: CollectionAssignmentResult;
  readonly collectionSource: ModelInferenceSource;
  readonly collectionSourceDetail?: string;
}

export interface RecommendedTeam {
  readonly compKey: string;
  readonly slotKey: string;
  readonly slotLabel: string;
  readonly formation: Formation;
  readonly sourceSubmission: Submission;
  readonly sourceSubmissionIds: readonly number[];
  readonly sourceCount: number;
  readonly investmentCoverage: number;
  readonly heroes: readonly RecommendedHeroSlot[];
  readonly mercHeroId: number | null;
  readonly missingHeroIds: readonly number[];
  readonly underHeroIds: readonly number[];
  readonly missingPet: boolean;
  readonly underPetLevel: boolean;
  readonly ownedPetLevel: number | null;
  readonly runnable: boolean;
  readonly score: number;
  readonly spInferred?: boolean;
  readonly spInferredReason?: string;
  readonly alternativeTeams?: readonly RecommendedTeam[];
}

export interface RecommendedMercenary {
  readonly heroId: number;
  readonly heroName: string;
  readonly slotLabel: string;
  readonly reason: 'missing' | 'under-invested';
}

export interface CollectionCoverageSummary {
  readonly requested: number;
  readonly exact: number;
  readonly close: number;
  readonly fallback: number;
  readonly missing: number;
}

export interface LineupRecommendationResult {
  readonly modeSlug: string;
  readonly target: string;
  readonly expectedTeamCount: number;
  readonly teams: readonly RecommendedTeam[];
  readonly emptySlots: readonly { readonly key: string; readonly label: string }[];
  readonly readyTeamCount: number;
  readonly merc: RecommendedMercenary | null;
  readonly collectionSummary: CollectionCoverageSummary;
  readonly missingHeroCount: number;
  readonly underHeroCount: number;
  readonly missingPetCount: number;
  readonly underPetCount: number;
  readonly totalNcTimeSeconds: number | null;
  readonly candidateSubmissionCount: number;
}

interface CompCandidate {
  readonly id: string;
  readonly slotKey: string;
  readonly slotLabel: string;
  readonly comp: ModeledComp;
  readonly heroIds: readonly number[];
  readonly heroGaps: readonly InvestmentGapDetail[];
  readonly petId: number | null;
  readonly missingPet: boolean;
  readonly underPetLevel: boolean;
  readonly ownedPetLevel: number | null;
  readonly mercHeroId: number | null;
  readonly mercReason: 'missing' | 'under-invested' | null;
  readonly missingCount: number;
  readonly underCount: number;
  readonly runnable: boolean;
  readonly score: number;
}

const MAX_CANDIDATES_PER_SLOT = 24;
const MAX_TS_CANDIDATES = 96;
const SEARCH_NODE_BUDGET = 120_000;

function computeCompPerformanceScore(modeSlug: string, comp: ModeledComp): number {
  let score = 0;

  // Evidence weight + multi-submission consensus confidence.
  score += Math.log1p(comp.evidenceWeight) * 26;
  score += Math.log1p(comp.submissionCount) * 20;

  // Prefer comps backed by submissions that recorded hero investments and collections.
  score += comp.investmentCoverage * 28;
  score += comp.collectionCoverage * 24;

  // Prefer full 5-hero comps over partial ones.
  score += comp.heroes.length * 10;

  if (modeSlug === 'nightmare-corridor' && comp.avgTimeSeconds && comp.avgTimeSeconds > 0) {
    score += Math.max(0, 65 - comp.avgTimeSeconds);
  } else if (modeSlug === 'cursed-realm' && comp.avgDamage && comp.avgDamage > 0) {
    score += Math.min(48, Math.log10(comp.avgDamage) * 3.8);
  }

  return score;
}

interface HeroPositionProfile {
  readonly posCounts: readonly [number, number, number, number, number];
  readonly frontCount: number;
  readonly backCount: number;
  readonly total: number;
}

function buildHeroPositionProfiles(
  submissions: readonly Submission[],
  modeSlug: string,
): ReadonlyMap<number, HeroPositionProfile> {
  const counts = new Map<number, { pos: [number, number, number, number, number]; front: number; back: number; total: number }>();
  for (const sub of submissions) {
    if (sub.mode !== modeSlug) continue;
    const forms = [...sub.forms, ...(sub.substituteForms ?? [])];
    for (const form of forms) {
      for (const h of form.heroes) {
        const p = Math.max(0, Math.min(4, Math.round(h.pos)));
        let entry = counts.get(h.hid);
        if (!entry) {
          entry = { pos: [0, 0, 0, 0, 0], front: 0, back: 0, total: 0 };
          counts.set(h.hid, entry);
        }
        entry.pos[p] += 1;
        if (p <= 1) entry.front += 1;
        else entry.back += 1;
        entry.total += 1;
      }
    }
  }
  const out = new Map<number, HeroPositionProfile>();
  for (const [hid, entry] of counts.entries()) {
    out.set(hid, {
      posCounts: entry.pos,
      frontCount: entry.front,
      backCount: entry.back,
      total: entry.total,
    });
  }
  return out;
}

/** Gentle data-driven tie-breaker bonus for combat position (max +37: +25 exact, +12 front/back). */
function positionTieBreakerBonus(
  heroId: number,
  targetPos: number,
  profiles: ReadonlyMap<number, HeroPositionProfile>,
): number {
  const prof = profiles.get(heroId);
  if (!prof || prof.total === 0) return 0;
  const p = Math.max(0, Math.min(4, Math.round(targetPos)));
  const exactRate = prof.posCounts[p] / prof.total;
  const sameLineRate = (p <= 1 ? prof.frontCount : prof.backCount) / prof.total;
  return exactRate * 25 + sameLineRate * 12;
}

/**
 * Expand a ModeledComp into itself plus author-tested per-hero guide-substitute variants
 * (using `hero.substituteHeroIds` captured from community guides).
 */
function expandGuideSubVariants(
  comp: ModeledComp,
  roster: Readonly<Record<string, RosterEntry>>,
  excludedHeroSet: ReadonlySet<number>,
  heroById: ReadonlyMap<number, Hero>,
  investmentModel: HeroInvestmentModel,
  collectionModel: HeroCollectionModel,
  collectionCatalog: readonly CollectionCatalogItem[],
  positionProfiles: ReadonlyMap<number, HeroPositionProfile>,
): readonly { readonly comp: ModeledComp; readonly subPenalty: number }[] {
  const variants: { readonly comp: ModeledComp; readonly subPenalty: number }[] = [
    { comp, subPenalty: 0 },
  ];

  const baseHeroIds = new Set(comp.heroIds);
  const compSig = [...comp.heroIds].sort((a, b) => a - b).join(',');

  const buildSubHero = (orig: ModeledCompHero, subHid: number): ModeledCompHero => {
    const meta = heroById.get(subHid);
    const targetInv =
      investmentModel.resolveHeroOnly(comp.modeSlug, comp.target, comp.slotKey, compSig, subHid)
      ?? investmentModel.resolve(comp.modeSlug, comp.target, comp.slotKey, compSig, subHid, meta);
    const colResolved =
      collectionModel.resolveWithSource(comp.modeSlug, subHid, collectionCatalog)
      ?? collectionModel.resolveByClass(comp.modeSlug, meta, collectionCatalog);
    return {
      pos: orig.pos,
      hid: subHid,
      name: meta ? displayHeroName(meta) : `Hero #${subHid}`,
      iconUrl: meta?.iconUrl,
      faction: meta?.faction ?? null,
      target: targetInv,
      collection: colResolved?.snapshot ?? orig.collection,
      collectionSource: colResolved?.source ?? orig.collectionSource,
      ...(colResolved?.sourceDetail ? { collectionSourceDetail: colResolved.sourceDetail } : {}),
    };
  };

  interface SlotSubChoice {
    readonly slotIdx: number;
    readonly subHid: number;
    readonly subHero: ModeledCompHero;
    readonly penalty: number;
    readonly primaryBroken: boolean;
  }

  const choicesBySlot: SlotSubChoice[][] = [];

  comp.heroes.forEach((hero, slotIdx) => {
    const subIds = hero.substituteHeroIds;
    if (!subIds || subIds.length === 0) return;

    const origGap = evaluateHeroAgainstTarget(hero.hid, hero.target, roster);
    const primaryBroken = excludedHeroSet.has(hero.hid) || origGap.status === 'missing' || origGap.belowMinViable;

    const slotChoices: SlotSubChoice[] = [];
    for (let rank = 0; rank < subIds.length; rank += 1) {
      const subHid = subIds[rank];
      if (baseHeroIds.has(subHid) || excludedHeroSet.has(subHid)) continue;
      if (!roster[subHid]) continue;
      const subHero = buildSubHero(hero, subHid);
      const subGap = evaluateHeroAgainstTarget(subHid, subHero.target, roster);
      const posBonus = positionTieBreakerBonus(subHid, hero.pos, positionProfiles);
      // Small preference penalty for using a guide sub vs primary, gently offset by position fit
      const subPenalty = Math.max(10, 38 + rank * 12 - posBonus * 0.4);
      slotChoices.push({
        slotIdx,
        subHid,
        subHero,
        penalty: subPenalty + (subGap.belowMinViable ? 100 : 0),
        primaryBroken,
      });
    }

    if (slotChoices.length > 0) {
      slotChoices.sort((a, b) => a.penalty - b.penalty);
      choicesBySlot.push(slotChoices.slice(0, 2));
    }
  });

  if (choicesBySlot.length === 0) return variants;

  const makeVariant = (swaps: readonly SlotSubChoice[]): { readonly comp: ModeledComp; readonly subPenalty: number } => {
    const heroes = [...comp.heroes];
    let spHeroId = comp.spHeroId;
    let totalSubPenalty = 0;
    const swapTagParts: string[] = [];
    for (const sw of swaps) {
      const orig = heroes[sw.slotIdx];
      heroes[sw.slotIdx] = sw.subHero;
      if (spHeroId === orig.hid) {
        const subMeta = heroById.get(sw.subHid);
        spHeroId = subMeta?.isAwakened ? sw.subHid : null;
      }
      totalSubPenalty += sw.penalty;
      swapTagParts.push(`${sw.slotIdx}:${sw.subHid}`);
    }
    return {
      comp: {
        ...comp,
        compKey: `${comp.compKey}__gsub_${swapTagParts.join('_')}`,
        heroes,
        heroIds: heroes.map((h) => h.hid),
        spHeroId,
      },
      subPenalty: totalSubPenalty,
    };
  };

  // Emit 1-slot author-tested guide sub variants
  for (const slotChoices of choicesBySlot) {
    for (const ch of slotChoices) {
      variants.push(makeVariant([ch]));
    }
  }

  // If 2+ slots have missing/excluded/belowMinViable primaries, also emit the best 2-slot combo
  const brokenSlots = choicesBySlot.filter((sc) => sc[0]?.primaryBroken);
  if (brokenSlots.length >= 2) {
    for (let i = 0; i < Math.min(3, brokenSlots.length); i += 1) {
      for (let j = i + 1; j < Math.min(3, brokenSlots.length); j += 1) {
        const a = brokenSlots[i][0];
        const b = brokenSlots[j][0];
        if (a.subHid !== b.subHid) {
          variants.push(makeVariant([a, b]));
        }
      }
    }
  }

  return variants;
}

function buildCandidatesForComp(
  modeSlug: string,
  comp: ModeledComp,
  roster: Readonly<Record<string, RosterEntry>>,
  petRoster: Readonly<Record<string, PetRosterEntry>>,
  collections: readonly CollectionInventoryItem[],
  collectionCatalog: readonly CollectionCatalogItem[],
  heroById: ReadonlyMap<number, Hero>,
  strictInvestment: boolean,
  canUseMerc: boolean,
  excludedMercSet: ReadonlySet<number>,
  guideSubPenalty = 0,
): CompCandidate[] {
  const heroGaps = comp.heroes.map((hero) =>
    evaluateHeroAgainstTarget(hero.hid, hero.target, roster),
  );

  const ownedPet = comp.petId === null ? undefined : petRoster[comp.petId];
  const missingPet = comp.petId !== null && !ownedPet;
  const underPetLevel = Boolean(
    ownedPet && comp.petLevel !== null && ownedPet.level < comp.petLevel,
  );
  const petLevelDeficit = underPetLevel && ownedPet && comp.petLevel !== null
    ? comp.petLevel - ownedPet.level
    : 0;
  // Missing the Lv.18 pet skill breakpoint hurts much more than post-18 stat scaling.
  const missedPet18Breakpoint = Boolean(
    underPetLevel && ownedPet && comp.petLevel !== null && comp.petLevel >= 18 && ownedPet.level < 18,
  );

  const perfScore = computeCompPerformanceScore(modeSlug, comp);
  const collectionFitBonus = estimateFormationCollectionFit(
    comp.heroes.map((h) => ({ hid: h.hid, collection: h.collection })),
    heroById,
    collections,
    collectionCatalog,
  ) * 34;

  const makeCandidate = (
    mercHeroId: number | null,
    mercReason: 'missing' | 'under-invested' | null,
  ): CompCandidate => {
    let missingCount = 0;
    let underCount = 0;
    let belowMinViableCount = 0;
    let belowMinViableSp = false;
    let totalPenalty = 0;

    comp.heroes.forEach((hero, idx) => {
      if (hero.hid === mercHeroId) return;
      const gap = heroGaps[idx];
      if (gap.status === 'missing') {
        missingCount += 1;
      } else if (gap.status === 'under') {
        underCount += 1;
        if (gap.belowMinViable) {
          belowMinViableCount += 1;
          if (comp.spHeroId !== null && hero.hid === comp.spHeroId) {
            belowMinViableSp = true;
          }
        }
        totalPenalty += gap.penalty;
      }
    });

    const runnable = missingCount === 0
      && !missingPet
      && (!strictInvestment || (underCount === 0 && !underPetLevel));

    let score = 10_000 + perfScore + collectionFitBonus - guideSubPenalty;
    if (missingCount === 0 && !missingPet) score += 900;
    score -= missingCount * 2_400;
    if (missingPet) score -= 950;

    if (strictInvestment) {
      score -= underCount * 1_650 + totalPenalty * 4;
      if (underPetLevel) {
        score -= (missedPet18Breakpoint ? 800 : 420) + petLevelDeficit * 14;
      }
    } else {
      score -= belowMinViableCount * 650 + (belowMinViableSp ? 200 : 0) + underCount * 75 + Math.min(340, totalPenalty * 2.4);
      if (underPetLevel) {
        score -= (missedPet18Breakpoint ? 220 : 60) + petLevelDeficit * 6;
      }
    }

    if (mercHeroId !== null) {
      score -= 4;
    }

    return {
      id: `${comp.compKey}:${comp.slotKey}:${mercHeroId ?? 'none'}`,
      slotKey: comp.slotKey,
      slotLabel: comp.slotLabel,
      comp,
      heroIds: comp.heroIds,
      heroGaps,
      petId: comp.petId,
      missingPet,
      underPetLevel,
      ownedPetLevel: ownedPet?.level ?? null,
      mercHeroId,
      mercReason,
      missingCount,
      underCount,
      runnable,
      score,
    };
  };

  const results: CompCandidate[] = [makeCandidate(null, null)];

  if (canUseMerc) {
    const missingIndices = heroGaps
      .map((g, idx) => ({ g, idx }))
      .filter(({ g }) => g.status === 'missing');
    if (missingIndices.length >= 1) {
      for (const { idx } of missingIndices) {
        const hid = comp.heroes[idx].hid;
        if (!excludedMercSet.has(hid)) {
          results.push(makeCandidate(hid, 'missing'));
        }
      }
    } else {
      const worstUnder = heroGaps
        .map((g, idx) => {
          const hid = comp.heroes[idx].hid;
          const isSp = comp.spHeroId !== null && hid === comp.spHeroId;
          const impact = (g.belowMinViable ? (isSp ? 850 : 650) : 0) + g.penalty;
          return { g, idx, hid, impact };
        })
        .filter(({ g, hid }) => g.status === 'under' && !excludedMercSet.has(hid))
        .sort((a, b) => b.impact - a.impact)[0];
      if (worstUnder) {
        results.push(makeCandidate(worstUnder.hid, 'under-invested'));
      }
    }
  }

  return results;
}

function pruneCandidates(candidates: readonly CompCandidate[], limit: number): CompCandidate[] {
  const sorted = [...candidates].sort((a, b) => b.score - a.score);
  if (sorted.length <= limit) return sorted;

  const noMerc = sorted.filter((c) => c.mercHeroId === null);
  const withMerc = sorted.filter((c) => c.mercHeroId !== null);
  const nonMercQuota = Math.ceil(limit * 0.7);
  const selected = [
    ...noMerc.slice(0, nonMercQuota),
    ...withMerc.slice(0, limit - Math.min(noMerc.length, nonMercQuota)),
  ];
  if (selected.length < limit) {
    const ids = new Set(selected.map((c) => c.id));
    for (const c of sorted) {
      if (selected.length >= limit) break;
      if (!ids.has(c.id)) selected.push(c);
    }
  }
  return selected.sort((a, b) => b.score - a.score);
}

function hasConflict(
  candidate: CompCandidate,
  usedHeroes: ReadonlySet<number>,
  usedPets: ReadonlySet<number>,
): boolean {
  if (candidate.petId !== null && usedPets.has(candidate.petId)) return true;
  for (const hid of candidate.heroIds) {
    if (usedHeroes.has(hid)) return true;
  }
  return false;
}

function solveNamedSlots(
  slotLists: readonly (readonly CompCandidate[])[],
  maxMercs: number,
): (CompCandidate | null)[] {
  const numSlots = slotLists.length;
  if (numSlots === 0) return [];

  const order = slotLists
    .map((list, idx) => ({ idx, len: list.length }))
    .sort((a, b) => a.len - b.len)
    .map((entry) => entry.idx);

  const orderedLists = order.map((idx) => slotLists[idx]);
  const maxSlotScores = orderedLists.map((list) => (list.length > 0 ? Math.max(0, list[0].score) : 0));
  const suffixMax = new Array<number>(numSlots + 1).fill(0);
  for (let i = numSlots - 1; i >= 0; i--) {
    suffixMax[i] = suffixMax[i + 1] + maxSlotScores[i];
  }

  let bestScore = -Infinity;
  let bestPickedCount = -1;
  let bestChoice: (CompCandidate | null)[] = new Array(numSlots).fill(null);

  const currentChoice: (CompCandidate | null)[] = new Array(numSlots).fill(null);
  const usedHeroes = new Set<number>();
  const usedPets = new Set<number>();
  let visitedNodes = 0;

  const dfs = (depth: number, mercsUsed: number, scoreSoFar: number, pickedCount: number): void => {
    if (visitedNodes >= SEARCH_NODE_BUDGET) return;
    visitedNodes += 1;

    if (depth === numSlots) {
      if (
        pickedCount > bestPickedCount
        || (pickedCount === bestPickedCount && scoreSoFar > bestScore)
      ) {
        bestPickedCount = pickedCount;
        bestScore = scoreSoFar;
        bestChoice = [...currentChoice];
      }
      return;
    }

    const remainingSlots = numSlots - depth;
    if (pickedCount + remainingSlots < bestPickedCount) return;
    if (pickedCount + remainingSlots === bestPickedCount && scoreSoFar + suffixMax[depth] <= bestScore) {
      return;
    }

    const candidates = orderedLists[depth];
    let triedAny = false;

    for (const candidate of candidates) {
      const nextMercs = mercsUsed + (candidate.mercHeroId !== null ? 1 : 0);
      if (nextMercs > maxMercs) continue;
      if (hasConflict(candidate, usedHeroes, usedPets)) continue;

      triedAny = true;
      for (const hid of candidate.heroIds) usedHeroes.add(hid);
      if (candidate.petId !== null) usedPets.add(candidate.petId);
      currentChoice[depth] = candidate;

      dfs(depth + 1, nextMercs, scoreSoFar + candidate.score, pickedCount + 1);

      currentChoice[depth] = null;
      if (candidate.petId !== null) usedPets.delete(candidate.petId);
      for (const hid of candidate.heroIds) usedHeroes.delete(hid);
    }

    if (!triedAny || bestPickedCount < numSlots) {
      currentChoice[depth] = null;
      dfs(depth + 1, mercsUsed, scoreSoFar, pickedCount);
    }
  };

  dfs(0, 0, 0, 0);

  const restored: (CompCandidate | null)[] = new Array(numSlots).fill(null);
  order.forEach((origIdx, orderedIdx) => {
    restored[origIdx] = bestChoice[orderedIdx];
  });
  return restored;
}

function solveUnorderedTeams(
  candidates: readonly CompCandidate[],
  targetTeamCount: number,
  uniqueAcross = true,
  initialBest: readonly CompCandidate[] = [],
): CompCandidate[] {
  const n = candidates.length;
  if (n === 0 || targetTeamCount <= 0) return [];

  const limit = Math.min(targetTeamCount, n);
  if (!uniqueAcross) {
    // Modes like Abyssal Expedition allow heroes to repeat across competing compositions.
    return [...candidates].slice(0, limit);
  }
  let bestCount = initialBest.length;
  let bestScore = initialBest.length > 0
    ? initialBest.reduce((sum, c) => sum + c.score, 0)
    : -Infinity;
  let bestTeamList: CompCandidate[] = [...initialBest];

  const current: CompCandidate[] = [];
  const usedHeroes = new Set<number>();
  const usedPets = new Set<number>();
  let visitedNodes = 0;

  const prefix = new Array<number>(n + 1).fill(0);
  for (let i = 0; i < n; i++) {
    prefix[i + 1] = prefix[i] + Math.max(0, candidates[i].score);
  }

  const dfs = (startIdx: number, scoreSoFar: number): void => {
    if (visitedNodes >= SEARCH_NODE_BUDGET) return;
    visitedNodes += 1;

    if (
      current.length > bestCount
      || (current.length === bestCount && scoreSoFar > bestScore)
    ) {
      bestCount = current.length;
      bestScore = scoreSoFar;
      bestTeamList = [...current];
    }

    if (current.length === limit || startIdx >= n) return;

    const needed = limit - current.length;
    const available = n - startIdx;
    if (current.length + available < bestCount) return;

    const maxPossibleAddCount = Math.min(needed, available);
    const upperBound = prefix[startIdx + maxPossibleAddCount] - prefix[startIdx];
    if (current.length + maxPossibleAddCount === bestCount && scoreSoFar + upperBound <= bestScore) {
      return;
    }

    for (let i = startIdx; i < n; i++) {
      if (current.length + (n - i) < bestCount) break;
      const cand = candidates[i];
      if (hasConflict(cand, usedHeroes, usedPets)) continue;

      for (const hid of cand.heroIds) usedHeroes.add(hid);
      if (cand.petId !== null) usedPets.add(cand.petId);
      current.push(cand);

      dfs(i + 1, scoreSoFar + cand.score);

      current.pop();
      if (cand.petId !== null) usedPets.delete(cand.petId);
      for (const hid of cand.heroIds) usedHeroes.delete(hid);
    }
  };

  dfs(0, 0);
  return bestTeamList;
}

function buildSynthesizedFormation(comp: ModeledComp, mercHeroId: number | null): Formation {
  const heroes: HeroPick[] = comp.heroes.map((h: ModeledCompHero) => ({
    pos: h.pos,
    hid: h.hid,
    name: h.name,
    iconUrl: h.iconUrl,
    faction: h.faction,
    inv: h.target.inv,
    ascension: h.target.ascension,
    merc: h.hid === mercHeroId,
    collection: h.collection,
  }));

  return {
    key: comp.slotKey,
    label: comp.slotLabel,
    beast: comp.beast,
    petId: comp.petId,
    petIconUrl: comp.petIconUrl,
    petLevel: comp.petLevel,
    timeSeconds: comp.avgTimeSeconds,
    damage: comp.avgDamage,
    spHeroId: comp.spHeroId,
    notes: comp.representativeFormation.notes,
    heroes,
  };
}

export function recommendLineupForMode(input: LineupRecommenderInput): LineupRecommendationResult {
  const {
    mode,
    target,
    strictInvestment,
    allowMerc,
    submissions,
    roster,
    petRoster,
    collections,
    collectionCatalog,
    heroes,
    pets = [],
  } = input;

  const heroById = new Map<number, Hero>(heroes.map((h) => [h.id, h]));
  const petById = new Map<number, Pet>(pets.map((p) => [p.id, p]));

  // Build global hierarchical investment & collection models from ALL submissions so missing
  // investments or collections in any single submission are imputed from other lineups.
  const investmentModel = buildInvestmentModel(submissions, heroById);
  const collectionModel = buildCollectionModel(submissions, heroById);
  const spModel = buildSpModel(submissions, heroById);

  const matchingSubmissions = submissions.filter(
    (sub) => sub.mode === mode.slug && (!target || sub.target === target),
  );

  const maxMercs = allowMerc ? (mode.mercMax ?? 0) : 0;
  const canUseMerc = maxMercs > 0;
  const excludedHeroSet = new Set<number>(input.excludedHeroIds ?? []);
  const excludedMercSet = new Set<number>([...(input.excludedMercHeroIds ?? []), ...excludedHeroSet]);
  const unownedExcludedMercSet = new Set<number>(
    (input.excludedMercHeroIds ?? []).filter((hid) => !roster[hid]),
  );
  const excludedCompKeySet = new Set<string>(input.excludedCompKeys ?? []);

  let chosenCandidates: CompCandidate[] = [];
  const emptySlots: { key: string; label: string }[] = [];
  let expectedTeamCount = 0;
  const slotCandidatePoolByKey = new Map<string, readonly CompCandidate[]>();

  const isVariableMode = Boolean(mode.variable);
  const uniqueAcross = mode.uniqueAcross !== false;
  const positionProfiles = buildHeroPositionProfiles(submissions, mode.slug);

  if (isVariableMode) {
    const desiredCount = Math.max(
      mode.variable?.min ?? 1,
      Math.min(mode.variable?.max ?? 7, input.teamCount ?? mode.variable?.default ?? 5),
    );
    expectedTeamCount = desiredCount;

    const rawEntries: { submission: Submission; formation: Formation }[] = [];
    for (const sub of matchingSubmissions) {
      const allForms = [...sub.forms, ...(sub.substituteForms ?? [])];
      for (const formation of allForms) {
        if (formation.heroes.length > 0) {
          rawEntries.push({ submission: sub, formation });
        }
      }
    }

    const modeledComps = buildModeledCompsForSlot(
      mode,
      target,
      `${mode.slug}-pool`,
      'Team',
      rawEntries,
      investmentModel,
      heroById,
      collectionCatalog,
      petById,
      collectionModel,
      spModel,
    ).filter((comp) => !excludedCompKeySet.has(comp.compKey));

    const allCandidates = modeledComps.flatMap((comp) =>
      expandGuideSubVariants(
        comp,
        roster,
        excludedHeroSet,
        heroById,
        investmentModel,
        collectionModel,
        collectionCatalog,
        positionProfiles,
      )
        .filter((v) => !v.comp.heroes.some((h) => excludedHeroSet.has(h.hid)))
        .flatMap((v) =>
          buildCandidatesForComp(
            mode.slug,
            v.comp,
            roster,
            petRoster,
            collections,
            collectionCatalog,
            heroById,
            strictInvestment,
            canUseMerc,
            excludedMercSet,
            v.subPenalty,
          ),
        ),
    );

    // Warm-start with the best complete submission that already has >= desiredCount disjoint teams,
    // so valid N-team sets are never missed due to pruning or search budget.
    let initialBest: CompCandidate[] = [];
    let initialBestScore = -Infinity;
    if (uniqueAcross) {
      const candByCompKey = new Map<string, CompCandidate>();
      for (const c of allCandidates) {
        if (c.mercHeroId !== null) continue;
        const prev = candByCompKey.get(c.comp.compKey);
        if (!prev || c.score > prev.score) candByCompKey.set(c.comp.compKey, c);
      }
      for (const sub of matchingSubmissions) {
        const subForms = sub.forms.filter((f) => f.heroes.length > 0);
        if (subForms.length < desiredCount) continue;
        const picked: CompCandidate[] = [];
        const usedH = new Set<number>();
        const usedP = new Set<number>();
        for (const f of subForms) {
          const heroSig = [...f.heroes].map((h) => h.hid).sort((a, b) => a - b).join(',');
          const key = `${heroSig}|p:${f.petId ?? 'none'}`;
          const cand = candByCompKey.get(key);
          if (!cand || hasConflict(cand, usedH, usedP)) continue;
          picked.push(cand);
          for (const hid of cand.heroIds) usedH.add(hid);
          if (cand.petId !== null) usedP.add(cand.petId);
          if (picked.length === desiredCount) break;
        }
        if (picked.length === desiredCount) {
          const total = picked.reduce((sum, c) => sum + c.score, 0);
          if (total > initialBestScore) {
            initialBestScore = total;
            initialBest = picked;
          }
        }
      }
    }

    // Ensure all candidates from the warm-start solution stay in the pruned pool.
    const prunedBase = pruneCandidates(allCandidates, MAX_TS_CANDIDATES);
    const prunedIds = new Set(prunedBase.map((c) => c.id));
    for (const c of initialBest) {
      if (!prunedIds.has(c.id)) {
        prunedBase.push(c);
        prunedIds.add(c.id);
      }
    }
    prunedBase.sort((a, b) => b.score - a.score);

    // Also warm-start N teams from the best (N-1)-team core + best disjoint Nth candidate
    // so expanding e.g. 6 -> 7 teams never loses a strong 5/6 ready core to DFS budget limits.
    if (uniqueAcross && desiredCount >= 5) {
      const core = solveUnorderedTeams(prunedBase, desiredCount - 1, true);
      if (core.length === desiredCount - 1) {
        const usedH = new Set<number>();
        const usedP = new Set<number>();
        for (const c of core) {
          for (const hid of c.heroIds) usedH.add(hid);
          if (c.petId !== null) usedP.add(c.petId);
        }
        let bestExtra: CompCandidate | null = null;
        for (const c of allCandidates) {
          if (c.mercHeroId !== null || hasConflict(c, usedH, usedP)) continue;
          if (!bestExtra || c.score > bestExtra.score) bestExtra = c;
        }
        if (bestExtra) {
          const expanded = [...core, bestExtra];
          const expandedScore = expanded.reduce((sum, c) => sum + c.score, 0);
          if (expanded.length > initialBest.length || (expanded.length === initialBest.length && expandedScore > initialBestScore)) {
            initialBest = expanded;
            initialBestScore = expandedScore;
            if (!prunedIds.has(bestExtra.id)) {
              prunedBase.push(bestExtra);
              prunedIds.add(bestExtra.id);
              prunedBase.sort((a, b) => b.score - a.score);
            }
          }
        }
      }
    }

    chosenCandidates = solveUnorderedTeams(prunedBase, desiredCount, uniqueAcross, initialBest).map((cand, index) => ({
      ...cand,
      slotKey: `team-${index + 1}`,
      slotLabel: `Team ${index + 1}`,
    }));
    for (const cand of chosenCandidates) {
      slotCandidatePoolByKey.set(cand.slotKey, prunedBase);
    }

    for (let i = chosenCandidates.length; i < desiredCount; i++) {
      emptySlots.push({ key: `team-${i + 1}`, label: `Team ${i + 1}` });
    }
  } else {
    const slotDefs = mode.targetFormations?.[target] ?? mode.formations ?? [];
    expectedTeamCount = slotDefs.length;

    const perSlotCandidates = slotDefs.map((slotDef, slotIndex) => {
      const slotEntries: { submission: Submission; formation: Formation }[] = [];
      for (const sub of matchingSubmissions) {
        const primary = sub.forms.find((f) => f.key === slotDef.key)
          ?? sub.forms.find((f) => f.label.toLowerCase() === slotDef.label.toLowerCase())
          ?? (sub.forms.length === slotDefs.length ? sub.forms[slotIndex] : undefined);
        if (primary && primary.heroes.length > 0) {
          slotEntries.push({ submission: sub, formation: primary });
        }
        for (const subForm of sub.substituteForms ?? []) {
          if (subForm.heroes.length === 0) continue;
          const matchesSlot = subForm.parentSlotKey === slotDef.key
            || subForm.key === slotDef.key
            || subForm.label.toLowerCase() === slotDef.label.toLowerCase();
          if (matchesSlot) {
            slotEntries.push({ submission: sub, formation: subForm });
          }
        }
      }

      const modeledComps = buildModeledCompsForSlot(
        mode,
        target,
        slotDef.key,
        slotDef.label,
        slotEntries,
        investmentModel,
        heroById,
        collectionCatalog,
        petById,
        collectionModel,
        spModel,
      );
      const filteredComps = modeledComps.filter((c) => !excludedCompKeySet.has(`${slotDef.key}::${c.compKey}`));
      const compsToUse = filteredComps.length > 0 ? filteredComps : modeledComps;

      const validVariants = compsToUse.flatMap((comp) =>
        expandGuideSubVariants(
          comp,
          roster,
          excludedHeroSet,
          heroById,
          investmentModel,
          collectionModel,
          collectionCatalog,
          positionProfiles,
        ).filter((v) => !v.comp.heroes.some((h) => excludedHeroSet.has(h.hid))),
      );
      // If the user clicked "Can't merc" on an unowned hero, route around them whenever this slot
      // has at least one alternative comp without that hero.
      const withoutUnownedExcludedMerc = unownedExcludedMercSet.size > 0
        ? validVariants.filter((v) => !v.comp.heroes.some((h) => unownedExcludedMercSet.has(h.hid)))
        : validVariants;
      const variantsToUse = withoutUnownedExcludedMerc.length > 0 ? withoutUnownedExcludedMerc : validVariants;

      const candidates = variantsToUse.flatMap((v) =>
        buildCandidatesForComp(
          mode.slug,
          v.comp,
          roster,
          petRoster,
          collections,
          collectionCatalog,
          heroById,
          strictInvestment,
          canUseMerc,
          excludedMercSet,
          v.subPenalty,
        ),
      );
      return pruneCandidates(candidates, MAX_CANDIDATES_PER_SLOT);
    });
    slotDefs.forEach((slotDef, idx) => {
      slotCandidatePoolByKey.set(slotDef.key, perSlotCandidates[idx]);
    });

    const solved = solveNamedSlots(perSlotCandidates, maxMercs);
    solved.forEach((cand, idx) => {
      if (cand) {
        chosenCandidates.push(cand);
      } else {
        emptySlots.push({ key: slotDefs[idx].key, label: slotDefs[idx].label });
      }
    });
  }

  // Optimal unique collection inventory assignment across all chosen teams.
  // Pass 1: assign explicitly modeled hero collections (comp/mode/global) first so inferred
  // suggestions never steal scarce owned copies from explicitly requested slots.
  const directRequests: CollectionAssignmentRequest[] = [];
  const inferredRequests: CollectionAssignmentRequest[] = [];
  chosenCandidates.forEach((cand, teamIdx) => {
    cand.comp.heroes.forEach((hero, heroIdx) => {
      const heroMeta = heroById.get(hero.hid);
      const req: CollectionAssignmentRequest = {
        slotKey: `${teamIdx}:${heroIdx}`,
        heroId: hero.hid,
        heroClass: normalizeHeroClass(heroMeta?.class),
        target: hero.collection,
      };
      if (hero.collectionSource === 'sub' || hero.collectionSource === 'class') {
        inferredRequests.push(req);
      } else {
        directRequests.push(req);
      }
    });
  });

  const collectionAssignments = new Map(assignCollectionsToLineup(
    directRequests,
    collections,
    collectionCatalog,
  ));
  if (inferredRequests.length > 0) {
    const usedIds = new Set<string>();
    for (const res of collectionAssignments.values()) {
      if (res.assigned) usedIds.add(res.assigned.id);
    }
    const remainingCollections = collections.filter((c) => !usedIds.has(c.id));
    const inferredAssignments = assignCollectionsToLineup(
      inferredRequests,
      remainingCollections,
      collectionCatalog,
    );
    for (const [k, v] of inferredAssignments.entries()) {
      collectionAssignments.set(k, v);
    }
  }

  let merc: RecommendedMercenary | null = null;
  let missingHeroCount = 0;
  let underHeroCount = 0;
  let missingPetCount = 0;
  let underPetCount = 0;
  let readyTeamCount = 0;
  let ncTimeSum = 0;
  let allNcHaveTime = mode.slug === 'nightmare-corridor' && chosenCandidates.length > 0;

  const collectionSummary = {
    requested: 0,
    exact: 0,
    close: 0,
    fallback: 0,
    missing: 0,
  };

  // Precompute all hero IDs used across the chosen lineup (to avoid suggesting already-used heroes as subs).
  const usedInLineup = new Set<number>(chosenCandidates.flatMap((c) => c.heroIds));

  // Build pool of all formations for this mode (primary + substitute) for core-overlap substitute inference.
  const modeFormations = submissions
    .filter((s) => s.mode === mode.slug)
    .flatMap((s) => [...s.forms, ...(s.substituteForms ?? [])].map((f) => ({ sub: s, form: f })))
    .filter(({ form }) => form.heroes.length >= 4);

  // Precompute 1-for-1 hero-swap graph within this same mode only (pairs sharing 4 identical teammates).
  // Never mix PvE (CR/NC) swaps into PvP (TS) or vice versa.
  const modeCores = new Map<string, Map<number, number>>();
  for (const { form } of modeFormations) {
    const uniqueIds = [...new Set(form.heroes.map((h) => h.hid))];
    if (uniqueIds.length !== 5) continue;
    uniqueIds.sort((a, b) => a - b);
    for (let skip = 0; skip < 5; skip += 1) {
      const key = uniqueIds.filter((_, idx) => idx !== skip).join(',');
      let fifths = modeCores.get(key);
      if (!fifths) {
        fifths = new Map();
        modeCores.set(key, fifths);
      }
      const fifthId = uniqueIds[skip];
      fifths.set(fifthId, (fifths.get(fifthId) ?? 0) + 1);
    }
  }

  const shortModeLabel = (slug: string): string => {
    switch (slug) {
      case 'cursed-realm': return 'CR';
      case 'nightmare-corridor': return 'NC';
      case 'treasure-scramble': return 'TS';
      case 'temporal-rift': return 'TR';
      case 'hunting-fields': return 'HFC';
      case 'abyssal-expedition': return 'ABEX';
      default: return slug.toUpperCase();
    }
  };
  const curModeTag = shortModeLabel(mode.slug);

  const modeHeroUsage = new Map<number, number>();
  for (const sub of submissions) {
    if (sub.mode !== mode.slug) continue;
    const allForms = [...sub.forms, ...(sub.substituteForms ?? [])];
    for (const form of allForms) {
      for (const pick of form.heroes) {
        modeHeroUsage.set(pick.hid, (modeHeroUsage.get(pick.hid) ?? 0) + 1);
      }
    }
  }

  const estimateOwnedBuildFactor = (entry: RosterEntry | undefined): number => {
    if (!entry) return 0;
    const asc = entry.ascension ?? null;
    if (asc === 'epic' || asc === 'epic_plus' || asc === 'legendary' || asc === 'legendary_plus') {
      return 0.35;
    }
    const si = Math.max(0, entry.si ?? 0);
    const furn = Math.max(0, entry.furn ?? 0);
    const eng = Math.max(0, entry.eng ?? 0);
    if (asc === 'mythic' || asc === 'mythic_plus') {
      return 0.65 + 0.15 * Math.min(1, si / 30);
    }
    if (asc === null && entry.si == null && entry.furn == null && entry.eng == null) {
      return 0.85;
    }
    return (
      0.80
      + 0.08 * Math.min(1, si / 30)
      + 0.02 * Math.min(1, Math.max(0, si - 30) / 10)
      + 0.06 * Math.min(1, furn / 9)
      + 0.06 * Math.min(1, eng / 60)
    );
  };

  /** Compute a candidate's kit similarity at the user's actual owned investment:
   *  tiers = [base, 203, 203e30, 209e30, 309e30, 309e60, 409e60].
   *  Because each consecutive tier unlocks one independent breakpoint (+SI20/3F, +E30, +9F, +SI30, +E60, +SI40),
   *  summing each unlocked marginal delta is exact at all 7 breakpoints AND handles out-of-order builds (e.g. 309e0, 409e30).
   */
  const tieredSkillSim = (match: HeroSkillMatch, entry: RosterEntry | undefined): number => {
    const tiers = match.tiers;
    if (!tiers || tiers.length < 7) return match.sim;
    if (!entry) return tiers[0];
    const asc = entry.ascension ?? null;
    if (asc === 'epic' || asc === 'epic_plus' || asc === 'legendary' || asc === 'legendary_plus') {
      return tiers[0];
    }
    if (asc === 'mythic' || asc === 'mythic_plus') {
      const si = Math.max(0, entry.si ?? 0);
      const si20Frac = Math.min(1, si / 20);
      const si30Frac = Math.min(1, Math.max(0, si - 20) / 10);
      const si40Frac = Math.min(1, Math.max(0, si - 30) / 10);
      return (
        tiers[0]
        + (tiers[1] - tiers[0]) * 0.5 * si20Frac
        + (tiers[4] - tiers[3]) * si30Frac
        + (tiers[6] - tiers[5]) * si40Frac
      );
    }
    if (asc === null && entry.si == null && entry.furn == null && entry.eng == null) {
      return tiers[4]; // default to 309e30 when build fields are omitted
    }
    const si = Math.max(0, entry.si ?? 0);
    const furn = Math.max(0, entry.furn ?? 0);
    const eng = Math.max(0, entry.eng ?? 0);
    const f203 = 0.5 * Math.min(1, si / 20) + 0.5 * Math.min(1, furn / 3);
    const fE30 = Math.min(1, eng / 30);
    const f9F = Math.min(1, Math.max(0, furn - 3) / 6);
    const fSI30 = Math.min(1, Math.max(0, si - 20) / 10);
    const fE60 = Math.min(1, Math.max(0, eng - 30) / 30);
    const fSI40 = Math.min(1, Math.max(0, si - 30) / 10);
    return (
      tiers[0]
      + (tiers[1] - tiers[0]) * f203
      + (tiers[2] - tiers[1]) * fE30
      + (tiers[3] - tiers[2]) * f9F
      + (tiers[4] - tiers[3]) * fSI30
      + (tiers[5] - tiers[4]) * fE60
      + (tiers[6] - tiers[5]) * fSI40
    );
  };

  const skillSimLookup = (missingHeroId: number, candidateId: number): number => {
    const list = HERO_SKILL_SIMILARITY[missingHeroId];
    if (!list) return 0;
    const hit = list.find((m) => m.hid === candidateId);
    return hit ? tieredSkillSim(hit, roster[candidateId]) : 0;
  };

  const swapGraph = new Map<number, Map<number, number>>();
  for (const fifths of modeCores.values()) {
    if (fifths.size < 2) continue;
    const entries = [...fifths.entries()];
    for (let i = 0; i < entries.length; i += 1) {
      const [hA, cA] = entries[i];
      let mapA = swapGraph.get(hA);
      if (!mapA) {
        mapA = new Map();
        swapGraph.set(hA, mapA);
      }
      for (let j = 0; j < entries.length; j += 1) {
        if (i === j) continue;
        const [hB, cB] = entries[j];
        mapA.set(hB, (mapA.get(hB) ?? 0) + Math.min(cA, cB));
      }
    }
  }

  const inferSubstitutesForMissingHero = (
    teamHeroIds: readonly number[],
    missingHeroId: number,
    slotKey: string,
    targetPos: number,
    targetPetId: number | null,
    guideSubIds?: readonly number[],
  ): readonly SuggestedHeroSubstitute[] => {
    const coreOthers = new Set(teamHeroIds.filter((id) => id !== missingHeroId));
    if (coreOthers.size < 3) return [];

    // Collect candidates from the first non-empty tier AND the next non-empty tier (deduplicated, max 4 total).
    const collected: SuggestedHeroSubstitute[] = [];
    const seenHeroIds = new Set<number>();
    let matchedTiers = 0;

    const addTierResults = (items: readonly SuggestedHeroSubstitute[], limit = 2): boolean => {
      const fresh = items.filter((item) => !seenHeroIds.has(item.heroId)).slice(0, limit);
      if (fresh.length === 0) return false;
      for (const item of fresh) {
        if (collected.length >= 4) break;
        seenHeroIds.add(item.heroId);
        collected.push(item);
      }
      matchedTiers += 1;
      return matchedTiers >= 2 || collected.length >= 4;
    };

    // 1. Author-tested per-hero substitutes directly from the guide.
    if (guideSubIds && guideSubIds.length > 0) {
      const fromGuide = guideSubIds
        .filter((candidateId) => {
          if (candidateId === missingHeroId || coreOthers.has(candidateId)) return false;
          if (excludedHeroSet.has(candidateId)) return false;
          if (!roster[candidateId]) return false;
          if (uniqueAcross && usedInLineup.has(candidateId)) return false;
          return true;
        })
        .map((heroId, rank) => ({
          heroId,
          rank,
          posBonus: positionTieBreakerBonus(heroId, targetPos, positionProfiles),
        }))
        .sort((a, b) => (a.rank * 30 - a.posBonus * 0.2) - (b.rank * 30 - b.posBonus * 0.2))
        .slice(0, 3)
        .map(({ heroId }) => {
          const meta = heroById.get(heroId);
          return {
            heroId,
            heroName: meta ? displayHeroName(meta) : `Hero #${heroId}`,
            overlapCount: 5,
            reason: 'Guide sub',
          };
        });
      if (addTierResults(fromGuide, 3)) return collected;
    }

    const score4SamePet = new Map<number, number>();
    const score4AnyPet = new Map<number, number>();
    const score3SamePet = new Map<number, number>();
    const score3AnyPet = new Map<number, number>();
    const scoreByDuoSubHero = new Map<number, { score: number; bestOverlap: number }>();

    for (const { sub, form } of modeFormations) {
      const fIds = form.heroes.map((h) => h.hid);
      if (fIds.includes(missingHeroId)) continue;
      let overlap = 0;
      for (const id of fIds) {
        if (coreOthers.has(id)) overlap += 1;
      }
      if (overlap < 2) continue;

      const samePet = targetPetId !== null && form.petId !== null && form.petId === targetPetId;
      const sameTargetBonus = sub.target === target ? 2.5 : 1.0;
      const sameSlotBonus = (form.parentSlotKey ?? form.key) === slotKey ? 2.0 : 1.0;
      const overlapWeight = overlap === 4 ? 10 : overlap === 3 ? 3 : 1;
      const baseWeight = overlapWeight * sameTargetBonus * sameSlotBonus * (1 + Math.log1p(Math.max(0, sub.up)));

      for (const candidateId of fIds) {
        if (coreOthers.has(candidateId)) continue;
        if (excludedHeroSet.has(candidateId)) continue;
        // Only suggest heroes the user owns and (when uniqueAcross) aren't already used in another team.
        if (!roster[candidateId]) continue;
        if (uniqueAcross && usedInLineup.has(candidateId)) continue;

        if (overlap === 4) {
          const targetMap = samePet ? score4SamePet : score4AnyPet;
          targetMap.set(candidateId, (targetMap.get(candidateId) ?? 0) + baseWeight);
        } else if (overlap === 3) {
          const targetMap = samePet ? score3SamePet : score3AnyPet;
          targetMap.set(candidateId, (targetMap.get(candidateId) ?? 0) + baseWeight);
        } else {
          const prev = scoreByDuoSubHero.get(candidateId);
          if (!prev) {
            scoreByDuoSubHero.set(candidateId, { score: baseWeight, bestOverlap: overlap });
          } else {
            scoreByDuoSubHero.set(candidateId, {
              score: prev.score + baseWeight,
              bestOverlap: Math.max(prev.bestOverlap, overlap),
            });
          }
        }
      }
    }

    const rankOverlapBucket = (
      bucket: ReadonlyMap<number, number>,
      overlapCount: number,
      reason: string,
    ): readonly SuggestedHeroSubstitute[] =>
      [...bucket.entries()]
        .filter(([heroId]) => !seenHeroIds.has(heroId))
        .sort(
          (a, b) =>
            (b[1] + positionTieBreakerBonus(b[0], targetPos, positionProfiles) * 0.1)
            - (a[1] + positionTieBreakerBonus(a[0], targetPos, positionProfiles) * 0.1),
        )
        .slice(0, 2)
        .map(([heroId]) => {
          const meta = heroById.get(heroId);
          return {
            heroId,
            heroName: meta ? displayHeroName(meta) : `Hero #${heroId}`,
            overlapCount,
            reason,
          };
        });

    // 2. 4/4 same teammates + same pet
    if (addTierResults(rankOverlapBucket(score4SamePet, 4, '4/4 same teammates + pet'))) return collected;

    // 3. 4/4 same teammates
    if (addTierResults(rankOverlapBucket(score4AnyPet, 4, '4/4 same teammates'))) return collected;

    // 4. 3/4 same teammates + same pet
    if (addTierResults(rankOverlapBucket(score3SamePet, 3, '3/4 same teammates + pet'))) return collected;

    // 5. Investment-tiered skill/trait similarity (only owned, unused, meta-viable heroes in this mode).
    const skillMatches = HERO_SKILL_SIMILARITY[missingHeroId];
    if (skillMatches && skillMatches.length > 0) {
      const targetFront = targetPos <= 1;
      const fromTraits = skillMatches
        .map((m) => ({ match: m, effSim: tieredSkillSim(m, roster[m.hid]) }))
        .filter(({ match: m, effSim }) => {
          if (effSim < 0.45) return false;
          if (seenHeroIds.has(m.hid)) return false;
          if (m.hid === missingHeroId || coreOthers.has(m.hid)) return false;
          if (excludedHeroSet.has(m.hid)) return false;
          if (!roster[m.hid]) return false;
          if (uniqueAcross && usedInLineup.has(m.hid)) return false;
          return (modeHeroUsage.get(m.hid) ?? 0) >= 2;
        })
        .map(({ match: m, effSim }) => {
          const uses = modeHeroUsage.get(m.hid) ?? 0;
          const metaMult = 0.75 + 0.25 * Math.min(1, Math.log1p(uses) / Math.log1p(25));
          const buildMult = estimateOwnedBuildFactor(roster[m.hid]);
          const posProf = positionProfiles.get(m.hid);
          const sameRowRate = posProf && posProf.total >= 2
            ? (targetFront ? posProf.frontCount : posProf.backCount) / posProf.total
            : 0.5;
          const rowMult = 0.88 + 0.16 * sameRowRate;
          return { match: m, rankScore: effSim * metaMult * buildMult * rowMult };
        })
        .sort((a, b) => b.rankScore - a.rankScore)
        .slice(0, 2)
        .map(({ match }) => {
          const meta = heroById.get(match.hid);
          const traitText = match.traits.slice(0, 2).join(', ');
          return {
            heroId: match.hid,
            heroName: meta ? displayHeroName(meta) : `Hero #${match.hid}`,
            overlapCount: 0,
            reason: traitText ? `similar kit (${traitText})` : 'similar skill kit',
          };
        });
      if (addTierResults(fromTraits)) return collected;
    }

    // 6. 3/4 same teammates (different pet)
    if (addTierResults(rankOverlapBucket(score3AnyPet, 3, '3/4 same teammates'))) return collected;

    // 7. 1-for-1 hero swaps observed for missingHeroId in other comps of this same mode,
    // gently re-ranked by tiered skill similarity and owned build quality.
    const swaps = swapGraph.get(missingHeroId);
    if (swaps && swaps.size > 0) {
      const fromSwaps = [...swaps.entries()]
        .filter(([candidateId]) => {
          if (seenHeroIds.has(candidateId)) return false;
          if (candidateId === missingHeroId || coreOthers.has(candidateId)) return false;
          if (excludedHeroSet.has(candidateId)) return false;
          if (!roster[candidateId]) return false;
          if (uniqueAcross && usedInLineup.has(candidateId)) return false;
          return true;
        })
        .sort((a, b) => {
          const buildA = 0.75 + 0.25 * estimateOwnedBuildFactor(roster[a[0]]);
          const buildB = 0.75 + 0.25 * estimateOwnedBuildFactor(roster[b[0]]);
          const scoreA = a[1] * buildA * (1 + skillSimLookup(missingHeroId, a[0]) * 0.35);
          const scoreB = b[1] * buildB * (1 + skillSimLookup(missingHeroId, b[0]) * 0.35);
          return scoreB - scoreA;
        })
        .slice(0, 2)
        .map(([heroId]) => {
          const meta = heroById.get(heroId);
          return {
            heroId,
            heroName: meta ? displayHeroName(meta) : `Hero #${heroId}`,
            overlapCount: 0,
            reason: `alt in other ${curModeTag} comps`,
          };
        });
      if (addTierResults(fromSwaps)) return collected;
    }

    // 8. Final fallback: 2/4 core teammate overlap in this mode.
    const fromDuo = [...scoreByDuoSubHero.entries()]
      .filter(([heroId]) => !seenHeroIds.has(heroId))
      .sort((a, b) => {
        const buildA = 0.75 + 0.25 * estimateOwnedBuildFactor(roster[a[0]]);
        const buildB = 0.75 + 0.25 * estimateOwnedBuildFactor(roster[b[0]]);
        const scoreA = a[1].score * buildA * (1 + skillSimLookup(missingHeroId, a[0]) * 0.35);
        const scoreB = b[1].score * buildB * (1 + skillSimLookup(missingHeroId, b[0]) * 0.35);
        return scoreB - scoreA;
      })
      .slice(0, 2)
      .map(([heroId, info]) => {
        const meta = heroById.get(heroId);
        return {
          heroId,
          heroName: meta ? displayHeroName(meta) : `Hero #${heroId}`,
          overlapCount: info.bestOverlap,
          reason: '2/4 same teammates',
        };
      });
    addTierResults(fromDuo);

    return collected;
  };

  const teams: RecommendedTeam[] = chosenCandidates.map((cand, teamIdx) => {
    const synthesizedFormation = buildSynthesizedFormation(cand.comp, cand.mercHeroId);

    const heroSlots: RecommendedHeroSlot[] = cand.comp.heroes.map((hero, heroIdx) => {
      const gap = cand.heroGaps[heroIdx];
      const isMerc = cand.mercHeroId === hero.hid;
      const status: HeroStatus | 'merc' = isMerc ? 'merc' : gap.status;
      if (isMerc) {
        merc = {
          heroId: hero.hid,
          heroName: hero.name,
          slotLabel: cand.slotLabel,
          reason: cand.mercReason ?? 'missing',
        };
      }
      const assignment = collectionAssignments.get(`${teamIdx}:${heroIdx}`) ?? {
        slotKey: `${teamIdx}:${heroIdx}`,
        status: 'none' as const,
        target: hero.collection,
        assigned: null,
        assignedLevel: null,
        targetLevel: null,
        matchedStats: [],
        score: 0,
      };
      const isInferredCollection = hero.collectionSource === 'sub' || hero.collectionSource === 'class';
      if (assignment.status !== 'none' && !isInferredCollection) {
        collectionSummary.requested += 1;
        collectionSummary[assignment.status] += 1;
      }

      const suggestedSubstitutes = (status === 'missing' || status === 'under' || (hero.substituteHeroIds && hero.substituteHeroIds.length > 0))
        ? inferSubstitutesForMissingHero(cand.heroIds, hero.hid, cand.slotKey, hero.pos, cand.petId, hero.substituteHeroIds)
        : [];

      return {
        pick: synthesizedFormation.heroes[heroIdx],
        status,
        isMerc,
        ownedEntry: roster[hero.hid] ?? null,
        investmentTarget: hero.target,
        missingBreakpoints: isMerc ? [] : gap.missingMajorBreakpoints,
        belowMinViable: isMerc ? false : gap.belowMinViable,
        suggestedSubstitutes,
        collectionAssignment: assignment,
        collectionSource: hero.collectionSource,
        ...(hero.collectionSourceDetail ? { collectionSourceDetail: hero.collectionSourceDetail } : {}),
      };
    });

    const missingHeroIds = heroSlots.filter((h) => h.status === 'missing').map((h) => h.pick.hid);
    const underHeroIds = heroSlots.filter((h) => h.status === 'under').map((h) => h.pick.hid);

    missingHeroCount += missingHeroIds.length;
    underHeroCount += underHeroIds.length;
    if (cand.missingPet) missingPetCount += 1;
    if (cand.underPetLevel) underPetCount += 1;
    if (cand.runnable) readyTeamCount += 1;

    if (mode.slug === 'nightmare-corridor') {
      if (cand.comp.avgTimeSeconds !== null && cand.comp.avgTimeSeconds > 0) {
        ncTimeSum += cand.comp.avgTimeSeconds;
      } else {
        allNcHaveTime = false;
      }
    }

    // Collect up to 8 conflict-free alternative comps for this slot so users can swap a single boss
    // without scrambling the rest of the recommended set.
    const otherUsedHeroIds = new Set<number>();
    const otherUsedPetIds = new Set<number>();
    let otherMercCount = 0;
    chosenCandidates.forEach((other, otherIdx) => {
      if (otherIdx === teamIdx) return;
      for (const hid of other.heroIds) otherUsedHeroIds.add(hid);
      if (other.petId !== null) otherUsedPetIds.add(other.petId);
      if (other.mercHeroId !== null) otherMercCount += 1;
    });

    const pool = slotCandidatePoolByKey.get(cand.slotKey) ?? [];
    const altByCompKey = new Map<string, CompCandidate>();
    for (const alt of pool) {
      if (alt.comp.compKey === cand.comp.compKey) continue;
      if (alt.mercHeroId !== null && otherMercCount >= maxMercs) continue;
      if (uniqueAcross && hasConflict(alt, otherUsedHeroIds, otherUsedPetIds)) continue;
      const prev = altByCompKey.get(alt.comp.compKey);
      if (!prev || alt.score > prev.score) {
        altByCompKey.set(alt.comp.compKey, alt);
      }
    }

    const alternativeTeams: RecommendedTeam[] = [...altByCompKey.values()]
      .sort((a, b) => b.score - a.score)
      .slice(0, 8)
      .map((alt) => {
        const altFormation = buildSynthesizedFormation(alt.comp, alt.mercHeroId);
        const altHeroes: RecommendedHeroSlot[] = alt.comp.heroes.map((hero, heroIdx) => {
          const gap = alt.heroGaps[heroIdx];
          const isMerc = alt.mercHeroId === hero.hid;
          const status: HeroStatus | 'merc' = isMerc ? 'merc' : gap.status;
          return {
            pick: altFormation.heroes[heroIdx],
            status,
            isMerc,
            ownedEntry: roster[hero.hid] ?? null,
            investmentTarget: hero.target,
            missingBreakpoints: isMerc ? [] : gap.missingMajorBreakpoints,
            belowMinViable: isMerc ? false : gap.belowMinViable,
            suggestedSubstitutes: (status === 'missing' || status === 'under' || (hero.substituteHeroIds && hero.substituteHeroIds.length > 0))
              ? inferSubstitutesForMissingHero(alt.heroIds, hero.hid, cand.slotKey, hero.pos, alt.petId, hero.substituteHeroIds)
              : [],
            collectionAssignment: {
              slotKey: `alt:${cand.slotKey}:${heroIdx}`,
              status: 'none' as const,
              target: hero.collection,
              assigned: null,
              assignedLevel: null,
              targetLevel: null,
              matchedStats: [],
              score: 0,
            },
            collectionSource: hero.collectionSource,
            ...(hero.collectionSourceDetail ? { collectionSourceDetail: hero.collectionSourceDetail } : {}),
          };
        });
        return {
          compKey: alt.comp.compKey,
          slotKey: cand.slotKey,
          slotLabel: cand.slotLabel,
          formation: altFormation,
          sourceSubmission: alt.comp.representativeSubmission,
          sourceSubmissionIds: alt.comp.sourceSubmissionIds,
          sourceCount: alt.comp.submissionCount,
          investmentCoverage: alt.comp.investmentCoverage,
          heroes: altHeroes,
          mercHeroId: alt.mercHeroId,
          missingHeroIds: altHeroes.filter((h) => h.status === 'missing').map((h) => h.pick.hid),
          underHeroIds: altHeroes.filter((h) => h.status === 'under').map((h) => h.pick.hid),
          missingPet: alt.missingPet,
          underPetLevel: alt.underPetLevel,
          ownedPetLevel: alt.ownedPetLevel,
          runnable: alt.runnable,
          score: alt.score,
          ...(alt.comp.spInferred ? { spInferred: true, spInferredReason: alt.comp.spInferredReason } : {}),
        };
      });

    return {
      compKey: cand.comp.compKey,
      slotKey: cand.slotKey,
      slotLabel: cand.slotLabel,
      formation: synthesizedFormation,
      sourceSubmission: cand.comp.representativeSubmission,
      sourceSubmissionIds: cand.comp.sourceSubmissionIds,
      sourceCount: cand.comp.submissionCount,
      investmentCoverage: cand.comp.investmentCoverage,
      heroes: heroSlots,
      mercHeroId: cand.mercHeroId,
      missingHeroIds,
      underHeroIds,
      missingPet: cand.missingPet,
      underPetLevel: cand.underPetLevel,
      ownedPetLevel: cand.ownedPetLevel,
      runnable: cand.runnable,
      score: cand.score,
      ...(cand.comp.spInferred ? { spInferred: true, spInferredReason: cand.comp.spInferredReason } : {}),
      ...(alternativeTeams.length > 0 ? { alternativeTeams } : {}),
    };
  });

  return {
    modeSlug: mode.slug,
    target,
    expectedTeamCount,
    teams,
    emptySlots,
    readyTeamCount,
    merc,
    collectionSummary,
    missingHeroCount,
    underHeroCount,
    missingPetCount,
    underPetCount,
    totalNcTimeSeconds: allNcHaveTime ? Math.round(ncTimeSum * 10) / 10 : null,
    candidateSubmissionCount: matchingSubmissions.length,
  };
}

function lineupSignature(result: LineupRecommendationResult): string {
  const teamSigs = result.teams
    .map((t) => `${t.slotKey}:${t.compKey}:m${t.mercHeroId ?? 'none'}`)
    .sort()
    .join(';');
  return `${teamSigs}|merc:${result.merc?.heroId ?? 'none'}`;
}

/**
 * Generates up to `maxOptions` distinct conflict-free lineup recommendations.
 * When a previous option used a mercenary, the next option excludes that merc hero so the user
 * immediately gets alternatives with a different merc (or no merc); otherwise it diversifies by
 * excluding one of the previous option's comps.
 */
export function recommendLineupOptionsForMode(
  input: LineupRecommenderInput,
  maxOptions = 3,
): readonly LineupRecommendationResult[] {
  const first = recommendLineupForMode(input);
  if (first.candidateSubmissionCount === 0 || first.teams.length === 0 || maxOptions <= 1) {
    return [first];
  }

  const results: LineupRecommendationResult[] = [first];
  const seenSigs = new Set<string>([lineupSignature(first)]);
  const excludedHeroes = [...(input.excludedHeroIds ?? [])];
  const excludedMercs = [...(input.excludedMercHeroIds ?? [])];
  const excludedComps = [...(input.excludedCompKeys ?? [])];

  for (let attempt = 0; attempt < maxOptions * 2 && results.length < maxOptions; attempt++) {
    const prev = results[results.length - 1];
    let candidate: LineupRecommendationResult | null = null;

    // 1. If the previous option used a merc, exclude that merc hero next.
    // When the merc'd hero was *missing* (unowned), also exclude them from the comp pool so
    // Options 2/3 route around them instead of keeping them as a missing hero — falling back
    // to merc-only exclusion only if removing them would leave an extra empty slot.
    if (prev.merc && !excludedMercs.includes(prev.merc.heroId)) {
      excludedMercs.push(prev.merc.heroId);
      if (prev.merc.reason === 'missing' && !excludedHeroes.includes(prev.merc.heroId)) {
        const nextExcludedHeroes = [...excludedHeroes, prev.merc.heroId];
        const withoutHero = recommendLineupForMode({
          ...input,
          excludedHeroIds: nextExcludedHeroes,
          excludedMercHeroIds: excludedMercs,
          excludedCompKeys: excludedComps,
        });
        if (withoutHero.teams.length > 0 && withoutHero.emptySlots.length <= first.emptySlots.length) {
          excludedHeroes.push(prev.merc.heroId);
          candidate = withoutHero;
        }
      }
      if (!candidate) {
        candidate = recommendLineupForMode({
          ...input,
          excludedHeroIds: excludedHeroes,
          excludedMercHeroIds: excludedMercs,
          excludedCompKeys: excludedComps,
        });
      }
    } else {
      // 2. Otherwise diversify by rotating out the top-scoring comp from the previous option.
      const pivotTeam = [...prev.teams]
        .sort((a, b) => b.score - a.score)
        .find((t) => {
          const key = input.mode.variable ? t.compKey : `${t.slotKey}::${t.compKey}`;
          return !excludedComps.includes(key);
        });
      if (!pivotTeam) break;
      const pivotKey = input.mode.variable
        ? pivotTeam.compKey
        : `${pivotTeam.slotKey}::${pivotTeam.compKey}`;
      excludedComps.push(pivotKey);
      candidate = recommendLineupForMode({
        ...input,
        excludedHeroIds: excludedHeroes,
        excludedMercHeroIds: excludedMercs,
        excludedCompKeys: excludedComps,
      });
    }

    if (candidate && candidate.teams.length > 0) {
      const sig = lineupSignature(candidate);
      if (!seenSigs.has(sig)) {
        seenSigs.add(sig);
        results.push(candidate);
      }
    }
  }

  return results;
}
