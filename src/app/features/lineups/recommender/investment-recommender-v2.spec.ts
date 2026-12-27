import { COLLECTION_CATALOG } from '../collection-catalog';
import { CollectionInventoryItem, Hero, HeroPick, MODES, RosterEntry, Submission } from '../models';
import {
  computeInvestmentCostFactor,
  computeInvestmentRecommendationsV2,
  recommendSi40Strategy,
} from './investment-recommender-v2';

function makeHero(id: number, name: string): Hero {
  return {
    id,
    name,
    faction: 'Lightbearer',
    class: 'Support',
    isAwakened: false,
  };
}

function makePick(hid: number, pos: number, si: number, furn: number, eng: number): HeroPick {
  return {
    pos,
    hid,
    inv: { si, furn, eng },
    ascension: 'ascended_1',
    merc: false,
    collection: null,
  };
}

describe('investment-recommender-v2 cost model', () => {
  const ncMode = MODES.find((m) => m.slug === 'nightmare-corridor')!;

  it('orders upgrade costs realistically: SI30/9F < E60 < SI40 across strategies', () => {
    const si30 = computeInvestmentCostFactor('standard-4f', 'invest', { si: 20, furn: 9, eng: 30 }, { si: 30, furn: 9, eng: 30 });
    const furn9 = computeInvestmentCostFactor('standard-4f', 'invest', { si: 30, furn: 3, eng: 30 }, { si: 30, furn: 9, eng: 30 });
    const e30 = computeInvestmentCostFactor('standard-4f', 'invest', { si: 30, furn: 9, eng: 0 }, { si: 30, furn: 9, eng: 30 });
    const e60 = computeInvestmentCostFactor('standard-4f', 'invest', { si: 30, furn: 9, eng: 30 }, { si: 30, furn: 9, eng: 60 });
    const si40Red = computeInvestmentCostFactor('standard-4f', 'invest', { si: 30, furn: 9, eng: 60 }, { si: 40, furn: 9, eng: 60 }, 'red-focus');
    const si40Balanced = computeInvestmentCostFactor('standard-4f', 'invest', { si: 30, furn: 9, eng: 60 }, { si: 40, furn: 9, eng: 60 }, 'balanced');
    const si40Mid = computeInvestmentCostFactor('standard-4f', 'invest', { si: 30, furn: 9, eng: 60 }, { si: 40, furn: 9, eng: 60 }, 'split-405-300');
    const si40MidEpic = computeInvestmentCostFactor('standard-4f', 'invest', { si: 30, furn: 9, eng: 60 }, { si: 40, furn: 9, eng: 60 }, 'split-305-380');
    const si40Epic = computeInvestmentCostFactor('standard-4f', 'invest', { si: 30, furn: 9, eng: 60 }, { si: 40, furn: 9, eng: 60 }, 'epic-focus');

    expect(e30).toBeLessThan(si30);
    expect(furn9).toBeLessThan(e60);
    expect(si30).toBeLessThan(e60);
    expect(e60).toBeLessThan(si40Red);
    expect(si40Red).toBeLessThan(si40Balanced);
    expect(si40Balanced).toBeLessThan(si40Mid);
    expect(si40Mid).toBeLessThan(si40MidEpic);
    expect(si40MidEpic).toBeLessThan(si40Epic);
  });

  it('weights the back-loaded SI35->40 levels heavier than SI30->35', () => {
    const firstHalf = computeInvestmentCostFactor('standard-4f', 'invest', { si: 30, furn: 9, eng: 30 }, { si: 35, furn: 9, eng: 30 }, 'balanced');
    const secondHalf = computeInvestmentCostFactor('standard-4f', 'invest', { si: 35, furn: 9, eng: 30 }, { si: 40, furn: 9, eng: 30 }, 'balanced');
    expect(secondHalf).toBeGreaterThan(firstHalf);
  });

  it('ranks core SI30+9F upgrades ahead of equal-usage E60/SI40 pushes and responds to si40Strategy', () => {
    const heroes: Hero[] = [
      makeHero(1, 'CoreSI30'),
      makeHero(2, 'LuxuryE60'),
      makeHero(3, 'LuxurySI40'),
    ];

    const submissions: Submission[] = [
      {
        id: 100,
        mode: 'nightmare-corridor',
        target: 'Boss Cycle',
        by: 'tester',
        notes: '',
        heroLevel: null,
        days: 1,
        up: 20,
        result: {},
        forms: [
          {
            key: 'B1',
            label: 'B1',
            beast: '',
            petId: null,
            petLevel: null,
            timeSeconds: null,
            heroes: [
              makePick(1, 0, 30, 9, 30),
              makePick(2, 1, 30, 9, 60),
              makePick(3, 2, 40, 9, 60),
            ],
          },
        ],
      },
    ];

    const roster: Record<string, RosterEntry> = {
      1: { ascension: 'ascended_1', inv: '203e30', si: 20, furn: 3, eng: 30 },
      2: { ascension: 'ascended_1', inv: '309e30', si: 30, furn: 9, eng: 30 },
      3: { ascension: 'ascended_1', inv: '309e60', si: 30, furn: 9, eng: 60 },
    };

    const baseInput = {
      selectedModeSlugs: ['nightmare-corridor'],
      modes: [ncMode],
      submissions,
      roster,
      petRoster: {},
      collections: [],
      collectionCatalog: [],
      heroes,
      pets: [],
    };

    const balanced = computeInvestmentRecommendationsV2({ ...baseInput, si40Strategy: 'balanced' });
    const epicFocus = computeInvestmentRecommendationsV2({ ...baseInput, si40Strategy: 'epic-focus' });
    const redFocus = computeInvestmentRecommendationsV2({ ...baseInput, si40Strategy: 'red-focus' });

    const scoreOf = (res: typeof balanced, id: number): number =>
      res.overallHeroes.find((h) => h.heroId === id)?.score ?? 0;

    // Equal usage: SI30+9F > E60 > SI40 under balanced strategy.
    expect(scoreOf(balanced, 1)).toBeGreaterThan(scoreOf(balanced, 2));
    expect(scoreOf(balanced, 2)).toBeGreaterThan(scoreOf(balanced, 3));

    // SI40 score rises as strategy becomes more aggressive with Reds; SI30 score is unaffected.
    expect(scoreOf(epicFocus, 3)).toBeLessThan(scoreOf(balanced, 3));
    expect(scoreOf(balanced, 3)).toBeLessThan(scoreOf(redFocus, 3));
    expect(scoreOf(epicFocus, 1)).toBe(scoreOf(redFocus, 1));
  });

  it('recommends an SI40 split based on remaining owned meta SI30s', () => {
    expect(recommendSi40Strategy(12, 5).strategy).toBe('epic-focus');
    expect(recommendSi40Strategy(7, 5).strategy).toBe('split-305-380');
    expect(recommendSi40Strategy(4, 5).strategy).toBe('split-405-300');
    expect(recommendSi40Strategy(2, 5).strategy).toBe('balanced');
    expect(recommendSi40Strategy(0, 5).strategy).toBe('red-focus');
  });

  it('treats 1 owned matching collection as covering up to 8 concurrent heroes in a run', () => {
    const bladeCatalog = COLLECTION_CATALOG.find((c) => c.class === 'Ranger')!;
    const bladeTarget = {
      catalogId: bladeCatalog.id,
      name: bladeCatalog.name,
      class: bladeCatalog.class,
      nodes: [],
      recommendation: { level: 1, attackStats: ['cda' as const], defenseStats: [] },
    };

    const ownedBlade: CollectionInventoryItem = {
      id: 'owned-blade',
      catalogId: bladeCatalog.id,
      name: `${bladeCatalog.name} CDA`,
      class: bladeCatalog.class,
      nodes: [
        { slotIndex: 0, stat: 'cda', tier: 'mythic' },
        { slotIndex: 1, stat: 'cda', tier: 'mythic' },
        { slotIndex: 2, stat: 'cda', tier: 'mythic' },
      ],
    };

    const heroes: Hero[] = Array.from({ length: 3 }, (_, i) => makeHero(i + 1, `Ranger ${i + 1}`));
    const submissions: Submission[] = [
      {
        id: 200,
        mode: 'nightmare-corridor',
        target: 'Boss Cycle',
        by: 'tester',
        notes: '',
        heroLevel: null,
        days: 1,
        up: 20,
        result: {},
        forms: [
          {
            key: 'B1',
            label: 'B1',
            beast: '',
            petId: null,
            petLevel: null,
            timeSeconds: null,
            heroes: heroes.map((h, idx) => ({
              ...makePick(h.id, idx, 30, 9, 60),
              collection: bladeTarget,
            })),
          },
        ],
      },
    ];

    const withoutOwned = computeInvestmentRecommendationsV2({
      selectedModeSlugs: ['nightmare-corridor'],
      modes: [ncMode],
      submissions,
      roster: {},
      petRoster: {},
      collections: [],
      collectionCatalog: COLLECTION_CATALOG,
      heroes,
      pets: [],
    });
    expect(withoutOwned.collections.some((c) => c.catalogId === bladeCatalog.id)).toBeTrue();

    const withOneOwned = computeInvestmentRecommendationsV2({
      selectedModeSlugs: ['nightmare-corridor'],
      modes: [ncMode],
      submissions,
      roster: {},
      petRoster: {},
      collections: [ownedBlade],
      collectionCatalog: COLLECTION_CATALOG,
      heroes,
      pets: [],
    });
    // 1 owned copy covers up to 8 heroes in a run, so 3 concurrent slots must not trigger a craft rec.
    expect(withOneOwned.collections.some((c) => c.catalogId === bladeCatalog.id)).toBeFalse();
  });

  it('uses data-driven stepped progression for pets (recommends observed Lv.21 before Lv.27)', () => {
    const hero = makeHero(1, 'HeroA');
    const pet = { id: 6029, name: 'Twinlum Spirit', kind: 'standard' as const };
    const makeSub = (id: number, petLevel: number): Submission => ({
      id,
      mode: 'nightmare-corridor',
      target: 'Boss Cycle',
      by: 'tester',
      notes: '',
      heroLevel: null,
      days: 1,
      up: 20,
      result: {},
      forms: [
        {
          key: 'B1',
          label: 'B1',
          beast: pet.name,
          petId: pet.id,
          petLevel,
          timeSeconds: null,
          heroes: [makePick(1, 0, 30, 9, 60)],
        },
      ],
    });
    // 2 submissions at Lv.21 and 3 at Lv.27 -> 60th percentile consensus is Lv.27,
    // but Lv.21 is a real observed cluster with much better bait ROI from Lv.18.
    const submissions = [makeSub(1, 21), makeSub(2, 21), makeSub(3, 27), makeSub(4, 27), makeSub(5, 27)];
    const roster = { 1: { ascension: 'ascended_1' as const, inv: '309e60', si: 30, furn: 9, eng: 60 } };

    const at18 = computeInvestmentRecommendationsV2({
      selectedModeSlugs: ['nightmare-corridor'],
      modes: [ncMode],
      submissions,
      roster,
      petRoster: { [pet.id]: { level: 18 } },
      collections: [],
      collectionCatalog: [],
      heroes: [hero],
      pets: [pet],
    });
    const steps18 = at18.pets.filter((p) => p.petId === pet.id);
    expect(steps18.length).toBe(2);
    expect(steps18[0].ownedLevel).toBe(18);
    expect(steps18[0].targetLevel).toBe(21);
    expect(steps18[1].ownedLevel).toBe(21);
    expect(steps18[1].targetLevel).toBe(27);
    expect(steps18[0].score).toBeGreaterThan(steps18[1].score);

    const at21 = computeInvestmentRecommendationsV2({
      selectedModeSlugs: ['nightmare-corridor'],
      modes: [ncMode],
      submissions,
      roster,
      petRoster: { [pet.id]: { level: 21 } },
      collections: [],
      collectionCatalog: [],
      heroes: [hero],
      pets: [pet],
    });
    const steps21 = at21.pets.filter((p) => p.petId === pet.id);
    expect(steps21.length).toBe(1);
    expect(steps21[0].ownedLevel).toBe(21);
    expect(steps21[0].targetLevel).toBe(27);
  });

  it('imputes null pet levels from mode consensus and down-weights whale screenshot levels (>30)', () => {
    const hero = makeHero(1, 'HeroA');
    const pony = { id: 6027, name: 'Nightfall Pegasus', kind: 'awakened' as const };
    const sheep = { id: 6029, name: 'Twinlum Spirit', kind: 'awakened' as const };
    const makeSub = (id: number, pet: typeof pony, petLevel: number | null, days = 2): Submission => ({
      id,
      mode: 'nightmare-corridor',
      target: 'Boss Cycle',
      by: 'tester',
      notes: '',
      heroLevel: null,
      days,
      up: 20,
      result: {},
      forms: [
        {
          key: 'B1',
          label: 'B1',
          beast: pet.name,
          petId: pet.id,
          petLevel,
          timeSeconds: null,
          heroes: [makePick(1, 0, 30, 9, 60)],
        },
      ],
    });

    // Pony has 2 explicit Lv.27 observations + 4 recent null-level guides (should impute to Lv.27).
    // Sheep has 3 explicit Lv.21 observations + 1 old whale Lv.36 screenshot (should stay Lv.21, not jump to Lv.36).
    const submissions = [
      makeSub(1, pony, 27, 10),
      makeSub(2, pony, 27, 12),
      makeSub(3, pony, null, 1),
      makeSub(4, pony, null, 2),
      makeSub(5, pony, null, 3),
      makeSub(6, pony, null, 4),
      makeSub(7, sheep, 21, 5),
      makeSub(8, sheep, 21, 6),
      makeSub(9, sheep, 21, 7),
      makeSub(10, sheep, 36, 15),
    ];
    const roster = { 1: { ascension: 'ascended_1' as const, inv: '309e60', si: 30, furn: 9, eng: 60 } };

    const res = computeInvestmentRecommendationsV2({
      selectedModeSlugs: ['nightmare-corridor'],
      modes: [ncMode],
      submissions,
      roster,
      petRoster: { [pony.id]: { level: 18 }, [sheep.id]: { level: 18 } },
      collections: [],
      collectionCatalog: [],
      heroes: [hero],
      pets: [pony, sheep],
    });

    const ponyRec = res.pets.find((p) => p.petId === pony.id);
    const sheepSteps = res.pets.filter((p) => p.petId === sheep.id);
    expect(ponyRec).toBeDefined();
    expect(ponyRec!.targetLevel).toBe(27);
    expect(ponyRec!.completeCount).toBe(6); // 2 explicit + 4 imputed null guides
    expect(sheepSteps.length).toBe(1);
    expect(sheepSteps[0].targetLevel).toBe(21);
  });

  it('scopes collection stat imputation by mode so TS HP stats do not overwrite NC F.ATK builds', () => {
    const hero = makeHero(1, 'TankHero');
    const watchCatalog = { id: 3, class: 'Tank' as const, codeName: 'timeg', name: 'Timeline Watch' };
    const tsMode = { ...ncMode, slug: 'treasure-scramble', name: 'Treasure Scramble', targets: ['Frost'] };

    const makeSub = (id: number, mode: string, stats: readonly string[]): Submission => ({
      id,
      mode,
      target: mode === 'treasure-scramble' ? 'Frost' : 'Boss Cycle',
      by: 'tester',
      notes: '',
      heroLevel: null,
      days: 1,
      up: 20,
      result: {},
      forms: [
        {
          key: 'B1',
          label: 'B1',
          beast: '',
          petId: null,
          petLevel: null,
          timeSeconds: null,
          heroes: [
            {
              ...makePick(1, 0, 30, 9, 60),
              collection: {
                catalogId: watchCatalog.id,
                name: watchCatalog.name,
                class: 'Tank',
                nodes: stats.map((st, idx) => ({ slotIndex: idx, tier: 'mythic' as const, stat: st as never })),
              },
            },
          ],
        },
      ],
    });

    // 4 TS guides with explicit HP, 1 NC guide with explicit F.ATK, and 2 stat-less NC guides.
    // Mode-scoped imputation should impute the stat-less NC guides as F.ATK (not HP).
    const submissions = [
      makeSub(1, 'treasure-scramble', ['hp']),
      makeSub(2, 'treasure-scramble', ['hp']),
      makeSub(3, 'treasure-scramble', ['hp']),
      makeSub(4, 'treasure-scramble', ['hp']),
      makeSub(5, 'nightmare-corridor', ['full_atk']),
      makeSub(6, 'nightmare-corridor', []),
      makeSub(7, 'nightmare-corridor', []),
    ];
    const roster = { 1: { ascension: 'ascended_1' as const, inv: '309e60', si: 30, furn: 9, eng: 60 } };

    const res = computeInvestmentRecommendationsV2({
      selectedModeSlugs: ['nightmare-corridor'],
      modes: [ncMode, tsMode],
      submissions,
      roster,
      petRoster: {},
      collections: [],
      collectionCatalog: [watchCatalog],
      heroes: [hero],
      pets: [],
    });

    expect(res.collections.length).toBe(1);
    expect(res.collections[0].desiredStats).toEqual(['full_atk']);
    expect(res.collections[0].demandCount).toBe(3);
  });

  it('uses data-driven stepped progression for heroes (recommends observed 309e60 before 409e60)', () => {
    const hero = makeHero(1, 'HeroStep');
    const makeSub = (id: number, si: number, furn: number, eng: number): Submission => ({
      id,
      mode: 'nightmare-corridor',
      target: 'Boss Cycle',
      by: 'tester',
      notes: '',
      heroLevel: null,
      days: 1,
      up: 20,
      result: {},
      forms: [
        {
          key: `B${id}`,
          label: `B${id}`,
          beast: '',
          petId: null,
          petLevel: null,
          timeSeconds: null,
          heroes: [makePick(1, 0, si, furn, eng)],
        },
      ],
    });
    // 2 distinct slots at 309e60 and 3 distinct slots at 409e60 -> consensus is 409e60,
    // so from 203e30 the queue emits 203e30->309e60 first, then 309e60->409e60.
    const submissions = [
      makeSub(1, 30, 9, 60),
      makeSub(2, 30, 9, 60),
      makeSub(3, 40, 9, 60),
      makeSub(4, 40, 9, 60),
      makeSub(5, 40, 9, 60),
    ];

    const at203e30 = computeInvestmentRecommendationsV2({
      selectedModeSlugs: ['nightmare-corridor'],
      modes: [ncMode],
      submissions,
      roster: { 1: { ascension: 'ascended_1', inv: '203e30', si: 20, furn: 3, eng: 30 } },
      petRoster: {},
      collections: [],
      collectionCatalog: [],
      heroes: [hero],
      pets: [],
    });
    const heroSteps = at203e30.overallHeroes.filter((h) => h.heroId === 1);
    expect(heroSteps.length).toBe(2);
    expect(heroSteps[0].ownedInv).toEqual({ si: 20, furn: 3, eng: 30 });
    expect(heroSteps[0].targetInv).toEqual({ si: 30, furn: 9, eng: 60 });
    expect(heroSteps[0].completeCount).toBe(2);
    expect(heroSteps[1].ownedInv).toEqual({ si: 30, furn: 9, eng: 60 });
    expect(heroSteps[1].targetInv).toEqual({ si: 40, furn: 9, eng: 60 });
    expect(heroSteps[1].completeCount).toBe(3);
    expect(heroSteps[0].score).toBeGreaterThan(heroSteps[1].score);

    const at309e60 = computeInvestmentRecommendationsV2({
      selectedModeSlugs: ['nightmare-corridor'],
      modes: [ncMode],
      submissions,
      roster: { 1: { ascension: 'ascended_1', inv: '309e60', si: 30, furn: 9, eng: 60 } },
      petRoster: {},
      collections: [],
      collectionCatalog: [],
      heroes: [hero],
      pets: [],
    });
    const nextSteps = at309e60.overallHeroes.filter((h) => h.heroId === 1);
    expect(nextSteps.length).toBe(1);
    expect(nextSteps[0].ownedInv).toEqual({ si: 30, furn: 9, eng: 60 });
    expect(nextSteps[0].targetInv).toEqual({ si: 40, furn: 9, eng: 60 });
  });

  it('equalizes total weight per boss event so guide volume does not flood NC rankings', () => {
    const heroFlooded = makeHero(1, 'FloodedBossHero');
    const heroNewBoss = makeHero(2, 'NewBossHero');
    const makeBossSub = (id: number, bossKey: string, hid: number): Submission => ({
      id,
      mode: 'nightmare-corridor',
      target: 'Boss Cycle',
      by: 'tester',
      notes: '',
      heroLevel: null,
      days: 1,
      up: 20,
      result: {},
      forms: [
        {
          key: bossKey,
          label: bossKey,
          beast: '',
          petId: null,
          petLevel: null,
          timeSeconds: null,
          heroes: [makePick(hid, 0, 30, 9, 60)],
        },
      ],
    });
    // Boss A has 4 submissions, Boss B has 1 submission -> both bosses should carry equal total weight.
    const submissions = [
      makeBossSub(1, 'boss-a', 1),
      makeBossSub(2, 'boss-a', 1),
      makeBossSub(3, 'boss-a', 1),
      makeBossSub(4, 'boss-a', 1),
      makeBossSub(5, 'boss-b', 2),
    ];
    const res = computeInvestmentRecommendationsV2({
      selectedModeSlugs: ['nightmare-corridor'],
      modes: [ncMode],
      submissions,
      roster: {},
      petRoster: {},
      collections: [],
      collectionCatalog: [],
      heroes: [heroFlooded, heroNewBoss],
      pets: [],
    });
    const sA = res.overallHeroes.find((h) => h.heroId === 1)!.score;
    const sB = res.overallHeroes.find((h) => h.heroId === 2)!.score;
    expect(Math.abs(sA - sB)).toBeLessThan(0.05);
  });
});
