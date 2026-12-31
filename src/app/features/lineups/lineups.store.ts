import { computed, inject, Injectable, signal } from '@angular/core';
import { User } from '@supabase/supabase-js';
import { AuthService } from '../../core/auth/auth.service';
import { UserDataService } from '../../core/data/user-data.service';
import {
  AscensionRank,
  CollectionInventoryItem,
  CollectionCatalogItem,
  CollectionNode,
  CollectionRecommendationSpec,
  CollectionSnapshot,
  CollectionNodeStat,
  DraftFormation,
  DraftSlot,
  EvaluatedFormation,
  EvaluatedSubmission,
  FORMATION_LAYOUT,
  Hero,
  HeroStatus,
  Investment,
  LineupDraft,
  ModeConfig,
  MODES,
  displayHeroName,
  isSpCapableHero,
  Pet,
  PET_MAX_LEVEL,
  petMaxLevel,
  PetRosterEntry,
  RosterEntry,
  Submission,
  SubmissionFormValue,
} from './models';
import { HEROES, HERO_BY_ID, PETS, SAMPLE_SUBMISSIONS } from './lineup-data';
import { petIconUrl } from './pet-icon-url';
import { COLLECTION_CATALOG } from './collection-catalog';
import { countLabel } from './plural';
import { formatDamage, formatDuration, parseDamage, parseDuration } from './lineup-display';
import {
  ATTACK_COLLECTION_NODE_STATS,
  COLLECTION_NODE_STATS,
  DEFENSE_COLLECTION_NODE_STATS,
} from './collection-catalog';
import {
  clampAscensionToMinimum,
  formatInvestment as formatInvestmentCode,
  minimumAscensionForHero,
  parseInvestment,
  rosterInvestment,
  sanitizeInvestmentForAscension,
} from './investment';

const SORTED_HEROES = [...HEROES].sort((a, b) => a.name.localeCompare(b.name));
const STORAGE_KEYS = {
  roster: 'll.roster',
  votes: 'll.votes',
  pets: 'll.pets',
  heroLevel: 'll.heroLevel',
  sort: 'll.sort',
} as const;

type LineupSortOrder = 'votes' | 'fewest' | 'new';
const VALID_SORT_ORDERS = new Set<LineupSortOrder>(['votes', 'fewest', 'new']);
export const BACKGROUND_REFRESH_MIN_INTERVAL_MS = 5_000;

function isUnderInvestment(
  have: NonNullable<ReturnType<typeof parseInvestment>>,
  need: NonNullable<Submission['forms'][number]['heroes'][number]['inv']>,
): boolean {
  return (['si', 'furn', 'eng'] as const).some((key) =>
    need[key] !== null && have[key] !== null && have[key]! < need[key]!,
  );
}

function makeEmptyFormation(key: string, label: string): DraftFormation {
  return {
    key,
    label,
    petId: null,
    petLevel: null,
    time: '',
    damage: '',
    notes: '',
    slots: Array.from({ length: 5 }, (): DraftSlot => ({
      hid: null, merc: false, inv: '', ascension: null, collectionId: '', collectionSnapshot: null,
    })),
  };
}

@Injectable({ providedIn: 'root' })
export class LineupsStore {
  private readonly modeSignal = signal('nightmare-corridor');
  private readonly targetSignal = signal<string | null>(null);
  private readonly targetBossSignal = signal<string | null>(null);
  private readonly targetBuffSignal = signal<string | null>(null);
  private readonly teamCountSignal = signal<number | null>(null);
  private readonly useRosterSignal = signal(false);
  private readonly matchSignal = signal<'strict' | 'partial'>('strict');
  private readonly scopeSignal = signal<'all' | 'slot'>('all');
  private readonly checkInvestmentSignal = signal(false);
  private readonly sortSignal = signal<LineupSortOrder>(this.readSavedSort());
  private readonly rosterSignal = signal<Record<string, RosterEntry>>({});
  private readonly petRosterSignal = signal<Record<string, PetRosterEntry>>({});
  private readonly heroLevelSignal = signal<number | null>(null);
  private readonly votesSignal = signal(new Set<number>());
  private readonly submissionsSignal = signal<readonly Submission[]>(SAMPLE_SUBMISSIONS);
  private readonly draftSignal = signal<LineupDraft | null>(null);
  private readonly draftErrorsSignal = signal<readonly string[]>([]);
  private readonly toastSignal = signal<string | null>(null);
  private readonly modesSignal = signal<readonly ModeConfig[]>(MODES);
  private readonly heroesSignal = signal<readonly Hero[]>(SORTED_HEROES);
  private readonly petsSignal = signal<readonly Pet[]>(PETS);
  private readonly collectionsSignal = signal<readonly CollectionInventoryItem[]>([]);
  private readonly collectionCatalogSignal = signal<readonly CollectionCatalogItem[]>(COLLECTION_CATALOG);
  private readonly collectionNodeStatsSignal = signal<readonly CollectionNodeStat[]>(COLLECTION_NODE_STATS);
  private readonly backendErrorSignal = signal<string | null>(null);
  private readonly backendReadySignal = signal(false);
  private readonly auth = inject(AuthService);
  private readonly data = inject(UserDataService);
  private activeUser: User | null = null;
  private backendUserId: string | null | undefined;
  private backendLoadId = 0;
  private privateDataUserId: string | null | undefined;
  private collectionsUserId: string | null | undefined;
  private rosterSaveQueue: Promise<void> = Promise.resolve();
  private backgroundRefreshPromise: Promise<void> | null = null;
  private lastBackendRefreshAt = 0;
  private rosterMutationVersion = 0;
  private pendingRosterSaves = 0;
  private petRosterMutationVersion = 0;
  private pendingPetRosterSaves = 0;
  private heroLevelMutationVersion = 0;
  private pendingHeroLevelSaves = 0;
  private collectionsMutationVersion = 0;
  private pendingCollectionSaves = 0;
  private votesMutationVersion = 0;
  private pendingVoteSaves = 0;
  private readonly rosterDetailsLoadingSignal = signal(false);
  private readonly collectionsLoadingSignal = signal(false);
  private readonly collectionCatalogLoadingSignal = signal(false);
  private collectionCatalogLoaded = false;
  private toastTimeout: ReturnType<typeof setTimeout> | null = null;
  private nextSubmissionId = Math.max(...SAMPLE_SUBMISSIONS.map(({ id }) => id), 0);

  constructor() {
    if (this.data.configured) {
      this.submissionsSignal.set([]);
    } else {
      this.rosterSignal.set(this.readStorage<Record<string, RosterEntry>>(STORAGE_KEYS.roster, {}));
      this.votesSignal.set(new Set(this.readStorage<number[]>(STORAGE_KEYS.votes, [])));
      this.petRosterSignal.set(this.readStorage<Record<string, PetRosterEntry>>(STORAGE_KEYS.pets, {}));
      this.heroLevelSignal.set(this.readStorage<number | null>(STORAGE_KEYS.heroLevel, null));
    }
  }

  readonly mode = this.modeSignal.asReadonly();
  readonly target = this.targetSignal.asReadonly();
  readonly targetBoss = this.targetBossSignal.asReadonly();
  readonly targetBuff = this.targetBuffSignal.asReadonly();
  readonly teamCount = this.teamCountSignal.asReadonly();
  readonly useRoster = this.useRosterSignal.asReadonly();
  readonly match = this.matchSignal.asReadonly();
  readonly scope = this.scopeSignal.asReadonly();
  readonly checkInvestment = this.checkInvestmentSignal.asReadonly();
  readonly sort = this.sortSignal.asReadonly();
  readonly roster = this.rosterSignal.asReadonly();
  readonly petRoster = this.petRosterSignal.asReadonly();
  readonly heroLevel = this.heroLevelSignal.asReadonly();
  readonly votes = this.votesSignal.asReadonly();
  readonly submissions = this.submissionsSignal.asReadonly();
  readonly draft = this.draftSignal.asReadonly();
  readonly draftErrors = this.draftErrorsSignal.asReadonly();
  readonly toast = this.toastSignal.asReadonly();
  readonly modes = this.modesSignal.asReadonly();
  readonly heroes = this.heroesSignal.asReadonly();
  readonly pets = this.petsSignal.asReadonly();
  readonly petRosterCount = computed(() => Object.keys(this.petRosterSignal()).length);
  readonly collections = this.collectionsSignal.asReadonly();
  readonly collectionCatalog = this.collectionCatalogSignal.asReadonly();
  readonly collectionNodeStats = this.collectionNodeStatsSignal.asReadonly();
  readonly collectionCatalogLoading = this.collectionCatalogLoadingSignal.asReadonly();
  readonly backendError = this.backendErrorSignal.asReadonly();
  readonly backendReady = this.backendReadySignal.asReadonly();
  readonly rosterDetailsLoading = this.rosterDetailsLoadingSignal.asReadonly();
  readonly collectionsLoading = this.collectionsLoadingSignal.asReadonly();

