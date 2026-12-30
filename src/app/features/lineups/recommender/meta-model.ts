import { isAscensionAtLeast, rosterInvestment } from '../investment';
import {
  ASCENSION_RANKS,
  AscensionRank,
  CollectionCatalogItem,
  CollectionNodeStat,
  CollectionSnapshot,
  Formation,
  Hero,
  HeroPick,
  Investment,
  ModeConfig,
  Pet,
  RecommendationCategory,
  RosterEntry,
  Submission,
  displayHeroName,
} from '../models';
import {
  ATTACK_COLLECTION_NODE_STATS,
  DEFENSE_COLLECTION_NODE_STATS,
} from '../collection-catalog';
import {
  desiredStatsFromSnapshot,
  resolveCatalogItem,
  targetLevelFromSnapshot,
} from './collection-matcher';

export interface WeightedSample {
  readonly value: number;
  readonly weight: number;
}

export type ModelInferenceSource = 'comp' | 'mode' | 'global' | 'sub' | 'class' | 'none';

export interface HeroInvestmentTarget {
  readonly ascension: AscensionRank | null;
  readonly inv: Investment | null;
  readonly minViableInv: Investment | null;
  readonly source: ModelInferenceSource;
  readonly sourceDetail?: string;
  readonly sampleCount: number;
}

export interface ModeledCompHero {
  readonly pos: number;
  readonly hid: number;
  readonly name: string;
  readonly iconUrl?: string;
  readonly faction?: string | null;
  readonly target: HeroInvestmentTarget;
  readonly collection: CollectionSnapshot | null;
  readonly collectionSource: ModelInferenceSource;
  readonly collectionSourceDetail?: string;
  readonly substituteHeroIds?: readonly number[];
}

export interface ModeledComp {
  readonly compKey: string;
  readonly slotKey: string;
  readonly slotLabel: string;
  readonly modeSlug: string;
  readonly target: string;
  readonly heroes: readonly ModeledCompHero[];
  readonly heroIds: readonly number[];
  readonly petId: number | null;
  readonly beast: string;
  readonly petIconUrl: string | null;
  readonly petLevel: number | null;
  readonly spHeroId: number | null;
  readonly spInferred?: boolean;
  readonly spInferredReason?: string;
  readonly avgTimeSeconds: number | null;
  readonly avgDamage: number | null;
  readonly evidenceWeight: number;
  readonly submissionCount: number;
  readonly investmentCoverage: number;
  readonly collectionCoverage: number;
  readonly representativeSubmission: Submission;
  readonly representativeFormation: Formation;
  readonly sourceSubmissionIds: readonly number[];
}

export interface InvestmentGapDetail {
  readonly status: 'ok' | 'under' | 'missing';
  readonly belowMinViable: boolean;
  readonly penalty: number;
  readonly missingMajorBreakpoints: readonly string[];
}

const SI_BREAKPOINTS = [0, 10, 20, 30, 40, 50] as const;
const FURN_BREAKPOINTS = [0, 3, 9, 18, 27, 36] as const;
const ENG_BREAKPOINTS = [0, 30, 60, 80, 100] as const;
const PET_BREAKPOINTS = [6, 9, 12, 15, 18, 21, 24, 27, 30, 33, 36] as const;
export const RECENCY_HALF_LIFE_DAYS = 30;
const ATTACK_STAT_SET = new Set<string>(ATTACK_COLLECTION_NODE_STATS);
const DEFENSE_STAT_SET = new Set<string>(DEFENSE_COLLECTION_NODE_STATS);

export function weightedQuantile(samples: readonly WeightedSample[], q: number): number | null {
  if (samples.length === 0) return null;
  const sorted = [...samples].sort((a, b) => a.value - b.value);
  const totalWeight = sorted.reduce((sum, s) => sum + Math.max(0, s.weight), 0);
  if (totalWeight <= 0) return sorted[Math.floor(sorted.length * q)]?.value ?? null;
  const threshold = totalWeight * Math.min(1, Math.max(0, q));
  let acc = 0;
  for (const s of sorted) {
    acc += Math.max(0, s.weight);
    if (acc >= threshold) return s.value;
  }
  return sorted[sorted.length - 1].value;
}

export function snapToBreakpoint(value: number, breakpoints: readonly number[]): number {
  let best = breakpoints[0];
  let bestDist = Math.abs(value - best);
  for (const bp of breakpoints) {
    const dist = Math.abs(value - bp);
    if (dist < bestDist || (dist === bestDist && bp > best)) {
      best = bp;
      bestDist = dist;
    }
  }
  return best;
}

export function hasRecordedInvestment(pick: Pick<HeroPick, 'inv'>): boolean {
  if (!pick.inv) return false;
  return pick.inv.si !== null || pick.inv.furn !== null || pick.inv.eng !== null;
}

export function classifyHeroCategory(hero: Hero | undefined): RecommendationCategory | null {
  if (!hero) return null;
  if (hero.isAwakened) return 'awakened';
  const faction = hero.faction ?? '';
  if (faction === 'Lightbearer' || faction === 'Mauler' || faction === 'Wilder' || faction === 'Graveborn') {
    return 'standard-4f';
  }
  if (faction === 'Dimensional') {
    return 'dimensional';
  }
  if (faction === 'Celestial' || faction === 'Hypogean') {
    return 'cele-hypo';
  }
  if (faction === 'Draconis') {
    return /\(highborn\)/i.test(hero.name) ? 'dragon-highborn' : 'drago-lite';
  }
  return null;
}

interface InvestmentBucket {
  si: WeightedSample[];
  furn: WeightedSample[];
  eng: WeightedSample[];
  asc: WeightedSample[];
  count: number;
}

function createBucket(): InvestmentBucket {
  return { si: [], furn: [], eng: [], asc: [], count: 0 };
}

