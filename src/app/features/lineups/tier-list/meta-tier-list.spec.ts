import { Hero, Pet, Submission } from '../models';
import {
  computeMetaTierList,
  computeTierListFingerprint,
  groupCollectionBuildsByTier,
  groupHeroesByTier,
  groupPetsByTier,
} from './meta-tier-list';

const HEROES: readonly Hero[] = [
  { id: 1, name: 'Hybris', faction: 'Hypogean', class: 'Warrior', isAwakened: true },
  { id: 2, name: 'Dracula', faction: 'Dimensional', class: 'Mage' },
  { id: 3, name: 'Aurelia', faction: 'Celestial', class: 'Mage' },
];

const PETS: readonly Pet[] = [
  { id: 10, name: 'Nightfall Pegasus', kind: 'standard' },
  { id: 11, name: 'Winged Lion', kind: 'standard' },
  { id: 12, name: 'Slumber Seal', kind: 'standard' },
];

function makeSub(
  id: number,
  mode: string,
  forms: Submission['forms'],
  days = 1,
): Submission {
  return {
    id,
    mode,
    target: 'boss',
    by: 'tester',
    up: 1,
    days,
    notes: '',
    heroLevel: null,
    result: {},
    forms,
  };
}

describe('computeMetaTierList', () => {
  it('computes hero scores, recommended investments, pet levels, and Collection -> Level -> Node builds while ignoring substitutes', () => {
    const submissions: Submission[] = [
      makeSub(1, 'cursed-realm', [
        {
          key: 't1',
          label: 'Team 1',
          beast: 'Nightfall Pegasus',
          petId: 10,
          petLevel: 27,
          timeSeconds: null,
          heroes: [
            {
              pos: 1,
              hid: 1,
              inv: { si: 40, furn: 9, eng: 60 },
              ascension: 'ascended_1',
              merc: false,
              collection: {
                catalogId: 1,
                name: 'Temporal Cover',
                class: 'Warrior',
                nodes: [],
                recommendation: { level: 3, attackStats: ['full_atk'], defenseStats: [] },
              },
            },
            {
              pos: 2,
              hid: 2,
              inv: { si: 30, furn: 9, eng: 60 },
              ascension: 'ascended_1',
              merc: false,
              collection: {
                catalogId: 14,
                name: "Stormwrath's Lull",
                class: 'Mage',
                nodes: [],
                recommendation: { level: 3, attackStats: ['full_atk'], defenseStats: [] },
              },
            },
            {
              pos: 3,
              hid: 3,
              inv: { si: 30, furn: 9, eng: 30 },
              ascension: 'ascended_1',
              merc: false,
              collection: {
                catalogId: 14,
                name: "Stormwrath's Lull",
                class: 'Mage',
                nodes: [],
                recommendation: { level: 3, attackStats: ['erosion'], defenseStats: [] },
              },
            },
          ],
        },
        // Substitute formation should be excluded
        {
          key: 't1-sub',
          label: 'Sub',
          isSubstitute: true,
          beast: 'Slumber Seal',
          petId: 12,
          petLevel: 36,
          timeSeconds: null,
          heroes: [
            {
              pos: 1,
              hid: 3,
              inv: { si: 0, furn: 0, eng: 0 },
              ascension: 'epic',
              merc: false,
              collection: null,
            },
          ],
        },
      ]),
      makeSub(2, 'nightmare-corridor', [
        {
          key: 't1',
          label: 'Team 1',
          beast: 'Winged Lion',
          petId: 11,
          petLevel: 36,
          timeSeconds: 12.5,
          heroes: [
            {
              pos: 1,
              hid: 1,
              inv: { si: 40, furn: 9, eng: 60 },
              ascension: 'ascended_1',
              merc: false,
              collection: {
                catalogId: 1,
                name: 'Temporal Cover',
                class: 'Warrior',
                nodes: [],
                recommendation: { level: 3, attackStats: ['full_atk'], defenseStats: [] },
              },
            },
            {
              pos: 2,
              hid: 2,
              inv: { si: 30, furn: 9, eng: 60 },
              ascension: 'ascended_1',
              merc: false,
              collection: {
                catalogId: 14,
                name: "Stormwrath's Lull",
                class: 'Mage',
                nodes: [
                  { slotIndex: 0, stat: 'erosion', tier: 'mythic' },
                  { slotIndex: 6, stat: 'skill_level', tier: 'mythic' },
                  { slotIndex: 7, stat: 'skill_level', tier: 'mythic' },
                ],
              },
            },
          ],
        },
      ]),
      makeSub(3, 'treasure-scramble', [
        {
          key: 't1',
          label: 'Team 1',
          beast: 'Nightfall Pegasus',
          petId: 10,
          petLevel: 18,
          timeSeconds: null,
          heroes: [
            {
              pos: 1,
              hid: 1,
              inv: { si: 40, furn: 9, eng: 60 },
              ascension: 'ascended_1',
              merc: false,
              collection: null,
            },
          ],
        },
      ]),
    ];

    const result = computeMetaTierList({ submissions, heroes: HEROES, pets: PETS });

    expect(result.meta.totalSubmissions).toBe(3);
    expect(result.meta.totalMainFormations).toBe(3);

    // Hybris appears in 100% of CR, NC, TS -> top hero with 409e60 and Awakened display name
    const hybris = result.heroes.find((h) => h.heroId === 1)!;
    expect(hybris.name).toBe('Hybris (Awakened)');
    expect(hybris.crPct).toBe(100);
    expect(hybris.ncPct).toBe(100);
    expect(hybris.tsPct).toBe(100);
    expect(hybris.recInvestLabel).toBe('409e60');
    expect(hybris.maxInvestLabel).toBe('409e60');
    expect(hybris.topCollection).toBe('Temporal Cover Lv.3 (FULL ATK)');

    // Slumber Seal was only in a substitute formation -> excluded
    expect(result.pets.find((p) => p.petId === 12)).toBeUndefined();

    // Nightfall Pegasus has [18, 27] -> p65 = 27
    const pegasus = result.pets.find((p) => p.petId === 10)!;
    expect(pegasus.recLevel).toBe(27);
    expect(pegasus.recLevelLabel).toBe('Lv. 27');

    // Winged Lion has [36] -> Lv. 36
    const lion = result.pets.find((p) => p.petId === 11)!;
    expect(lion.recLevel).toBe(36);

    // Stormwrath's Lull Lv.3 FULL ATK vs Lv.3 EROSION are separated
    const stormFullAtk = result.collectionBuilds.find(
      (b) => b.catalogId === 14 && b.level === 3 && b.nodeStat === 'full_atk',
    );
    const stormErosion = result.collectionBuilds.find(
      (b) => b.catalogId === 14 && b.level === 3 && b.nodeStat === 'erosion',
    );
    expect(stormFullAtk?.uses).toBe(1);
    expect(stormErosion?.uses).toBe(2);

    // Grouping works for both overall and mode-specific views
    expect(groupHeroesByTier(result.heroes, 'overall')[0].rank).toBe('S+');
    expect(groupHeroesByTier(result.heroes, 'treasure-scramble').flatMap((b) => b.items).map((h) => h.heroId)).toEqual([1]);
    expect(groupPetsByTier(result.pets, 'nightmare-corridor').flatMap((b) => b.items).map((p) => p.petId)).toEqual([11]);
    expect(groupCollectionBuildsByTier(result.collectionBuilds, 'cursed-realm').length).toBeGreaterThan(0);
  });

  it('produces a deterministic fingerprint that changes when submissions change', () => {
    const sub1 = makeSub(1, 'cursed-realm', [
      {
        key: 't1',
        label: 'Team 1',
        beast: 'Winged Lion',
        petId: 11,
        petLevel: 18,
        timeSeconds: null,
        heroes: [{ pos: 1, hid: 1, inv: null, ascension: null, merc: false, collection: null }],
      },
    ]);
    const fp1 = computeTierListFingerprint([sub1]);
    const fp2 = computeTierListFingerprint([sub1]);
    expect(fp1).toBe(fp2);

    const sub2 = makeSub(2, 'nightmare-corridor', []);
    const fp3 = computeTierListFingerprint([sub1, sub2]);
    expect(fp3).not.toBe(fp1);
  });

  it('excludes ABEX, HFC, and Temporal Rift submissions from the tier list', () => {
    const submissions: Submission[] = [
      makeSub(1, 'cursed-realm', [
        {
          key: 't1',
          label: 'Team 1',
          beast: 'Nightfall Pegasus',
          petId: 10,
          petLevel: 27,
          timeSeconds: null,
          heroes: [{ pos: 1, hid: 1, inv: { si: 40, furn: 9, eng: 60 }, ascension: 'ascended_1', merc: false, collection: null }],
        },
      ]),
      makeSub(2, 'abyssal-expedition', [
        {
          key: 't1',
          label: 'Team 1',
          beast: 'Winged Lion',
          petId: 11,
          petLevel: 36,
          timeSeconds: null,
          heroes: [{ pos: 1, hid: 2, inv: { si: 30, furn: 9, eng: 60 }, ascension: 'ascended_1', merc: false, collection: null }],
        },
      ]),
      makeSub(3, 'hunting-fields-contract', [
        {
          key: 't1',
          label: 'Team 1',
          beast: 'Slumber Seal',
          petId: 12,
          petLevel: 18,
          timeSeconds: null,
          heroes: [{ pos: 1, hid: 3, inv: { si: 30, furn: 9, eng: 30 }, ascension: 'ascended_1', merc: false, collection: null }],
        },
      ]),
      makeSub(4, 'temporal-rift', [
        {
          key: 't1',
          label: 'Team 1',
          beast: 'Slumber Seal',
          petId: 12,
          petLevel: 18,
          timeSeconds: null,
          heroes: [{ pos: 1, hid: 3, inv: { si: 30, furn: 9, eng: 30 }, ascension: 'ascended_1', merc: false, collection: null }],
        },
      ]),
    ];

    const result = computeMetaTierList({ submissions, heroes: HEROES, pets: PETS });
    expect(result.meta.totalSubmissions).toBe(1);
    expect(result.meta.totalMainFormations).toBe(1);
    expect(result.heroes.map((h) => h.heroId)).toEqual([1]);
    expect(result.pets.map((p) => p.petId)).toEqual([10]);
  });

  it('weights recent guides higher than older guides using a 30-day half-life', () => {
    const submissions: Submission[] = [
      // Brand new guide (days = 0, weight = 1.0): Dracula + Winged Lion Lv.36 + Stormwrath Lv.3 EROSION
      makeSub(
        1,
        'cursed-realm',
        [
          {
            key: 't1',
            label: 'Team 1',
            beast: 'Winged Lion',
            petId: 11,
            petLevel: 36,
            timeSeconds: null,
            heroes: [
              {
                pos: 1,
                hid: 2,
                inv: { si: 40, furn: 9, eng: 60 },
                ascension: 'ascended_1',
                merc: false,
                collection: {
                  catalogId: 14,
                  name: "Stormwrath's Lull",
                  class: 'Mage',
                  nodes: [],
                  recommendation: { level: 3, attackStats: ['erosion'], defenseStats: [] },
                },
              },
            ],
          },
        ],
        0,
      ),
      // 60-day-old guide (days = 60, weight = 0.25): Aurelia + Nightfall Pegasus Lv.18 + Stormwrath Lv.3 FULL ATK
      makeSub(
        2,
        'cursed-realm',
        [
          {
            key: 't1',
            label: 'Team 1',
            beast: 'Nightfall Pegasus',
            petId: 10,
            petLevel: 18,
            timeSeconds: null,
            heroes: [
              {
                pos: 1,
                hid: 3,
                inv: { si: 20, furn: 3, eng: 0 },
                ascension: 'ascended',
                merc: false,
                collection: {
                  catalogId: 14,
                  name: "Stormwrath's Lull",
                  class: 'Mage',
                  nodes: [],
                  recommendation: { level: 3, attackStats: ['full_atk'], defenseStats: [] },
                },
              },
            ],
          },
        ],
        60,
      ),
    ];

    const result = computeMetaTierList({ submissions, heroes: HEROES, pets: PETS });
    const dracula = result.heroes.find((h) => h.heroId === 2)!;
    const aurelia = result.heroes.find((h) => h.heroId === 3)!;
    // Weight 1.0 / 1.25 = 80% vs 0.25 / 1.25 = 20%
    expect(dracula.crPct).toBe(80);
    expect(aurelia.crPct).toBe(20);
    expect(dracula.overallScore).toBeGreaterThan(aurelia.overallScore);

    // Recent pet (Winged Lion) outranks 60-day-old pet (Nightfall Pegasus)
    expect(result.pets[0].petId).toBe(11);
    expect(result.pets[0].crPct).toBe(80);
    expect(result.pets[1].crPct).toBe(20);

    // Recent collection build (EROSION) outranks 60-day-old build (FULL ATK)
    expect(result.collectionBuilds[0].nodeStat).toBe('erosion');
    expect(result.collectionBuilds[0].weightedUses).toBeGreaterThan(result.collectionBuilds[1].weightedUses);
  });
});