  readonly activeMode = computed(() => this.getMode(this.modeSignal()));
  readonly rosterCount = computed(() => Object.keys(this.rosterSignal()).length);
  readonly modeSubmissionCount = computed(() =>
    this.submissionsSignal().filter(({ mode }) => mode === this.modeSignal()).length,
  );
  readonly visibleSubmissions = computed((): readonly EvaluatedSubmission[] => {
    const roster = this.rosterSignal();
    const rosterSize = Object.keys(roster).length;
    const currentMode = this.modeSignal();
    const selectedTarget = this.targetSignal();
    const selectedBoss = this.targetBossSignal();
    const selectedBuff = this.targetBuffSignal();
    const teamCount = this.teamCountSignal();
    const useRoster = this.useRosterSignal() && rosterSize > 0;
    const checkInvestment = this.checkInvestmentSignal();
    const match = this.matchSignal();
    const scope = this.scopeSignal();
    const votes = this.votesSignal();
    const sort = this.sortSignal();

    const petRoster = this.petRosterSignal();
    const rows = this.submissionsSignal()
      .filter((submission) => {
        if (submission.mode !== currentMode) return false;
        if (teamCount !== null && submission.forms.length !== teamCount) return false;
        if (currentMode === 'hunting-fields-contract' && (selectedBoss || selectedBuff)) {
          const [boss, buff] = submission.target.split(' — ');
          if (selectedBoss && boss?.trim() !== selectedBoss) return false;
          if (selectedBuff && buff?.trim() !== selectedBuff) return false;
        } else if (selectedTarget && submission.target !== selectedTarget) {
          return false;
        }
        return true;
      })
    .map((submission) => this.evaluateSubmission(
      submission, roster, petRoster, this.heroLevelSignal(), useRoster, checkInvestment, votes, scope,
    ));
    const filtered = match === 'strict' ? rows.filter(({ gap }) => gap === 0) : rows;
    filtered.sort((a, b) => sort === 'new'
      ? a.submission.days - b.submission.days
      : sort === 'fewest'
        ? a.gap - b.gap || this.voteCount(b.submission, votes) - this.voteCount(a.submission, votes)
        : this.voteCount(b.submission, votes) - this.voteCount(a.submission, votes) || a.gap - b.gap);
    return filtered;
  });

  async initializeBackend(user: User | null): Promise<void> {
    if (!this.data.configured) {
      this.backendReadySignal.set(true);
      return;
    }
    const userId = user?.id ?? null;
    if (this.backendUserId === userId) return;
    this.backendUserId = userId;
    const loadId = ++this.backendLoadId;
    this.activeUser = user;
    this.lastBackendRefreshAt = 0;
    this.rosterDetailsLoadingSignal.set(false);
    this.collectionsLoadingSignal.set(false);
    this.privateDataUserId = null;
    this.collectionsUserId = null;
    this.rosterSignal.set({});
    this.petRosterSignal.set({});
    this.heroLevelSignal.set(null);
    this.collectionsSignal.set([]);
    this.votesSignal.set(new Set());
    this.backendReadySignal.set(false);
    this.backendErrorSignal.set(null);
    try {
      const [reference, submissions] = await Promise.all([
        this.data.loadReferenceData(),
        this.data.loadSubmissions(),
      ]);
      if (loadId !== this.backendLoadId) return;
      if (reference.modes.length === 0) throw new Error('No enabled game modes are configured in the database.');
      if (reference.heroes.length === 0) throw new Error('No heroes are configured in the database. Add heroes before using accounts.');
      this.modesSignal.set(reference.modes);
      this.heroesSignal.set([...reference.heroes].sort((a, b) => displayHeroName(a).localeCompare(displayHeroName(b))));
      this.petsSignal.set(reference.pets);
      this.submissionsSignal.set(submissions);
      if (!reference.modes.some((mode) => mode.slug === this.modeSignal())) {
        this.modeSignal.set(reference.modes[0].slug);
      }
      if (user) {
        const [roster, votes] = await Promise.all([
          this.data.loadRoster(),
          this.data.loadVotes(user.id),
        ]);
        if (loadId !== this.backendLoadId) return;
        this.rosterSignal.set(roster);
        this.votesSignal.set(new Set(votes));
      } else {
        this.rosterSignal.set({});
        this.petRosterSignal.set({});
        this.heroLevelSignal.set(null);
        this.collectionsSignal.set([]);
        this.votesSignal.set(new Set());
      }
      this.lastBackendRefreshAt = Date.now();
    } catch (error) {
      if (loadId !== this.backendLoadId) return;
      this.reportBackendError(error, 'Could not load account data.');
    } finally {
      if (loadId === this.backendLoadId) this.backendReadySignal.set(true);
    }
  }

  async loadRosterDetails(): Promise<void> {
    const user = this.activeUser;
    if (!user || !this.data.configured || !this.backendReadySignal() || this.privateDataUserId === user.id || this.rosterDetailsLoadingSignal()) return;
    const loadId = this.backendLoadId;
    this.rosterDetailsLoadingSignal.set(true);
    try {
      const [petRoster, heroLevel] = await Promise.all([
        this.data.loadPetRoster(),
        this.data.loadHeroLevel(),
      ]);
      if (loadId !== this.backendLoadId || this.activeUser?.id !== user.id) return;
      this.petRosterSignal.set(petRoster);
      this.heroLevelSignal.set(heroLevel);
      this.privateDataUserId = user.id;
    } catch (error) {
      this.reportBackendError(error, 'Could not load roster details.');
    } finally {
      if (loadId === this.backendLoadId) this.rosterDetailsLoadingSignal.set(false);
    }
  }

  async loadCollections(): Promise<void> {
    await this.loadCollectionCatalog();
    const user = this.activeUser;
    if (!user || !this.data.configured || !this.backendReadySignal() || this.collectionsUserId === user.id || this.collectionsLoadingSignal()) return;
    const loadId = this.backendLoadId;
    this.collectionsLoadingSignal.set(true);
    try {
      const collections = await this.data.loadCollections();
      if (loadId !== this.backendLoadId || this.activeUser?.id !== user.id) return;
      this.collectionsSignal.set(collections);
      this.collectionsUserId = user.id;
    } catch (error) {
      this.reportBackendError(error, 'Could not load collections.');
    } finally {
      if (loadId === this.backendLoadId) this.collectionsLoadingSignal.set(false);
    }
  }

  async loadCollectionCatalog(): Promise<void> {
    if (!this.data.configured || this.collectionCatalogLoaded || this.collectionCatalogLoadingSignal()) return;
    this.collectionCatalogLoadingSignal.set(true);
    try {
      const referenceData = await this.data.loadCollectionCatalog();
      this.collectionCatalogSignal.set(referenceData.catalog);
      this.collectionNodeStatsSignal.set(referenceData.nodeStats);
      this.collectionCatalogLoaded = true;
    } catch (error) {
      this.collectionCatalogSignal.set([]);
      this.collectionNodeStatsSignal.set([]);
      this.reportBackendError(error, 'Could not load the collection catalog.');
    } finally {
      this.collectionCatalogLoadingSignal.set(false);
    }
  }

  async refreshInBackground(options?: {
    readonly minIntervalMs?: number;
    readonly includeRosterDetails?: boolean;
    readonly includeCollections?: boolean;
  }): Promise<void> {
    if (!this.data.configured || !this.backendReadySignal()) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (this.backgroundRefreshPromise) return this.backgroundRefreshPromise;

    const minIntervalMs = options?.minIntervalMs ?? BACKGROUND_REFRESH_MIN_INTERVAL_MS;
    if (minIntervalMs > 0 && Date.now() - this.lastBackendRefreshAt < minIntervalMs) return;

    const loadId = this.backendLoadId;
    const user = this.activeUser;
    const userId = user?.id ?? null;
    const shouldRefreshRosterDetails = Boolean(
      user && (this.privateDataUserId === user.id || options?.includeRosterDetails) && !this.rosterDetailsLoadingSignal(),
    );
    const shouldRefreshCollections = Boolean(
      user && (this.collectionsUserId === user.id || options?.includeCollections) && !this.collectionsLoadingSignal(),
    );
    const shouldRefreshCollectionCatalog =
      (this.collectionCatalogLoaded || Boolean(options?.includeCollections)) && !this.collectionCatalogLoadingSignal();

    const rosterVersion = this.rosterMutationVersion;
    const petRosterVersion = this.petRosterMutationVersion;
    const heroLevelVersion = this.heroLevelMutationVersion;
    const collectionsVersion = this.collectionsMutationVersion;
    const votesVersion = this.votesMutationVersion;

    const task = (async () => {
      try {
        const [
          reference,
          submissions,
          roster,
          votes,
          petRoster,
          heroLevel,
          collections,
          collectionCatalogData,
        ] = await Promise.all([
          this.data.loadReferenceData(),
          this.data.loadSubmissions(),
          user ? this.data.loadRoster() : Promise.resolve(null),
          user ? this.data.loadVotes(user.id) : Promise.resolve(null),
          shouldRefreshRosterDetails ? this.data.loadPetRoster() : Promise.resolve(null),
          shouldRefreshRosterDetails ? this.data.loadHeroLevel() : Promise.resolve(null),
          shouldRefreshCollections ? this.data.loadCollections() : Promise.resolve(null),
          shouldRefreshCollectionCatalog ? this.data.loadCollectionCatalog() : Promise.resolve(null),
        ]);

        if (loadId !== this.backendLoadId || (this.activeUser?.id ?? null) !== userId) return;

        if (reference.modes.length > 0 && reference.heroes.length > 0) {
          this.modesSignal.set(reference.modes);
          this.heroesSignal.set([...reference.heroes].sort((a, b) => displayHeroName(a).localeCompare(displayHeroName(b))));
          this.petsSignal.set(reference.pets);
          if (!reference.modes.some((mode) => mode.slug === this.modeSignal())) {
            this.modeSignal.set(reference.modes[0].slug);
          }
        }

        this.submissionsSignal.set(submissions);

        if (collectionCatalogData) {
          this.collectionCatalogSignal.set(collectionCatalogData.catalog);
          this.collectionNodeStatsSignal.set(collectionCatalogData.nodeStats);
          this.collectionCatalogLoaded = true;
        }

        if (user) {
          if (roster !== null && this.pendingRosterSaves === 0 && this.rosterMutationVersion === rosterVersion) {
            this.rosterSignal.set(roster);
          }
          if (votes !== null && this.pendingVoteSaves === 0 && this.votesMutationVersion === votesVersion) {
            this.votesSignal.set(new Set(votes));
          }
          if (shouldRefreshRosterDetails) {
            if (petRoster !== null && this.pendingPetRosterSaves === 0 && this.petRosterMutationVersion === petRosterVersion) {
              this.petRosterSignal.set(petRoster);
            }
            if (this.pendingHeroLevelSaves === 0 && this.heroLevelMutationVersion === heroLevelVersion) {
              this.heroLevelSignal.set(heroLevel);
            }
            this.privateDataUserId = user.id;
          }
          if (shouldRefreshCollections) {
            if (collections !== null && this.pendingCollectionSaves === 0 && this.collectionsMutationVersion === collectionsVersion) {
              this.collectionsSignal.set(collections);
            }
            this.collectionsUserId = user.id;
          }
        }

        this.backendErrorSignal.set(null);
        this.lastBackendRefreshAt = Date.now();
      } catch (error) {
        if (loadId !== this.backendLoadId) return;
        console.warn('Background data refresh failed; keeping cached data.', error);
      }
    })();

    this.backgroundRefreshPromise = task;
    try {
      await task;
    } finally {
      if (this.backgroundRefreshPromise === task) {
        this.backgroundRefreshPromise = null;
      }
    }
  }