function addPickToBucket(bucket: InvestmentBucket, pick: HeroPick, weight: number): void {
  const hasInv = hasRecordedInvestment(pick);
  if (hasInv && pick.inv) {
    if (pick.inv.si !== null) bucket.si.push({ value: pick.inv.si, weight });
    if (pick.inv.furn !== null) bucket.furn.push({ value: pick.inv.furn, weight });
    if (pick.inv.eng !== null) bucket.eng.push({ value: pick.inv.eng, weight });
    bucket.count += 1;
  }
  if (pick.ascension) {
    const idx = ASCENSION_RANKS.indexOf(pick.ascension);
    if (idx >= 0) {
      // Only trust ascension from picks that also recorded investment, or give lower weight to bare Ascended defaults.
      const ascWeight = hasInv ? weight : weight * 0.25;
      bucket.asc.push({ value: idx, weight: ascWeight });
    }
  }
}

function clampAscensionForInvestment(
  ascension: AscensionRank | null,
  inv: Investment | null,
): AscensionRank | null {
  let minIdx = ascension ? ASCENSION_RANKS.indexOf(ascension) : -1;
  if (inv) {
    if ((inv.eng ?? 0) > 0) minIdx = Math.max(minIdx, ASCENSION_RANKS.indexOf('ascended_1'));
    else if ((inv.furn ?? 0) > 0) minIdx = Math.max(minIdx, ASCENSION_RANKS.indexOf('ascended'));
    else if ((inv.si ?? 0) > 0) minIdx = Math.max(minIdx, ASCENSION_RANKS.indexOf('mythic'));
  }
  return minIdx >= 0 ? ASCENSION_RANKS[minIdx] : null;
}

function summarizeBucket(
  bucket: InvestmentBucket | undefined,
  source: Exclude<ModelInferenceSource, 'none'>,
  sourceDetail?: string,
): HeroInvestmentTarget | null {
  if (!bucket || (bucket.count === 0 && bucket.asc.length === 0)) return null;

  const siTargetRaw = weightedQuantile(bucket.si, 0.6);
  const furnTargetRaw = weightedQuantile(bucket.furn, 0.6);
  const engTargetRaw = weightedQuantile(bucket.eng, 0.6);

  const siMinRaw = weightedQuantile(bucket.si, 0.25);
  const furnMinRaw = weightedQuantile(bucket.furn, 0.25);
  const engMinRaw = weightedQuantile(bucket.eng, 0.25);

  const hasAnyInv = siTargetRaw !== null || furnTargetRaw !== null || engTargetRaw !== null;
  const inv: Investment | null = hasAnyInv
    ? {
        si: siTargetRaw !== null ? snapToBreakpoint(siTargetRaw, SI_BREAKPOINTS) : null,
        furn: furnTargetRaw !== null ? snapToBreakpoint(furnTargetRaw, FURN_BREAKPOINTS) : null,
        eng: engTargetRaw !== null ? snapToBreakpoint(engTargetRaw, ENG_BREAKPOINTS) : null,
      }
    : null;

  const minViableInv: Investment | null = hasAnyInv && inv
    ? {
        si: siMinRaw !== null ? snapToBreakpoint(siMinRaw, SI_BREAKPOINTS) : inv.si,
        furn: furnMinRaw !== null ? snapToBreakpoint(furnMinRaw, FURN_BREAKPOINTS) : inv.furn,
        eng: engMinRaw !== null ? snapToBreakpoint(engMinRaw, ENG_BREAKPOINTS) : inv.eng,
      }
    : null;

  const ascRaw = weightedQuantile(bucket.asc, 0.6);
  const rawAsc = ascRaw !== null ? ASCENSION_RANKS[Math.round(ascRaw)] ?? null : null;
  const ascension = clampAscensionForInvestment(rawAsc, inv);

  return {
    ascension,
    inv,
    minViableInv,
    source,
    ...(sourceDetail ? { sourceDetail } : {}),
    sampleCount: bucket.count,
  };
}

function normalizeClassKey(hero: Hero | undefined): string | null {
  const cls = hero?.class?.trim().toLowerCase();
  return cls || null;
}

export class HeroInvestmentModel {
  private readonly byComp = new Map<string, InvestmentBucket>();
  private readonly byMode = new Map<string, InvestmentBucket>();
  private readonly byGlobal = new Map<number, InvestmentBucket>();
  private readonly byModeClass = new Map<string, InvestmentBucket>();
  private readonly byGlobalClass = new Map<string, InvestmentBucket>();

  private addToMap(map: Map<string, InvestmentBucket>, key: string, pick: HeroPick, weight: number): void {
    let bucket = map.get(key);
    if (!bucket) {
      bucket = createBucket();
      map.set(key, bucket);
    }
    addPickToBucket(bucket, pick, weight);
  }

  addObservation(
    modeSlug: string,
    target: string,
    slotKey: string,
    compHeroSig: string,
    pick: HeroPick,
    weight: number,
    heroMeta?: Hero,
  ): void {
    const compKey = `${modeSlug}|${target}|${slotKey}|${compHeroSig}|${pick.hid}`;
    const modeKey = `${modeSlug}|${pick.hid}`;

    this.addToMap(this.byComp, compKey, pick, weight);
    this.addToMap(this.byMode, modeKey, pick, weight);

    let globalBucket = this.byGlobal.get(pick.hid);
    if (!globalBucket) {
      globalBucket = createBucket();
      this.byGlobal.set(pick.hid, globalBucket);
    }
    addPickToBucket(globalBucket, pick, weight);

    if (hasRecordedInvestment(pick)) {
      const cls = normalizeClassKey(heroMeta);
      if (cls) {
        this.addToMap(this.byModeClass, `${modeSlug}|${cls}`, pick, weight);
        this.addToMap(this.byGlobalClass, cls, pick, weight);
      }
    }
  }

  resolve(
    modeSlug: string,
    target: string,
    slotKey: string,
    compHeroSig: string,
    heroId: number,
    heroMeta?: Hero,
  ): HeroInvestmentTarget {
    const compKey = `${modeSlug}|${target}|${slotKey}|${compHeroSig}|${heroId}`;
    const fromComp = summarizeBucket(this.byComp.get(compKey), 'comp');
    if (fromComp?.inv) return fromComp;

    const modeKey = `${modeSlug}|${heroId}`;
    const fromMode = summarizeBucket(this.byMode.get(modeKey), 'mode');
    if (fromMode?.inv) return fromMode;

    const fromGlobal = summarizeBucket(this.byGlobal.get(heroId), 'global');
    if (fromGlobal?.inv) return fromGlobal;

    const fromClass = this.resolveByClass(modeSlug, heroMeta);
    if (fromClass?.inv) return fromClass;

    return fromComp ?? fromMode ?? fromGlobal ?? {
      ascension: null,
      inv: null,
      minViableInv: null,
      source: 'none',
      sampleCount: 0,
    };
  }

