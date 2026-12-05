import { COLLECTION_CATALOG, collectionNodeLabel } from '../collection-catalog';
import { formatInvestment } from '../lineup-display';
import {
  AscensionRank,
  CollectionCatalogItem,
  CollectionNodeStat,
  Hero,
  Investment,
  Pet,
  PetKind,
  Submission,
  displayHeroName,
} from '../models';
import { petIconUrl } from '../pet-icon-url';
import { RECENCY_HALF_LIFE_DAYS } from '../recommender/meta-model';

export type TierRank = 'S+' | 'S' | 'A' | 'B' | 'C' | 'D';
export type TierListModeFilter = 'overall' | 'cursed-realm' | 'nightmare-corridor' | 'treasure-scramble';

export interface TierMetaSummary {
  readonly totalSubmissions: number;
  readonly totalMainFormations: number;
  readonly totalCollectionAssignments: number;
  readonly submissionsByMode: Readonly<Record<string, number>>;
}

export interface HeroTierEntry {
  readonly heroId: number;
  readonly name: string;
  readonly faction: string;
  readonly heroClass: string;
  readonly iconUrl: string | null;
  readonly overallScore: number;
  readonly crPct: number;
  readonly ncPct: number;
  readonly tsPct: number;
  readonly totalUses: number;
  readonly crUses: number;
  readonly ncUses: number;
  readonly tsUses: number;
  readonly recInvestment: Investment | null;
  readonly recAscension: AscensionRank;
  readonly recInvestLabel: string;
  readonly recInvestDetail: string;
  readonly maxInvestLabel: string | null;
  readonly si40Pct: number;
  readonly e60Pct: number;
  readonly topCollection: string | null;
}

export interface PetTierEntry {
  readonly petId: number;
  readonly name: string;
  readonly kind: PetKind;
  readonly iconUrl: string | null;
  readonly overallScore: number;
  readonly crPct: number;
  readonly ncPct: number;
  readonly tsPct: number;
  readonly totalUses: number;
  readonly crUses: number;
  readonly ncUses: number;
  readonly tsUses: number;
  readonly recLevel: number;
  readonly recLevelLabel: string;
  readonly recordedLevels: number;
  readonly pct27Plus: number;
  readonly pct36: number;
}

export interface CollectionBuildTierEntry {
  readonly key: string;
  readonly catalogId: number;
  readonly collectionName: string;
  readonly collectionClass: CollectionCatalogItem['class'];
  readonly level: number;
  readonly nodeStat: CollectionNodeStat;
  readonly nodeLabel: string;
  readonly uses: number;
  readonly crUses: number;
  readonly ncUses: number;
  readonly tsUses: number;
  readonly weightedUses: number;
  readonly crWeighted: number;
  readonly ncWeighted: number;
  readonly tsWeighted: number;
  readonly topHeroes: readonly string[];
}

export interface CollectionNodeRow {
  readonly nodeStat: CollectionNodeStat | null;
  readonly nodeLabel: string;
  readonly uses: number;
  readonly crUses: number;
  readonly ncUses: number;
  readonly tsUses: number;
  readonly topHeroes: readonly string[];
}

export interface CollectionLevelGroup {
  readonly level: number; // 0 = Any Lv
  readonly levelLabel: string;
  readonly totalUses: number;
  readonly nodes: readonly CollectionNodeRow[];
}

export interface CollectionGroupEntry {
  readonly catalogId: number;
  readonly collectionName: string;
  readonly collectionClass: CollectionCatalogItem['class'];
  readonly totalUses: number;
  readonly crUses: number;
  readonly ncUses: number;
  readonly tsUses: number;
  readonly levels: readonly CollectionLevelGroup[];
}

export interface MetaTierListData {
  readonly fingerprint: string;
  readonly computedAt: number;
  readonly meta: TierMetaSummary;
  readonly heroes: readonly HeroTierEntry[];
  readonly pets: readonly PetTierEntry[];
  readonly collectionBuilds: readonly CollectionBuildTierEntry[];
  readonly collectionGroups: readonly CollectionGroupEntry[];
}

export interface ComputeMetaTierListInput {
  readonly submissions: readonly Submission[];
  readonly heroes: readonly Hero[];
  readonly pets: readonly Pet[];
  readonly collectionCatalog?: readonly CollectionCatalogItem[];
}

export interface TierBucket<T> {
  readonly rank: TierRank;
  readonly subtitle: string;
  readonly items: readonly T[];
}

const CORE_MODES = ['cursed-realm', 'nightmare-corridor', 'treasure-scramble'] as const;
const CORE_MODE_SET = new Set<string>(CORE_MODES);
const SI_TIERS = [0, 10, 20, 30, 40] as const;
const FURN_TIERS = [0, 3, 9] as const;
const ENG_TIERS = [0, 30, 60, 80] as const;
const PET_LEVEL_TIERS = [12, 15, 18, 21, 24, 27, 30, 33, 36] as const;
export const TIER_LIST_RECENCY_HALF_LIFE_DAYS = RECENCY_HALF_LIFE_DAYS;
const TIER_LIST_CACHE_VERSION = 'v6';