  setMode(slug: string): void {
    this.getMode(slug);
    this.modeSignal.set(slug);
    this.targetSignal.set(null);
    this.targetBossSignal.set(null);
    this.targetBuffSignal.set(null);
    this.teamCountSignal.set(null);
    this.scopeSignal.set('all');
  }

  setTeamCount(count: number | null): void {
    this.teamCountSignal.set(count);
  }

  setTarget(target: string | null): void {
    this.targetSignal.set(target || null);
  }

  setTargetBoss(boss: string | null): void {
    this.targetBossSignal.set(boss || null);
  }

  setTargetBuff(buff: string | null): void {
    this.targetBuffSignal.set(buff || null);
  }

  setMatch(match: 'strict' | 'partial'): void {
    this.matchSignal.set(match);
  }

  setScope(scope: 'all' | 'slot'): void {
    this.scopeSignal.set(scope);
  }

  setUseRoster(checked: boolean): void {
    this.useRosterSignal.set(checked);
  }

  setCheckInvestment(checked: boolean): void {
    this.checkInvestmentSignal.set(checked);
  }

  setSort(sort: LineupSortOrder): void {
    this.sortSignal.set(sort);
    this.writeStorage(STORAGE_KEYS.sort, sort);
  }

  toggleVote(id: number): void {
    if (this.data.configured) {
      if (!this.activeUser) {
        this.showToast('Sign in to vote on lineups.');
        return;
      }
      this.votesMutationVersion++;
      this.pendingVoteSaves++;
      void this.data.toggleVote(id).then(async (voted) => {
        const votes = new Set(this.votesSignal());
        if (voted) votes.add(id);
        else votes.delete(id);
        this.votesSignal.set(votes);
        this.submissionsSignal.set(await this.data.loadSubmissions());
      }).catch((error: unknown) => this.reportBackendError(error, 'Could not save your vote.'))
        .finally(() => {
          this.pendingVoteSaves--;
        });
      return;
    }
    const votes = new Set(this.votesSignal());
    if (votes.has(id)) votes.delete(id);
    else votes.add(id);
    this.votesSignal.set(votes);
    this.writeStorage(STORAGE_KEYS.votes, [...votes]);
  }

  toggleHero(heroId: number): void {
    const roster = { ...this.rosterSignal() };
    if (roster[heroId]) delete roster[heroId];
    else roster[heroId] = { inv: '' };
    this.rosterSignal.set(roster);
    this.saveRoster(roster);
    if (this.activeUser) void this.persistRoster();
  }

  selectAllHeroes(): void {
    const roster = { ...this.rosterSignal() };
    for (const hero of this.heroesSignal()) roster[hero.id] ??= { inv: '' };
    this.rosterSignal.set(roster);
    this.saveRoster(roster);
    if (this.activeUser) void this.persistRoster();
  }

  clearRoster(): void {
    this.rosterSignal.set({});
    this.saveRoster({});
    if (this.activeUser) void this.persistRoster();
  }

  setHeroLevel(value: number | null): void {
    const level = value !== null && Number.isInteger(value) && value >= 1 && value <= 32767 ? value : null;
    this.heroLevelMutationVersion++;
    this.heroLevelSignal.set(level);
    if (!this.data.configured) this.writeStorage(STORAGE_KEYS.heroLevel, level);
    if (this.activeUser) void this.persistHeroLevel();
  }

  togglePet(petId: number): void {
    const roster = { ...this.petRosterSignal() };
    if (roster[petId]) delete roster[petId];
    else roster[petId] = { level: 1 };
    this.savePetRoster(roster);
    if (this.activeUser) void this.persistPetRoster();
  }

  selectAllPets(): void {
    const roster = { ...this.petRosterSignal() };
    for (const pet of this.petsSignal()) roster[pet.id] ??= { level: 1 };
    this.savePetRoster(roster);
    if (this.activeUser) void this.persistPetRoster();
  }

  petMaxFor(petId: number | null): number {
    return petMaxLevel(this.pets().find((pet) => pet.id === petId)?.kind);
  }

  clearPetRoster(): void {
    this.savePetRoster({});
    if (this.activeUser) void this.persistPetRoster();
  }

  updatePetLevel(petId: number, value: number): void {
    if (!Number.isInteger(value) || value < 1 || value > this.petMaxFor(petId) || !this.petRosterSignal()[petId]) return;
    const roster = { ...this.petRosterSignal(), [petId]: { level: value } };
    this.savePetRoster(roster);
    if (this.activeUser) void this.persistPetRoster();
  }

  setAllPetLevels(value: number): void {
    if (!Number.isInteger(value) || value < 1 || value > PET_MAX_LEVEL) return;
    const roster = Object.fromEntries(
      Object.keys(this.petRosterSignal()).map((petId) => [petId, { level: Math.min(value, this.petMaxFor(Number(petId))) }]),
    );
    this.savePetRoster(roster);
    if (this.activeUser) void this.persistPetRoster();
  }

  updateRosterInvestment(heroId: number, investment: string): boolean {
    const roster = this.rosterSignal();
    if (!roster[heroId]) return false;
    const parsed = parseInvestment(investment);
    if (investment.trim() && !parsed) return false;
    const entry = { ...roster[heroId], inv: investment };
    if (parsed) {
      entry.si = parsed.si;
      entry.furn = parsed.furn;
      entry.eng = parsed.eng;
    } else {
      delete entry.si;
      delete entry.furn;
      delete entry.eng;
    }
    const updated = { ...roster, [heroId]: entry };
    this.rosterSignal.set(updated);
    this.saveRoster(updated);
    if (this.activeUser) void this.persistRoster();
    return true;
  }

  updateRosterAscension(heroId: number, ascension: AscensionRank | null): boolean {
    const roster = this.rosterSignal();
    const currentEntry = roster[heroId];
    if (!currentEntry) return false;

    const hero = this.heroesSignal().find((h) => h.id === heroId);
    const nextAscension = hero ? clampAscensionToMinimum(ascension, minimumAscensionForHero(hero)) : ascension;

    const parsed = rosterInvestment(currentEntry);
    const sanitized = sanitizeInvestmentForAscension(parsed, nextAscension);
    const hasSanitizedChanges = sanitized !== null && (
      sanitized.si !== parsed?.si ||
      sanitized.furn !== parsed?.furn ||
      sanitized.eng !== parsed?.eng
    );

    const updatedEntry: RosterEntry = {
      ...currentEntry,
      ascension: nextAscension,
      ...(hasSanitizedChanges
        ? {
            inv: formatInvestmentCode(sanitized),
            si: sanitized.si,
            furn: sanitized.furn,
            eng: sanitized.eng,
          }
        : {}),
    };

    const updated = { ...roster, [heroId]: updatedEntry };
    this.rosterSignal.set(updated);
    this.saveRoster(updated);
    if (this.activeUser) void this.persistRoster();
    return true;
  }

  updateRosterInvestmentPart(heroId: number, part: 'si' | 'furn' | 'eng', value: number | null): boolean {
    const ranges = { si: [0, 50], furn: [0, 36], eng: [0, 100] } as const;
    const [min, max] = ranges[part];
    if (value !== null && (!Number.isInteger(value) || value < min || value > max)) return false;
    const existing = this.rosterSignal()[heroId];
    if (!existing) return false;

    const investment = rosterInvestment(existing) ?? { si: null, furn: null, eng: null };
    const updated = { ...investment, [part]: value };
    const roster = this.rosterSignal();
    const updatedRoster = {
      ...roster,
      [heroId]: {
        ...existing,
        inv: formatInvestmentCode(updated),
        si: updated.si,
        furn: updated.furn,
        eng: updated.eng,
      },
    };
    this.rosterSignal.set(updatedRoster);
    this.saveRoster(updatedRoster);
    if (this.activeUser) void this.persistRoster();
    return true;
  }