  resolveHeroOnly(
    modeSlug: string,
    target: string,
    slotKey: string,
    compHeroSig: string,
    heroId: number,
  ): HeroInvestmentTarget | null {
    const compKey = `${modeSlug}|${target}|${slotKey}|${compHeroSig}|${heroId}`;
    const fromComp = summarizeBucket(this.byComp.get(compKey), 'comp');
    if (fromComp?.inv) return fromComp;

    const modeKey = `${modeSlug}|${heroId}`;
    const fromMode = summarizeBucket(this.byMode.get(modeKey), 'mode');
    if (fromMode?.inv) return fromMode;

    const fromGlobal = summarizeBucket(this.byGlobal.get(heroId), 'global');
    if (fromGlobal?.inv) return fromGlobal;

    return null;
  }

  resolveByClass(modeSlug: string, heroMeta?: Hero): HeroInvestmentTarget | null {
    const cls = normalizeClassKey(heroMeta);
    if (!cls) return null;
    const classLabel = heroMeta?.class?.trim() ?? cls;
    const fromModeClass = summarizeBucket(
      this.byModeClass.get(`${modeSlug}|${cls}`),
      'class',
      `similar ${classLabel} heroes`,
    );
    if (fromModeClass?.inv) return fromModeClass;

    const fromGlobalClass = summarizeBucket(
      this.byGlobalClass.get(cls),
      'class',
      `similar ${classLabel} heroes`,
    );
    if (fromGlobalClass?.inv) return fromGlobalClass;

    return null;
  }

  resolveForHero(heroId: number, modeSlug?: string): HeroInvestmentTarget {
    const fromMode = modeSlug ? summarizeBucket(this.byMode.get(`${modeSlug}|${heroId}`), 'mode') : null;
    if (fromMode?.inv) return fromMode;

    const fromGlobal = summarizeBucket(this.byGlobal.get(heroId), 'global');
    if (fromGlobal?.inv) return fromGlobal;

    return fromMode ?? fromGlobal ?? {
      ascension: null,
      inv: null,
      minViableInv: null,
      source: 'none',
      sampleCount: 0,
    };
  }
}

export function computeSubmissionWeight(
  submission: Submission,
  formation: Formation,
  maxUpvotes: number,
  bestNcTime: number | null,
  maxDamage: number | null,
): number {
  const recency = Math.pow(0.5, Math.max(0, submission.days) / RECENCY_HALF_LIFE_DAYS);
  const upvoteScore = maxUpvotes > 0
    ? Math.log1p(Math.max(0, submission.up)) / Math.log1p(maxUpvotes)
    : 0.5;

  let perfScore = 0.5;
  if (submission.mode === 'nightmare-corridor' && formation.timeSeconds && bestNcTime) {
    perfScore = Math.min(1, bestNcTime / formation.timeSeconds);
  } else if (submission.mode === 'cursed-realm') {
    const dmg = formation.damage ?? (typeof submission.result['damage'] === 'number' ? submission.result['damage'] : null);
    if (dmg && maxDamage) perfScore = Math.min(1, dmg / maxDamage);
  } else if (submission.mode === 'treasure-scramble') {
    const placementType = submission.result['placementType'];
    const placementValue = Number(submission.result['placementValue']);
    if (Number.isFinite(placementValue) && placementValue > 0) {
      perfScore = placementType === 'rank'
        ? Math.max(0, 1 - (placementValue - 1) / 99)
        : Math.max(0, 1 - placementValue / 100);
    }
  }

  const base = 0.12 + 0.88 * (0.55 * upvoteScore + 0.45 * perfScore);
  return Math.max(0.01, base * recency);
}

interface CollectionObservation {
  readonly snapshot: CollectionSnapshot;
  readonly weight: number;
}

export interface ResolvedCollection {
  readonly snapshot: CollectionSnapshot;
  readonly source: Exclude<ModelInferenceSource, 'none'>;
  readonly sourceDetail?: string;
}

export class HeroCollectionModel {
  private readonly byMode = new Map<string, CollectionObservation[]>();
  private readonly byGlobal = new Map<number, CollectionObservation[]>();
  private readonly byModeClass = new Map<string, CollectionObservation[]>();
  private readonly byGlobalClass = new Map<string, CollectionObservation[]>();

  private pushObs(map: Map<string, CollectionObservation[]>, key: string, obs: CollectionObservation): void {
    let list = map.get(key);
    if (!list) {
      list = [];
      map.set(key, list);
    }
    list.push(obs);
  }

  addObservation(
    modeSlug: string,
    heroId: number,
    snapshot: CollectionSnapshot,
    weight: number,
    heroMeta?: Hero,
  ): void {
    const obs: CollectionObservation = { snapshot, weight };
    this.pushObs(this.byMode, `${modeSlug}|${heroId}`, obs);

    let globalList = this.byGlobal.get(heroId);
    if (!globalList) {
      globalList = [];
      this.byGlobal.set(heroId, globalList);
    }
    globalList.push(obs);

    const cls = normalizeClassKey(heroMeta);
    if (cls) {
      // Only index under class if the collection's own class matches (or isn't set).
      const snapCls = snapshot.class?.trim().toLowerCase();
      if (!snapCls || snapCls === cls) {
        this.pushObs(this.byModeClass, `${modeSlug}|${cls}`, obs);
        this.pushObs(this.byGlobalClass, cls, obs);
      }
    }
  }

  resolve(
    modeSlug: string,
    heroId: number,
    catalog: readonly CollectionCatalogItem[],
  ): CollectionSnapshot | null {
    return this.resolveWithSource(modeSlug, heroId, catalog)?.snapshot ?? null;
  }