interface WeightedValue {
  readonly value: number;
  readonly weight: number;
}

export function recencyWeight(days: number): number {
  return Math.pow(0.5, Math.max(0, days) / TIER_LIST_RECENCY_HALF_LIFE_DAYS);
}

function weightedPercentile(samples: readonly WeightedValue[], p: number): number | null {
  if (samples.length === 0) return null;
  const sorted = [...samples].sort((a, b) => a.value - b.value);
  const totalWeight = sorted.reduce((sum, s) => sum + Math.max(0, s.weight), 0);
  if (totalWeight <= 0) {
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
    return sorted[idx].value;
  }
  const threshold = totalWeight * Math.min(1, Math.max(0, p));
  let acc = 0;
  for (const s of sorted) {
    acc += Math.max(0, s.weight);
    if (acc >= threshold) return s.value;
  }
  return sorted[sorted.length - 1].value;
}

function weightedPctAtLeast(samples: readonly WeightedValue[], minVal: number): number {
  if (samples.length === 0) return 0;
  let total = 0;
  let matched = 0;
  for (const s of samples) {
    const w = Math.max(0, s.weight);
    total += w;
    if (s.value >= minVal) matched += w;
  }
  return total > 0 ? Math.round((matched / total) * 100) : 0;
}

function snapToTier(value: number, tiers: readonly number[]): number {
  let best = tiers[0];
  let bestDiff = Math.abs(value - best);
  for (const tier of tiers) {
    const diff = Math.abs(value - tier);
    if (diff < bestDiff || (diff === bestDiff && tier > best)) {
      best = tier;
      bestDiff = diff;
    }
  }
  return best;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function normalizeStatKey(stat: string): CollectionNodeStat {
  return stat.trim().toLowerCase().replace(/\s+/g, '_');
}

function recommendedAscensionFor(inv: Investment | null): AscensionRank {
  if (!inv) return 'ascended';
  if ((inv.eng ?? 0) >= 30) return 'ascended_1';
  if ((inv.furn ?? 0) >= 3) return 'ascended';
  if ((inv.si ?? 0) >= 10) return 'mythic';
  return 'ascended';
}

export function computeTierListFingerprint(submissions: readonly Submission[]): string {
  let coreSubs = 0;
  let maxId = 0;
  let mainFormations = 0;
  let heroPicks = 0;
  let collectionPicks = 0;
  let daysSum = 0;
  let invChecksum = 0;
  for (const sub of submissions) {
    if (!CORE_MODE_SET.has(sub.mode)) continue;
    coreSubs += 1;
    daysSum += Math.max(0, Math.round(sub.days));
    if (sub.id > maxId) maxId = sub.id;
    for (const f of sub.forms) {
      if (f.isSubstitute) continue;
      mainFormations += 1;
      invChecksum += f.petLevel ?? 0;
      heroPicks += f.heroes.length;
      for (const h of f.heroes) {
        if (h.collection) collectionPicks += 1;
        if (h.inv) {
          invChecksum += (h.inv.si ?? 0) * 3 + (h.inv.furn ?? 0) * 7 + (h.inv.eng ?? 0);
        }
      }
    }
  }
  return `${TIER_LIST_CACHE_VERSION}:${coreSubs}:${maxId}:${mainFormations}:${heroPicks}:${collectionPicks}:${daysSum}:${invChecksum}`;
}

export function computeMetaTierList(input: ComputeMetaTierListInput): MetaTierListData {
  const { submissions, heroes, pets } = input;
  const catalog = input.collectionCatalog?.length ? input.collectionCatalog : COLLECTION_CATALOG;

  const heroById = new Map<number, Hero>();
  for (const h of heroes) heroById.set(h.id, h);

  const petById = new Map<number, Pet>();
  const petByName = new Map<string, Pet>();
  for (const p of pets) {
    petById.set(p.id, p);
    petByName.set(p.name.toLowerCase(), p);
  }

  const catalogById = new Map<number, CollectionCatalogItem>();
  const catalogByName = new Map<string, CollectionCatalogItem>();
  for (const c of catalog) {
    catalogById.set(c.id, c);
    catalogByName.set(c.name.toLowerCase(), c);
  }

  const submissionsByMode: Record<string, number> = {};
  const modeWeightTotals: Record<string, number> = {};
  let totalMainFormations = 0;
  let totalCollectionAssignments = 0;

  // Per-hero accumulators (recency-weighted with 30-day half-life)
  const heroSubWeights = new Map<number, Map<string, Map<number, number>>>();
  const heroTotalUses = new Map<number, number>();
  const heroModeUses = new Map<number, Map<string, number>>();
  const heroSis = new Map<number, WeightedValue[]>();
  const heroFurns = new Map<number, WeightedValue[]>();
  const heroEngs = new Map<number, WeightedValue[]>();
  const heroCollWeights = new Map<number, Map<string, number>>();
  const heroCollNodeWeights = new Map<number, Map<string, Map<string, number>>>();

  // Per-pet accumulators
  const petSubWeights = new Map<number, Map<string, Map<number, number>>>();
  const petTotalUses = new Map<number, number>();
  const petModeUses = new Map<number, Map<string, number>>();
  const petLevels = new Map<number, WeightedValue[]>();

  // Per-collection accumulators
  interface BuildAcc {
    catalogId: number;
    collectionName: string;
    collectionClass: CollectionCatalogItem['class'];
    level: number;
    nodeStat: CollectionNodeStat | null;
    nodeLabel: string;
    uses: number;
    crUses: number;
    ncUses: number;
    tsUses: number;
    rawWeight: number;
    crWeight: number;
    ncWeight: number;
    tsWeight: number;
    heroes: Map<string, number>;
  }
  const buildAccs = new Map<string, BuildAcc>();
  const collTotals = new Map<number, {
    catalogId: number;
    collectionName: string;
    collectionClass: CollectionCatalogItem['class'];
    totalUses: number;
    crUses: number;
    ncUses: number;
    tsUses: number;
    rawWeight: number;
  }>();

  const coreSubmissions = submissions.filter((sub) => CORE_MODE_SET.has(sub.mode));
  let totalSubWeight = 0;

  for (const sub of coreSubmissions) {
    const mode = sub.mode;
    const subW = recencyWeight(sub.days);
    submissionsByMode[mode] = (submissionsByMode[mode] ?? 0) + 1;
    modeWeightTotals[mode] = (modeWeightTotals[mode] ?? 0) + subW;
    totalSubWeight += subW;

    for (const form of sub.forms) {
      if (form.isSubstitute) continue;
      totalMainFormations += 1;

      // Pet tracking
      const petObj = (form.petId != null ? petById.get(form.petId) : undefined)
        ?? (form.beast ? petByName.get(form.beast.trim().toLowerCase()) : undefined);
      if (petObj) {
        const pid = petObj.id;
        petTotalUses.set(pid, (petTotalUses.get(pid) ?? 0) + 1);
        let pModes = petModeUses.get(pid);
        if (!pModes) {
          pModes = new Map();
          petModeUses.set(pid, pModes);
        }
        pModes.set(mode, (pModes.get(mode) ?? 0) + 1);

        let pSubs = petSubWeights.get(pid);
        if (!pSubs) {
          pSubs = new Map();
          petSubWeights.set(pid, pSubs);
        }
        let sMap = pSubs.get(mode);
        if (!sMap) {
          sMap = new Map();
          pSubs.set(mode, sMap);
        }
        sMap.set(sub.id, subW);

        if (form.petLevel != null && Number.isFinite(form.petLevel) && form.petLevel > 0) {
          let lvls = petLevels.get(pid);
          if (!lvls) {
            lvls = [];
            petLevels.set(pid, lvls);
          }
          lvls.push({ value: Math.round(form.petLevel), weight: subW });
        }
      }

      // Hero & Collection tracking
      for (const pick of form.heroes) {
        const hid = pick.hid;
        if (!hid) continue;
        const heroMeta = heroById.get(hid);
        const heroName = heroMeta ? displayHeroName(heroMeta) : (pick.name ?? `Hero #${hid}`);

        heroTotalUses.set(hid, (heroTotalUses.get(hid) ?? 0) + 1);
        let hModes = heroModeUses.get(hid);
        if (!hModes) {
          hModes = new Map();
          heroModeUses.set(hid, hModes);
        }
        hModes.set(mode, (hModes.get(mode) ?? 0) + 1);

        let hSubs = heroSubWeights.get(hid);
        if (!hSubs) {
          hSubs = new Map();
          heroSubWeights.set(hid, hSubs);
        }
        let sMap = hSubs.get(mode);
        if (!sMap) {
          sMap = new Map();
          hSubs.set(mode, sMap);
        }
        sMap.set(sub.id, subW);

        if (pick.inv) {
          if (pick.inv.si != null) {
            let arr = heroSis.get(hid);
            if (!arr) { arr = []; heroSis.set(hid, arr); }
            arr.push({ value: pick.inv.si, weight: subW });
          }
          if (pick.inv.furn != null) {
            let arr = heroFurns.get(hid);
            if (!arr) { arr = []; heroFurns.set(hid, arr); }
            arr.push({ value: pick.inv.furn, weight: subW });
          }
          if (pick.inv.eng != null) {
            let arr = heroEngs.get(hid);
            if (!arr) { arr = []; heroEngs.set(hid, arr); }
            arr.push({ value: pick.inv.eng, weight: subW });
          }
        }

        if (pick.collection) {
          const snap = pick.collection;
          const cat = (snap.catalogId != null ? catalogById.get(snap.catalogId) : undefined)
            ?? (snap.name ? catalogByName.get(snap.name.trim().toLowerCase()) : undefined);
          if (cat) {
            totalCollectionAssignments += 1;

            // Level
            let level = 0;
            if (snap.recommendation?.level && snap.recommendation.level > 0) {
              level = snap.recommendation.level;
            } else if (snap.nodes?.length) {
              const skillNodes = snap.nodes.filter((n) => n.stat === 'skill_level').length;
              level = 1 + skillNodes;
            }

            // Stats
            const stats: CollectionNodeStat[] = [];
            if (snap.recommendation) {
              for (const s of [...(snap.recommendation.attackStats ?? []), ...(snap.recommendation.defenseStats ?? [])]) {
                const norm = normalizeStatKey(s);
                if (norm && !stats.includes(norm)) stats.push(norm);
              }
            }
            if (stats.length === 0 && snap.nodes?.length) {
              for (const n of snap.nodes) {
                const norm = normalizeStatKey(n.stat);
                if (norm && norm !== 'skill_level' && !stats.includes(norm)) stats.push(norm);
              }
            }

            // Hero top collection counter (recency-weighted) + per-collection stat nodes
            const heroCollLabel = level > 0 ? `${cat.name} Lv.${level}` : cat.name;
            let hcMap = heroCollWeights.get(hid);
            if (!hcMap) { hcMap = new Map(); heroCollWeights.set(hid, hcMap); }
            hcMap.set(heroCollLabel, (hcMap.get(heroCollLabel) ?? 0) + subW);

            if (stats.length > 0) {
              let hcnMap = heroCollNodeWeights.get(hid);
              if (!hcnMap) { hcnMap = new Map(); heroCollNodeWeights.set(hid, hcnMap); }
              let nodeMap = hcnMap.get(heroCollLabel);
              if (!nodeMap) { nodeMap = new Map(); hcnMap.set(heroCollLabel, nodeMap); }
              for (const s of stats) {
                const lbl = collectionNodeLabel(s);
                nodeMap.set(lbl, (nodeMap.get(lbl) ?? 0) + subW);
              }
            }

            // Collection group total
            let ct = collTotals.get(cat.id);
            if (!ct) {
              ct = {
                catalogId: cat.id,
                collectionName: cat.name,
                collectionClass: cat.class,
                totalUses: 0,
                crUses: 0,
                ncUses: 0,
                tsUses: 0,
                rawWeight: 0,
              };
              collTotals.set(cat.id, ct);
            }
            ct.totalUses += 1;
            ct.rawWeight += subW;
            if (mode === 'cursed-realm') ct.crUses += 1;
            else if (mode === 'nightmare-corridor') ct.ncUses += 1;
            else if (mode === 'treasure-scramble') ct.tsUses += 1;

            const nodesToCredit: readonly (CollectionNodeStat | null)[] = stats.length > 0 ? stats : [null];
            for (const stat of nodesToCredit) {
              const nodeLabel = stat ? collectionNodeLabel(stat) : '(Any / Unspecified)';
              const bKey = `${cat.id}|${level}|${stat ?? '__any__'}`;
              let acc = buildAccs.get(bKey);
              if (!acc) {
                acc = {
                  catalogId: cat.id,
                  collectionName: cat.name,
                  collectionClass: cat.class,
                  level,
                  nodeStat: stat,
                  nodeLabel,
                  uses: 0,
                  crUses: 0,
                  ncUses: 0,
                  tsUses: 0,
                  rawWeight: 0,
                  crWeight: 0,
                  ncWeight: 0,
                  tsWeight: 0,
                  heroes: new Map(),
                };
                buildAccs.set(bKey, acc);
              }
              acc.uses += 1;
              acc.rawWeight += subW;
              if (mode === 'cursed-realm') {
                acc.crUses += 1;
                acc.crWeight += subW;
              } else if (mode === 'nightmare-corridor') {
                acc.ncUses += 1;
                acc.ncWeight += subW;
              } else if (mode === 'treasure-scramble') {
                acc.tsUses += 1;
                acc.tsWeight += subW;
              }
              acc.heroes.set(heroName, (acc.heroes.get(heroName) ?? 0) + subW);
            }
          }
        }
      }
    }
  }

  const sumWeights = (m: Map<number, number> | undefined): number => {
    if (!m) return 0;
    let sum = 0;
    for (const w of m.values()) sum += w;
    return sum;
  };

  const crWeightTotal = modeWeightTotals['cursed-realm'] ?? 0;
  const ncWeightTotal = modeWeightTotals['nightmare-corridor'] ?? 0;
  const tsWeightTotal = modeWeightTotals['treasure-scramble'] ?? 0;
  const avgSubWeight = coreSubmissions.length > 0 && totalSubWeight > 0 ? totalSubWeight / coreSubmissions.length : 1;
  const avgCrWeight = (submissionsByMode['cursed-realm'] ?? 0) > 0 && crWeightTotal > 0 ? crWeightTotal / submissionsByMode['cursed-realm'] : 1;
  const avgNcWeight = (submissionsByMode['nightmare-corridor'] ?? 0) > 0 && ncWeightTotal > 0 ? ncWeightTotal / submissionsByMode['nightmare-corridor'] : 1;
  const avgTsWeight = (submissionsByMode['treasure-scramble'] ?? 0) > 0 && tsWeightTotal > 0 ? tsWeightTotal / submissionsByMode['treasure-scramble'] : 1;

  // Build Hero entries
  const heroEntries: HeroTierEntry[] = [];
  for (const [hid, totalUses] of heroTotalUses.entries()) {
    const heroMeta = heroById.get(hid);
    if (!heroMeta) continue;
    const hSubs = heroSubWeights.get(hid);
    const hModes = heroModeUses.get(hid);

    const crRate = crWeightTotal > 0 ? (sumWeights(hSubs?.get('cursed-realm')) / crWeightTotal) * 100 : 0;
    const ncRate = ncWeightTotal > 0 ? (sumWeights(hSubs?.get('nightmare-corridor')) / ncWeightTotal) * 100 : 0;
    const tsRate = tsWeightTotal > 0 ? (sumWeights(hSubs?.get('treasure-scramble')) / tsWeightTotal) * 100 : 0;

    const crPct = Math.round(crRate);
    const ncPct = Math.round(ncRate);
    const tsPct = Math.round(tsRate);

    const coreRates = [crRate, ncRate, tsRate];
    const activeCoreModes = CORE_MODES.filter((m) => (submissionsByMode[m] ?? 0) > 0).length || 1;
    const baseScore = coreRates.reduce((a, b) => a + b, 0) / activeCoreModes;
    const modesAbove10 = coreRates.filter((r) => r >= 10).length;
    const breadthBonus = modesAbove10 >= 3 ? 8 : modesAbove10 === 2 ? 4 : 0;
    const crUses = hModes?.get('cursed-realm') ?? 0;
    const ncUses = hModes?.get('nightmare-corridor') ?? 0;
    const tsUses = hModes?.get('treasure-scramble') ?? 0;
    const overallScore = round1(baseScore + breadthBonus);

    const sis = heroSis.get(hid) ?? [];
    const furns = heroFurns.get(hid) ?? [];
    const engs = heroEngs.get(hid) ?? [];

    let recInvestment: Investment | null = null;
    let recInvestLabel = '—';
    let recInvestDetail = '—';
    let maxInvestLabel: string | null = null;
    let si40Pct = 0;
    let e60Pct = 0;

    if (sis.length > 0 || furns.length > 0 || engs.length > 0) {
      const si = sis.length > 0 ? snapToTier(weightedPercentile(sis, 0.65) ?? 0, SI_TIERS) : 0;
      const furn = furns.length > 0 ? snapToTier(weightedPercentile(furns, 0.65) ?? 0, FURN_TIERS) : 0;
      const eng = engs.length > 0 ? snapToTier(weightedPercentile(engs, 0.65) ?? 0, ENG_TIERS) : 0;
      recInvestment = { si, furn, eng };
      recInvestLabel = formatInvestment(recInvestment);
      const maxSi = sis.length > 0 ? Math.max(...sis.map((s) => s.value)) : 0;
      const maxFurn = furns.length > 0 ? Math.max(...furns.map((f) => f.value)) : 0;
      const maxEng = engs.length > 0 ? Math.max(...engs.map((e) => e.value)) : 0;
      maxInvestLabel = formatInvestment({ si: maxSi, furn: maxFurn, eng: maxEng });
      si40Pct = weightedPctAtLeast(sis, 40);
      e60Pct = weightedPctAtLeast(engs, 60);
      const notes: string[] = [];
      if (si < 40 && si40Pct >= 25) notes.push(`SI40 ${si40Pct}%`);
      if (eng < 60 && e60Pct >= 25) notes.push(`E60 ${e60Pct}%`);
      recInvestDetail = notes.length > 0 ? `${recInvestLabel} (${notes.join(', ')})` : recInvestLabel;
    }

    let topCollection: string | null = null;
    const hcMap = heroCollWeights.get(hid);
    if (hcMap && hcMap.size > 0) {
      let bestLabel = '';
      let bestWeight = -1;
      for (const [lbl, w] of hcMap.entries()) {
        if (w > bestWeight) {
          bestWeight = w;
          bestLabel = lbl;
        }
      }
      if (bestLabel) {
        const nodeMap = heroCollNodeWeights.get(hid)?.get(bestLabel);
        if (nodeMap && nodeMap.size > 0) {
          const sortedNodes = [...nodeMap.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
          const maxNodeW = sortedNodes[0][1];
          const topNodes = sortedNodes
            .filter(([, w]) => w >= maxNodeW * 0.25)
            .slice(0, 3)
            .map(([lbl]) => lbl);
          topCollection = topNodes.length > 0 ? `${bestLabel} (${topNodes.join(', ')})` : bestLabel;
        } else {
          topCollection = bestLabel;
        }
      }
    }

    heroEntries.push({
      heroId: hid,
      name: displayHeroName(heroMeta),
      faction: heroMeta.faction ?? 'Unknown',
      heroClass: heroMeta.class ?? 'Unknown',
      iconUrl: heroMeta.iconUrl ?? null,
      overallScore,
      crPct,
      ncPct,
      tsPct,
      totalUses,
      crUses,
      ncUses,
      tsUses,
      recInvestment,
      recAscension: recommendedAscensionFor(recInvestment),
      recInvestLabel,
      recInvestDetail,
      maxInvestLabel,
      si40Pct,
      e60Pct,
      topCollection,
    });
  }
  heroEntries.sort((a, b) => b.overallScore - a.overallScore || b.totalUses - a.totalUses || a.name.localeCompare(b.name));

  // Build Pet entries
  const petEntries: PetTierEntry[] = [];
  for (const [pid, totalUses] of petTotalUses.entries()) {
    const petMeta = petById.get(pid);
    if (!petMeta) continue;
    const pSubs = petSubWeights.get(pid);
    const pModes = petModeUses.get(pid);

    const crRate = crWeightTotal > 0 ? (sumWeights(pSubs?.get('cursed-realm')) / crWeightTotal) * 100 : 0;
    const ncRate = ncWeightTotal > 0 ? (sumWeights(pSubs?.get('nightmare-corridor')) / ncWeightTotal) * 100 : 0;
    const tsRate = tsWeightTotal > 0 ? (sumWeights(pSubs?.get('treasure-scramble')) / tsWeightTotal) * 100 : 0;

    const crPct = Math.round(crRate);
    const ncPct = Math.round(ncRate);
    const tsPct = Math.round(tsRate);

    const coreRates = [crRate, ncRate, tsRate];
    const activeCoreModes = CORE_MODES.filter((m) => (submissionsByMode[m] ?? 0) > 0).length || 1;
    const overallScore = round1(coreRates.reduce((a, b) => a + b, 0) / activeCoreModes);

    const lvls = petLevels.get(pid) ?? [];
    let recLevel = 18;
    let pct27Plus = 0;
    let pct36 = 0;
    let recLevelLabel = 'Lv. 18';

    if (lvls.length > 0) {
      recLevel = snapToTier(weightedPercentile(lvls, 0.65) ?? 18, PET_LEVEL_TIERS);
      pct27Plus = weightedPctAtLeast(lvls, 27);
      pct36 = weightedPctAtLeast(lvls, 36);
      const extras: string[] = [];
      if (recLevel < 27 && pct27Plus >= 25) extras.push(`27+: ${pct27Plus}%`);
      if (recLevel < 36 && pct36 >= 15) extras.push(`36: ${pct36}%`);
      recLevelLabel = extras.length > 0 ? `Lv. ${recLevel} (${extras.join(', ')})` : `Lv. ${recLevel}`;
    }

    petEntries.push({
      petId: pid,
      name: petMeta.name,
      kind: petMeta.kind,
      iconUrl: petMeta.iconUrl ?? petIconUrl(petMeta.id),
      overallScore,
      crPct,
      ncPct,
      tsPct,
      totalUses,
      crUses: pModes?.get('cursed-realm') ?? 0,
      ncUses: pModes?.get('nightmare-corridor') ?? 0,
      tsUses: pModes?.get('treasure-scramble') ?? 0,
      recLevel,
      recLevelLabel,
      recordedLevels: lvls.length,
      pct27Plus,
      pct36,
    });
  }
  petEntries.sort((a, b) => b.overallScore - a.overallScore || b.totalUses - a.totalUses || a.name.localeCompare(b.name));

  // Build specific Collection -> Level -> Node entries
  const collectionBuilds: CollectionBuildTierEntry[] = [];
  for (const [key, acc] of buildAccs.entries()) {
    if (acc.level <= 0 || !acc.nodeStat) continue;
    const topHeroes = [...acc.heroes.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 4)
      .map(([name]) => name);
    collectionBuilds.push({
      key,
      catalogId: acc.catalogId,
      collectionName: acc.collectionName,
      collectionClass: acc.collectionClass,
      level: acc.level,
      nodeStat: acc.nodeStat,
      nodeLabel: acc.nodeLabel,
      uses: acc.uses,
      crUses: acc.crUses,
      ncUses: acc.ncUses,
      tsUses: acc.tsUses,
      weightedUses: round1(acc.rawWeight / avgSubWeight),
      crWeighted: round1(acc.crWeight / avgCrWeight),
      ncWeighted: round1(acc.ncWeight / avgNcWeight),
      tsWeighted: round1(acc.tsWeight / avgTsWeight),
      topHeroes,
    });
  }
  collectionBuilds.sort((a, b) =>
    b.weightedUses - a.weightedUses
    || b.uses - a.uses
    || a.collectionName.localeCompare(b.collectionName)
    || b.level - a.level
    || a.nodeLabel.localeCompare(b.nodeLabel),
  );

  // Build hierarchical Collection -> Level -> Node groups
  const collectionGroups: CollectionGroupEntry[] = [...collTotals.values()]
    .sort((a, b) => b.rawWeight - a.rawWeight || b.totalUses - a.totalUses || a.collectionName.localeCompare(b.collectionName))
    .map((ct) => {
      const levelsMap = new Map<number, CollectionNodeRow[]>();
      for (const acc of buildAccs.values()) {
        if (acc.catalogId !== ct.catalogId) continue;
        const topHeroes = [...acc.heroes.entries()]
          .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
          .slice(0, 4)
          .map(([name]) => name);
        const list = levelsMap.get(acc.level) ?? [];
        list.push({
          nodeStat: acc.nodeStat,
          nodeLabel: acc.nodeLabel,
          uses: acc.uses,
          crUses: acc.crUses,
          ncUses: acc.ncUses,
          tsUses: acc.tsUses,
          topHeroes,
        });
        levelsMap.set(acc.level, list);
      }

      const levels: CollectionLevelGroup[] = [...levelsMap.entries()]
        .sort((a, b) => {
          if (a[0] === 0) return 1;
          if (b[0] === 0) return -1;
          return b[0] - a[0];
        })
        .map(([level, nodes]) => {
          const sortedNodes = [...nodes].sort((a, b) => {
            if (a.nodeStat === null && b.nodeStat !== null) return 1;
            if (b.nodeStat === null && a.nodeStat !== null) return -1;
            return b.uses - a.uses || a.nodeLabel.localeCompare(b.nodeLabel);
          });
          return {
            level,
            levelLabel: level > 0 ? `Lv. ${level}` : 'Any Lv',
            totalUses: sortedNodes.reduce((sum, n) => sum + n.uses, 0),
            nodes: sortedNodes,
          };
        });

      return {
        catalogId: ct.catalogId,
        collectionName: ct.collectionName,
        collectionClass: ct.collectionClass,
        totalUses: ct.totalUses,
        crUses: ct.crUses,
        ncUses: ct.ncUses,
        tsUses: ct.tsUses,
        levels,
      };
    });

  return {
    fingerprint: computeTierListFingerprint(coreSubmissions),
    computedAt: Date.now(),
    meta: {
      totalSubmissions: coreSubmissions.length,
      totalMainFormations,
      totalCollectionAssignments,
      submissionsByMode,
    },
    heroes: heroEntries,
    pets: petEntries,
    collectionBuilds,
    collectionGroups,
  };
}

export function heroScoreForMode(hero: HeroTierEntry, mode: TierListModeFilter): number {
  if (mode === 'cursed-realm') return hero.crPct;
  if (mode === 'nightmare-corridor') return hero.ncPct;
  if (mode === 'treasure-scramble') return hero.tsPct;
  return hero.overallScore;
}

export function petScoreForMode(pet: PetTierEntry, mode: TierListModeFilter): number {
  if (mode === 'cursed-realm') return pet.crPct;
  if (mode === 'nightmare-corridor') return pet.ncPct;
  if (mode === 'treasure-scramble') return pet.tsPct;
  return pet.overallScore;
}

export function collectionUsesForMode(build: CollectionBuildTierEntry, mode: TierListModeFilter): number {
  if (mode === 'cursed-realm') return build.crUses;
  if (mode === 'nightmare-corridor') return build.ncUses;
  if (mode === 'treasure-scramble') return build.tsUses;
  return build.uses;
}

export function groupHeroesByTier(
  heroes: readonly HeroTierEntry[],
  mode: TierListModeFilter,
): readonly TierBucket<HeroTierEntry>[] {
  const defs: readonly { rank: TierRank; subtitle: string; min: number }[] = mode === 'overall'
    ? [
        { rank: 'S+', subtitle: 'Universal Core', min: 70 },
        { rank: 'S', subtitle: 'Core Meta', min: 45 },
        { rank: 'A', subtitle: 'Strong Staples', min: 25 },
        { rank: 'B', subtitle: 'Specialists', min: 12 },
        { rank: 'C', subtitle: 'Niche / Rotating', min: 4 },
        { rank: 'D', subtitle: 'Budget / Situational', min: 0 },
      ]
    : [
        { rank: 'S+', subtitle: 'Must-Have', min: 80 },
        { rank: 'S', subtitle: 'Core Meta', min: 50 },
        { rank: 'A', subtitle: 'Strong Staples', min: 25 },
        { rank: 'B', subtitle: 'Situational', min: 10 },
        { rank: 'C', subtitle: 'Niche', min: 3 },
        { rank: 'D', subtitle: 'Rare', min: 0.01 },
      ];

  const sorted = [...heroes]
    .filter((h) => mode === 'overall' || heroScoreForMode(h, mode) > 0)
    .sort((a, b) => heroScoreForMode(b, mode) - heroScoreForMode(a, mode) || b.totalUses - a.totalUses || a.name.localeCompare(b.name));

  const buckets = new Map<TierRank, HeroTierEntry[]>();
  for (const d of defs) buckets.set(d.rank, []);

  for (const h of sorted) {
    const score = heroScoreForMode(h, mode);
    const tier = defs.find((d) => score >= d.min) ?? defs[defs.length - 1];
    buckets.get(tier.rank)!.push(h);
  }

  return defs
    .map((d) => ({ rank: d.rank, subtitle: d.subtitle, items: buckets.get(d.rank)! }))
    .filter((b) => b.items.length > 0);
}

export function groupPetsByTier(
  pets: readonly PetTierEntry[],
  mode: TierListModeFilter,
): readonly TierBucket<PetTierEntry>[] {
  const defs: readonly { rank: TierRank; subtitle: string; min: number }[] = mode === 'overall'
    ? [
        { rank: 'S+', subtitle: 'Top Priority', min: 55 },
        { rank: 'S', subtitle: 'Core Meta', min: 30 },
        { rank: 'A', subtitle: 'Strong Staples', min: 10 },
        { rank: 'B', subtitle: 'Niche', min: 0 },
      ]
    : [
        { rank: 'S+', subtitle: 'Top Priority', min: 75 },
        { rank: 'S', subtitle: 'Core Meta', min: 45 },
        { rank: 'A', subtitle: 'Strong Staples', min: 15 },
        { rank: 'B', subtitle: 'Niche', min: 0.01 },
      ];

  const sorted = [...pets]
    .filter((p) => mode === 'overall' || petScoreForMode(p, mode) > 0)
    .sort((a, b) => petScoreForMode(b, mode) - petScoreForMode(a, mode) || b.totalUses - a.totalUses || a.name.localeCompare(b.name));

  const buckets = new Map<TierRank, PetTierEntry[]>();
  for (const d of defs) buckets.set(d.rank, []);

  for (const p of sorted) {
    const score = petScoreForMode(p, mode);
    const tier = defs.find((d) => score >= d.min) ?? defs[defs.length - 1];
    buckets.get(tier.rank)!.push(p);
  }

  return defs
    .map((d) => ({ rank: d.rank, subtitle: d.subtitle, items: buckets.get(d.rank)! }))
    .filter((b) => b.items.length > 0);
}

export function collectionWeightedScoreForMode(build: CollectionBuildTierEntry, mode: TierListModeFilter): number {
  if (mode === 'cursed-realm') return build.crWeighted ?? build.crUses;
  if (mode === 'nightmare-corridor') return build.ncWeighted ?? build.ncUses;
  if (mode === 'treasure-scramble') return build.tsWeighted ?? build.tsUses;
  return build.weightedUses ?? build.uses;
}

export function groupCollectionBuildsByTier(
  builds: readonly CollectionBuildTierEntry[],
  mode: TierListModeFilter,
): readonly TierBucket<CollectionBuildTierEntry>[] {
  const defs: readonly { rank: TierRank; subtitle: string; min: number }[] = mode === 'overall'
    ? [
        { rank: 'S+', subtitle: 'Priority Builds', min: 60 },
        { rank: 'S', subtitle: 'Core Meta', min: 30 },
        { rank: 'A', subtitle: 'Strong Staples', min: 15 },
        { rank: 'B', subtitle: 'Situational', min: 5 },
        { rank: 'C', subtitle: 'Niche', min: 2 },
      ]
    : [
        { rank: 'S+', subtitle: 'Priority Builds', min: 40 },
        { rank: 'S', subtitle: 'Core Meta', min: 20 },
        { rank: 'A', subtitle: 'Strong Staples', min: 8 },
        { rank: 'B', subtitle: 'Situational', min: 3 },
        { rank: 'C', subtitle: 'Niche', min: 1 },
      ];

  const minRawUses = mode === 'overall' ? 2 : 1;
  const sorted = [...builds]
    .filter((b) => collectionUsesForMode(b, mode) >= minRawUses)
    .sort((a, b) =>
      collectionWeightedScoreForMode(b, mode) - collectionWeightedScoreForMode(a, mode)
      || collectionUsesForMode(b, mode) - collectionUsesForMode(a, mode)
      || a.collectionName.localeCompare(b.collectionName)
      || b.level - a.level,
    );

  const buckets = new Map<TierRank, CollectionBuildTierEntry[]>();
  for (const d of defs) buckets.set(d.rank, []);

  for (const b of sorted) {
    const score = collectionWeightedScoreForMode(b, mode);
    const tier = defs.find((d) => score >= d.min) ?? defs[defs.length - 1];
    buckets.get(tier.rank)!.push(b);
  }

  return defs
    .map((d) => ({ rank: d.rank, subtitle: d.subtitle, items: buckets.get(d.rank)! }))
    .filter((b) => b.items.length > 0);
}