  async saveCollection(collection: CollectionInventoryItem | Omit<CollectionInventoryItem, 'id'>): Promise<boolean> {
    this.collectionsMutationVersion++;
    this.pendingCollectionSaves++;
    try {
      const saved = await this.data.saveCollection(collection);
      this.collectionsSignal.update((items) => {
        const withoutOld = items.filter((item) => item.id !== saved.id);
        return [...withoutOld, saved].sort((a, b) => a.name.localeCompare(b.name));
      });
      this.showToast('Collection saved.');
      return true;
    } catch (error) {
      this.reportBackendError(error, 'Could not save collection.');
      return false;
    } finally {
      this.pendingCollectionSaves--;
    }
  }

  async deleteCollection(id: string): Promise<boolean> {
    this.collectionsMutationVersion++;
    this.pendingCollectionSaves++;
    try {
      await this.data.deleteCollection(id);
      this.collectionsSignal.update((items) => items.filter((item) => item.id !== id));
      this.showToast('Collection deleted.');
      return true;
    } catch (error) {
      this.reportBackendError(error, 'Could not delete collection.');
      return false;
    } finally {
      this.pendingCollectionSaves--;
    }
  }

  updateCollectionAssignment(slotIndex: number, collectionId: string): void {
    this.updateDraft((draft) => {
      draft.forms[draft.cur].slots[slotIndex].collectionId = collectionId;
      draft.forms[draft.cur].slots[slotIndex].collectionSnapshot = null;
    });
  }

  updateDraftAscension(value: AscensionRank | null, slotIndex: number): void {
    this.updateDraft((draft) => {
      const slot = draft.forms[draft.cur].slots[slotIndex];
      const hero = slot.hid !== null ? this.heroesSignal().find((h) => h.id === slot.hid) : undefined;
      const nextAscension = hero ? clampAscensionToMinimum(value, minimumAscensionForHero(hero)) : value;
      slot.ascension = nextAscension;
      const parsed = parseInvestment(slot.inv);
      if (parsed) {
        const sanitized = sanitizeInvestmentForAscension(parsed, nextAscension);
        if (
          sanitized &&
          (sanitized.si !== parsed.si ||
            sanitized.furn !== parsed.furn ||
            sanitized.eng !== parsed.eng)
        ) {
          slot.inv = formatInvestmentCode(sanitized);
        }
      }
    });
  }

  startDraftCollectionSnapshot(slotIndex: number, heroClass?: string | null): void {
    const catalogItem = this.collectionCatalogSignal().find((item) => !heroClass || item.class.toLowerCase() === heroClass.toLowerCase());
    if (!catalogItem) {
      this.showToast('The collection catalog is unavailable.');
      return;
    }
    this.updateDraft((draft) => {
      const slot = draft.forms[draft.cur].slots[slotIndex];
      slot.collectionId = '';
      slot.collectionSnapshot = {
        catalogId: catalogItem.id,
        name: catalogItem.name,
        class: catalogItem.class,
        nodes: [],
      };
    });
  }

  updateDraftCollectionSnapshot(
    slotIndex: number,
    catalogId: number,
    nodes: readonly CollectionNode[],
    heroClass?: string | null,
  ): void {
    const catalogItem = this.collectionCatalogSignal().find(({ id }) => id === catalogId);
    if (!catalogItem || (heroClass && catalogItem.class.toLowerCase() !== heroClass.toLowerCase())) {
      this.showToast('Choose a collection that matches this hero’s class.');
      return;
    }
    this.updateDraft((draft) => {
      const slot = draft.forms[draft.cur].slots[slotIndex];
      slot.collectionId = '';
      slot.collectionSnapshot = {
        catalogId: catalogItem.id,
        name: catalogItem.name,
        class: catalogItem.class,
        nodes: [...nodes],
      };
    });
  }

  setDraftCollectionRecommendationMode(slotIndex: number, enabled: boolean): void {
    const draft = this.draftSignal();
    const snapshot = draft?.forms[draft.cur].slots[slotIndex].collectionSnapshot;
    if (!snapshot) return;
    this.updateDraft((current) => {
      const slot = current.forms[current.cur].slots[slotIndex];
      slot.collectionSnapshot = enabled
        ? {
            ...snapshot,
            nodes: [],
            recommendation: snapshot.recommendation ?? { level: 1, attackStats: [], defenseStats: [] },
          }
        : {
            ...snapshot,
            nodes: [],
            recommendation: undefined,
          };
    });
  }

  updateDraftCollectionRecommendation(
    slotIndex: number,
    catalogId: number,
    recommendation: CollectionRecommendationSpec,
    heroClass?: string | null,
  ): void {
    const catalogItem = this.collectionCatalogSignal().find(({ id }) => id === catalogId);
    if (!catalogItem || (heroClass && catalogItem.class.toLowerCase() !== heroClass.toLowerCase())) {
      this.showToast('Choose a collection that matches this hero’s class.');
      return;
    }
    this.updateDraft((draft) => {
      const slot = draft.forms[draft.cur].slots[slotIndex];
      slot.collectionId = '';
      slot.collectionSnapshot = {
        catalogId: catalogItem.id,
        name: catalogItem.name,
        class: catalogItem.class,
        nodes: [],
        recommendation: {
          level: recommendation.level,
          attackStats: [...new Set(recommendation.attackStats)],
          defenseStats: [...new Set(recommendation.defenseStats)],
        },
      };
    });
  }

  clearDraftCollection(slotIndex: number): void {
    this.updateDraft((draft) => {
      const slot = draft.forms[draft.cur].slots[slotIndex];
      slot.collectionId = '';
      slot.collectionSnapshot = null;
    });
  }

  openDraft(): void {
    this.draftErrorsSignal.set([]);
    this.draftSignal.set(this.newDraft(this.modeSignal()));
  }

  closeDraft(): void {
    this.draftSignal.set(null);
    this.draftErrorsSignal.set([]);
  }

  applyImportedDraft(imported: {
    readonly mode: string;
    readonly target: string;
    readonly notes?: string;
    readonly damage?: string;
    readonly totalTime?: string;
    readonly placementType?: 'rank' | 'percent';
    readonly placementValue?: string;
    readonly formations: readonly DraftFormation[];
  }): void {
    const draft = this.buildImportedDraft(imported);
    this.draftErrorsSignal.set([]);
    this.draftSignal.set(draft);
  }

  get backendConfigured(): boolean {
    return this.data.configured;
  }

  get isAuthenticated(): boolean {
    return Boolean(this.activeUser);
  }

  validateImportedLineup(
    imported: {
      readonly mode: string;
      readonly target: string;
      readonly notes?: string;
      readonly damage?: string;
      readonly totalTime?: string;
      readonly placementType?: 'rank' | 'percent';
      readonly placementValue?: string;
      readonly formations: readonly DraftFormation[];
    },
    formValue: SubmissionFormValue & { readonly totalTime?: string },
  ): string[] {
    const draft = this.buildImportedDraft(imported);
    const mode = this.getMode(draft.mode);
    return this.validateDraft(draft, formValue, mode);
  }

  async submitImportedLineup(
    imported: {
      readonly mode: string;
      readonly target: string;
      readonly notes?: string;
      readonly damage?: string;
      readonly totalTime?: string;
      readonly placementType?: 'rank' | 'percent';
      readonly placementValue?: string;
      readonly formations: readonly DraftFormation[];
    },
    formValue: SubmissionFormValue & { readonly totalTime?: string },
    options?: { readonly skipReload?: boolean },
  ): Promise<{ readonly ok: boolean; readonly errors: readonly string[] }> {
    const draft = this.buildImportedDraft(imported);
    const mode = this.getMode(draft.mode);
    const errors = this.validateDraft(draft, formValue, mode);
    if (errors.length) {
      return { ok: false, errors };
    }
    if (this.data.configured && !this.activeUser) {
      return { ok: false, errors: ['Sign in before submitting a lineup.'] };
    }
    const { result, heroLevel, forms } = this.buildSubmissionPayload(draft, formValue, mode);
    if (this.data.configured) {
      try {
        await this.data.submitLineup({
          mode_slug: draft.mode,
          target_slug: mode.targetSlugs?.[formValue.target],
          hero_level: heroLevel,
          result,
          notes: formValue.notes.trim(),
          formations: forms.map((form, idx) => ({
            slot_key: form.key,
            slot_label: form.label,
            pet_id: form.petId,
            pet_level: form.petLevel,
            sp_hero_id: form.spHeroId ?? null,
            time_seconds: form.timeSeconds,
            damage: form.damage,
            notes: form.notes || null,
            heroes: draft.forms[idx].slots.flatMap((slot, position) => slot.hid === null ? [] : [{
              position,
              hero_id: slot.hid,
              is_merc: slot.merc,
              si: parseInvestment(slot.inv)?.si,
              furniture: parseInvestment(slot.inv)?.furn,
              engraving: parseInvestment(slot.inv)?.eng,
              ascension: slot.ascension,
              collection_id: slot.collectionSnapshot ? null : slot.collectionId || null,
              collection: slot.collectionSnapshot ? {
                catalog_id: slot.collectionSnapshot.catalogId,
                nodes: (slot.collectionSnapshot.recommendation ? [] : slot.collectionSnapshot.nodes).map((node) => ({
                  slot_index: node.slotIndex,
                  stat_type: node.stat,
                  tier: node.tier,
                })),
                ...(slot.collectionSnapshot.recommendation ? {
                  recommendation: {
                    level: slot.collectionSnapshot.recommendation.level,
                    attack_stats: slot.collectionSnapshot.recommendation.attackStats,
                    defense_stats: slot.collectionSnapshot.recommendation.defenseStats,
                  },
                } : {}),
              } : null,
            }]),
          })),
        });
        if (!options?.skipReload) {
          this.submissionsSignal.set(await this.data.loadSubmissions());
        }
        return { ok: true, errors: [] };
      } catch (error) {
        const message = error instanceof Error && error.message ? error.message : 'Could not submit lineup.';
        return { ok: false, errors: [message] };
      }
    }
    const newSubmission: Submission = {
      id: ++this.nextSubmissionId,
      mode: draft.mode,
      target: formValue.target,
      up: 0,
      days: 0,
      result,
      forms,
      notes: formValue.notes.trim(),
      by: 'you',
      heroLevel,
    };
    this.submissionsSignal.update((submissions) => [newSubmission, ...submissions]);
    return { ok: true, errors: [] };
  }