  resolveWithSource(
    modeSlug: string,
    heroId: number,
    catalog: readonly CollectionCatalogItem[],
  ): ResolvedCollection | null {
    const fromMode = this.byMode.get(`${modeSlug}|${heroId}`);
    if (fromMode && fromMode.length > 0) {
      const snap = synthesizeConsensusCollection(fromMode, catalog);
      if (snap) return { snapshot: snap, source: 'mode' };
    }
    const fromGlobal = this.byGlobal.get(heroId);
    if (fromGlobal && fromGlobal.length > 0) {
      const snap = synthesizeConsensusCollection(fromGlobal, catalog);
      if (snap) return { snapshot: snap, source: 'global' };
    }
    return null;
  }

  resolveByClass(
    modeSlug: string,
    heroMeta: Hero | undefined,
    catalog: readonly CollectionCatalogItem[],
  ): ResolvedCollection | null {
    const cls = normalizeClassKey(heroMeta);
    if (!cls) return null;
    const classLabel = heroMeta?.class?.trim() ?? cls;
    const filterSameClass = (list: readonly CollectionObservation[] | undefined): CollectionObservation[] => {
      if (!list || list.length === 0) return [];
      return list.filter(({ snapshot }) => {
        const resolved = resolveCatalogItem(catalog, snapshot.catalogId, snapshot.name);
        const snapCls = (snapshot.class ?? resolved?.class)?.trim().toLowerCase();
        return !snapCls || snapCls === cls;
      });
    };

    const modeObs = filterSameClass(this.byModeClass.get(`${modeSlug}|${cls}`));
    const modeSnap = synthesizeConsensusCollection(modeObs, catalog);
    if (modeSnap) return { snapshot: modeSnap, source: 'class', sourceDetail: `similar ${classLabel} heroes` };

    const globalObs = filterSameClass(this.byGlobalClass.get(cls));
    const globalSnap = synthesizeConsensusCollection(globalObs, catalog);
    if (globalSnap) return { snapshot: globalSnap, source: 'class', sourceDetail: `similar ${classLabel} heroes` };

    return null;
  }
}

export function buildCollectionModel(
  submissions: readonly Submission[],
  heroById?: ReadonlyMap<number, Hero>,
): HeroCollectionModel {
  const model = new HeroCollectionModel();
  const maxUpvotesByTarget = new Map<string, number>();

  for (const sub of submissions) {
    const tKey = `${sub.mode}|${sub.target}`;
    maxUpvotesByTarget.set(tKey, Math.max(maxUpvotesByTarget.get(tKey) ?? 0, sub.up));
  }

  for (const sub of submissions) {
    const tKey = `${sub.mode}|${sub.target}`;
    const maxUp = maxUpvotesByTarget.get(tKey) ?? 0;
    const allForms = [...sub.forms, ...(sub.substituteForms ?? [])];
    for (const form of allForms) {
      if (form.heroes.length === 0) continue;
      const weight = computeSubmissionWeight(sub, form, maxUp, null, null) * (form.isSubstitute ? 0.7 : 1.0);
      for (const pick of form.heroes) {
        if (!pick.collection) continue;
        // Prefer observations that include mythic/recommended stat nodes over bare shells.
        const hasStats = desiredStatsFromSnapshot(pick.collection).length > 0;
        model.addObservation(
          sub.mode,
          pick.hid,
          pick.collection,
          weight * (hasStats ? 1.0 : 0.45),
          heroById?.get(pick.hid),
        );
      }
    }
  }

  return model;
}

