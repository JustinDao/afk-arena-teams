import { ChangeDetectionStrategy, Component, HostListener, computed, effect, inject, input, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { ActivatedRoute, Params, Router, RouterLink } from '@angular/router';
import { AuthService } from '../../../../core/auth/auth.service';
import { HeroIconComponent } from '../../../../core/hero-icons/hero-icon.component';
import { HeroIconService } from '../../../../core/hero-icons/hero-icon.service';
import { AppSelectComponent, AppSelectOption } from '../../../../shared/components/app-select/app-select.component';
import { AppTooltipDirective } from '../../../../shared/directives/app-tooltip.directive';
import {
  collectionIconUrlForNodes,
  collectionIconUrlForSnapshot,
  collectionNodeIconUrl,
  collectionNodeLabel,
} from '../../collection-catalog';
import { PetBadgeComponent } from '../../components/pet-badge/pet-badge.component';
import { parseInvestment } from '../../investment';
import { formatDamage, formatInvestment, formatKillTime } from '../../lineup-display';
import { PETS } from '../../lineup-data';
import { LineupViewPreferencesService } from '../../lineup-view-preferences.service';
import { LineupsStore } from '../../lineups.store';
import {
  AscensionRank,
  CollectionInventoryItem,
  CollectionNode,
  CollectionSnapshot,
  displayHeroName,
  FORMATION_LAYOUT,
  Investment,
  ModeConfig,
  PetKind,
} from '../../models';
import { countLabel } from '../../plural';
import {
  assignCollectionsToLineup,
  CollectionAssignmentRequest,
  CollectionAssignmentResult,
  CollectionMatchStatus,
  normalizeHeroClass,
  resolveCatalogItem,
} from '../../recommender/collection-matcher';
import { buildCollectionModel, ModelInferenceSource } from '../../recommender/meta-model';
import {
  LineupRecommendationResult,
  RECOMMENDED_LINEUP_MODE_SLUGS,
  RecommendedHeroSlot,
  RecommendedLineupModeSlug,
  RecommendedTeam,
  recommendLineupOptionsForMode,
} from '../../recommender/lineup-recommender';
import { rosterFilterColor } from '../../roster-filter-colors';

const EXCLUDED_MERCS_STORAGE_KEY = 'll.recommender.excludedMercs';
const EXCLUDED_HEROES_STORAGE_KEY = 'll.recommender.excludedHeroes';

interface SavedExcludedMerc {
  readonly id: number;
  readonly name?: string;
}

@Component({
  selector: 'app-lineup-recommender-page',
  standalone: true,
  imports: [AppSelectComponent, AppTooltipDirective, HeroIconComponent, MatButtonModule, PetBadgeComponent, RouterLink],
  templateUrl: './lineup-recommender-page.component.html',
  styleUrl: './lineup-recommender-page.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LineupRecommenderPageComponent {
  readonly store = inject(LineupsStore);
  readonly auth = inject(AuthService);
  readonly lineupView = inject(LineupViewPreferencesService);
  private readonly heroIcons = inject(HeroIconService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly layout = FORMATION_LAYOUT;
  readonly countLabel = countLabel;
  readonly formatKillTime = formatKillTime;
  readonly formatDamage = formatDamage;
  readonly tsTeamCounts = [2, 3, 4, 5, 6, 7] as const;

  readonly embedded = input<boolean>(false);
  readonly externalMode = input<string | null>(null);
  readonly externalTarget = input<string | null>(null);
  readonly externalTeamCount = input<number | null>(null);

  readonly selectedModeSlug = signal<RecommendedLineupModeSlug>('nightmare-corridor');
  readonly selectedTarget = signal<string>('');
  readonly variableTeamCount = signal<number | null>(null);
  readonly strictInvestment = signal<boolean>(false);
  readonly allowMerc = signal<boolean>(true);
  readonly excludedHeroesSaved = signal<readonly SavedExcludedMerc[]>(this.readSavedHeroList(EXCLUDED_HEROES_STORAGE_KEY));
  readonly excludedHeroIds = computed(() => this.excludedHeroesSaved().map((h) => h.id));
  readonly excludedHeroQuery = signal<string>('');
  readonly excludePickerOpen = signal<boolean>(false);
  readonly excludedMercs = signal<readonly SavedExcludedMerc[]>(this.readSavedHeroList(EXCLUDED_MERCS_STORAGE_KEY));
  readonly excludedMercHeroIds = computed(() => this.excludedMercs().map((m) => m.id));
  readonly selectedOptionIndex = signal<number>(0);

  /** User-selected alternative compKey per `${contextKey}:${slotKey}`. */
  readonly swappedCompKeyBySlot = signal<Readonly<Record<string, string>>>({});
  /** User-selected substitute heroId per `${contextKey}:${slotKey}:${originalHeroId}`. */
  readonly swappedHeroBySlot = signal<Readonly<Record<string, number>>>({});
  /** Currently open team-customization drawer slotKey (null when closed). */
  readonly altDrawerSlotKey = signal<string | null>(null);

  @HostListener('document:keydown.escape')
  onEscapeKey(): void {
    if (this.altDrawerSlotKey() !== null) {
      this.altDrawerSlotKey.set(null);
    }
  }

  readonly variableTeamCountOptions = computed((): readonly number[] => {
    const v = this.activeMode()?.variable;
    if (!v) return [];
    const list: number[] = [];
    for (let n = v.min; n <= v.max; n++) list.push(n);
    return list;
  });

  readonly activeTeamCount = computed((): number | undefined => {
    const v = this.activeMode()?.variable;
    if (!v) return undefined;
    const chosen = this.variableTeamCount();
    if (chosen !== null && chosen >= v.min && chosen <= v.max) return chosen;
    return v.default ?? v.max;
  });

  readonly supportedModes = computed((): readonly ModeConfig[] => {
    const allowed = new Set<string>(RECOMMENDED_LINEUP_MODE_SLUGS);
    return this.store.modes().filter((m) => allowed.has(m.slug));
  });

  readonly activeMode = computed((): ModeConfig | null => {
    const slug = this.selectedModeSlug();
    return this.supportedModes().find((m) => m.slug === slug) ?? this.supportedModes()[0] ?? null;
  });

  readonly availableTargets = computed((): readonly string[] => {
    const mode = this.activeMode();
    if (!mode) return [];
    return mode.targets;
  });

  readonly targetSubmissionCounts = computed((): Readonly<Record<string, number>> => {
    const mode = this.activeMode();
    if (!mode) return {};
    const counts: Record<string, number> = {};
    for (const sub of this.store.submissions()) {
      if (sub.mode !== mode.slug) continue;
      counts[sub.target] = (counts[sub.target] ?? 0) + 1;
    }
    return counts;
  });

  readonly hfcBosses = computed((): readonly string[] => {
    const mode = this.activeMode();
    if (mode?.slug !== 'hunting-fields-contract') return [];
    const bosses = new Set<string>();
    for (const target of mode.targets) {
      const [boss] = target.split(' — ');
      if (boss?.trim()) bosses.add(boss.trim());
    }
    return [...bosses].sort((a, b) => a.localeCompare(b));
  });

  readonly activeHfcBoss = computed((): string => {
    const target = this.activeTarget();
    const [boss] = target.split(' — ');
    return boss?.trim() || this.hfcBosses()[0] || '';
  });

  readonly hfcBuffsForBoss = computed((): readonly string[] => {
    const mode = this.activeMode();
    if (mode?.slug !== 'hunting-fields-contract') return [];
    const boss = this.activeHfcBoss();
    const buffs = new Set<string>();
    for (const target of mode.targets) {
      const [b, buff] = target.split(' — ');
      if (b?.trim() === boss && buff?.trim()) buffs.add(buff.trim());
    }
    return [...buffs].sort((a, b) => a.localeCompare(b));
  });

  readonly activeHfcBuff = computed((): string => {
    const target = this.activeTarget();
    const [, buff] = target.split(' — ');
    return buff?.trim() || this.hfcBuffsForBoss()[0] || '';
  });

  readonly showTargetSelector = computed(() => {
    const slug = this.activeMode()?.slug;
    return slug !== 'temporal-rift' && slug !== 'abyssal-expedition';
  });

  readonly activeTarget = computed((): string => {
    if (!this.showTargetSelector()) return '';
    const targets = this.availableTargets();
    if (targets.length === 0) return '';
    const current = this.selectedTarget();
    if (current && targets.includes(current)) return current;
    const counts = this.targetSubmissionCounts();
    // For Nightmare Corridor, prefer the newest cycle (last in list) that has submissions.
    const mode = this.activeMode();
    if (mode?.slug === 'nightmare-corridor') {
      for (let i = targets.length - 1; i >= 0; i--) {
        if ((counts[targets[i]] ?? 0) > 0) return targets[i];
      }
      return targets[targets.length - 1];
    }
    const firstWithData = targets.find((t) => (counts[t] ?? 0) > 0);
    return firstWithData ?? targets[0];
  });

  readonly loading = computed(() =>
    !this.store.backendReady()
    || this.store.rosterDetailsLoading()
    || this.store.collectionsLoading(),
  );

  readonly hasRoster = computed(() => this.store.rosterCount() > 0);

  readonly recommendationOptions = computed((): readonly LineupRecommendationResult[] => {
    const mode = this.activeMode();
    const target = this.activeTarget();
    if (!mode || (this.showTargetSelector() && !target)) return [];

    return recommendLineupOptionsForMode({
      mode,
      target,
      teamCount: this.activeTeamCount(),
      strictInvestment: this.strictInvestment(),
      allowMerc: this.allowMerc(),
      excludedHeroIds: this.excludedHeroIds(),
      excludedMercHeroIds: this.excludedMercHeroIds(),
      submissions: this.store.submissions(),
      roster: this.store.roster(),
      petRoster: this.store.petRoster(),
      collections: this.store.collections(),
      collectionCatalog: this.store.collectionCatalog(),
      heroes: this.store.heroes(),
      pets: this.store.pets(),
    }, 3);
  });

  readonly recommendation = computed((): LineupRecommendationResult | null => {
    const options = this.recommendationOptions();
    if (options.length === 0) return null;
    const idx = Math.min(this.selectedOptionIndex(), options.length - 1);
    return options[idx] ?? options[0];
  });

  private readonly swapContextPrefix = computed(() => {
    const rec = this.recommendation();
    if (!rec) return '';
    return `${rec.modeSlug}:${rec.target}:${this.selectedOptionIndex()}`;
  });

  private readonly heroByIdMap = computed(() => new Map(this.store.heroes().map((h) => [h.id, h])));

  private readonly collectionModel = computed(() =>
    buildCollectionModel(this.store.submissions(), this.heroByIdMap()),
  );

  /** Teams after applying any user-selected per-boss comp swaps and per-hero sub swaps. */
  readonly displayedTeams = computed((): readonly {
    readonly baseTeam: RecommendedTeam;
    readonly team: RecommendedTeam;
    readonly isCompSwapped: boolean;
    readonly heroSwapOriginalNames: Readonly<Record<number, string | undefined>>;
    readonly heroSwapOriginalIds: Readonly<Record<number, number | undefined>>;
  }[] => {
    const rec = this.recommendation();
    if (!rec) return [];
    const prefix = this.swapContextPrefix();
    const compSwaps = this.swappedCompKeyBySlot();
    const heroSwaps = this.swappedHeroBySlot();
    const roster = this.store.roster();
    const heroById = this.heroByIdMap();
    const collectionCatalog = this.store.collectionCatalog();
    const collections = this.store.collections();
    const collectionModel = this.collectionModel();
    const uniqueAcross = this.activeMode()?.uniqueAcross !== false;

    // First pass: resolve active team per slot so we know which heroes are already claimed.
    const activeTeams = rec.teams.map((baseTeam) => {
      const chosenCompKey = compSwaps[`${prefix}:${baseTeam.slotKey}`];
      const altMatch = chosenCompKey
        ? (baseTeam.alternativeTeams ?? []).find((alt) => alt.compKey === chosenCompKey)
        : undefined;
      return { baseTeam, activeTeam: altMatch ?? baseTeam, isCompSwapped: Boolean(altMatch) };
    });

    const claimedHeroIds = new Set<number>();
    if (uniqueAcross) {
      for (const { baseTeam, activeTeam } of activeTeams) {
        for (const slot of activeTeam.heroes) {
          const swapKey = `${prefix}:${baseTeam.slotKey}:${slot.pick.hid}`;
          if (!heroSwaps[swapKey]) claimedHeroIds.add(slot.pick.hid);
        }
      }
    }

    let anyCustomization = false;

    const draftEntries = activeTeams.map(({ baseTeam, activeTeam, isCompSwapped }) => {
      if (isCompSwapped) anyCustomization = true;
      const heroSwapOriginalNames: Record<number, string> = {};
      const heroSwapOriginalIds: Record<number, number> = {};
      let anyHeroSwapped = false;
      const teamHeroIds = new Set<number>(
        activeTeam.heroes
          .filter((slot) => !heroSwaps[`${prefix}:${baseTeam.slotKey}:${slot.pick.hid}`])
          .map((slot) => slot.pick.hid),
      );

      const updatedHeroes = activeTeam.heroes.map((slot) => {
        const swapKey = `${prefix}:${baseTeam.slotKey}:${slot.pick.hid}`;
        const subHid = heroSwaps[swapKey];
        if (!subHid || subHid === slot.pick.hid) return slot;
        // Never allow duplicate heroes within a team or across teams when uniqueAcross is enabled.
        if (teamHeroIds.has(subHid) || (uniqueAcross && claimedHeroIds.has(subHid))) return slot;
        const subMeta = heroById.get(subHid);
        if (!subMeta) return slot;
        anyHeroSwapped = true;
        anyCustomization = true;
        teamHeroIds.add(subHid);
        if (uniqueAcross) claimedHeroIds.add(subHid);
        const ownedEntry = roster[subHid] ?? null;
        const origName = this.heroDisplayName(slot);
        heroSwapOriginalNames[subHid] = origName;
        heroSwapOriginalIds[subHid] = slot.pick.hid;

        // Resolve data-driven collection target for the subbed hero:
        // 1. Hero's own mode/global consensus collection
        // 2. Replaced hero's collection if same class
        // 3. Subbed hero's class consensus collection
        let targetCol: CollectionSnapshot | null = null;
        let colSource: ModelInferenceSource = 'none';
        let colSourceDetail: string | undefined;

        const fromHero = collectionModel.resolveWithSource(rec.modeSlug, subHid, collectionCatalog);
        if (fromHero) {
          targetCol = fromHero.snapshot;
          colSource = fromHero.source;
          colSourceDetail = fromHero.sourceDetail;
        } else {
          const origMeta = heroById.get(slot.pick.hid);
          const subClass = normalizeHeroClass(subMeta.class);
          const origClass = normalizeHeroClass(origMeta?.class);
          if (subClass && subClass === origClass && slot.collectionAssignment.target) {
            targetCol = slot.collectionAssignment.target;
            colSource = 'sub';
            colSourceDetail = origName;
          } else {
            const fromClass = collectionModel.resolveByClass(rec.modeSlug, subMeta, collectionCatalog);
            if (fromClass) {
              targetCol = fromClass.snapshot;
              colSource = fromClass.source;
              colSourceDetail = fromClass.sourceDetail;
            }
          }
        }

        return {
          ...slot,
          pick: {
            ...slot.pick,
            hid: subHid,
            name: displayHeroName(subMeta),
            iconUrl: subMeta.iconUrl,
            faction: subMeta.faction ?? null,
            merc: false,
            collection: targetCol,
          },
          status: 'ok' as const,
          isMerc: false,
          ownedEntry,
          missingBreakpoints: [],
          belowMinViable: false,
          collectionSource: colSource,
          collectionSourceDetail: colSourceDetail,
          collectionAssignment: {
            ...slot.collectionAssignment,
            target: targetCol,
          },
        };
      });

      if (!anyHeroSwapped) {
        return {
          baseTeam,
          team: activeTeam,
          isCompSwapped,
          heroSwapOriginalNames,
          heroSwapOriginalIds,
        };
      }

      const missingHeroIds = updatedHeroes.filter((h) => h.status === 'missing').map((h) => h.pick.hid);
      const underHeroIds = updatedHeroes.filter((h) => h.status === 'under').map((h) => h.pick.hid);
      const runnable = missingHeroIds.length === 0 && !activeTeam.missingPet;
      return {
        baseTeam,
        team: {
          ...activeTeam,
          heroes: updatedHeroes,
          missingHeroIds,
          underHeroIds,
          runnable,
        },
        isCompSwapped,
        heroSwapOriginalNames,
        heroSwapOriginalIds,
      };
    });

    if (!anyCustomization) return draftEntries;

    // Re-run two-pass unique collection assignment across all displayed teams so swapped heroes
    // and swapped alternative comps get accurate, conflict-free owned collection matches.
    const directRequests: CollectionAssignmentRequest[] = [];
    const inferredRequests: CollectionAssignmentRequest[] = [];
    draftEntries.forEach((entry, teamIdx) => {
      entry.team.heroes.forEach((slot, heroIdx) => {
        const heroMeta = heroById.get(slot.pick.hid);
        const req: CollectionAssignmentRequest = {
          slotKey: `${teamIdx}:${heroIdx}`,
          heroId: slot.pick.hid,
          heroClass: normalizeHeroClass(heroMeta?.class),
          target: slot.collectionAssignment.target ?? slot.pick.collection ?? null,
        };
        if (slot.collectionSource === 'sub' || slot.collectionSource === 'class') {
          inferredRequests.push(req);
        } else {
          directRequests.push(req);
        }
      });
    });

    const assignedMap = new Map(assignCollectionsToLineup(directRequests, collections, collectionCatalog));
    if (inferredRequests.length > 0) {
      const usedIds = new Set<string>();
      for (const res of assignedMap.values()) {
        if (res.assigned) usedIds.add(res.assigned.id);
      }
      const remaining = collections.filter((c) => !usedIds.has(c.id));
      for (const [k, v] of assignCollectionsToLineup(inferredRequests, remaining, collectionCatalog).entries()) {
        assignedMap.set(k, v);
      }
    }

    return draftEntries.map((entry, teamIdx) => ({
      ...entry,
      team: {
        ...entry.team,
        heroes: entry.team.heroes.map((slot, heroIdx) => {
          const updated = assignedMap.get(`${teamIdx}:${heroIdx}`);
          return updated ? { ...slot, collectionAssignment: updated } : slot;
        }),
      },
    }));
  });

  readonly activeCustomizationCount = computed(() => {
    let count = 0;
    for (const entry of this.displayedTeams()) {
      if (entry.isCompSwapped) count += 1;
      count += Object.keys(entry.heroSwapOriginalIds).length;
    }
    return count;
  });

  readonly activeAltDrawerContext = computed(() => {
    const slotKey = this.altDrawerSlotKey();
    if (!slotKey) return null;
    const entries = this.displayedTeams();
    const current = entries.find((e) => e.baseTeam.slotKey === slotKey);
    if (!current) return null;
    const uniqueAcross = this.activeMode()?.uniqueAcross !== false;
    const otherUsedHeroIds = new Set<number>();
    const otherUsedPetIds = new Set<number>();
    for (const entry of entries) {
      if (entry.baseTeam.slotKey === slotKey) continue;
      for (const h of entry.team.heroes) otherUsedHeroIds.add(h.pick.hid);
      if (entry.team.formation.petId !== null) otherUsedPetIds.add(entry.team.formation.petId);
    }
    const baseHeroIds = new Set(current.baseTeam.heroes.map((h) => h.pick.hid));
    const alternatives = (current.baseTeam.alternativeTeams ?? []).filter((alt) => {
      if (!uniqueAcross) return true;
      if (alt.heroes.some((h) => otherUsedHeroIds.has(h.pick.hid))) return false;
      if (alt.formation.petId !== null && otherUsedPetIds.has(alt.formation.petId)) return false;
      return true;
    });
    const currentTeamHeroIds = new Set(current.team.heroes.map((h) => h.pick.hid));
    const heroSwapOptions = current.team.heroes
      .filter((slot) => slot.suggestedSubstitutes.length > 0)
      .map((slot) => {
        const originalHeroId = current.heroSwapOriginalIds[slot.pick.hid] ?? slot.pick.hid;
        const swappedToId = this.swappedHeroBySlot()[`${this.swapContextPrefix()}:${slotKey}:${originalHeroId}`] ?? null;
        const originalName = current.heroSwapOriginalNames[slot.pick.hid] ?? this.heroDisplayName(slot);
        const subs = slot.suggestedSubstitutes.map((sub) => {
          const isActiveForThisSlot = swappedToId === sub.heroId;
          const inUseElsewhere = !isActiveForThisSlot && (
            currentTeamHeroIds.has(sub.heroId)
            || (uniqueAcross && otherUsedHeroIds.has(sub.heroId))
          );
          return {
            ...sub,
            isActiveForThisSlot,
            inUseElsewhere,
          };
        });
        return {
          slot,
          originalHeroId,
          originalName,
          swappedToId,
          isMissing: slot.status === 'missing' && swappedToId === null,
          subs,
        };
      })
      .sort((a, b) => Number(b.isMissing) - Number(a.isMissing));
    return {
      entry: current,
      baseHeroIds,
      alternatives,
      heroSwapOptions,
    };
  });

  swapOptionCountFor(entry: {
    readonly baseTeam: RecommendedTeam;
    readonly team: RecommendedTeam;
  }): number {
    const alts = entry.baseTeam.alternativeTeams?.length ?? 0;
    const heroSubs = entry.team.heroes.filter((h) => h.suggestedSubstitutes.length > 0).length;
    return alts + heroSubs;
  }

  openAltDrawer(slotKey: string): void {
    this.altDrawerSlotKey.set(slotKey);
  }

  closeAltDrawer(): void {
    this.altDrawerSlotKey.set(null);
  }

  selectAlternativeTeam(slotKey: string, compKey: string | null): void {
    const key = `${this.swapContextPrefix()}:${slotKey}`;
    this.swappedCompKeyBySlot.update((prev) => {
      const next = { ...prev };
      if (compKey === null) {
        delete next[key];
      } else {
        next[key] = compKey;
      }
      return next;
    });
    // Clear any hero swaps for this slot when changing its comp
    const heroPrefix = `${this.swapContextPrefix()}:${slotKey}:`;
    this.swappedHeroBySlot.update((prev) => {
      const next: Record<string, number> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (!k.startsWith(heroPrefix)) next[k] = v;
      }
      return next;
    });
  }

  applyHeroSubstitute(slotKey: string, originalHeroId: number, subHeroId: number | null): void {
    const key = `${this.swapContextPrefix()}:${slotKey}:${originalHeroId}`;
    if (subHeroId !== null) {
      const entries = this.displayedTeams();
      const uniqueAcross = this.activeMode()?.uniqueAcross !== false;
      const currentEntry = entries.find((e) => e.baseTeam.slotKey === slotKey);
      const currentSlotHeroId = currentEntry?.team.heroes.find(
        (h) => h.pick.hid === originalHeroId || currentEntry.heroSwapOriginalIds[h.pick.hid] === originalHeroId,
      )?.pick.hid;
      // Reject if subHeroId is already active in another slot of this team or any other team (when uniqueAcross).
      for (const entry of entries) {
        const isSameTeam = entry.baseTeam.slotKey === slotKey;
        if (!isSameTeam && !uniqueAcross) continue;
        for (const h of entry.team.heroes) {
          if (isSameTeam && h.pick.hid === currentSlotHeroId) continue;
          if (h.pick.hid === subHeroId) return;
        }
      }
    }
    this.swappedHeroBySlot.update((prev) => {
      const next = { ...prev };
      if (subHeroId === null) {
        delete next[key];
      } else {
        next[key] = subHeroId;
      }
      return next;
    });
  }

  resetAllCustomizations(): void {
    const prefix = `${this.swapContextPrefix()}:`;
    this.swappedCompKeyBySlot.update((prev) => {
      const next: Record<string, string> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (!k.startsWith(prefix)) next[k] = v;
      }
      return next;
    });
    this.swappedHeroBySlot.update((prev) => {
      const next: Record<string, number> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (!k.startsWith(prefix)) next[k] = v;
      }
      return next;
    });
    this.altDrawerSlotKey.set(null);
  }

  ownedHeroSummary(heroId: number): string {
    const entry = this.store.roster()[heroId];
    if (!entry) return 'Not in roster';
    const inv = entry.inv || formatInvestment({ si: entry.si ?? null, furn: entry.furn ?? null, eng: entry.eng ?? null });
    return inv ? `Yours: ${inv}` : 'Owned';
  }

  readonly excludedHeroes = computed((): readonly { readonly id: number; readonly name: string }[] => {
    const names = this.heroNameById();
    return this.excludedHeroesSaved().map((entry) => ({
      id: entry.id,
      name: names.get(entry.id) ?? entry.name ?? `Hero #${entry.id}`,
    }));
  });

  readonly excludeHeroSuggestions = computed((): readonly { readonly id: number; readonly name: string; readonly iconUrl?: string }[] => {
    const q = this.excludedHeroQuery().trim().toLowerCase();
    const excludedSet = new Set(this.excludedHeroIds());
    const matches: { id: number; name: string; iconUrl?: string }[] = [];
    for (const hero of this.store.heroes()) {
      if (excludedSet.has(hero.id)) continue;
      const name = displayHeroName(hero);
      if (q && !name.toLowerCase().includes(q) && !hero.name.toLowerCase().includes(q)) continue;
      matches.push({ id: hero.id, name, iconUrl: hero.iconUrl });
    }
    matches.sort((a, b) => a.name.localeCompare(b.name));
    return matches.slice(0, 12);
  });

  readonly excludedMercHeroes = computed((): readonly { readonly id: number; readonly name: string }[] => {
    const names = this.heroNameById();
    return this.excludedMercs().map((entry) => ({
      id: entry.id,
      name: names.get(entry.id) ?? entry.name ?? `Hero #${entry.id}`,
    }));
  });

  constructor() {
    const qp = this.route.snapshot.queryParamMap;
    if (qp.get('strict') === '1') this.strictInvestment.set(true);
    if (qp.get('merc') === '0') this.allowMerc.set(false);
    const optRaw = qp.get('opt');
    if (optRaw && /^[1-3]$/.test(optRaw)) {
      this.selectedOptionIndex.set(Number(optRaw) - 1);
    }

    effect(() => {
      if (this.store.backendReady()) {
        void this.store.loadRosterDetails();
        void this.store.loadCollections();
      }
    });
    effect(() => {
      if (!this.embedded()) return;
      const extMode = this.externalMode();
      if (extMode && RECOMMENDED_LINEUP_MODE_SLUGS.includes(extMode as RecommendedLineupModeSlug)) {
        if (this.selectedModeSlug() !== extMode) {
          this.selectedModeSlug.set(extMode as RecommendedLineupModeSlug);
          this.selectedOptionIndex.set(0);
          this.altDrawerSlotKey.set(null);
        }
      }
      const extTarget = this.externalTarget() ?? '';
      if (this.selectedTarget() !== extTarget) {
        this.selectedTarget.set(extTarget);
        this.selectedOptionIndex.set(0);
        this.altDrawerSlotKey.set(null);
      }
      const extCount = this.externalTeamCount();
      if (this.variableTeamCount() !== extCount) {
        this.variableTeamCount.set(extCount);
        this.selectedOptionIndex.set(0);
        this.altDrawerSlotKey.set(null);
      }
    });
    // Backfill cached names for any previously saved ID-only excluded mercs/heroes once heroes load.
    effect(() => {
      const names = this.heroNameById();
      const currentMercs = this.excludedMercs();
      if (currentMercs.some((e) => !e.name && names.has(e.id))) {
        const updated = currentMercs.map((e) => ({ id: e.id, name: e.name ?? names.get(e.id) }));
        this.excludedMercs.set(updated);
        this.writeSavedHeroList(EXCLUDED_MERCS_STORAGE_KEY, updated);
      }
      const currentHeroes = this.excludedHeroesSaved();
      if (currentHeroes.some((e) => !e.name && names.has(e.id))) {
        const updated = currentHeroes.map((e) => ({ id: e.id, name: e.name ?? names.get(e.id) }));
        this.excludedHeroesSaved.set(updated);
        this.writeSavedHeroList(EXCLUDED_HEROES_STORAGE_KEY, updated);
      }
    });
  }

  selectMode(slug: string): void {
    if (RECOMMENDED_LINEUP_MODE_SLUGS.includes(slug as RecommendedLineupModeSlug)) {
      this.selectedModeSlug.set(slug as RecommendedLineupModeSlug);
      this.selectedTarget.set('');
      this.variableTeamCount.set(null);
      this.selectedOptionIndex.set(0);
    }
  }

  selectTarget(target: string): void {
    this.selectedTarget.set(target);
    this.selectedOptionIndex.set(0);
  }

  readonly hfcBossOptions = computed((): readonly AppSelectOption[] =>
    this.hfcBosses().map((boss) => ({ value: boss, label: boss })),
  );

  readonly hfcBuffOptions = computed((): readonly AppSelectOption[] =>
    this.hfcBuffsForBoss().map((buff) => ({ value: buff, label: buff })),
  );

  readonly availableTargetOptions = computed((): readonly AppSelectOption[] =>
    this.availableTargets().map((target) => ({ value: target, label: target })),
  );

  onTargetSelectValue(value: string): void {
    this.selectTarget(value);
  }

  onHfcBossValue(boss: string): void {
    const mode = this.activeMode();
    if (!mode) return;
    const currentBuff = this.activeHfcBuff();
    const exact = `${boss} — ${currentBuff}`;
    if (mode.targets.includes(exact)) {
      this.selectTarget(exact);
      return;
    }
    const counts = this.targetSubmissionCounts();
    const matching = mode.targets.filter((t) => t.startsWith(`${boss} — `));
    const best = matching.find((t) => (counts[t] ?? 0) > 0) ?? matching[0];
    if (best) this.selectTarget(best);
  }

  onHfcBuffValue(buff: string): void {
    const boss = this.activeHfcBoss();
    const next = `${boss} — ${buff}`;
    if (this.availableTargets().includes(next)) {
      this.selectTarget(next);
    }
  }

  selectVariableTeamCount(count: number): void {
    this.variableTeamCount.set(count);
    this.selectedOptionIndex.set(0);
  }

  toggleStrictInvestment(): void {
    const next = !this.strictInvestment();
    this.strictInvestment.set(next);
    this.selectedOptionIndex.set(0);
    this.syncRecommenderParams({ strict: next ? '1' : null, opt: null });
  }

  toggleAllowMerc(): void {
    const next = !this.allowMerc();
    this.allowMerc.set(next);
    this.selectedOptionIndex.set(0);
    this.syncRecommenderParams({ merc: next ? null : '0', opt: null });
  }

  selectOption(index: number): void {
    this.selectedOptionIndex.set(index);
    this.syncRecommenderParams({ opt: index > 0 ? String(index + 1) : null });
  }

  private syncRecommenderParams(partial: Params): void {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: partial,
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }

  onExcludeQueryInput(event: Event): void {
    const target = event.target as HTMLInputElement | null;
    this.excludedHeroQuery.set(target?.value ?? '');
    this.excludePickerOpen.set(true);
  }

  onExcludeKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      this.excludePickerOpen.set(false);
      return;
    }
    if (event.key === 'Enter') {
      const top = this.excludeHeroSuggestions()[0];
      if (top) {
        event.preventDefault();
        this.addExcludedHero(top.id);
      }
    }
  }

  addExcludedHero(heroId: number): void {
    const current = this.excludedHeroesSaved();
    if (!current.some((entry) => entry.id === heroId)) {
      const name = this.heroNameById().get(heroId);
      const next: SavedExcludedMerc[] = [...current, name ? { id: heroId, name } : { id: heroId }];
      this.excludedHeroesSaved.set(next);
      this.writeSavedHeroList(EXCLUDED_HEROES_STORAGE_KEY, next);
      this.selectedOptionIndex.set(0);
    }
    this.excludedHeroQuery.set('');
    this.excludePickerOpen.set(false);
  }

  removeExcludedHero(heroId: number): void {
    const next = this.excludedHeroesSaved().filter((entry) => entry.id !== heroId);
    this.excludedHeroesSaved.set(next);
    this.writeSavedHeroList(EXCLUDED_HEROES_STORAGE_KEY, next);
    this.selectedOptionIndex.set(0);
  }

  clearExcludedHeroes(): void {
    this.excludedHeroesSaved.set([]);
    this.writeSavedHeroList(EXCLUDED_HEROES_STORAGE_KEY, []);
    this.selectedOptionIndex.set(0);
  }

  closeExcludePickerDeferred(): void {
    setTimeout(() => this.excludePickerOpen.set(false), 150);
  }

  excludeMercHero(heroId: number): void {
    const current = this.excludedMercs();
    if (!current.some((entry) => entry.id === heroId)) {
      const name = this.heroNameById().get(heroId);
      const next: SavedExcludedMerc[] = [...current, name ? { id: heroId, name } : { id: heroId }];
      this.excludedMercs.set(next);
      this.writeSavedHeroList(EXCLUDED_MERCS_STORAGE_KEY, next);
      this.selectedOptionIndex.set(0);
    }
  }

  removeExcludedMerc(heroId: number): void {
    const next = this.excludedMercs().filter((entry) => entry.id !== heroId);
    this.excludedMercs.set(next);
    this.writeSavedHeroList(EXCLUDED_MERCS_STORAGE_KEY, next);
    this.selectedOptionIndex.set(0);
  }

  clearExcludedMercs(): void {
    this.excludedMercs.set([]);
    this.writeSavedHeroList(EXCLUDED_MERCS_STORAGE_KEY, []);
    this.selectedOptionIndex.set(0);
  }

  teamSubstituteHints(
    team: RecommendedTeam,
  ): readonly {
    readonly missingHeroId: number;
    readonly missingName: string;
    readonly subs: readonly { readonly heroId: number; readonly heroName: string; readonly reason: string }[];
  }[] {
    const uniqueAcross = this.activeMode()?.uniqueAcross !== false;
    const usedIds = new Set<number>(
      uniqueAcross
        ? this.displayedTeams().flatMap((e) => e.team.heroes.map((h) => h.pick.hid))
        : team.heroes.map((h) => h.pick.hid),
    );
    return team.heroes
      .filter((h) => h.status === 'missing' && h.suggestedSubstitutes.length > 0)
      .map((h) => ({
        missingHeroId: h.pick.hid,
        missingName: this.heroDisplayName(h),
        subs: h.suggestedSubstitutes
          .filter((s) => !usedIds.has(s.heroId))
          .map((s) => ({ heroId: s.heroId, heroName: s.heroName, reason: s.reason })),
      }))
      .filter((hint) => hint.subs.length > 0);
  }

  isInferredSource(source: RecommendedHeroSlot['collectionSource']): boolean {
    return source === 'sub' || source === 'class';
  }

  private readSavedHeroList(storageKey: string): readonly SavedExcludedMerc[] {
    if (typeof localStorage === 'undefined') return [];
    try {
      const raw = localStorage.getItem(storageKey);
      const parsed = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(parsed)) return [];
      const result: SavedExcludedMerc[] = [];
      for (const item of parsed) {
        if (typeof item === 'number' && Number.isInteger(item)) {
          result.push({ id: item });
        } else if (item && typeof item === 'object' && Number.isInteger(item.id)) {
          result.push({
            id: item.id,
            ...(typeof item.name === 'string' && item.name ? { name: item.name } : {}),
          });
        }
      }
      return result;
    } catch {
      return [];
    }
  }

  private writeSavedHeroList(storageKey: string, entries: readonly SavedExcludedMerc[]): void {
    if (typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(storageKey, JSON.stringify(entries));
    } catch {
      // Ignore storage quota / privacy mode errors.
    }
  }

  optionSummaryLabel(opt: LineupRecommendationResult, index: number): string {
    const parts = [`Option ${index + 1}`];
    if (opt.merc) {
      parts.push(`Merc: ${opt.merc.heroName}`);
    } else if ((this.activeMode()?.mercMax ?? 0) > 0 && this.allowMerc()) {
      parts.push('No merc');
    } else if (opt.totalNcTimeSeconds !== null) {
      parts.push(formatKillTime(opt.totalNcTimeSeconds));
    }
    return parts.join(' · ');
  }

  readonly heroNameById = computed(() => {
    const map = new Map<number, string>();
    for (const hero of this.store.heroes()) {
      map.set(hero.id, displayHeroName(hero));
    }
    return map;
  });

  heroDisplayName(slot: RecommendedHeroSlot): string {
    return slot.pick.name ?? this.heroNameById().get(slot.pick.hid) ?? `Hero #${slot.pick.hid}`;
  }

  heroDisplayAscension(slot: RecommendedHeroSlot): AscensionRank | null {
    if (slot.status === 'ok' && !slot.isMerc && slot.ownedEntry) {
      if (slot.ownedEntry.ascension) return slot.ownedEntry.ascension;
      const ownedInv = this.heroDisplayInvestment(slot);
      if ((ownedInv?.eng ?? 0) > 0) return 'ascended_1';
      if ((ownedInv?.furn ?? 0) > 0) return 'ascended';
    }
    return slot.pick.ascension;
  }

  heroDisplayInvestment(slot: RecommendedHeroSlot): Investment | null {
    if (slot.status === 'ok' && !slot.isMerc && slot.ownedEntry) {
      const parsed = parseInvestment(slot.ownedEntry.inv);
      const si = slot.ownedEntry.si ?? parsed?.si ?? null;
      const furn = slot.ownedEntry.furn ?? parsed?.furn ?? null;
      const eng = slot.ownedEntry.eng ?? parsed?.eng ?? null;
      if (si !== null || furn !== null || eng !== null) {
        return { si, furn, eng };
      }
    }
    return slot.pick.inv;
  }

  heroFactionColor(slot: RecommendedHeroSlot): string {
    const faction = slot.pick.faction ?? this.heroIcons.factionFor(this.heroDisplayName(slot));
    return rosterFilterColor('faction', faction ?? '');
  }

  heroTooltip(slot: RecommendedHeroSlot): string {
    const name = this.heroDisplayName(slot);
    const reqInv = formatInvestment(slot.investmentTarget.inv);
    const minInv = formatInvestment(slot.investmentTarget.minViableInv);
    const lines = [name];
    if (reqInv) {
      const inferred = slot.investmentTarget.source === 'mode'
        ? ' (mode consensus)'
        : slot.investmentTarget.source === 'global'
          ? ' (global consensus)'
          : slot.investmentTarget.source === 'sub'
            ? ` (inferred from ${slot.investmentTarget.sourceDetail ?? 'replaced hero'})`
            : slot.investmentTarget.source === 'class'
              ? ` (inferred from ${slot.investmentTarget.sourceDetail ?? 'similar heroes'})`
              : '';
      lines.push(`Target: ${reqInv}${inferred}`);
      if (minInv && minInv !== reqInv) lines.push(`Min viable: ${minInv}`);
    }
    if (slot.isMerc) {
      lines.push('Status: Recommended mercenary');
    } else if (slot.status === 'missing') {
      lines.push('Status: Not in your roster');
      if (slot.suggestedSubstitutes.length > 0) {
        lines.push(
          `Subs: ${slot.suggestedSubstitutes.map((s) => `${s.heroName} (${s.reason})`).join(', ')}`,
        );
      }
    } else if (slot.status === 'under') {
      const ownedInv = slot.ownedEntry?.inv || '';
      const bp = slot.missingBreakpoints.length ? ` (missing ${slot.missingBreakpoints.join(', ')})` : '';
      lines.push((ownedInv ? `Yours: ${ownedInv}` : 'Status: Under target') + bp);
    } else {
      const ownedInv = slot.ownedEntry?.inv || '';
      lines.push(ownedInv && ownedInv !== reqInv ? `Yours: ${ownedInv}` : 'Status: Ready in your roster');
    }
    return lines.join('\n');
  }

  teamStatusLabel(team: RecommendedTeam): string {
    if (team.missingHeroIds.length > 0) {
      return `${countLabel(team.missingHeroIds.length, 'hero')} missing`;
    }
    if (team.missingPet) return 'Pet missing';
    if (team.mercHeroId !== null) return 'Ready (with merc)';
    if (team.underHeroIds.length > 0 || team.underPetLevel) return 'Under-invested';
    return 'Ready';
  }

  teamStatusTone(team: RecommendedTeam): 'ready' | 'merc' | 'warn' | 'short' {
    if (team.missingHeroIds.length > 0 || team.missingPet) return 'short';
    if (team.mercHeroId !== null) return 'merc';
    if (team.underHeroIds.length > 0 || team.underPetLevel) return 'warn';
    return 'ready';
  }

  petTone(petName: string): PetKind | null {
    return PETS.find((p) => p.name.toLowerCase() === petName.toLowerCase())?.kind ?? null;
  }

  petTitle(team: RecommendedTeam): string {
    const name = team.formation.beast;
    const req = team.formation.petLevel;
    const owned = team.ownedPetLevel;
    if (team.missingPet) return `${name} — not in your pet roster`;
    if (team.underPetLevel && req !== null && owned !== null) {
      return `${name} — yours is Lv. ${owned}, target Lv. ${req}`;
    }
    if (owned !== null) return `${name} — Lv. ${owned} owned`;
    return name;
  }

  collectionIcon(assignment: CollectionAssignmentResult): string | null {
    const catalog = this.store.collectionCatalog();
    if (assignment.assigned) {
      const cat = resolveCatalogItem(catalog, assignment.assigned.catalogId, assignment.assigned.name);
      const id = assignment.assigned.catalogId ?? cat?.id;
      return id !== undefined
        ? collectionIconUrlForNodes(id, assignment.assigned.nodes, { includeLevelInMythicCount: true })
        : null;
    }
    if (assignment.target) {
      const cat = resolveCatalogItem(catalog, assignment.target.catalogId, assignment.target.name);
      const id = assignment.target.catalogId ?? cat?.id;
      return id !== undefined ? collectionIconUrlForSnapshot(id, assignment.target) : null;
    }
    return null;
  }

  collectionNodes(assignment: CollectionAssignmentResult): readonly { readonly stat: string; readonly tier: CollectionNode['tier'] }[] {
    if (assignment.assigned) {
      return assignment.assigned.nodes
        .filter(({ stat }) => stat !== 'skill_level')
        .slice(0, 4)
        .map(({ stat, tier }) => ({ stat, tier }));
    }
    const target = assignment.target;
    if (!target) return [];
    if (target.recommendation) {
      return [...target.recommendation.attackStats, ...target.recommendation.defenseStats]
        .slice(0, 4)
        .map((stat) => ({ stat, tier: 'mythic' as const }));
    }
    return target.nodes
      .filter(({ stat }) => stat !== 'skill_level')
      .slice(0, 4)
      .map(({ stat, tier }) => ({ stat, tier }));
  }

  collectionNodeIcon(stat: string, tier: CollectionNode['tier']): string {
    return collectionNodeIconUrl(stat, tier);
  }

  collectionStatusLabel(status: CollectionMatchStatus): string {
    switch (status) {
      case 'exact':
        return 'Owned';
      case 'close':
        return 'Close';
      case 'fallback':
        return 'Alt';
      case 'missing':
        return 'Missing';
      default:
        return '';
    }
  }

  collectionTooltip(slot: RecommendedHeroSlot): string {
    const assignment = slot.collectionAssignment;
    const targetName = assignment.target?.name ?? 'Collection';
    const targetLvl = assignment.targetLevel ? `Lv.${assignment.targetLevel}` : '';
    const inferredNote = slot.collectionSource === 'sub'
      ? `inferred from ${slot.collectionSourceDetail ?? 'replaced hero'}`
      : slot.collectionSource === 'class'
        ? `inferred from ${slot.collectionSourceDetail ?? 'similar heroes'}`
        : slot.collectionSource === 'mode'
          ? 'mode consensus'
          : slot.collectionSource === 'global'
            ? 'global consensus'
            : '';

    const rec = assignment.target?.recommendation;
    const rawTargetStats = [
      ...(assignment.target?.nodes ?? [])
        .filter((n) => n.stat !== 'skill_level')
        .map((n) => n.stat),
      ...(rec?.attackStats ?? []),
      ...(rec?.defenseStats ?? []),
    ];
    const targetDesired = [...new Set(rawTargetStats.map((s) => collectionNodeLabel(s)))];
    const targetStatsSuffix = targetDesired.length > 0 ? ` (${targetDesired.join(' / ')})` : '';
    const targetLine = `Target: ${targetName}${targetLvl ? ` ${targetLvl}` : ''}${targetStatsSuffix}${inferredNote ? ` · ${inferredNote}` : ''}`;

    if (assignment.assigned) {
      const owned = assignment.assigned;
      const ownedLvl = assignment.assignedLevel ? `Lv.${assignment.assignedLevel}` : '';
      const statsText = this.formatOwnedNodes(owned);
      const prefix = assignment.status === 'exact'
        ? 'Equip:'
        : assignment.status === 'close'
          ? 'Closest owned:'
          : 'Fallback (same class):';
      const lines = [
        `${prefix} ${owned.name}${ownedLvl ? ` (${ownedLvl})` : ''}`,
      ];
      if (statsText) {
        lines.push(`Stats: ${statsText}`);
      }
      lines.push(targetLine);
      if (assignment.status === 'close') {
        const closeReasons: string[] = [];
        if (assignment.targetLevel && (assignment.assignedLevel ?? 0) < assignment.targetLevel) {
          closeReasons.push(`needs Lv.${assignment.targetLevel}`);
        }
        if (targetDesired.length > 0 && assignment.matchedStats.length === 0) {
          closeReasons.push(`wants ${targetDesired.join(' / ')}`);
        }
        if (closeReasons.length > 0) {
          lines.push(`Why Close: ${closeReasons.join(', ')}`);
        }
      }
      return lines.join('\n');
    }
    return `Missing collection\n${targetLine}`;
  }

  assignedCollectionLabel(assignment: CollectionAssignmentResult): string {
    if (assignment.assigned) {
      return assignment.assigned.name;
    }
    return assignment.target?.name ?? '';
  }

  private formatOwnedNodes(item: CollectionInventoryItem): string {
    const labels = item.nodes
      .filter(({ stat, tier }) => stat !== 'skill_level' && (tier === 'mythic' || tier === 'legendary'))
      .map(({ stat, tier }) => `${tier === 'mythic' ? 'M' : 'L'} ${collectionNodeLabel(stat)}`);
    return labels.slice(0, 3).join(', ');
  }
}