  async reloadSubmissions(): Promise<void> {
    if (!this.data.configured) return;
    this.submissionsSignal.set(await this.data.loadSubmissions());
  }

  private buildImportedDraft(imported: {
    readonly mode: string;
    readonly target: string;
    readonly notes?: string;
    readonly damage?: string;
    readonly totalTime?: string;
    readonly placementType?: 'rank' | 'percent';
    readonly placementValue?: string;
    readonly formations: readonly DraftFormation[];
  }): LineupDraft {
    const mode = this.getMode(imported.mode);
    const baseForms = mode.targetFormations?.[imported.target] ?? mode.formations ?? [];
    let forms: DraftFormation[];
    if (mode.variable) {
      const desiredCount = Math.min(
        mode.variable.max,
        Math.max(mode.variable.min, imported.formations.length || (mode.variable.default ?? mode.variable.min)),
      );
      forms = Array.from({ length: desiredCount }, (_, index) => {
        const key = `t${index + 1}`;
        const label = `Team ${index + 1}`;
        const source = imported.formations[index];
        if (!source) return makeEmptyFormation(key, label);
        return {
          ...source,
          key,
          label,
          slots: source.slots.map((slot) => ({ ...slot, merc: mode.mercMax === 0 ? false : slot.merc })),
        };
      });
    } else if (baseForms.length > 0 && imported.formations.length <= baseForms.length) {
      const usedIndices = new Set<number>();
      forms = baseForms.map(({ key, label }, index) => {
        let matchIndex = imported.formations.findIndex(
          (f, i) => !usedIndices.has(i) && (f.key === key || f.label.toLowerCase() === label.toLowerCase()),
        );
        if (matchIndex < 0 && index < imported.formations.length && !usedIndices.has(index) && imported.formations.length === baseForms.length) {
          matchIndex = index;
        }
        if (matchIndex < 0 && imported.formations.length < baseForms.length) {
          // If imported formations have generic keys like round-1..round-3, map by order
          const genericIdx = imported.formations.findIndex(
            (f, i) => !usedIndices.has(i) && f.key === `round-${index + 1}`,
          );
          if (genericIdx >= 0) matchIndex = genericIdx;
        }
        if (matchIndex < 0) return makeEmptyFormation(key, label);
        usedIndices.add(matchIndex);
        const matched = imported.formations[matchIndex];
        return {
          ...matched,
          key,
          label,
          slots: matched.slots.map((slot) => ({ ...slot })),
        };
      });
    } else {
      forms = imported.formations.map((form) => ({
        ...form,
        slots: form.slots.map((slot) => ({ ...slot })),
      }));
    }
    for (const form of forms) this.syncFormationSp(form);
    const firstNonEmpty = forms.findIndex((f) => f.slots.some((s) => s.hid !== null));
    return {
      mode: imported.mode,
      target: imported.target,
      cur: firstNonEmpty >= 0 ? firstNonEmpty : 0,
      slot: -1,
      q: '',
      notes: imported.notes ?? '',
      result: imported.damage
        ? { damage: imported.damage }
        : imported.totalTime
          ? { totalTime: imported.totalTime }
          : imported.placementType && imported.placementValue
            ? { placementType: imported.placementType, placementValue: imported.placementValue }
            : {},
      forms,
    };
  }

  changeDraftMode(slug: string): void {
    this.getMode(slug);
    this.draftErrorsSignal.set([]);
    this.draftSignal.set(this.newDraft(slug));
  }

  updateDraftTarget(target: string): void {
    this.updateDraft((draft) => {
      draft.target = target;
      const mode = this.getMode(draft.mode);
      const formations = mode.targetFormations?.[target];
      if (formations) {
        draft.forms = formations.map(({ key, label }) => makeEmptyFormation(key, label));
        draft.cur = 0;
        draft.slot = -1;
      }
    });
  }

  selectFormation(index: number): void {
    this.updateDraft((draft) => {
      draft.cur = index;
      draft.slot = -1;
    });
  }

  addTeam(): void {
    this.updateDraft((draft) => {
      const mode = this.getMode(draft.mode);
      if (!mode.variable || draft.forms.length >= mode.variable.max) return;
      const number = draft.forms.length + 1;
      draft.forms.push(makeEmptyFormation(`t${number}`, `Team ${number}`));
      draft.cur = number - 1;
      draft.slot = -1;
    });
  }

  setDraftTeamCount(count: number): void {
    this.updateDraft((draft) => {
      const mode = this.getMode(draft.mode);
      if (!mode.variable) return;
      const target = Math.min(mode.variable.max, Math.max(mode.variable.min, Math.trunc(count)));
      while (draft.forms.length < target) {
        const number = draft.forms.length + 1;
        draft.forms.push(makeEmptyFormation(`t${number}`, `Team ${number}`));
      }
      if (draft.forms.length > target) draft.forms.length = target;
      draft.cur = Math.min(draft.cur, draft.forms.length - 1);
      draft.slot = -1;
    });
  }

  removeTeam(): void {
    this.updateDraft((draft) => {
      const mode = this.getMode(draft.mode);
      if (!mode.variable || draft.forms.length <= mode.variable.min) return;
      draft.forms.pop();
      draft.cur = Math.min(draft.cur, draft.forms.length - 1);
      draft.slot = -1;
    });
  }

  selectSlot(index: number): void {
    this.updateDraft((draft) => {
      draft.slot = draft.slot === index ? -1 : index;
    });
  }

  clearSlot(index: number): void {
    this.updateDraft((draft) => {
      const formation = draft.forms[draft.cur];
      formation.slots[index] = {
        hid: null, merc: false, inv: '', ascension: null, collectionId: '', collectionSnapshot: null,
      };
      this.syncFormationSp(formation);
    });
  }

  pickHero(heroId: number, targetSlot?: number): void {
    this.updateDraft((draft) => {
      const mode = this.getMode(draft.mode);
      const formation = draft.forms[draft.cur];
      if (formation.slots.some(({ hid }) => hid === heroId)) {
        this.showToast('That hero is already in this team.');
        return;
      }
      if (mode.uniqueAcross && draft.forms.some((form) => form.slots.some(({ hid }) => hid === heroId))) {
        this.showToast('A hero can only appear once per run in this mode.');
        return;
      }
      const slotIndex = targetSlot ?? (draft.slot >= 0 ? draft.slot : formation.slots.findIndex(({ hid }) => hid === null));
      if (slotIndex < 0) {
        this.showToast('This team is full. Remove a hero first.');
        return;
      }
      formation.slots[slotIndex] = {
        hid: heroId, merc: false, inv: '', ascension: null, collectionId: '', collectionSnapshot: null,
      };
      this.syncFormationSp(formation);
      draft.slot = formation.slots.findIndex(({ hid }) => hid === null);
    });
  }

  updateDraftSpHero(heroId: number | null): void {
    this.updateDraft((draft) => {
      draft.forms[draft.cur].spHeroId = heroId;
    });
  }

  private syncFormationSp(formation: DraftFormation): void {
    const heroesById = new Map(this.heroesSignal().map((h) => [h.id, h]));
    const spIds = formation.slots
      .map((s) => (s.hid !== null ? heroesById.get(s.hid) : undefined))
      .filter((h): h is Hero => Boolean(h && isSpCapableHero(h)))
      .map((h) => h.id);
    if (spIds.length === 1) {
      formation.spHeroId = spIds[0];
    } else if (spIds.length === 0) {
      formation.spHeroId = null;
    } else if (formation.spHeroId == null || !spIds.includes(formation.spHeroId)) {
      formation.spHeroId = null;
    }
  }

  updateDraftFormationField(field: 'investment' | 'mercenary', value: string | boolean, slotIndex: number): void {
    this.updateDraft((draft) => {
      const formation = draft.forms[draft.cur];
      if (field === 'investment') formation.slots[slotIndex].inv = String(value);
      else if (Boolean(value) && this.isMercenaryLimitReached(draft, slotIndex)) {
        this.showToast(this.mercenaryLimitMessage(this.getMode(draft.mode).mercMax));
      } else formation.slots[slotIndex].merc = Boolean(value);
    });
  }