export function buildInvestmentModel(
  submissions: readonly Submission[],
  heroById?: ReadonlyMap<number, Hero>,
): HeroInvestmentModel {
  const model = new HeroInvestmentModel();

  const maxUpvotesByTarget = new Map<string, number>();
  const bestTimeBySlot = new Map<string, number>();
  const maxDamageBySlot = new Map<string, number>();

  for (const sub of submissions) {
    const tKey = `${sub.mode}|${sub.target}`;
    maxUpvotesByTarget.set(tKey, Math.max(maxUpvotesByTarget.get(tKey) ?? 0, sub.up));
    const allForms = [...sub.forms, ...(sub.substituteForms ?? [])];
    for (const form of allForms) {
      const slotKey = form.parentSlotKey ?? form.key;
      const sKey = `${tKey}|${slotKey}`;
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

  for (const sub of submissions) {
    const tKey = `${sub.mode}|${sub.target}`;
    const maxUp = maxUpvotesByTarget.get(tKey) ?? 0;
    const allForms = [...sub.forms, ...(sub.substituteForms ?? [])];
    for (const form of allForms) {
      if (form.heroes.length === 0) continue;
      const slotKey = form.parentSlotKey ?? form.key;
      const sKey = `${tKey}|${slotKey}`;
      const compSig = [...form.heroes].map((h) => h.hid).sort((a, b) => a - b).join(',');
      const weight = computeSubmissionWeight(
        sub,
        form,
        maxUp,
        bestTimeBySlot.get(sKey) ?? null,
        maxDamageBySlot.get(sKey) ?? null,
      ) * (form.isSubstitute ? 0.7 : 1.0);
      for (const pick of form.heroes) {
        if (pick.merc && !hasRecordedInvestment(pick)) continue;
        model.addObservation(
          sub.mode,
          sub.target,
          slotKey,
          compSig,
          pick,
          weight,
          heroById?.get(pick.hid),
        );
      }
    }
  }

  return model;
}

function synthesizeConsensusCollection(
  observations: readonly { readonly snapshot: CollectionSnapshot; readonly weight: number }[],
  catalog: readonly CollectionCatalogItem[],
): CollectionSnapshot | null {
  if (observations.length === 0) return null;

  const weightByCatalog = new Map<string, {
    weight: number;
    catalogId?: number;
    name: string;
    class?: CollectionCatalogItem['class'];
    levels: WeightedSample[];
    statWeights: Map<string, number>;
  }>();

  for (const obs of observations) {
    const resolved = resolveCatalogItem(catalog, obs.snapshot.catalogId, obs.snapshot.name);
    const catalogId = obs.snapshot.catalogId ?? resolved?.id;
    const key = catalogId !== undefined ? `id:${catalogId}` : `name:${obs.snapshot.name.toLowerCase()}`;
    let entry = weightByCatalog.get(key);
    if (!entry) {
      entry = {
        weight: 0,
        catalogId,
        name: resolved?.name ?? obs.snapshot.name,
        class: obs.snapshot.class ?? resolved?.class,
        levels: [],
        statWeights: new Map<string, number>(),
      };
      weightByCatalog.set(key, entry);
    }
    entry.weight += obs.weight;
    entry.levels.push({ value: targetLevelFromSnapshot(obs.snapshot), weight: obs.weight });
    for (const stat of desiredStatsFromSnapshot(obs.snapshot)) {
      entry.statWeights.set(stat, (entry.statWeights.get(stat) ?? 0) + obs.weight);
    }
  }

  let bestEntry: ReturnType<typeof weightByCatalog.get> | undefined;
  for (const entry of weightByCatalog.values()) {
    if (!bestEntry || entry.weight > bestEntry.weight) {
      bestEntry = entry;
    }
  }
  if (!bestEntry) return null;

  const consensusLevel = Math.min(3, Math.max(1, Math.round(weightedQuantile(bestEntry.levels, 0.6) ?? 1)));
  const rankedStats = [...bestEntry.statWeights.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([stat]) => stat as CollectionNodeStat);

  const attackStats = rankedStats.filter((s) => ATTACK_STAT_SET.has(s)).slice(0, 3);
  const defenseStats = rankedStats.filter((s) => DEFENSE_STAT_SET.has(s)).slice(0, 3);

  return {
    catalogId: bestEntry.catalogId,
    name: bestEntry.name,
    class: bestEntry.class,
    nodes: [],
    recommendation: {
      level: consensusLevel,
      attackStats,
      defenseStats,
    },
  };
}

export interface InferredSpResult {
  readonly heroId: number;
  readonly reason: string;
}

interface SpPairStats {
  count: number;
  winsA: number;
  winsB: number;
  weightA: number;
  weightB: number;
}

interface SpHeroRate {
  appearances: number;
  wins: number;
}

/**
 * Learns Awakened SP preferences from explicit multi-Awakened formations across all submissions:
 * 1) Pairwise head-to-head SP wins (e.g. Hybris vs aEstrilda -> Hybris 6/6)
 * 2) Global SP pick-rate in multi-Awakened comps as a fallback when the exact pair is unseen.
 */
export class HeroSpModel {
  private readonly pairStats = new Map<string, SpPairStats>();
  private readonly heroRates = new Map<number, SpHeroRate>();

  addFormation(awakenedIds: readonly number[], spHeroId: number, weight: number): void {
    const unique = [...new Set(awakenedIds)];
    if (unique.length < 2 || !unique.includes(spHeroId)) return;

    for (const hid of unique) {
      let rate = this.heroRates.get(hid);
      if (!rate) {
        rate = { appearances: 0, wins: 0 };
        this.heroRates.set(hid, rate);
      }
      rate.appearances += 1;
      if (hid === spHeroId) rate.wins += 1;
    }

    for (const other of unique) {
      if (other === spHeroId) continue;
      const a = Math.min(spHeroId, other);
      const b = Math.max(spHeroId, other);
      const key = `${a}|${b}`;
      let st = this.pairStats.get(key);
      if (!st) {
        st = { count: 0, winsA: 0, winsB: 0, weightA: 0, weightB: 0 };
        this.pairStats.set(key, st);
      }
      st.count += 1;
      if (spHeroId === a) {
        st.winsA += 1;
        st.weightA += weight;
      } else {
        st.winsB += 1;
        st.weightB += weight;
      }
    }
  }

  resolve(awakenedIds: readonly number[], heroById: ReadonlyMap<number, Hero>): InferredSpResult | null {
    const unique = [...new Set(awakenedIds)];
    if (unique.length < 2) return null;

    // Tier 1: Pairwise head-to-head record among the Awakened heroes on this team.
    let bestPairHero: number | null = null;
    let bestPairShare = 0;
    let bestPairWins = 0;
    let bestPairTotal = 0;

    for (const cand of unique) {
      let wins = 0;
      let total = 0;
      let winW = 0;
      let totalW = 0;
      for (const other of unique) {
        if (other === cand) continue;
        const a = Math.min(cand, other);
        const b = Math.max(cand, other);
        const st = this.pairStats.get(`${a}|${b}`);
        if (!st) continue;
        total += st.count;
        totalW += st.weightA + st.weightB;
        if (cand === a) {
          wins += st.winsA;
          winW += st.weightA;
        } else {
          wins += st.winsB;
          winW += st.weightB;
        }
      }
      if (total >= 2 && totalW > 0) {
        const share = winW / totalW;
        if (share >= 0.65 && (share > bestPairShare || (share === bestPairShare && total > bestPairTotal))) {
          bestPairHero = cand;
          bestPairShare = share;
          bestPairWins = wins;
          bestPairTotal = total;
        }
      }
    }

    if (bestPairHero !== null) {
      const winnerMeta = heroById.get(bestPairHero);
      const winnerName = winnerMeta ? displayHeroName(winnerMeta) : `Hero #${bestPairHero}`;
      const peerNames = unique
        .filter((id) => id !== bestPairHero)
        .map((id) => {
          const m = heroById.get(id);
          return m ? displayHeroName(m) : `Hero #${id}`;
        })
        .join(' / ');
      return {
        heroId: bestPairHero,
        reason: `Suggested SP — ${winnerName} won ${bestPairWins}/${bestPairTotal} guides alongside ${peerNames}`,
      };
    }

    // Tier 2: Global multi-Awakened SP pick-rate fallback.
    const rankedRates = unique
      .map((hid) => {
        const r = this.heroRates.get(hid);
        return {
          hid,
          appearances: r?.appearances ?? 0,
          rate: r && r.appearances > 0 ? r.wins / r.appearances : 0,
        };
      })
      .sort((a, b) => b.rate - a.rate || b.appearances - a.appearances);

    const top = rankedRates[0];
    const second = rankedRates[1];
    if (top && second && top.appearances >= 3 && top.rate >= 0.55 && top.rate - second.rate >= 0.25) {
      const winnerMeta = heroById.get(top.hid);
      const winnerName = winnerMeta ? displayHeroName(winnerMeta) : `Hero #${top.hid}`;
      const pct = Math.round(top.rate * 100);
      return {
        heroId: top.hid,
        reason: `Suggested SP — ${winnerName} is picked in ${pct}% of multi-Awakened guides`,
      };
    }

    return null;
  }
}

export function buildSpModel(
  submissions: readonly Submission[],
  heroById: ReadonlyMap<number, Hero>,
): HeroSpModel {
  const model = new HeroSpModel();
  for (const sub of submissions) {
    const recency = Math.pow(0.5, Math.max(0, sub.days) / RECENCY_HALF_LIFE_DAYS);
    const weight = recency * (1 + Math.log1p(Math.max(0, sub.up)) * 0.25);
    for (const form of sub.forms) {
      if (!form.spHeroId) continue;
      const awakenedIds = form.heroes
        .filter((h) => heroById.get(h.hid)?.isAwakened)
        .map((h) => h.hid);
      if (awakenedIds.length >= 2) {
        model.addFormation(awakenedIds, form.spHeroId, weight);
      }
    }
  }
  return model;
}

/**
 * Aggregates raw formations for a given (mode, target, slot) into modeled comps
 * grouped by (canonical hero set + petId), with consensus investments, pets, and collections.
 */
export function buildModeledCompsForSlot(
  mode: ModeConfig,
  target: string,
  slotKey: string,
  slotLabel: string,
  entries: readonly { readonly submission: Submission; readonly formation: Formation }[],
  investmentModel: HeroInvestmentModel,
  heroById: ReadonlyMap<number, Hero>,
  collectionCatalog: readonly CollectionCatalogItem[],
  petById: ReadonlyMap<number, Pet>,
  collectionModel?: HeroCollectionModel,
  spModel?: HeroSpModel,
): ModeledComp[] {
  if (entries.length === 0) return [];

  let maxUpvotes = 0;
  let bestTime: number | null = null;
  let maxDamage: number | null = null;

  for (const { submission, formation } of entries) {
    if (submission.up > maxUpvotes) maxUpvotes = submission.up;
    if (mode.slug === 'nightmare-corridor' && formation.timeSeconds && formation.timeSeconds > 0) {
      if (bestTime === null || formation.timeSeconds < bestTime) bestTime = formation.timeSeconds;
    }
    const dmg = formation.damage ?? (typeof submission.result['damage'] === 'number' ? submission.result['damage'] : null);
    if (dmg && dmg > 0 && (maxDamage === null || dmg > maxDamage)) maxDamage = dmg;
  }

  interface CompAccumulator {
    compHeroSig: string;
    petId: number | null;
    items: { submission: Submission; formation: Formation; weight: number; hasInv: boolean }[];
  }

  const groups = new Map<string, CompAccumulator>();

  for (const { submission, formation } of entries) {
    if (formation.heroes.length === 0) continue;
    const compHeroSig = [...formation.heroes].map((h) => h.hid).sort((a, b) => a - b).join(',');
    const groupKey = `${compHeroSig}|p:${formation.petId ?? 'none'}`;
    const weight = computeSubmissionWeight(submission, formation, maxUpvotes, bestTime, maxDamage);
    const invCount = formation.heroes.filter((h) => hasRecordedInvestment(h)).length;
    const hasInv = invCount >= Math.ceil(formation.heroes.length * 0.6);

    let acc = groups.get(groupKey);
    if (!acc) {
      acc = { compHeroSig, petId: formation.petId, items: [] };
      groups.set(groupKey, acc);
    }
    acc.items.push({ submission, formation, weight, hasInv });
  }

  const modeled: ModeledComp[] = [];

  for (const [groupKey, acc] of groups.entries()) {
    // Pick representative formation (preferring investment-complete, high-weight entries).
    const sortedItems = [...acc.items].sort((a, b) => {
      const scoreA = a.weight * (a.hasInv ? 1.25 : 0.9);
      const scoreB = b.weight * (b.hasInv ? 1.25 : 0.9);
      return scoreB - scoreA;
    });
    const rep = sortedItems[0];

    let totalWeight = 0;
    let timeWeightedSum = 0;
    let timeWeight = 0;
    let dmgWeightedSum = 0;
    let dmgWeight = 0;
    let invCoverageWeighted = 0;
    let colCoverageWeighted = 0;
    const petLevelSamples: WeightedSample[] = [];
    const spVotes = new Map<number, number>();
    const collectionsByHero = new Map<number, { snapshot: CollectionSnapshot; weight: number }[]>();
    const substitutesByHero = new Map<number, Map<number, number>>();
    const subIds = new Set<number>();

    for (const item of acc.items) {
      totalWeight += item.weight;
      subIds.add(item.submission.id);
      if (item.hasInv) invCoverageWeighted += item.weight;
      const colCount = item.formation.heroes.filter((h) => Boolean(h.collection)).length;
      colCoverageWeighted += item.weight * (colCount / Math.max(1, item.formation.heroes.length));

      if (item.formation.timeSeconds && item.formation.timeSeconds > 0) {
        timeWeightedSum += item.formation.timeSeconds * item.weight;
        timeWeight += item.weight;
      }
      const dmg = item.formation.damage ?? (typeof item.submission.result['damage'] === 'number' ? item.submission.result['damage'] : null);
      if (dmg && dmg > 0) {
        dmgWeightedSum += dmg * item.weight;
        dmgWeight += item.weight;
      }
      if (item.formation.petLevel !== null) {
        petLevelSamples.push({ value: item.formation.petLevel, weight: item.weight });
      }
      if (item.formation.spHeroId) {
        spVotes.set(item.formation.spHeroId, (spVotes.get(item.formation.spHeroId) ?? 0) + item.weight);
      }
      for (const pick of item.formation.heroes) {
        if (pick.collection) {
          let list = collectionsByHero.get(pick.hid);
          if (!list) {
            list = [];
            collectionsByHero.set(pick.hid, list);
          }
          list.push({ snapshot: pick.collection, weight: item.weight });
        }
        if (pick.substituteHeroIds && pick.substituteHeroIds.length > 0) {
          let subMap = substitutesByHero.get(pick.hid);
          if (!subMap) {
            subMap = new Map<number, number>();
            substitutesByHero.set(pick.hid, subMap);
          }
          pick.substituteHeroIds.forEach((subHid, subIdx) => {
            if (subHid === pick.hid) return;
            const orderDecay = 1 / (1 + subIdx * 0.15);
            subMap.set(subHid, (subMap.get(subHid) ?? 0) + item.weight * orderDecay);
          });
        }
      }
    }

    let spHeroId: number | null = rep.formation.spHeroId ?? null;
    let spInferred = false;
    let spInferredReason: string | undefined;
    let bestSpWeight = 0;
    for (const [hid, w] of spVotes.entries()) {
      if (w > bestSpWeight) {
        bestSpWeight = w;
        spHeroId = hid;
      }
    }
    if (spHeroId === null && spModel) {
      const awakenedIds = rep.formation.heroes
        .filter((h) => heroById.get(h.hid)?.isAwakened)
        .map((h) => h.hid);
      if (awakenedIds.length >= 2) {
        const inferred = spModel.resolve(awakenedIds, heroById);
        if (inferred) {
          spHeroId = inferred.heroId;
          spInferred = true;
          spInferredReason = inferred.reason;
        }
      }
    }

    const consensusPetLvlRaw = weightedQuantile(petLevelSamples, 0.6);
    const consensusPetLevel = consensusPetLvlRaw !== null
      ? snapToBreakpoint(consensusPetLvlRaw, PET_BREAKPOINTS)
      : rep.formation.petLevel;

    const petMeta = acc.petId !== null ? petById.get(acc.petId) : undefined;
    const compHeroSet = new Set(rep.formation.heroes.map((h) => h.hid));

    // Helper: find replaced peer heroes from 4/5-overlap formations in this same slot
    // (e.g. when Nyla subs in for Talimar on a 4-hero core).
    const findReplacedPeerHero = (
      hid: number,
      requireSameClass: boolean,
    ): { readonly peerHid: number; readonly peerName: string; readonly compSig: string; readonly collections: CollectionObservation[] } | null => {
      const heroCls = normalizeClassKey(heroById.get(hid));
      if (requireSameClass && !heroCls) return null;
      const otherIds = [...compHeroSet].filter((id) => id !== hid);
      if (otherIds.length < 3) return null;

      const peerScores = new Map<number, { weight: number; compSig: string; collections: CollectionObservation[] }>();
      for (const { submission: peerSub, formation: peerForm } of entries) {
        if (peerForm.heroes.length < 4) continue;
        const peerIds = peerForm.heroes.map((h) => h.hid);
        if (peerIds.includes(hid)) continue;
        let overlap = 0;
        for (const id of otherIds) {
          if (peerIds.includes(id)) overlap += 1;
        }
        if (overlap < Math.min(4, otherIds.length)) continue;

        const replacedPicks = peerForm.heroes.filter((h) => !compHeroSet.has(h.hid));
        if (replacedPicks.length !== 1) continue;
        const replaced = replacedPicks[0];
        const peerMeta = heroById.get(replaced.hid);
        if (requireSameClass && normalizeClassKey(peerMeta) !== heroCls) continue;

        const w = computeSubmissionWeight(peerSub, peerForm, maxUpvotes, bestTime, maxDamage)
          * (peerForm.isSubstitute ? 0.7 : 1.0);
        const peerSig = [...peerIds].sort((a, b) => a - b).join(',');
        let bucket = peerScores.get(replaced.hid);
        if (!bucket) {
          bucket = { weight: 0, compSig: peerSig, collections: [] };
          peerScores.set(replaced.hid, bucket);
        }
        bucket.weight += w;
        if (replaced.collection) {
          bucket.collections.push({ snapshot: replaced.collection, weight: w });
        }
      }

      let bestPeer: { peerHid: number; weight: number; compSig: string; collections: CollectionObservation[] } | null = null;
      for (const [peerHid, info] of peerScores.entries()) {
        if (!bestPeer || info.weight > bestPeer.weight) {
          bestPeer = { peerHid, ...info };
        }
      }
      if (!bestPeer) return null;
      return {
        peerHid: bestPeer.peerHid,
        peerName: (() => {
          const pm = heroById.get(bestPeer.peerHid);
          return pm ? displayHeroName(pm) : `Hero #${bestPeer.peerHid}`;
        })(),
        compSig: bestPeer.compSig,
        collections: bestPeer.collections,
      };
    };

    const heroes: ModeledCompHero[] = rep.formation.heroes.map((pick, idx) => {
      const meta = heroById.get(pick.hid);

      // 1. Investment resolution: hero comp -> mode -> global -> replaced same-slot peer -> class consensus.
      let targetInv = investmentModel.resolveHeroOnly(mode.slug, target, slotKey, acc.compHeroSig, pick.hid);
      if (!targetInv) {
        const peer = findReplacedPeerHero(pick.hid, true) ?? findReplacedPeerHero(pick.hid, false);
        if (peer) {
          const peerInv = investmentModel.resolveHeroOnly(mode.slug, target, slotKey, peer.compSig, peer.peerHid);
          if (peerInv?.inv) {
            targetInv = {
              ...peerInv,
              source: 'sub',
              sourceDetail: peer.peerName,
            };
          }
        }
      }
      if (!targetInv) {
        targetInv = investmentModel.resolveByClass(mode.slug, meta)
          ?? investmentModel.resolve(mode.slug, target, slotKey, acc.compHeroSig, pick.hid, meta);
      }

      // 2. Collection resolution: comp -> hero mode/global -> replaced same-class peer -> class consensus.
      let consensusCol: CollectionSnapshot | null = synthesizeConsensusCollection(
        collectionsByHero.get(pick.hid) ?? [],
        collectionCatalog,
      ) ?? pick.collection ?? null;
      let collectionSource: ModelInferenceSource = consensusCol ? 'comp' : 'none';
      let collectionSourceDetail: string | undefined;

      if (!consensusCol && collectionModel) {
        const fromHero = collectionModel.resolveWithSource(mode.slug, pick.hid, collectionCatalog);
        if (fromHero) {
          consensusCol = fromHero.snapshot;
          collectionSource = fromHero.source;
          collectionSourceDetail = fromHero.sourceDetail;
        }
      }
      if (!consensusCol) {
        const sameClassPeer = findReplacedPeerHero(pick.hid, true);
        if (sameClassPeer) {
          const peerCol = synthesizeConsensusCollection(sameClassPeer.collections, collectionCatalog)
            ?? collectionModel?.resolve(mode.slug, sameClassPeer.peerHid, collectionCatalog)
            ?? null;
          if (peerCol) {
            consensusCol = peerCol;
            collectionSource = 'sub';
            collectionSourceDetail = sameClassPeer.peerName;
          }
        }
      }
      if (!consensusCol && collectionModel) {
        const fromClass = collectionModel.resolveByClass(mode.slug, meta, collectionCatalog);
        if (fromClass) {
          consensusCol = fromClass.snapshot;
          collectionSource = fromClass.source;
          collectionSourceDetail = fromClass.sourceDetail;
        }
      }

      const subWeights = substitutesByHero.get(pick.hid);
      const substituteHeroIds = subWeights && subWeights.size > 0
        ? [...subWeights.entries()]
            .filter(([subHid]) => !compHeroSet.has(subHid))
            .sort((a, b) => b[1] - a[1])
            .map(([subHid]) => subHid)
        : undefined;

      return {
        pos: idx,
        hid: pick.hid,
        name: pick.name ?? meta?.name ?? `Hero #${pick.hid}`,
        iconUrl: pick.iconUrl ?? meta?.iconUrl,
        faction: pick.faction ?? meta?.faction ?? null,
        target: targetInv,
        collection: consensusCol,
        collectionSource,
        ...(collectionSourceDetail ? { collectionSourceDetail } : {}),
        ...(substituteHeroIds && substituteHeroIds.length > 0 ? { substituteHeroIds } : {}),
      };
    });

    modeled.push({
      compKey: groupKey,
      slotKey,
      slotLabel,
      modeSlug: mode.slug,
      target,
      heroes,
      heroIds: heroes.map((h) => h.hid),
      petId: acc.petId,
      beast: petMeta?.name ?? rep.formation.beast,
      petIconUrl: rep.formation.petIconUrl ?? petMeta?.iconUrl ?? null,
      petLevel: consensusPetLevel,
      spHeroId,
      ...(spInferred ? { spInferred, spInferredReason } : {}),
      avgTimeSeconds: timeWeight > 0 ? Math.round((timeWeightedSum / timeWeight) * 10) / 10 : null,
      avgDamage: dmgWeight > 0 ? dmgWeightedSum / dmgWeight : null,
      evidenceWeight: totalWeight,
      submissionCount: subIds.size,
      investmentCoverage: totalWeight > 0 ? invCoverageWeighted / totalWeight : 0,
      collectionCoverage: totalWeight > 0 ? colCoverageWeighted / totalWeight : 0,
      representativeSubmission: rep.submission,
      representativeFormation: rep.formation,
      sourceSubmissionIds: [...subIds],
    });
  }

  return modeled;
}

/**
 * Evaluates a user's owned hero against a modeled consensus investment target,
 * weighting major AFK Arena breakpoints (SI20/30/40, 3F/9F, E30/E60) more heavily than minor stat differences.
 */
export function evaluateHeroAgainstTarget(
  heroId: number,
  target: HeroInvestmentTarget,
  roster: Readonly<Record<string, RosterEntry>>,
): InvestmentGapDetail {
  const owned = roster[heroId];
  if (!owned) {
    return {
      status: 'missing',
      belowMinViable: true,
      penalty: 100,
      missingMajorBreakpoints: ['Not owned'],
    };
  }

  const haveInv = rosterInvestment(owned);
  const missingMajor: string[] = [];
  let penalty = 0;
  let belowMinViable = false;

  if (target.ascension && owned.ascension && !isAscensionAtLeast(owned.ascension, target.ascension)) {
    const ownedIdx = ASCENSION_RANKS.indexOf(owned.ascension);
    const needIdx = ASCENSION_RANKS.indexOf(target.ascension);
    if (ownedIdx >= 0 && needIdx > ownedIdx) {
      penalty += (needIdx - ownedIdx) * 10;
      if (needIdx >= ASCENSION_RANKS.indexOf('ascended') && ownedIdx < ASCENSION_RANKS.indexOf('ascended')) {
        missingMajor.push('Ascended');
        belowMinViable = true;
      }
    }
  }

  if (haveInv && target.inv) {
    const need = target.inv;
    const minV = target.minViableInv;

    if (need.si !== null && haveInv.si !== null && haveInv.si < need.si) {
      const diff = need.si - haveInv.si;
      penalty += diff * 1.0;
      if (need.si >= 40 && haveInv.si < 40) { penalty += 18; missingMajor.push('SI40'); }
      else if (need.si >= 30 && haveInv.si < 30) { penalty += 24; missingMajor.push('SI30'); }
      else if (need.si >= 20 && haveInv.si < 20) { penalty += 16; missingMajor.push('SI20'); }
      if (minV?.si !== null && minV?.si !== undefined && haveInv.si < minV.si) belowMinViable = true;
    }

    if (need.furn !== null && haveInv.furn !== null && haveInv.furn < need.furn) {
      const diff = need.furn - haveInv.furn;
      penalty += diff * 3.0;
      if (need.furn >= 9 && haveInv.furn < 9) { penalty += 22; missingMajor.push('9F'); }
      else if (need.furn >= 3 && haveInv.furn < 3) { penalty += 14; missingMajor.push('3F'); }
      if (minV?.furn !== null && minV?.furn !== undefined && haveInv.furn < minV.furn) belowMinViable = true;
    }

    if (need.eng !== null && haveInv.eng !== null && haveInv.eng < need.eng) {
      const diff = need.eng - haveInv.eng;
      penalty += diff * 0.55;
      if (need.eng >= 60 && haveInv.eng < 60) { penalty += 24; missingMajor.push('E60'); }
      else if (need.eng >= 30 && haveInv.eng < 30) { penalty += 16; missingMajor.push('E30'); }
      if (minV?.eng !== null && minV?.eng !== undefined && haveInv.eng < minV.eng) belowMinViable = true;
    }
  }

  return {
    status: penalty > 0 ? 'under' : 'ok',
    belowMinViable,
    penalty,
    missingMajorBreakpoints: missingMajor,
  };
}
