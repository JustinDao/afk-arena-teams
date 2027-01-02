import { COLLECTION_CATALOG } from '../collection-catalog';
import {
  Hero,
  MODES,
  ModeConfig,
  Pet,
  RosterEntry,
  Submission,
} from '../models';
import { computeInvestmentRecommendationsV2 } from './investment-recommender-v2';
import { recommendLineupForMode, recommendLineupOptionsForMode } from './lineup-recommender';
import { buildInvestmentModel } from './meta-model';

describe('Recommender V2 consensus modeling', () => {
  const ncMode = MODES.find((m) => m.slug === 'nightmare-corridor')!;

  const heroes: Hero[] = [
    { id: 1, name: 'Hero 1', faction: 'Lightbearer', class: 'Support' },
    { id: 2, name: 'Hero 2', faction: 'Wilder', class: 'Mage' },
    { id: 3, name: 'Hero 3', faction: 'Celestial', class: 'Ranger' },
    { id: 4, name: 'Hero 4', faction: 'Hypogean', class: 'Warrior' },
    { id: 5, name: 'Hero 5', faction: 'Graveborn', class: 'Tank' },
  ];

  const pets: Pet[] = [
    { id: 1, name: 'Seal', kind: 'standard' },
  ];

  it('imputes missing hero investments in an uninvested submission from other lineups', () => {
    const customNcMode: ModeConfig = {
      ...ncMode,
      targetFormations: {
        'Soulchain Knight': [{ key: 'boss-1', label: 'Boss 1' }],
      },
    };

    // Submission 701 in NC has NO recorded investments (inv: null, bare Ascended).
    const uninvestedNc: Submission = {
      id: 701,
      mode: 'nightmare-corridor',
      target: 'Soulchain Knight',
      up: 20,
      days: 1,
      result: {},
      notes: '',
      by: 'alice',
      heroLevel: null,
      forms: [
        {
          key: 'boss-1',
          label: 'Boss 1',
          beast: 'Seal',
          petId: 1,
          petLevel: 18,
          timeSeconds: 10,
          heroes: [1, 2, 3, 4, 5].map((hid, pos) => ({
            pos,
            hid,
            name: `Hero ${hid}`,
            inv: null,
            ascension: 'ascended',
            merc: false,
            collection: null,
          })),
        },
      ],
    };

    // Other submissions in CR record actual investments for Hero 1..5 (309e60).
    const investedCr: Submission = {
      id: 702,
      mode: 'cursed-realm',
      target: 'Kane',
      up: 15,
      days: 2,
      result: { damage: 50_000_000_000 },
      notes: '',
      by: 'bob',
      heroLevel: null,
      forms: [
        {
          key: 'boss',
          label: 'Boss',
          beast: 'Seal',
          petId: 1,
          petLevel: 18,
          timeSeconds: null,
          heroes: [1, 2, 3, 4, 5].map((hid, pos) => ({
            pos,
            hid,
            name: `Hero ${hid}`,
            inv: { si: 30, furn: 9, eng: 60 },
            ascension: 'ascended_1',
            merc: false,
            collection: null,
          })),
        },
      ],
    };

    const roster: Record<string, RosterEntry> = {
      1: { inv: '203e0', ascension: 'ascended', si: 20, furn: 3, eng: 0 },
      2: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
      3: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
      4: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
      5: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
    };

    const rec = recommendLineupForMode({
      mode: customNcMode,
      target: 'Soulchain Knight',
      strictInvestment: false,
      allowMerc: false,
      submissions: [uninvestedNc, investedCr],
      roster,
      petRoster: { 1: { level: 18 } },
      collections: [],
      collectionCatalog: COLLECTION_CATALOG,
      heroes,
      pets,
    });

    const hero1Slot = rec.teams[0].heroes[0];
    // Even though #701 omitted investments, Hero 1's target investment is imputed as 309e60 from CR!
    expect(hero1Slot.investmentTarget.source).toBe('global');
    expect(hero1Slot.investmentTarget.inv).toEqual({ si: 30, furn: 9, eng: 60 });
    expect(hero1Slot.status).toBe('under');
    expect(hero1Slot.missingBreakpoints).toContain('SI30');
    expect(hero1Slot.missingBreakpoints).toContain('9F');
    expect(hero1Slot.missingBreakpoints).toContain('E60');
  });

  it('uses weighted consensus breakpoints so a single whale outlier does not skew target investments', () => {
    const makeSub = (id: number, up: number, si: number, furn: number, eng: number): Submission => ({
      id,
      mode: 'cursed-realm',
      target: 'Kane',
      up,
      days: 1,
      result: { damage: 40_000_000_000 },
      notes: '',
      by: `user-${id}`,
      heroLevel: null,
      forms: [
        {
          key: 'boss',
          label: 'Boss',
          beast: 'Seal',
          petId: 1,
          petLevel: 18,
          timeSeconds: null,
          heroes: [
            { pos: 0, hid: 1, name: 'Hero 1', inv: { si, furn, eng }, ascension: 'ascended_1', merc: false, collection: null },
          ],
        },
      ],
    });

    const submissions = [
      makeSub(1, 20, 30, 9, 60),
      makeSub(2, 18, 30, 9, 60),
      makeSub(3, 15, 30, 9, 30),
      // One whale submission with higher upvotes at 50/36/e100
      makeSub(4, 30, 50, 36, 100),
    ];

    const model = buildInvestmentModel(submissions);
    const resolved = model.resolveForHero(1, 'cursed-realm');

    // Consensus (60th percentile) stays at 30/9/60 instead of jumping to the whale outlier 50/36/e100.
    expect(resolved.inv).toEqual({ si: 30, furn: 9, eng: 60 });
    expect(resolved.minViableInv).toEqual({ si: 30, furn: 9, eng: 60 });
  });

  it('ranks missing and under-invested heroes, pets, and collections in V2 investment recommendations', () => {
    const sub: Submission = {
      id: 801,
      mode: 'cursed-realm',
      target: 'Kane',
      up: 25,
      days: 1,
      result: { damage: 60_000_000_000 },
      notes: '',
      by: 'alice',
      heroLevel: null,
      forms: [
        {
          key: 'boss',
          label: 'Boss',
          beast: 'Seal',
          petId: 1,
          petLevel: 18,
          timeSeconds: null,
          heroes: [
            {
              pos: 0,
              hid: 1,
              name: 'Hero 1',
              inv: { si: 30, furn: 9, eng: 60 },
              ascension: 'ascended_1',
              merc: false,
              collection: {
                catalogId: 9,
                name: "Trader's Vault",
                class: 'Support',
                nodes: [],
                recommendation: { level: 2, attackStats: ['full_atk'], defenseStats: [] },
              },
            },
            {
              pos: 1,
              hid: 2,
              name: 'Hero 2',
              inv: { si: 30, furn: 9, eng: 60 },
              ascension: 'ascended_1',
              merc: false,
              collection: null,
            },
          ],
        },
      ],
    };

    const result = computeInvestmentRecommendationsV2({
      selectedModeSlugs: ['cursed-realm'],
      modes: MODES,
      submissions: [sub],
      roster: {
        // Hero 1 is owned but under-invested; Hero 2 is missing.
        1: { inv: '203e0', ascension: 'ascended', si: 20, furn: 3, eng: 0 },
      },
      petRoster: { 1: { level: 12 } },
      collections: [],
      collectionCatalog: COLLECTION_CATALOG,
      heroes,
      pets,
    });

    expect(result.overallHeroes.length).toBe(2);
    expect(result.overallHeroes.some((h) => h.heroId === 1 && h.kind === 'invest')).toBeTrue();
    expect(result.overallHeroes.some((h) => h.heroId === 2 && h.kind === 'build')).toBeTrue();
    expect(result.pets.length).toBe(1);
    expect(result.pets[0].targetLevel).toBe(18);
    expect(result.collections.length).toBe(1);
    expect(result.collections[0].catalogId).toBe(9);
  });

  it('weights collection recasting higher when an owned exact-level copy is 1 slot away (2/3 Mythic) vs 2 slots away (1/3 Mythic)', () => {
    const sub: Submission = {
      id: 802,
      mode: 'cursed-realm',
      target: 'Kane',
      up: 20,
      days: 1,
      result: { damage: 50_000_000_000 },
      notes: '',
      by: 'alice',
      heroLevel: null,
      forms: [
        {
          key: 'boss',
          label: 'Boss',
          beast: 'Seal',
          petId: 1,
          petLevel: 18,
          timeSeconds: null,
          heroes: [
            {
              pos: 0,
              hid: 2,
              name: 'Hero 2',
              inv: { si: 30, furn: 9, eng: 60 },
              ascension: 'ascended_1',
              merc: false,
              collection: {
                catalogId: 14,
                name: "Stormwrath's Lull",
                class: 'Mage',
                nodes: [],
                recommendation: { level: 1, attackStats: ['erosion'], defenseStats: [] },
              },
            },
            {
              pos: 1,
              hid: 3,
              name: 'Hero 3',
              inv: { si: 30, furn: 9, eng: 60 },
              ascension: 'ascended_1',
              merc: false,
              collection: {
                catalogId: 13,
                name: 'Shadowflow Blade',
                class: 'Ranger',
                nodes: [],
                recommendation: { level: 1, attackStats: ['atk'], defenseStats: [] },
              },
            },
          ],
        },
      ],
    };

    const result = computeInvestmentRecommendationsV2({
      selectedModeSlugs: ['cursed-realm'],
      modes: MODES,
      submissions: [sub],
      roster: {
        2: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
        3: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
      },
      petRoster: { 1: { level: 18 } },
      collections: [
        // 2/3 Mythic Erosion -> 1 slot away (strong recast candidate!)
        {
          id: 'storm-2m',
          catalogId: 14,
          name: 'Storm 2M Erosion',
          class: 'Mage',
          nodes: [
            { slotIndex: 0, stat: 'erosion', tier: 'mythic' },
            { slotIndex: 1, stat: 'erosion', tier: 'mythic' },
            { slotIndex: 2, stat: 'erosion', tier: 'legendary' },
          ],
        },
        // 1/3 Mythic ATK -> 2 slots away (weaker recast candidate)
        {
          id: 'blade-1m',
          catalogId: 13,
          name: 'Blade 1M ATK',
          class: 'Ranger',
          nodes: [
            { slotIndex: 0, stat: 'atk', tier: 'mythic' },
            { slotIndex: 1, stat: 'hp', tier: 'legendary' },
            { slotIndex: 2, stat: 'def', tier: 'elite' },
          ],
        },
      ],
      collectionCatalog: COLLECTION_CATALOG,
      heroes,
      pets,
    });

    expect(result.collections.length).toBe(2);
    // Storm (2/3 Mythic, 1 slot away) must outrank Blade (1/3 Mythic, 2 slots away).
    expect(result.collections[0].catalogId).toBe(14);
    expect(result.collections[0].action).toBe('recast');
    expect(result.collections[0].recastCandidate?.slotsRemaining).toBe(1);
    expect(result.collections[0].recastCandidate?.estimatedElixirs).toBe(400);
    expect(result.collections[0].score).toBeGreaterThan(result.collections[1].score);
  });

  it('infers investment and collection for a sub-only hero from the replaced same-class peer', () => {
    const crMode = MODES.find((m) => m.slug === 'cursed-realm')!;
    const extendedHeroes: Hero[] = [
      ...heroes,
      { id: 6, name: 'Nyla', faction: 'Draconis', class: 'Support' },
    ];
    const sub: Submission = {
      id: 901,
      mode: 'cursed-realm',
      target: 'Burning Brute',
      up: 20,
      days: 1,
      result: { damage: 52_000_000_000 },
      notes: '',
      by: 'guide',
      heroLevel: null,
      forms: [
        {
          key: 'sg1',
          label: 'SG1',
          beast: 'Fox',
          petId: 1,
          petLevel: 18,
          timeSeconds: null,
          damage: 52_000_000_000,
          heroes: [
            {
              pos: 0,
              hid: 1,
              name: 'Hero 1',
              inv: { si: 30, furn: 9, eng: 60 },
              ascension: 'ascended_1',
              merc: false,
              collection: {
                catalogId: 9,
                name: "Trader's Vault",
                class: 'Support',
                nodes: [],
                recommendation: { level: 2, attackStats: ['full_atk'], defenseStats: [] },
              },
            },
            { pos: 1, hid: 2, name: 'Hero 2', inv: { si: 30, furn: 9, eng: 60 }, ascension: 'ascended_1', merc: false, collection: null },
            { pos: 2, hid: 3, name: 'Hero 3', inv: { si: 30, furn: 9, eng: 60 }, ascension: 'ascended_1', merc: false, collection: null },
            { pos: 3, hid: 4, name: 'Hero 4', inv: { si: 30, furn: 9, eng: 60 }, ascension: 'ascended_1', merc: false, collection: null },
            { pos: 4, hid: 5, name: 'Hero 5', inv: { si: 30, furn: 9, eng: 60 }, ascension: 'ascended_1', merc: false, collection: null },
          ],
        },
      ],
      substituteForms: [
        {
          key: 'sg1-sub',
          parentSlotKey: 'sg1',
          isSubstitute: true,
          label: 'SG1',
          beast: 'Fox',
          petId: 1,
          petLevel: 18,
          timeSeconds: null,
          damage: 33_000_000_000,
          heroes: [
            // Nyla (id 6, Support) replaces Hero 1 (id 1, Support) with no recorded inv or collection.
            { pos: 0, hid: 6, name: 'Nyla', inv: null, ascension: null, merc: false, collection: null },
            { pos: 1, hid: 2, name: 'Hero 2', inv: null, ascension: null, merc: false, collection: null },
            { pos: 2, hid: 3, name: 'Hero 3', inv: null, ascension: null, merc: false, collection: null },
            { pos: 3, hid: 4, name: 'Hero 4', inv: null, ascension: null, merc: false, collection: null },
            { pos: 4, hid: 5, name: 'Hero 5', inv: null, ascension: null, merc: false, collection: null },
          ],
        },
      ],
    };

    const rec = recommendLineupForMode({
      mode: crMode,
      target: 'Burning Brute',
      strictInvestment: false,
      allowMerc: false,
      submissions: [sub],
      roster: {
        // User owns Nyla + 2,3,4,5 (does NOT own Hero 1), so the recommender picks the Nyla sub team.
        2: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
        3: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
        4: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
        5: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
        6: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
      },
      petRoster: { 1: { level: 18 } },
      collections: [],
      collectionCatalog: COLLECTION_CATALOG,
      heroes: extendedHeroes,
      pets,
    });

    const nylaSlot = rec.teams[0]?.heroes.find((h) => h.pick.hid === 6);
    expect(nylaSlot).toBeDefined();
    expect(nylaSlot?.investmentTarget.source).toBe('sub');
    expect(nylaSlot?.investmentTarget.sourceDetail).toBe('Hero 1');
    expect(nylaSlot?.investmentTarget.inv).toEqual({ si: 30, furn: 9, eng: 60 });
    expect(nylaSlot?.collectionSource).toBe('sub');
    expect(nylaSlot?.collectionSourceDetail).toBe('Hero 1');
    expect(nylaSlot?.collectionAssignment.target?.catalogId).toBe(9);
  });

  it('falls back to same-class consensus when a hero has no direct or sub-peer observations', () => {
    const crMode = MODES.find((m) => m.slug === 'cursed-realm')!;
    const extendedHeroes: Hero[] = [
      ...heroes,
      { id: 7, name: 'Rare Support', faction: 'Wilder', class: 'Support' },
    ];
    const subWithSupportData: Submission = {
      id: 902,
      mode: 'cursed-realm',
      target: 'Kane',
      up: 20,
      days: 1,
      result: { damage: 40_000_000_000 },
      notes: '',
      by: 'guide',
      heroLevel: null,
      forms: [
        {
          key: 'sg1',
          label: 'SG1',
          beast: 'Fox',
          petId: 1,
          petLevel: 18,
          timeSeconds: null,
          heroes: [
            {
              pos: 0,
              hid: 1,
              name: 'Hero 1',
              inv: { si: 30, furn: 9, eng: 30 },
              ascension: 'ascended_1',
              merc: false,
              collection: {
                catalogId: 9,
                name: "Trader's Vault",
                class: 'Support',
                nodes: [],
                recommendation: { level: 2, attackStats: ['full_atk'], defenseStats: [] },
              },
            },
          ],
        },
      ],
    };
    const subWithRareSupport: Submission = {
      id: 903,
      mode: 'cursed-realm',
      target: 'Burning Brute',
      up: 10,
      days: 1,
      result: { damage: 30_000_000_000 },
      notes: '',
      by: 'guide',
      heroLevel: null,
      forms: [
        {
          key: 'sg1',
          label: 'SG1',
          beast: 'Fox',
          petId: 1,
          petLevel: 18,
          timeSeconds: null,
          heroes: [
            { pos: 0, hid: 7, name: 'Rare Support', inv: null, ascension: null, merc: false, collection: null },
          ],
        },
      ],
    };

    const rec = recommendLineupForMode({
      mode: crMode,
      target: 'Burning Brute',
      strictInvestment: false,
      allowMerc: false,
      submissions: [subWithSupportData, subWithRareSupport],
      roster: {
        7: { inv: '309e30', ascension: 'ascended_1', si: 30, furn: 9, eng: 30 },
      },
      petRoster: { 1: { level: 18 } },
      collections: [],
      collectionCatalog: COLLECTION_CATALOG,
      heroes: extendedHeroes,
      pets,
    });

    const slot = rec.teams[0]?.heroes[0];
    expect(slot?.investmentTarget.source).toBe('class');
    expect(slot?.investmentTarget.inv).toEqual({ si: 30, furn: 9, eng: 30 });
    expect(slot?.collectionSource).toBe('class');
    expect(slot?.collectionAssignment.target?.catalogId).toBe(9);
  });

  it('infers SP for multi-Awakened comps with missing spHeroId from pairwise guide history and skips 50/50 ties', () => {
    const crMode: ModeConfig = MODES.find((m) => m.slug === 'cursed-realm')!;
    const awakenedHeroes: Hero[] = [
      { id: 101, name: 'Hybris', faction: 'Hypogean', class: 'Warrior', isAwakened: true },
      { id: 102, name: 'Estrilda', faction: 'Lightbearer', class: 'Tank', isAwakened: true },
      { id: 103, name: 'Envydiel', faction: 'Hypogean', class: 'Ranger', isAwakened: true },
      { id: 104, name: 'Laios', faction: 'Dimensional', class: 'Warrior', isAwakened: false },
    ];
    const pets: Pet[] = [{ id: 1, name: 'Treatspector', kind: 'standard' }];

    const makeSub = (id: number, target: string, hids: number[], spHeroId: number | null): Submission => ({
      id,
      mode: 'cursed-realm',
      target,
      up: 20,
      days: 1,
      result: { damage: 47_000_000_000 },
      notes: '',
      by: 'guide',
      heroLevel: null,
      forms: [
        {
          key: 'sg3',
          label: 'SG3',
          beast: 'Treatspector',
          petId: 1,
          petLevel: 18,
          timeSeconds: null,
          spHeroId,
          heroes: hids.map((hid, pos) => ({
            pos,
            hid,
            name: awakenedHeroes.find((h) => h.id === hid)!.name,
            inv: { si: 30, furn: 9, eng: 60 },
            ascension: 'ascended_1',
            merc: false,
            collection: null,
          })),
        },
      ],
    });

    // Two Dune guides explicitly pick Hybris over Estrilda; Kane guide omits spHeroId.
    const submissions = [
      makeSub(1, 'Dune', [101, 102, 104], 101),
      makeSub(2, 'Dune', [101, 102, 104], 101),
      makeSub(3, 'Kane', [101, 102, 104], null),
    ];

    const rec = recommendLineupForMode({
      mode: crMode,
      target: 'Kane',
      strictInvestment: false,
      allowMerc: false,
      submissions,
      roster: {
        101: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
        102: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
        104: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
      },
      petRoster: { 1: { level: 18 } },
      collections: [],
      collectionCatalog: COLLECTION_CATALOG,
      heroes: awakenedHeroes,
      pets,
    });

    expect(rec.teams[0]?.formation.spHeroId).toBe(101);
    expect(rec.teams[0]?.spInferred).toBeTrue();
    expect(rec.teams[0]?.spInferredReason).toContain('Hybris');

    // A 1-1 tie between Hybris and Envydiel should NOT guess an SP.
    const tiedSubs = [
      makeSub(10, 'Dune', [101, 103, 104], 101),
      makeSub(11, 'Dune', [101, 103, 104], 103),
      makeSub(12, 'Kane', [101, 103, 104], null),
    ];
    const recTied = recommendLineupForMode({
      mode: crMode,
      target: 'Kane',
      strictInvestment: false,
      allowMerc: false,
      submissions: tiedSubs,
      roster: {
        101: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
        103: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
        104: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
      },
      petRoster: { 1: { level: 18 } },
      collections: [],
      collectionCatalog: COLLECTION_CATALOG,
      heroes: awakenedHeroes,
      pets,
    });
    expect(recTied.teams[0]?.formation.spHeroId).toBeNull();
    expect(recTied.teams[0]?.spInferred).toBeUndefined();
  });

  it('prefers keeping complete ready teams intact over spreading missing heroes across partial teams in TS', () => {
    const tsMode: ModeConfig = {
      ...MODES[0],
      slug: 'treasure-scramble',
      name: 'Treasure Scramble',
      targets: ['Fountain'],
      variable: { min: 2, max: 7, default: 2 },
      uniqueAcross: true,
    };
    const poolHeroes: Hero[] = Array.from({ length: 12 }, (_, i) => ({
      id: 201 + i,
      name: `Hero ${i + 1}`,
      faction: 'Celestial',
      class: 'Warrior',
      isAwakened: false,
    }));
    const pets: Pet[] = [
      { id: 1, name: 'Pet 1', kind: 'standard' },
      { id: 2, name: 'Pet 2', kind: 'standard' },
    ];
    const makeForm = (key: string, petId: number, hids: number[]) => ({
      key,
      label: key,
      beast: `Pet ${petId}`,
      petId,
      petLevel: 18,
      timeSeconds: null,
      heroes: hids.map((hid, pos) => ({
        pos,
        hid,
        name: `Hero ${hid - 200}`,
        inv: { si: 30, furn: 9, eng: 60 },
        ascension: 'ascended_1' as const,
        merc: false,
        collection: null,
      })),
    });

    // User owns Heroes 201..208 (missing 209..212).
    // Set A (slightly older): Team 1 = [201..205] (0 missing, READY), Team 2 = [206,207,208,209,210] (2 missing) -> 1/2 ready, 2 missing total.
    // Set B (newer/higher up): Team 1 = [201..204,209] (1 missing), Team 2 = [205..208,210] (1 missing) -> 0/2 ready, 2 missing total.
    const subA: Submission = {
      id: 501,
      mode: 'treasure-scramble',
      target: 'Fountain',
      up: 10,
      days: 10,
      result: {},
      notes: '',
      by: 'a',
      heroLevel: null,
      forms: [
        makeForm('t1', 1, [201, 202, 203, 204, 205]),
        makeForm('t2', 2, [206, 207, 208, 209, 210]),
      ],
    };
    const subB: Submission = {
      id: 502,
      mode: 'treasure-scramble',
      target: 'Fountain',
      up: 40,
      days: 1,
      result: {},
      notes: '',
      by: 'b',
      heroLevel: null,
      forms: [
        makeForm('t1', 1, [201, 202, 203, 204, 209]),
        makeForm('t2', 2, [205, 206, 207, 208, 210]),
      ],
    };

    const roster: Record<string, RosterEntry> = {};
    for (let id = 201; id <= 208; id++) {
      roster[id] = { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 };
    }

    const rec = recommendLineupForMode({
      mode: tsMode,
      target: 'Fountain',
      teamCount: 2,
      strictInvestment: false,
      allowMerc: false,
      submissions: [subA, subB],
      roster,
      petRoster: { 1: { level: 18 }, 2: { level: 18 } },
      collections: [],
      collectionCatalog: COLLECTION_CATALOG,
      heroes: poolHeroes,
      pets,
    });

    expect(rec.readyTeamCount).toBe(1);
    expect(rec.teams.some((t) => t.missingHeroIds.length === 0)).toBeTrue();
  });

  it('falls back to skill-profile similarity for missing heroes with no swap history (only suggesting meta-viable owned heroes)', () => {
    const tsMode: ModeConfig = {
      ...MODES[0],
      slug: 'treasure-scramble',
      name: 'Treasure Scramble',
      targets: ['Fountain'],
      variable: { min: 1, max: 7, default: 1 },
      uniqueAcross: true,
    };
    // Hestia (#262) has skill-similar match Theowyn (Awakened) (#258, sim=0.662) in HERO_SKILL_SIMILARITY.
    const testHeroes: Hero[] = [
      { id: 262, name: 'Hestia', faction: 'Dimensional', class: 'Support', isAwakened: false },
      { id: 258, name: 'Theowyn (Awakened)', faction: 'Graveborn', class: 'Support', isAwakened: true },
      { id: 901, name: 'Ally 1', faction: 'Celestial', class: 'Warrior', isAwakened: false },
      { id: 902, name: 'Ally 2', faction: 'Celestial', class: 'Tank', isAwakened: false },
      { id: 903, name: 'Ally 3', faction: 'Celestial', class: 'Mage', isAwakened: false },
      { id: 904, name: 'Ally 4', faction: 'Celestial', class: 'Ranger', isAwakened: false },
      { id: 905, name: 'Other 1', faction: 'Lightbearer', class: 'Tank', isAwakened: false },
      { id: 906, name: 'Other 2', faction: 'Lightbearer', class: 'Mage', isAwakened: false },
      { id: 907, name: 'Other 3', faction: 'Lightbearer', class: 'Ranger', isAwakened: false },
      { id: 908, name: 'Other 4', faction: 'Lightbearer', class: 'Warrior', isAwakened: false },
    ];
    const pets: Pet[] = [{ id: 1, name: 'Pet 1', kind: 'standard' }];
    const mkForm = (key: string, hids: number[]) => ({
      key,
      label: key,
      beast: 'Pet 1',
      petId: 1,
      petLevel: 18,
      timeSeconds: null,
      heroes: hids.map((hid, pos) => ({
        pos,
        hid,
        name: testHeroes.find((h) => h.id === hid)!.name,
        inv: { si: 30, furn: 9, eng: 60 },
        ascension: 'ascended_1' as const,
        merc: false,
        collection: null,
      })),
    });

    // Target comp uses Hestia (#262, unowned). Two unrelated TS comps use Theowyn (#258) so she passes mode-viability (>=2 uses).
    const submissions: Submission[] = [
      { id: 601, mode: 'treasure-scramble', target: 'Fountain', up: 20, days: 1, result: {}, notes: '', by: 'a', heroLevel: null, forms: [mkForm('t1', [262, 901, 902, 903, 904])] },
      { id: 602, mode: 'treasure-scramble', target: 'Frost', up: 10, days: 2, result: {}, notes: '', by: 'b', heroLevel: null, forms: [mkForm('t1', [258, 905, 906, 907, 908])] },
      { id: 603, mode: 'treasure-scramble', target: 'Forest', up: 10, days: 3, result: {}, notes: '', by: 'c', heroLevel: null, forms: [mkForm('t1', [258, 905, 906, 907, 908])] },
    ];

    const roster: Record<string, RosterEntry> = {
      258: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
      901: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
      902: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
      903: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
      904: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
    };

    const rec = recommendLineupForMode({
      mode: tsMode,
      target: 'Fountain',
      teamCount: 1,
      strictInvestment: false,
      allowMerc: false,
      submissions,
      roster,
      petRoster: { 1: { level: 18 } },
      collections: [],
      collectionCatalog: COLLECTION_CATALOG,
      heroes: testHeroes,
      pets,
    });

    const hestiaSlot = rec.teams[0]?.heroes.find((h) => h.pick.hid === 262);
    expect(hestiaSlot?.suggestedSubstitutes.length).toBeGreaterThan(0);
    expect(hestiaSlot?.suggestedSubstitutes[0]?.heroId).toBe(258);
    expect(hestiaSlot?.suggestedSubstitutes[0]?.reason).toContain('similar kit');
  });

  it('prefers a built Ascended Tier 4 skill-similarity sub over an unbuilt Epic candidate with slightly higher raw similarity', () => {
    const tsMode: ModeConfig = {
      ...MODES[0],
      slug: 'treasure-scramble',
      name: 'Treasure Scramble',
      targets: ['Fountain'],
      variable: { min: 1, max: 7, default: 1 },
      uniqueAcross: true,
    };
    // For Hestia (#262), Solise (#143) has higher raw sim (0.771) than Theowyn (Awakened) (#258, 0.708).
    const testHeroes: Hero[] = [
      { id: 262, name: 'Hestia', faction: 'Dimensional', class: 'Support', isAwakened: false },
      { id: 143, name: 'Solise (Awakened)', faction: 'Wilder', class: 'Support', isAwakened: true },
      { id: 258, name: 'Theowyn (Awakened)', faction: 'Graveborn', class: 'Support', isAwakened: true },
      { id: 901, name: 'Ally 1', faction: 'Celestial', class: 'Warrior', isAwakened: false },
      { id: 902, name: 'Ally 2', faction: 'Celestial', class: 'Tank', isAwakened: false },
      { id: 903, name: 'Ally 3', faction: 'Celestial', class: 'Mage', isAwakened: false },
      { id: 904, name: 'Ally 4', faction: 'Celestial', class: 'Ranger', isAwakened: false },
      { id: 905, name: 'Other 1', faction: 'Lightbearer', class: 'Tank', isAwakened: false },
      { id: 906, name: 'Other 2', faction: 'Lightbearer', class: 'Mage', isAwakened: false },
      { id: 907, name: 'Other 3', faction: 'Lightbearer', class: 'Ranger', isAwakened: false },
      { id: 908, name: 'Other 4', faction: 'Lightbearer', class: 'Warrior', isAwakened: false },
    ];
    const pets: Pet[] = [{ id: 1, name: 'Pet 1', kind: 'standard' }];
    const mkForm = (key: string, hids: number[]) => ({
      key,
      label: key,
      beast: 'Pet 1',
      petId: 1,
      petLevel: 18,
      timeSeconds: null,
      heroes: hids.map((hid, pos) => ({
        pos,
        hid,
        name: testHeroes.find((h) => h.id === hid)!.name,
        inv: { si: 30, furn: 9, eng: 60 },
        ascension: 'ascended_1' as const,
        merc: false,
        collection: null,
      })),
    });

    const submissions: Submission[] = [
      { id: 701, mode: 'treasure-scramble', target: 'Fountain', up: 20, days: 1, result: {}, notes: '', by: 'a', heroLevel: null, forms: [mkForm('t1', [262, 901, 902, 903, 904])] },
      { id: 702, mode: 'treasure-scramble', target: 'Frost', up: 10, days: 2, result: {}, notes: '', by: 'b', heroLevel: null, forms: [mkForm('t1', [143, 905, 906, 907, 908])] },
      { id: 703, mode: 'treasure-scramble', target: 'Forest', up: 10, days: 3, result: {}, notes: '', by: 'c', heroLevel: null, forms: [mkForm('t1', [143, 905, 906, 907, 908])] },
      { id: 704, mode: 'treasure-scramble', target: 'Frost', up: 10, days: 2, result: {}, notes: '', by: 'd', heroLevel: null, forms: [mkForm('t1', [258, 905, 906, 907, 908])] },
      { id: 705, mode: 'treasure-scramble', target: 'Forest', up: 10, days: 3, result: {}, notes: '', by: 'e', heroLevel: null, forms: [mkForm('t1', [258, 905, 906, 907, 908])] },
    ];

    const roster: Record<string, RosterEntry> = {
      143: { inv: '', ascension: 'epic', si: null, furn: null, eng: null },
      258: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
      901: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
      902: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
      903: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
      904: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
    };

    const rec = recommendLineupForMode({
      mode: tsMode,
      target: 'Fountain',
      teamCount: 1,
      strictInvestment: false,
      allowMerc: false,
      submissions,
      roster,
      petRoster: { 1: { level: 18 } },
      collections: [],
      collectionCatalog: COLLECTION_CATALOG,
      heroes: testHeroes,
      pets,
    });

    const hestiaSlot = rec.teams[0]?.heroes.find((h) => h.pick.hid === 262);
    expect(hestiaSlot?.suggestedSubstitutes[0]?.heroId).toBe(258);
  });

  it('uses investment-tiered skill similarity so 409e60 vs 309e30 can flip which sub ranks #1', () => {
    const tsMode: ModeConfig = {
      ...MODES[0],
      slug: 'treasure-scramble',
      name: 'Treasure Scramble',
      targets: ['Fountain'],
      variable: { min: 1, max: 7, default: 1 },
      uniqueAcross: true,
    };
    // For Hestia (#262):
    // - Solise (#143) has tiers [0.58, 0.64, 0.67, 0.74] (big 409e60 jump)
    // - Theowyn (Awakened) (#258) has tiers [0.72, 0.72, 0.72, 0.73] (stronger at 309e30)
    const testHeroes: Hero[] = [
      { id: 262, name: 'Hestia', faction: 'Dimensional', class: 'Support', isAwakened: false },
      { id: 143, name: 'Solise (Awakened)', faction: 'Wilder', class: 'Support', isAwakened: true },
      { id: 258, name: 'Theowyn (Awakened)', faction: 'Graveborn', class: 'Support', isAwakened: true },
      { id: 901, name: 'Ally 1', faction: 'Celestial', class: 'Warrior', isAwakened: false },
      { id: 902, name: 'Ally 2', faction: 'Celestial', class: 'Tank', isAwakened: false },
      { id: 903, name: 'Ally 3', faction: 'Celestial', class: 'Mage', isAwakened: false },
      { id: 904, name: 'Ally 4', faction: 'Celestial', class: 'Ranger', isAwakened: false },
      { id: 905, name: 'Other 1', faction: 'Lightbearer', class: 'Tank', isAwakened: false },
      { id: 906, name: 'Other 2', faction: 'Lightbearer', class: 'Mage', isAwakened: false },
      { id: 907, name: 'Other 3', faction: 'Lightbearer', class: 'Ranger', isAwakened: false },
      { id: 908, name: 'Other 4', faction: 'Lightbearer', class: 'Warrior', isAwakened: false },
    ];
    const pets: Pet[] = [{ id: 1, name: 'Pet 1', kind: 'standard' }];
    const mkForm = (key: string, hids: number[]) => ({
      key,
      label: key,
      beast: 'Pet 1',
      petId: 1,
      petLevel: 18,
      timeSeconds: null,
      heroes: hids.map((hid, pos) => ({
        pos,
        hid,
        name: testHeroes.find((h) => h.id === hid)!.name,
        inv: { si: 30, furn: 9, eng: 60 },
        ascension: 'ascended_1' as const,
        merc: false,
        collection: null,
      })),
    });

    const submissions: Submission[] = [
      { id: 801, mode: 'treasure-scramble', target: 'Fountain', up: 20, days: 1, result: {}, notes: '', by: 'a', heroLevel: null, forms: [mkForm('t1', [262, 901, 902, 903, 904])] },
      { id: 802, mode: 'treasure-scramble', target: 'Frost', up: 10, days: 2, result: {}, notes: '', by: 'b', heroLevel: null, forms: [mkForm('t1', [143, 905, 906, 907, 908])] },
      { id: 803, mode: 'treasure-scramble', target: 'Forest', up: 10, days: 3, result: {}, notes: '', by: 'c', heroLevel: null, forms: [mkForm('t1', [143, 905, 906, 907, 908])] },
      { id: 804, mode: 'treasure-scramble', target: 'Frost', up: 10, days: 2, result: {}, notes: '', by: 'd', heroLevel: null, forms: [mkForm('t1', [258, 905, 906, 907, 908])] },
      { id: 805, mode: 'treasure-scramble', target: 'Forest', up: 10, days: 3, result: {}, notes: '', by: 'e', heroLevel: null, forms: [mkForm('t1', [258, 905, 906, 907, 908])] },
    ];

    const baseRoster: Record<string, RosterEntry> = {
      901: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
      902: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
      903: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
      904: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
    };

    // Case A: both owned at 409e60 -> Solise (#143, 0.74) beats Theowyn (#258, 0.73).
    const rec40960 = recommendLineupForMode({
      mode: tsMode,
      target: 'Fountain',
      teamCount: 1,
      strictInvestment: false,
      allowMerc: false,
      submissions,
      roster: {
        ...baseRoster,
        143: { inv: '409e60', ascension: 'ascended_1', si: 40, furn: 9, eng: 60 },
        258: { inv: '409e60', ascension: 'ascended_1', si: 40, furn: 9, eng: 60 },
      },
      petRoster: { 1: { level: 18 } },
      collections: [],
      collectionCatalog: COLLECTION_CATALOG,
      heroes: testHeroes,
      pets,
    });
    const slot40960 = rec40960.teams[0]?.heroes.find((h) => h.pick.hid === 262);
    expect(slot40960?.suggestedSubstitutes[0]?.heroId).toBe(143);

    // Case B: both owned at 309e30 -> Theowyn (#258, 0.72) beats Solise (#143, 0.67).
    const rec30930 = recommendLineupForMode({
      mode: tsMode,
      target: 'Fountain',
      teamCount: 1,
      strictInvestment: false,
      allowMerc: false,
      submissions,
      roster: {
        ...baseRoster,
        143: { inv: '309e30', ascension: 'ascended_1', si: 30, furn: 9, eng: 30 },
        258: { inv: '309e30', ascension: 'ascended_1', si: 30, furn: 9, eng: 30 },
      },
      petRoster: { 1: { level: 18 } },
      collections: [],
      collectionCatalog: COLLECTION_CATALOG,
      heroes: testHeroes,
      pets,
    });
    const slot30930 = rec30930.teams[0]?.heroes.find((h) => h.pick.hid === 262);
    expect(slot30930?.suggestedSubstitutes[0]?.heroId).toBe(258);
  });

  it('orders substitute tiers as 3/4+pet > similar kit > 3/4 (different pet)', () => {
    const tsMode: ModeConfig = {
      ...MODES[0],
      slug: 'treasure-scramble',
      name: 'Treasure Scramble',
      targets: ['Fountain'],
      variable: { min: 1, max: 7, default: 1 },
      uniqueAcross: true,
    };
    const testHeroes: Hero[] = [
      { id: 262, name: 'Hestia', faction: 'Dimensional', class: 'Support', isAwakened: false },
      { id: 258, name: 'Theowyn (Awakened)', faction: 'Graveborn', class: 'Support', isAwakened: true },
      { id: 901, name: 'Ally 1', faction: 'Celestial', class: 'Warrior', isAwakened: false },
      { id: 902, name: 'Ally 2', faction: 'Celestial', class: 'Tank', isAwakened: false },
      { id: 903, name: 'Ally 3', faction: 'Celestial', class: 'Mage', isAwakened: false },
      { id: 904, name: 'Ally 4', faction: 'Celestial', class: 'Ranger', isAwakened: false },
      { id: 910, name: 'Overlap Hero', faction: 'Lightbearer', class: 'Tank', isAwakened: false },
      { id: 911, name: 'Filler A', faction: 'Lightbearer', class: 'Mage', isAwakened: false },
      { id: 912, name: 'Filler B', faction: 'Lightbearer', class: 'Ranger', isAwakened: false },
      { id: 913, name: 'Filler C', faction: 'Lightbearer', class: 'Warrior', isAwakened: false },
      { id: 914, name: 'Filler D', faction: 'Lightbearer', class: 'Support', isAwakened: false },
    ];
    const pets: Pet[] = [
      { id: 1, name: 'Pet 1', kind: 'standard' },
      { id: 2, name: 'Pet 2', kind: 'standard' },
    ];
    const mkForm = (key: string, petId: number, hids: number[]) => ({
      key,
      label: key,
      beast: `Pet ${petId}`,
      petId,
      petLevel: 18,
      timeSeconds: null,
      heroes: hids.map((hid, pos) => ({
        pos,
        hid,
        name: testHeroes.find((h) => h.id === hid)!.name,
        inv: { si: 30, furn: 9, eng: 60 },
        ascension: 'ascended_1' as const,
        merc: false,
        collection: null,
      })),
    });

    const roster: Record<string, RosterEntry> = {
      258: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
      901: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
      902: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
      903: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
      904: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
      910: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
    };

    // Case 1: 3/4 overlap (#910) with DIFFERENT pet (Pet 2 vs Pet 1) -> similar kit (#258) wins over 3/4 different pet!
    const subsDiffPet: Submission[] = [
      { id: 901, mode: 'treasure-scramble', target: 'Fountain', up: 20, days: 1, result: {}, notes: '', by: 'a', heroLevel: null, forms: [mkForm('t1', 1, [262, 901, 902, 903, 904])] },
      { id: 902, mode: 'treasure-scramble', target: 'Frost', up: 10, days: 2, result: {}, notes: '', by: 'b', heroLevel: null, forms: [mkForm('t1', 2, [910, 901, 902, 903, 911])] },
      { id: 903, mode: 'treasure-scramble', target: 'Frost', up: 10, days: 2, result: {}, notes: '', by: 'c', heroLevel: null, forms: [mkForm('t1', 2, [258, 911, 912, 913, 914])] },
      { id: 904, mode: 'treasure-scramble', target: 'Forest', up: 10, days: 3, result: {}, notes: '', by: 'd', heroLevel: null, forms: [mkForm('t1', 2, [258, 911, 912, 913, 914])] },
    ];
    const recDiffPet = recommendLineupForMode({
      mode: tsMode,
      target: 'Fountain',
      teamCount: 1,
      strictInvestment: false,
      allowMerc: false,
      submissions: subsDiffPet,
      roster,
      petRoster: { 1: { level: 18 }, 2: { level: 18 } },
      collections: [],
      collectionCatalog: COLLECTION_CATALOG,
      heroes: testHeroes,
      pets,
    });
    const slotDiff = recDiffPet.teams[0]?.heroes.find((h) => h.pick.hid === 262);
    expect(slotDiff?.suggestedSubstitutes[0]?.heroId).toBe(258);
    expect(slotDiff?.suggestedSubstitutes[0]?.reason).toContain('similar kit');

    // Case 2: 3/4 overlap (#910) with SAME pet (Pet 1) -> 3/4 + pet (#910) wins over similar kit (#258)!
    const subsSamePet: Submission[] = [
      { id: 901, mode: 'treasure-scramble', target: 'Fountain', up: 20, days: 1, result: {}, notes: '', by: 'a', heroLevel: null, forms: [mkForm('t1', 1, [262, 901, 902, 903, 904])] },
      { id: 902, mode: 'treasure-scramble', target: 'Frost', up: 10, days: 2, result: {}, notes: '', by: 'b', heroLevel: null, forms: [mkForm('t1', 1, [910, 901, 902, 903, 911])] },
      { id: 903, mode: 'treasure-scramble', target: 'Frost', up: 10, days: 2, result: {}, notes: '', by: 'c', heroLevel: null, forms: [mkForm('t1', 2, [258, 911, 912, 913, 914])] },
      { id: 904, mode: 'treasure-scramble', target: 'Forest', up: 10, days: 3, result: {}, notes: '', by: 'd', heroLevel: null, forms: [mkForm('t1', 2, [258, 911, 912, 913, 914])] },
    ];
    const recSamePet = recommendLineupForMode({
      mode: tsMode,
      target: 'Fountain',
      teamCount: 1,
      strictInvestment: false,
      allowMerc: false,
      submissions: subsSamePet,
      roster,
      petRoster: { 1: { level: 18 }, 2: { level: 18 } },
      collections: [],
      collectionCatalog: COLLECTION_CATALOG,
      heroes: testHeroes,
      pets,
    });
    const slotSame = recSamePet.teams[0]?.heroes.find((h) => h.pick.hid === 262);
    expect(slotSame?.suggestedSubstitutes[0]?.heroId).toBe(910);
    expect(slotSame?.suggestedSubstitutes[0]?.reason).toBe('3/4 same teammates + pet');
    // Second non-empty tier (similar kit) is also included right after the first tier.
    expect(slotSame?.suggestedSubstitutes[1]?.heroId).toBe(258);
    expect(slotSame?.suggestedSubstitutes[1]?.reason).toContain('similar kit');
  });

  it('excludes an unowned merc hero from Option 2 comps instead of leaving them missing', () => {
    const crMode: ModeConfig = {
      ...MODES[0],
      slug: 'cursed-realm',
      name: 'Cursed Realm',
      targets: ['Kane'],
      variable: undefined,
      mercMax: 1,
      uniqueAcross: true,
      formations: [{ key: 'boss', label: 'Boss' }],
    };
    const testHeroes: Hero[] = [
      { id: 1, name: 'Severin (Highborn)', faction: 'Draconis', class: 'Ranger', isAwakened: false },
      { id: 2, name: 'Alt Carry', faction: 'Celestial', class: 'Mage', isAwakened: false },
      { id: 3, name: 'Sup A', faction: 'Lightbearer', class: 'Support', isAwakened: false },
      { id: 4, name: 'Sup B', faction: 'Lightbearer', class: 'Support', isAwakened: false },
      { id: 5, name: 'Sup C', faction: 'Lightbearer', class: 'Support', isAwakened: false },
      { id: 6, name: 'Sup D', faction: 'Lightbearer', class: 'Support', isAwakened: false },
    ];
    const pets: Pet[] = [{ id: 1, name: 'Pet 1', kind: 'standard' }];
    const mkForm = (hids: number[], damage: number) => ({
      key: 'boss',
      label: 'Boss',
      beast: 'Pet 1',
      petId: 1,
      petLevel: 18,
      timeSeconds: null,
      damage,
      heroes: hids.map((hid, pos) => ({
        pos,
        hid,
        name: testHeroes.find((h) => h.id === hid)!.name,
        inv: { si: 30, furn: 9, eng: 60 },
        ascension: 'ascended_1' as const,
        merc: false,
        collection: null,
      })),
    });

    // Comp A (higher damage, 3 submissions) requires Severin (#1, unowned).
    // Comp B (lower damage, 1 submission) uses Alt Carry (#2, owned).
    const submissions: Submission[] = [
      { id: 1001, mode: 'cursed-realm', target: 'Kane', up: 40, days: 1, result: {}, notes: '', by: 'a', heroLevel: null, forms: [mkForm([1, 3, 4, 5, 6], 60)] },
      { id: 1002, mode: 'cursed-realm', target: 'Kane', up: 40, days: 1, result: {}, notes: '', by: 'b', heroLevel: null, forms: [mkForm([1, 3, 4, 5, 6], 60)] },
      { id: 1003, mode: 'cursed-realm', target: 'Kane', up: 40, days: 1, result: {}, notes: '', by: 'c', heroLevel: null, forms: [mkForm([1, 3, 4, 5, 6], 60)] },
      { id: 1004, mode: 'cursed-realm', target: 'Kane', up: 5, days: 2, result: {}, notes: '', by: 'd', heroLevel: null, forms: [mkForm([2, 3, 4, 5, 6], 35)] },
    ];
    const roster: Record<string, RosterEntry> = {
      2: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
      3: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
      4: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
      5: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
      6: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
    };

    const options = recommendLineupOptionsForMode({
      mode: crMode,
      target: 'Kane',
      strictInvestment: false,
      allowMerc: true,
      submissions,
      roster,
      petRoster: { 1: { level: 18 } },
      collections: [],
      collectionCatalog: COLLECTION_CATALOG,
      heroes: testHeroes,
      pets,
    }, 2);

    expect(options.length).toBe(2);
    // Option 1 mercs Severin (#1).
    expect(options[0].merc?.heroId).toBe(1);
    // Option 2 routes around Severin completely instead of leaving #1 missing.
    expect(options[1].missingHeroCount).toBe(0);
    expect(options[1].teams[0].heroes.some((h) => h.pick.hid === 1)).toBeFalse();
    expect(options[1].teams[0].heroes.some((h) => h.pick.hid === 2)).toBeTrue();

    // Direct "Can't merc" (excludedMercHeroIds) on unowned Severin (#1) also routes around him.
    const cantMercRec = recommendLineupForMode({
      mode: crMode,
      target: 'Kane',
      strictInvestment: false,
      allowMerc: true,
      excludedMercHeroIds: [1],
      submissions,
      roster,
      petRoster: { 1: { level: 18 } },
      collections: [],
      collectionCatalog: COLLECTION_CATALOG,
      heroes: testHeroes,
      pets,
    });
    expect(cantMercRec.missingHeroCount).toBe(0);
    expect(cantMercRec.teams[0].heroes.some((h) => h.pick.hid === 2)).toBeTrue();
  });

  it('allows mercing 1 hero on a 2-missing-hero comp and prioritizes belowMinViable SP heroes for under-invested mercs', () => {
    const crMode: ModeConfig = {
      ...MODES[0],
      slug: 'cursed-realm',
      name: 'Cursed Realm',
      targets: ['Kane'],
      variable: undefined,
      mercMax: 1,
      uniqueAcross: true,
      formations: [{ key: 'boss', label: 'Boss' }],
    };
    const testHeroes: Hero[] = [
      { id: 1, name: 'Awakened Carry', faction: 'Celestial', class: 'Mage', isAwakened: true },
      { id: 2, name: 'Support A', faction: 'Lightbearer', class: 'Support', isAwakened: false },
      { id: 3, name: 'Support B', faction: 'Lightbearer', class: 'Support', isAwakened: false },
      { id: 4, name: 'Support C', faction: 'Lightbearer', class: 'Support', isAwakened: false },
      { id: 5, name: 'Support D', faction: 'Lightbearer', class: 'Support', isAwakened: false },
    ];
    const pets: Pet[] = [{ id: 1, name: 'Pet 1', kind: 'standard' }];
    const sub: Submission = {
      id: 1101,
      mode: 'cursed-realm',
      target: 'Kane',
      up: 20,
      days: 1,
      result: {},
      notes: '',
      by: 'a',
      heroLevel: null,
      forms: [{
        key: 'boss',
        label: 'Boss',
        beast: 'Pet 1',
        petId: 1,
        petLevel: 18,
        timeSeconds: null,
        spHeroId: 1,
        heroes: [1, 2, 3, 4, 5].map((hid, pos) => ({
          pos,
          hid,
          name: testHeroes[pos].name,
          inv: { si: 30, furn: 9, eng: 60 },
          ascension: 'ascended_1' as const,
          merc: false,
          collection: null,
        })),
      }],
    };

    // Case A: 2 missing heroes (#1 and #2) -> still mercs 1 of them (missingHeroCount drops from 2 to 1).
    const recTwoMissing = recommendLineupForMode({
      mode: crMode,
      target: 'Kane',
      strictInvestment: false,
      allowMerc: true,
      submissions: [sub],
      roster: {
        3: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
        4: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
        5: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
      },
      petRoster: { 1: { level: 18 } },
      collections: [],
      collectionCatalog: COLLECTION_CATALOG,
      heroes: testHeroes,
      pets,
    });
    expect(recTwoMissing.merc).not.toBeNull();
    expect(recTwoMissing.missingHeroCount).toBe(1);

    // Case B: 0 missing, #1 is L (belowMinViable SP) while #2 is Ascended 0/0/0 -> mercs #1 (belowMinViable SP).
    const recUnder = recommendLineupForMode({
      mode: crMode,
      target: 'Kane',
      strictInvestment: false,
      allowMerc: true,
      submissions: [sub],
      roster: {
        1: { inv: '', ascension: 'legendary', si: null, furn: null, eng: null },
        2: { inv: '000', ascension: 'ascended', si: 0, furn: 0, eng: 0 },
        3: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
        4: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
        5: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
      },
      petRoster: { 1: { level: 18 } },
      collections: [],
      collectionCatalog: COLLECTION_CATALOG,
      heroes: testHeroes,
      pets,
    });
    expect(recUnder.merc?.heroId).toBe(1);
    expect(recUnder.merc?.reason).toBe('under-invested');
  });

  it('splits an owned hero below minViableInv into a minViableInv Step 1 before luxury E60 even when all guides show 309e60', () => {
    const crMode: ModeConfig = {
      ...MODES[0],
      slug: 'cursed-realm',
      name: 'Cursed Realm',
      targets: ['Kane'],
      variable: undefined,
      mercMax: 1,
      uniqueAcross: true,
      formations: [{ key: 'boss', label: 'Boss' }],
    };
    const testHeroes: Hero[] = [
      { id: 1, name: 'Medusa', faction: 'Dimensional', class: 'Ranger', isAwakened: false },
      { id: 2, name: 'Ally A', faction: 'Lightbearer', class: 'Support', isAwakened: false },
      { id: 3, name: 'Ally B', faction: 'Lightbearer', class: 'Support', isAwakened: false },
      { id: 4, name: 'Ally C', faction: 'Lightbearer', class: 'Support', isAwakened: false },
      { id: 5, name: 'Ally D', faction: 'Lightbearer', class: 'Support', isAwakened: false },
    ];
    const pets: Pet[] = [{ id: 1, name: 'Pet 1', kind: 'standard' }];
    const mkSub = (id: number, medusaInv: { si: number; furn: number; eng: number }): Submission => ({
      id,
      mode: 'cursed-realm',
      target: 'Kane',
      up: 20,
      days: 1,
      result: {},
      notes: '',
      by: `u${id}`,
      heroLevel: null,
      forms: [{
        key: 'boss',
        label: 'Boss',
        beast: 'Pet 1',
        petId: 1,
        petLevel: 18,
        timeSeconds: null,
        heroes: [1, 2, 3, 4, 5].map((hid, pos) => ({
          pos,
          hid,
          name: testHeroes[pos].name,
          inv: hid === 1 ? medusaInv : { si: 30, furn: 9, eng: 60 },
          ascension: 'ascended_1' as const,
          merc: false,
          collection: null,
        })),
      }],
    });

    // 7 whale guides at 309e60 + 3 budget guides at 309e30 -> consensus (p60) = 309e60, minViable (p25) = 309e30,
    // while every formation's comp-modeled reqTarget is 309e60 (0% strict support for 309e30).
    const submissions: Submission[] = [
      mkSub(1201, { si: 30, furn: 9, eng: 60 }),
      mkSub(1202, { si: 30, furn: 9, eng: 60 }),
      mkSub(1203, { si: 30, furn: 9, eng: 60 }),
      mkSub(1204, { si: 30, furn: 9, eng: 60 }),
      mkSub(1205, { si: 30, furn: 9, eng: 60 }),
      mkSub(1206, { si: 30, furn: 9, eng: 60 }),
      mkSub(1207, { si: 30, furn: 9, eng: 60 }),
      mkSub(1208, { si: 30, furn: 9, eng: 30 }),
      mkSub(1209, { si: 30, furn: 9, eng: 30 }),
      mkSub(1210, { si: 30, furn: 9, eng: 30 }),
    ];

    const res = computeInvestmentRecommendationsV2({
      selectedModeSlugs: ['cursed-realm'],
      modes: [crMode],
      submissions,
      roster: {
        1: { inv: '209e0', ascension: 'ascended_1', si: 20, furn: 9, eng: 0 },
        2: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
        3: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
        4: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
        5: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
      },
      petRoster: { 1: { level: 18 } },
      collections: [],
      collectionCatalog: COLLECTION_CATALOG,
      heroes: testHeroes,
      pets,
    });

    const medusaSteps = res.overallHeroes.filter((h) => h.heroId === 1);
    expect(medusaSteps.length).toBeGreaterThanOrEqual(2);
    expect(medusaSteps[0].targetInv).toEqual({ si: 30, furn: 9, eng: 30 });
    expect(medusaSteps[1].targetInv).toEqual({ si: 30, furn: 9, eng: 60 });
  });

  it('decays teammate gaps less when allies are already viable (missing only luxury SI40/E60) vs missing allies', () => {
    const crMode: ModeConfig = {
      ...MODES[0],
      slug: 'cursed-realm',
      name: 'Cursed Realm',
      targets: ['Kane'],
      variable: undefined,
      mercMax: 1,
      uniqueAcross: true,
      formations: [
        { key: 'sg1', label: 'SG1' },
        { key: 'sg2', label: 'SG2' },
      ],
    };
    const testHeroes: Hero[] = [
      { id: 1, name: 'Hero A', faction: 'Mauler', class: 'Warrior', isAwakened: false },
      { id: 2, name: 'Hero B', faction: 'Mauler', class: 'Warrior', isAwakened: false },
      { id: 3, name: 'Viable Ally 1', faction: 'Lightbearer', class: 'Support', isAwakened: false },
      { id: 4, name: 'Viable Ally 2', faction: 'Lightbearer', class: 'Support', isAwakened: false },
      { id: 5, name: 'Missing Ally 1', faction: 'Lightbearer', class: 'Support', isAwakened: false },
      { id: 6, name: 'Missing Ally 2', faction: 'Lightbearer', class: 'Support', isAwakened: false },
      { id: 7, name: 'Ok Ally 1', faction: 'Wilder', class: 'Support', isAwakened: false },
      { id: 8, name: 'Ok Ally 2', faction: 'Wilder', class: 'Support', isAwakened: false },
    ];
    const pets: Pet[] = [{ id: 1, name: 'Pet 1', kind: 'standard' }];
    const mkForm = (key: string, label: string, hids: number[]) => ({
      key,
      label,
      beast: 'Pet 1',
      petId: 1,
      petLevel: 18,
      timeSeconds: null,
      heroes: hids.map((hid, pos) => ({
        pos,
        hid,
        name: testHeroes.find((h) => h.id === hid)!.name,
        inv: (hid === 3 || hid === 4) ? { si: 40, furn: 9, eng: 60 } : { si: 30, furn: 9, eng: 60 },
        ascension: 'ascended_1' as const,
        merc: false,
        collection: null,
      })),
    });

    // SG1: Hero A (309e30 -> 309e60) with 2 viable allies (#3,#4 at 309e60 missing only luxury SI40).
    // SG2: Hero B (309e30 -> 309e60) with 2 MISSING allies (#5,#6).
    const submissions: Submission[] = [
      {
        id: 1301,
        mode: 'cursed-realm',
        target: 'Kane',
        up: 20,
        days: 1,
        result: {},
        notes: '',
        by: 'a',
        heroLevel: null,
        forms: [
          mkForm('sg1', 'SG1', [1, 3, 4, 7, 8]),
          mkForm('sg2', 'SG2', [2, 5, 6, 7, 8]),
        ],
      },
      // Give #3 and #4 a 309e60 guide sample too so their minViableInv is 309e60 (not belowMinViable at 309e60).
      {
        id: 1302,
        mode: 'cursed-realm',
        target: 'Kane',
        up: 20,
        days: 1,
        result: {},
        notes: '',
        by: 'b',
        heroLevel: null,
        forms: [
          {
            ...mkForm('sg1', 'SG1', [1, 3, 4, 7, 8]),
            heroes: [1, 3, 4, 7, 8].map((hid, pos) => ({
              pos,
              hid,
              name: testHeroes.find((h) => h.id === hid)!.name,
              inv: { si: 30, furn: 9, eng: 60 },
              ascension: 'ascended_1' as const,
              merc: false,
              collection: null,
            })),
          },
          mkForm('sg2', 'SG2', [2, 5, 6, 7, 8]),
        ],
      },
    ];

    const res = computeInvestmentRecommendationsV2({
      selectedModeSlugs: ['cursed-realm'],
      modes: [crMode],
      submissions,
      roster: {
        1: { inv: '309e30', ascension: 'ascended_1', si: 30, furn: 9, eng: 30 },
        2: { inv: '309e30', ascension: 'ascended_1', si: 30, furn: 9, eng: 30 },
        3: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
        4: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
        7: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
        8: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
      },
      petRoster: { 1: { level: 18 } },
      collections: [],
      collectionCatalog: COLLECTION_CATALOG,
      heroes: testHeroes,
      pets,
    });

    const recA = res.overallHeroes.find((h) => h.heroId === 1)!;
    const recB = res.overallHeroes.find((h) => h.heroId === 2)!;
    expect(recA.score).toBeGreaterThan(recB.score * 2);
  });

  it('discounts upgrades beyond a hero curated optimal breakpoint (e.g. Medusa 309e30->309e60) below a hero whose optimal is 309e60 (Talimar)', () => {
    const crMode: ModeConfig = {
      ...MODES[0],
      slug: 'cursed-realm',
      name: 'Cursed Realm',
      targets: ['Kane'],
      variable: undefined,
      mercMax: 1,
      uniqueAcross: true,
      formations: [
        { key: 'sg1', label: 'SG1' },
        { key: 'sg2', label: 'SG2' },
      ],
    };
    // #252 Medusa (curated optimal 309e30) vs #227 Talimar (curated optimal 309e60)
    const testHeroes: Hero[] = [
      { id: 252, name: 'Medusa', faction: 'Dimensional', class: 'Ranger', isAwakened: false },
      { id: 227, name: 'Talimar', faction: 'Mauler', class: 'Warrior', isAwakened: false },
      { id: 3, name: 'Ally 1', faction: 'Lightbearer', class: 'Support', isAwakened: false },
      { id: 4, name: 'Ally 2', faction: 'Lightbearer', class: 'Support', isAwakened: false },
      { id: 5, name: 'Ally 3', faction: 'Lightbearer', class: 'Support', isAwakened: false },
      { id: 6, name: 'Ally 4', faction: 'Lightbearer', class: 'Support', isAwakened: false },
    ];
    const pets: Pet[] = [{ id: 1, name: 'Pet 1', kind: 'standard' }];
    const mkForm = (key: string, label: string, hids: number[]) => ({
      key,
      label,
      beast: 'Pet 1',
      petId: 1,
      petLevel: 18,
      timeSeconds: null,
      heroes: hids.map((hid, pos) => ({
        pos,
        hid,
        name: testHeroes.find((h) => h.id === hid)!.name,
        inv: { si: 30, furn: 9, eng: 60 },
        ascension: 'ascended_1' as const,
        merc: false,
        collection: null,
      })),
    });

    // Identical guide usage (100% 309e60) and identical owned build (309e30).
    const submissions: Submission[] = [{
      id: 1401,
      mode: 'cursed-realm',
      target: 'Kane',
      up: 20,
      days: 1,
      result: {},
      notes: '',
      by: 'a',
      heroLevel: null,
      forms: [
        mkForm('sg1', 'SG1', [252, 3, 4, 5, 6]),
        mkForm('sg2', 'SG2', [227, 3, 4, 5, 6]),
      ],
    }];

    const res = computeInvestmentRecommendationsV2({
      selectedModeSlugs: ['cursed-realm'],
      modes: [crMode],
      submissions,
      roster: {
        252: { inv: '309e30', ascension: 'ascended_1', si: 30, furn: 9, eng: 30 },
        227: { inv: '309e30', ascension: 'ascended_1', si: 30, furn: 9, eng: 30 },
        3: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
        4: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
        5: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
        6: { inv: '309e60', ascension: 'ascended_1', si: 30, furn: 9, eng: 60 },
      },
      petRoster: { 1: { level: 18 } },
      collections: [],
      collectionCatalog: COLLECTION_CATALOG,
      heroes: testHeroes,
      pets,
    });

    const talimarRec = res.overallHeroes.find((h) => h.heroId === 227)!;
    const medusaRec = res.overallHeroes.find((h) => h.heroId === 252)!;
    expect(talimarRec.score).toBeGreaterThan(medusaRec.score * 1.8);
  });
});