  mercenaryLimitReached(slotIndex: number): boolean {
    const draft = this.draftSignal();
    return draft ? this.isMercenaryLimitReached(draft, slotIndex) : false;
  }

  updateDraftPet(petId: number | null): void {
    this.updateDraft((draft) => {
      const formation = draft.forms[draft.cur];
      formation.petId = petId;
      formation.petLevel = petId === null ? null : this.petRosterSignal()[petId]?.level ?? null;
    });
  }

  updateDraftPetLevel(value: number | null): void {
    const petId = this.draftSignal()?.forms[this.draftSignal()!.cur].petId ?? null;
    if (value !== null && (!Number.isInteger(value) || value < 1 || value > this.petMaxFor(petId))) return;
    this.updateDraft((draft) => { draft.forms[draft.cur].petLevel = value; });
  }

  updateDraftTeamNotes(notes: string): void {
    this.updateDraft((draft) => { draft.forms[draft.cur].notes = notes; });
  }

  updateDraftTime(value: string): void {
    this.updateDraft((draft) => { draft.forms[draft.cur].time = value; });
  }

  updateDraftDamage(value: string): void {
    this.updateDraft((draft) => { draft.forms[draft.cur].damage = value; });
  }

  setDraftSearch(query: string): void {
    this.updateDraft((draft) => { draft.q = query; });
  }

  filteredDraftHeroes(): readonly (typeof HEROES)[number][] {
    const draft = this.draftSignal();
    if (!draft) return [];
    const query = draft.q.toLocaleLowerCase();
    return this.heroesSignal().filter((hero) => displayHeroName(hero).toLocaleLowerCase().includes(query));
  }

  heroAlreadySelected(heroId: number): boolean {
    const draft = this.draftSignal();
    if (!draft) return false;
    const mode = this.getMode(draft.mode);
    const forms = mode.uniqueAcross ? draft.forms : [draft.forms[draft.cur]];
    return forms.some((form) => form.slots.some(({ hid }) => hid === heroId));
  }

  async submitDraft(value: SubmissionFormValue & { readonly totalTime?: string }): Promise<void> {
    const draft = this.draftSignal();
    if (!draft) return;
    const mode = this.getMode(draft.mode);
    const errors = this.validateDraft(draft, value, mode);
    if (errors.length) {
      this.draftErrorsSignal.set(errors);
      return;
    }
    this.draftErrorsSignal.set([]);
    if (this.data.configured && !this.activeUser) {
      this.draftErrorsSignal.set(['Sign in before submitting a lineup.']);
      return;
    }

    const { result, heroLevel, forms } = this.buildSubmissionPayload(draft, value, mode);
    if (this.data.configured) {
      const modeForSubmission = this.getMode(draft.mode);
      try {
        await this.data.submitLineup({
          mode_slug: draft.mode,
          target_slug: modeForSubmission.targetSlugs?.[value.target],
          hero_level: heroLevel,
          result,
          notes: value.notes.trim(),
          formations: forms.map((form, idx) => ({
            slot_key: form.key,
            slot_label: form.label,
            pet_id: form.petId,
            pet_level: form.petLevel,
            sp_hero_id: form.spHeroId ?? null,
            time_seconds: form.timeSeconds,
            damage: form.damage,
            notes: form.notes || null,
            heroes: draft.forms[idx].slots.flatMap((slot, position) => slot.hid === null ? [] : [{
              position,
              hero_id: slot.hid,
              is_merc: slot.merc,
              si: parseInvestment(slot.inv)?.si,
              furniture: parseInvestment(slot.inv)?.furn,
              engraving: parseInvestment(slot.inv)?.eng,
              ascension: slot.ascension,
              collection_id: slot.collectionSnapshot ? null : slot.collectionId || null,
              collection: slot.collectionSnapshot ? {
                catalog_id: slot.collectionSnapshot.catalogId,
                nodes: (slot.collectionSnapshot.recommendation ? [] : slot.collectionSnapshot.nodes).map((node) => ({
                  slot_index: node.slotIndex,
                  stat_type: node.stat,
                  tier: node.tier,
                })),
                ...(slot.collectionSnapshot.recommendation ? {
                  recommendation: {
                    level: slot.collectionSnapshot.recommendation.level,
                    attack_stats: slot.collectionSnapshot.recommendation.attackStats,
                    defense_stats: slot.collectionSnapshot.recommendation.defenseStats,
                  },
                } : {}),
              } : null,
            }]),
          })),
        });
        this.submissionsSignal.set(await this.data.loadSubmissions());
        this.modeSignal.set(draft.mode);
        this.targetSignal.set(value.target);
        this.draftSignal.set(null);
        this.showToast('Lineup added.');
        return;
      } catch (error) {
        this.reportBackendError(error, 'Could not submit lineup.');
        return;
      }
    }
    const newSubmission: Submission = {
      id: ++this.nextSubmissionId,
      mode: draft.mode,
      target: value.target,
      up: 0,
      days: 0,
      result,
      forms,
      notes: value.notes.trim(),
      by: 'you',
      heroLevel,
    };
    this.submissionsSignal.update((submissions) => [newSubmission, ...submissions]);
    this.modeSignal.set(draft.mode);
    this.targetSignal.set(value.target);
    this.draftSignal.set(null);
    this.showToast(this.data.configured ? 'Lineup added.' : 'Lineup added. This prototype keeps it in memory only.');
  }

  private buildSubmissionPayload(
    draft: LineupDraft,
    value: SubmissionFormValue & { readonly totalTime?: string },
    mode: ModeConfig,
  ) {
    const result: Record<string, number | boolean | string> = {};
    for (const field of mode.fields) {
      const raw = value[field.k as keyof SubmissionFormValue];
      if (typeof raw === 'string' && !raw.trim()) continue;
      if (field.t === 'bool') result[field.k] = Boolean(raw);
      else if (field.t === 'damage') result[field.k] = parseDamage(String(raw))!;
      else if (field.t === 'dur') result[field.k] = parseDuration(String(raw))!;
      else result[field.k] = Number(raw);
    }
    const heroLevel = draft.mode === 'twisted-realm'
      ? Number(value.rcLevel)
      : this.heroLevelSignal();
    if (draft.mode === 'treasure-scramble' && value.placementValue.trim()) {
      result['placementType'] = value.placementType;
      result['placement'] = Number(value.placementValue);
    }

    const forms = draft.forms.map((form) => {
      const parsedTime = draft.mode === 'nightmare-corridor' ? parseDuration(form.time) : null;
      const parsedDmg = draft.mode === 'cursed-realm' || draft.mode === 'hunting-fields-contract'
        ? parseDamage(form.damage ?? '')
        : null;
      return {
        key: form.key,
        label: form.label,
        beast: this.petName(form.petId) ?? '',
        petId: form.petId,
        petLevel: form.petLevel,
        spHeroId: form.spHeroId ?? null,
        timeSeconds: parsedTime !== null ? Math.max(1, Math.round(parsedTime)) : null,
        damage: parsedDmg !== null && parsedDmg > 0 ? parsedDmg : null,
        notes: form.notes?.trim() ?? '',
        heroes: form.slots.flatMap((slot, pos) => slot.hid === null ? [] : [{
          pos,
          hid: slot.hid,
          merc: slot.merc,
          inv: parseInvestment(slot.inv),
          ascension: slot.ascension,
          collection: slot.collectionSnapshot ?? (slot.collectionId
            ? this.collectionsSignal().find((collection) => collection.id === slot.collectionId) ?? null
            : null),
        }]),
      };
    });
    if ((draft.mode === 'cursed-realm' || draft.mode === 'hunting-fields-contract') && result['damage'] === undefined) {
      const roundDamages = forms.map((f) => f.damage).filter((d): d is number => d !== null && d > 0);
      if (roundDamages.length > 0) {
        result['damage'] = roundDamages.reduce((sum, d) => sum + d, 0);
      }
    }
    if (draft.mode === 'nightmare-corridor') {
      const rawTotal = value.totalTime?.trim();
      const parsedTotal = rawTotal ? parseDuration(rawTotal) : null;
      if (parsedTotal !== null && parsedTotal > 0) {
        result['timeSeconds'] = Math.max(1, Math.round(parsedTotal));
      } else {
        const roundTimes = forms.map((f) => f.timeSeconds).filter((t): t is number => t !== null && t > 0);
        if (roundTimes.length === forms.length && roundTimes.length > 0) {
          result['timeSeconds'] = roundTimes.reduce((sum, t) => sum + t, 0);
        }
      }
    }
    return { result, heroLevel, forms };
  }

  evaluatedSubmission(id: number): EvaluatedSubmission | null {
    const submission = this.submissionsSignal().find((entry) => entry.id === id);
    if (!submission) return null;
    return this.evaluateSubmission(submission, {}, {}, null, false, false, this.votesSignal(), 'all');
  }

  /** Loads and evaluates a single lineup by ID without waiting for the full submissions feed. */
  async loadSubmissionById(id: number): Promise<EvaluatedSubmission | null> {
    const existing = this.evaluatedSubmission(id);
    if (existing) return existing;
    if (!this.data.configured) return null;
    const submission = await this.data.loadSubmissionById(id);
    if (!submission) return null;
    return this.evaluateSubmission(submission, {}, {}, null, false, false, this.votesSignal(), 'all');
  }

  async loadSubmissionsByIds(ids: readonly number[]): Promise<readonly EvaluatedSubmission[]> {
    const uniqueIds = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))];
    if (uniqueIds.length === 0) return [];
    const byId = new Map<number, EvaluatedSubmission>();
    const missingIds: number[] = [];
    for (const id of uniqueIds) {
      const cached = this.evaluatedSubmission(id);
      if (cached) byId.set(id, cached);
      else missingIds.push(id);
    }
    if (missingIds.length > 0 && this.data.configured) {
      const fetched = await this.data.loadSubmissionsByIds(missingIds);
      const votes = this.votesSignal();
      for (const sub of fetched) {
        byId.set(sub.id, this.evaluateSubmission(sub, {}, {}, null, false, false, votes, 'all'));
      }
    }
    return uniqueIds.map((id) => byId.get(id)).filter((row): row is EvaluatedSubmission => row !== undefined);
  }

  async shareLineup(id: number): Promise<void> {
    const url = `${location.origin}/lineup/${id}`;
    try {
      if (typeof navigator.share === 'function') {
        await navigator.share({ title: 'AFK Arena Team Lineups', url });
        return;
      }
      await navigator.clipboard.writeText(url);
      this.showToast('Lineup link copied.');
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      this.showToast('Could not share the link. Copy it from the address bar.');
    }
  }

  showToast(message: string): void {
    this.toastSignal.set(message);
    if (this.toastTimeout) clearTimeout(this.toastTimeout);
    this.toastTimeout = setTimeout(() => this.toastSignal.set(null), 3200);
  }

  heroName(heroId: number): string {
    const hero = this.heroesSignal().find((entry) => entry.id === heroId) ?? HERO_BY_ID.get(heroId);
    if (!hero) throw new Error(`Unknown hero id: ${heroId}`);
    return displayHeroName(hero);
  }

  draftAscension(slotIndex: number): AscensionRank | null {
    const draft = this.draftSignal();
    return draft?.forms[draft.cur].slots[slotIndex].ascension ?? null;
  }

  draftInvestment(slotIndex: number): Investment | null {
    const draft = this.draftSignal();
    return draft ? parseInvestment(draft.forms[draft.cur].slots[slotIndex].inv) : null;
  }

  heroIconUrl(heroId: number): string | null {
    return this.heroesSignal().find((entry) => entry.id === heroId)?.iconUrl ?? null;
  }

  petName(petId: number | null): string | null {
    if (petId === null) return null;
    const pet = this.petsSignal().find((entry) => entry.id === petId);
    if (!pet) throw new Error(`Unknown pet id: ${petId}`);
    return pet.name;
  }

  petIconUrl(petId: number | null): string | null {
    if (petId === null) return null;
    return this.petsSignal().some((entry) => entry.id === petId) ? petIconUrl(petId) : null;
  }

  hue(name: string): number {
    let hash = 0;
    for (const character of name) hash = (hash * 31 + character.charCodeAt(0)) % 360;
    return hash;
  }

  voteCount(submission: Submission, votes = this.votesSignal()): number {
    return submission.up + Number(votes.has(submission.id));
  }

  formatInvestment(investment: Submission['forms'][number]['heroes'][number]['inv']): string {
    return formatInvestmentCode(investment);
  }

  resultLine(submission: Submission): string {
    const result = submission.result;
    if (submission.mode === 'nightmare-corridor') {
      const reportedTimes = submission.forms.filter(({ timeSeconds }) => timeSeconds !== null).length;
      if (reportedTimes === 0) {
        if (result['timeSeconds'] !== undefined) {
          return `${formatDuration(Number(result['timeSeconds']))} total time`;
        }
        return 'Kill times not reported';
      }
      if (reportedTimes < submission.forms.length) return `${reportedTimes} of ${submission.forms.length} kill times reported`;
      const total = submission.forms.reduce((sum, f) => sum + (f.timeSeconds ?? 0), 0);
      return `${countLabel(submission.forms.length, 'boss kill time')} (${formatDuration(total)} total)`;
    }
    if (submission.mode === 'treasure-scramble' || submission.mode === 'heroes-of-esperia') {
      if (result['placement'] === undefined) return 'Result not reported';
      return result['placementType'] === 'rank'
        ? `Rank ${result['placement']}`
        : `Top ${result['placement']}%`;
    }
    if (submission.mode === 'temporal-rift') {
      return result['floor'] === undefined ? 'Floor not reported' : `Floor ${result['floor']}`;
    }
    if (submission.mode === 'dragonforge-trials') {
      if (result['stars'] === undefined) return 'Stars not reported';
      return countLabel(Number(result['stars']), 'star');
    }
    if (result['damage'] === undefined) return 'Damage not reported';
    return `${this.formatDamage(Number(result['damage']))} damage${submission.mode === 'cursed-realm' ? ' in total' : ''}`;
  }

  private initialTeamCount(slug: string, variable: { min: number; max: number; default?: number }): number {
    const selected = this.modeSignal() === slug ? this.teamCountSignal() : null;
    return selected ?? variable.default ?? variable.min;
  }

  private newDraft(slug: string): LineupDraft {
    const mode = this.getMode(slug);
    const result: Record<string, unknown> = {};
    for (const field of mode.fields) if (field.def !== undefined) result[field.k] = field.def;
    const target = this.modeSignal() === slug
      ? (this.targetSignal() ?? (slug === 'nightmare-corridor' ? mode.targets[0] ?? '' : ''))
      : (slug === 'nightmare-corridor' ? mode.targets[0] ?? '' : '');
    const targetFormations = mode.targetFormations?.[target];
    const forms = mode.variable
      ? Array.from({ length: this.initialTeamCount(slug, mode.variable) }, (_, index) => makeEmptyFormation(`t${index + 1}`, `Team ${index + 1}`))
      : (targetFormations ?? mode.formations ?? []).map(({ key, label }) => makeEmptyFormation(key, label));
    return {
      mode: slug,
      target,
      cur: 0,
      slot: -1,
      q: '',
      notes: '',
      result,
      forms,
    };
  }

  private updateDraft(update: (draft: LineupDraft) => void): void {
    const current = this.draftSignal();
    if (!current) return;
    const draft: LineupDraft = {
      ...current,
      result: { ...current.result },
      forms: current.forms.map((form) => ({
        ...form,
        time: form.time,
        slots: form.slots.map((slot) => ({ ...slot })),
      })),
    };
    update(draft);
    this.draftSignal.set(draft);
  }

  private mercenaryLimitMessage(mercMax = 0): string {
    return mercMax === 0
      ? 'Mercenaries are not allowed in this mode.'
      : `Only ${countLabel(mercMax, 'mercenary')} is allowed across this lineup.`;
  }

  private isMercenaryLimitReached(draft: LineupDraft, slotIndex: number): boolean {
    const max = this.getMode(draft.mode).mercMax;
    if (max === undefined) return false;
    const selected = draft.forms.reduce((total, form) => total + form.slots.filter(({ merc }) => merc).length, 0);
    const current = draft.forms[draft.cur].slots[slotIndex];
    return !current.merc && selected >= max;
  }

  private evaluateSubmission(
    submission: Submission,
    roster: Readonly<Record<string, RosterEntry>>,
    petRoster: Readonly<Record<string, PetRosterEntry>>,
    heroLevel: number | null,
    active: boolean,
    checkInvestment: boolean,
    votes: ReadonlySet<number>,
    scope: 'all' | 'slot',
  ): EvaluatedSubmission {
    if (!active) {
      const forms = submission.forms.map(() => ({ statuses: [], missing: 0, missingPet: false, underPetLevel: false }));
      return {
        submission,
        active: false,
        forms,
        missingCount: 0,
        bestSlotMissing: 0,
        missingHeroes: [],
        lowInvestmentHeroes: [],
        missingPetNames: [],
        underLevelPetNames: [],
        heroLevelMismatch: null,
        gap: 0,
      };
    }
    const heroLevelMismatch = checkInvestment && heroLevel !== null && submission.heroLevel !== null
      && heroLevel < submission.heroLevel
      ? { owned: heroLevel, required: submission.heroLevel }
      : null;
    const forms: EvaluatedFormation[] = submission.forms.map((formation) => {
      const statuses = formation.heroes.map((hero): HeroStatus => {
        const owned = roster[hero.hid];
        if (!owned) return 'missing';
        const current = checkInvestment ? rosterInvestment(owned) : null;
        return current && hero.inv && isUnderInvestment(current, hero.inv) ? 'under' : 'ok';
      });
      const ownedPet = formation.petId === null ? undefined : petRoster[formation.petId];
      const missingPet = formation.petId !== null && !ownedPet;
      const underPetLevel = !!ownedPet && checkInvestment && formation.petLevel !== null && ownedPet.level < formation.petLevel;
      return {
        statuses,
        missing: statuses.filter((status) => status !== 'ok').length
          + Number(missingPet) + Number(underPetLevel) + Number(heroLevelMismatch !== null),
        missingPet,
        underPetLevel,
      };
    });
    const missingHeroes = new Set<number>();
    const lowInvestmentHeroes = new Set<number>();
    const missingPetNames: string[] = [];
    const underLevelPetNames: string[] = [];
    submission.forms.forEach((formation, formIndex) => formation.heroes.forEach((hero, heroIndex) => {
      const status = forms[formIndex].statuses[heroIndex];
      if (status === 'missing') missingHeroes.add(hero.hid);
      if (status === 'under') lowInvestmentHeroes.add(hero.hid);
    }));
    submission.forms.forEach((formation, formIndex) => {
      if (formation.petId === null) return;
      if (forms[formIndex].missingPet) missingPetNames.push(formation.beast);
      if (forms[formIndex].underPetLevel) underLevelPetNames.push(formation.beast);
    });
    const totalGap = missingHeroes.size + lowInvestmentHeroes.size + missingPetNames.length
      + underLevelPetNames.length + Number(heroLevelMismatch !== null);
    const bestSlotMissing = Math.min(...forms.map((form) => form.missing));
    const gap = submission.forms.length > 1 && scope === 'slot' ? bestSlotMissing : totalGap;
    return {
      submission,
      active: true,
      forms,
      missingCount: totalGap,
      bestSlotMissing,
      missingHeroes: [...missingHeroes],
      lowInvestmentHeroes: [...lowInvestmentHeroes],
      missingPetNames: [...missingPetNames],
      underLevelPetNames: [...underLevelPetNames],
      heroLevelMismatch,
      gap,
    };
  }

  private validateDraft(draft: LineupDraft, value: SubmissionFormValue, mode: ModeConfig): string[] {
    const errors: string[] = [];
    if (!value.target) errors.push(`Pick a ${mode.targetLabel.toLocaleLowerCase()}.`);
    if (draft.mode === 'twisted-realm') {
      const rcLevel = Number(value.rcLevel);
      if (!value.rcLevel?.trim() || !Number.isInteger(rcLevel) || rcLevel < 1 || rcLevel > 32767) {
        errors.push('Enter a whole-number Resonating Crystal level from 1 to 32767 for this lineup.');
      }
    }
    const formHeroCounts = draft.forms.map((form) => form.slots.filter(({ hid }) => hid !== null).length);
    if (mode.allowPartialFormations) {
      if (formHeroCounts.every((count) => count === 0)) {
        errors.push('Add at least one hero to the lineup.');
      }
    } else if (formHeroCounts.some((count) => count < 5)) {
      errors.push('Fill every hero slot in each team.');
    }
    if (mode.mercMax !== undefined) {
      const mercCount = draft.forms.reduce((total, form) => total + form.slots.filter(({ merc }) => merc).length, 0);
      if (mercCount > mode.mercMax) {
        errors.push(this.mercenaryLimitMessage(mode.mercMax));
      }
    }
    for (const form of draft.forms) {
      const petMax = this.petMaxFor(form.petId);
      if (form.petLevel !== null && (!Number.isInteger(form.petLevel) || form.petLevel < 1 || form.petLevel > petMax)) {
        errors.push(`Pet levels must be between 1 and ${petMax}.`);
      }
      const heroIds = form.slots.flatMap(({ hid }) => hid === null ? [] : [hid]);
      if (new Set(heroIds).size !== heroIds.length) errors.push('A hero can only appear once in each team.');
      if (draft.mode === 'nightmare-corridor' && form.time.trim() && parseDuration(form.time) === null) {
        errors.push(`Enter a valid kill time for ${form.label.toLocaleLowerCase()}.`);
      }
      for (const slot of form.slots) {
        const recommendation = slot.collectionSnapshot?.recommendation;
        if (!recommendation) continue;
        if (!Number.isInteger(recommendation.level) || recommendation.level < 1 || recommendation.level > 3) {
          errors.push('Collection recommendation levels must be between 1 and 3.');
        }
        if (recommendation.attackStats.length > 5 || recommendation.defenseStats.length > 5) {
          errors.push('Choose no more than five acceptable stats for each collection node type.');
        }
        if (
          recommendation.attackStats.some((stat) => !ATTACK_COLLECTION_NODE_STATS.includes(stat)) ||
          recommendation.defenseStats.some((stat) => !DEFENSE_COLLECTION_NODE_STATS.includes(stat))
        ) {
          errors.push('Collection recommendation stats must match their Attack or Defense node group.');
        }
      }
    }
    if (mode.uniqueAcross) {
      const ids = draft.forms.flatMap((form) => form.slots.flatMap(({ hid }) => hid === null ? [] : [hid]));
      if (new Set(ids).size !== ids.length) errors.push('A hero can only appear once per run in this mode.');
    }
    for (const field of mode.fields) {
      const raw = value[field.k as keyof SubmissionFormValue];
      if (typeof raw === 'string' && !raw.trim()) continue;
      if (field.t === 'bool') continue;
      if (field.t === 'damage' && (parseDamage(String(raw)) ?? 0) <= 0) errors.push(`Enter a positive value for ${field.l.toLocaleLowerCase()}.`);
      else if (field.t === 'dur' && parseDuration(String(raw)) === null) errors.push(`Enter a valid ${field.l.toLocaleLowerCase()}.`);
      else if (field.t === 'pct' && (!Number.isFinite(Number(raw)) || Number(raw) < 0 || Number(raw) > 100)) errors.push(`Enter a valid ${field.l.toLocaleLowerCase()}.`);
      else if (field.t === 'int' && (!Number.isInteger(Number(raw)) || Number(raw) <= 0)) {
        errors.push(`Enter a valid value for ${field.l.toLocaleLowerCase()}.`);
      }
      else if (field.t === 'select' && (!Number.isInteger(Number(raw)) || !field.opts?.includes(Number(raw)))) {
        errors.push(`Select a valid value for ${field.l.toLocaleLowerCase()}.`);
      }
    }
    if (draft.mode === 'treasure-scramble') {
      if (value.placementType && !value.placementValue.trim()) {
        errors.push('Enter a placement value when selecting a Treasure Scramble placement type.');
      } else if (value.placementValue.trim() && !value.placementType) {
        errors.push('Select a placement type when providing a Treasure Scramble result.');
      } else if (value.placementValue.trim()) {
        const placement = Number(value.placementValue);
        if (!Number.isFinite(placement) || placement <= 0 || placement > 100
          || (value.placementType === 'rank' && !Number.isInteger(placement))) {
          errors.push(value.placementType === 'rank'
            ? 'Enter a whole-number placement rank from 1 to 100.'
            : 'Enter a top percentage greater than 0 and at most 100.');
        }
      }
    }
    return errors;
  }

  private getMode(slug: string): ModeConfig {
    const mode = this.modesSignal().find((entry) => entry.slug === slug);
    if (!mode) throw new Error(`Unknown game mode: ${slug}`);
    return mode;
  }

  private formatDamage(value: number): string {
    for (const [unit, suffix] of [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']] as const) {
      if (value >= unit) return `${Number((value / unit).toFixed(2))}${suffix}`;
    }
    return String(value);
  }

  private saveRoster(roster: Record<string, RosterEntry>): void {
    this.rosterMutationVersion++;
    if (!this.data.configured) this.writeStorage(STORAGE_KEYS.roster, roster);
  }

  private savePetRoster(roster: Record<string, PetRosterEntry>): void {
    this.petRosterMutationVersion++;
    this.petRosterSignal.set(roster);
    if (!this.data.configured) this.writeStorage(STORAGE_KEYS.pets, roster);
  }

  private persistRoster(): void {
    this.pendingRosterSaves++;
    this.rosterSaveQueue = this.rosterSaveQueue.then(async () => {
      try {
        await this.data.replaceRoster(this.rosterSignal());
      } catch (error) {
        this.reportBackendError(error, 'Could not save your hero roster.');
      } finally {
        this.pendingRosterSaves--;
      }
    });
  }

  private async persistPetRoster(): Promise<void> {
    this.pendingPetRosterSaves++;
    try {
      await this.data.replacePetRoster(this.petRosterSignal());
    } catch (error) {
      this.reportBackendError(error, 'Could not save your pet roster.');
    } finally {
      this.pendingPetRosterSaves--;
    }
  }

  private async persistHeroLevel(): Promise<void> {
    this.pendingHeroLevelSaves++;
    try {
      await this.data.saveHeroLevel(this.heroLevelSignal());
    } catch (error) {
      this.reportBackendError(error, 'Could not save your hero level.');
    } finally {
      this.pendingHeroLevelSaves--;
    }
  }

  private reportBackendError(error: unknown, context: string): void {
    const detail = error instanceof Error ? error.message : String(error);
    console.error(`${context} ${detail}`);
    this.backendErrorSignal.set(`${context} ${detail}`);
    this.showToast(context);
  }

  private readSavedSort(): LineupSortOrder {
    const saved = this.readStorage<unknown>(STORAGE_KEYS.sort, 'votes');
    return typeof saved === 'string' && VALID_SORT_ORDERS.has(saved as LineupSortOrder)
      ? (saved as LineupSortOrder)
      : 'votes';
  }

  private readStorage<T>(key: string, fallback: T): T {
    if (typeof localStorage === 'undefined') return fallback;
    try {
      const value = localStorage.getItem(key);
      return value ? JSON.parse(value) as T : fallback;
    } catch (error) {
      console.warn(`Could not read saved AFK Arena Team Lineups data (${key}).`, error);
      return fallback;
    }
  }

  private writeStorage(key: string, value: unknown): void {
    if (typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (error) {
      console.error(`Could not save AFK Arena Team Lineups data (${key}).`, error);
      this.showToast('Your browser could not save this change. Check browser storage settings.');
    }
  }
}
