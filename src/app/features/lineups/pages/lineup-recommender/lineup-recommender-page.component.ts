import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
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
  CollectionAssignmentResult,
  CollectionMatchStatus,
  resolveCatalogItem,
} from '../../recommender/collection-matcher';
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

  readonly layout = FORMATION_LAYOUT;
  readonly countLabel = countLabel;
  readonly formatKillTime = formatKillTime;
  readonly formatDamage = formatDamage;
  readonly tsTeamCounts = [2, 3, 4, 5, 6, 7] as const;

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
    effect(() => {
      if (this.store.backendReady()) {
        void this.store.loadRosterDetails();
        void this.store.loadCollections();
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
    this.strictInvestment.update((v) => !v);
    this.selectedOptionIndex.set(0);
  }

  toggleAllowMerc(): void {
    this.allowMerc.update((v) => !v);
    this.selectedOptionIndex.set(0);
  }

  selectOption(index: number): void {
    this.selectedOptionIndex.set(index);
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
    readonly missingName: string;
    readonly subs: readonly { readonly heroName: string; readonly reason: string }[];
  }[] {
    return team.heroes
      .filter((h) => h.status === 'missing' && h.suggestedSubstitutes.length > 0)
      .map((h) => ({
        missingName: this.heroDisplayName(h),
        subs: h.suggestedSubstitutes.map((s) => ({ heroName: s.heroName, reason: s.reason })),
      }));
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
    const parts = [name];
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
      parts.push(`Target: ${reqInv}${inferred}`);
      if (minInv && minInv !== reqInv) parts.push(`Min viable: ${minInv}`);
    }
    if (slot.isMerc) {
      parts.push('Recommended mercenary');
    } else if (slot.status === 'missing') {
      parts.push('Not in your roster');
      if (slot.suggestedSubstitutes.length > 0) {
        parts.push(
          `Subs: ${slot.suggestedSubstitutes.map((s) => `${s.heroName} (${s.reason})`).join(', ')}`,
        );
      }
    } else if (slot.status === 'under') {
      const ownedInv = slot.ownedEntry?.inv || '';
      const bp = slot.missingBreakpoints.length ? ` [missing ${slot.missingBreakpoints.join(', ')}]` : '';
      parts.push((ownedInv ? `Yours: ${ownedInv}` : 'Under target') + bp);
    } else {
      const ownedInv = slot.ownedEntry?.inv || '';
      parts.push(ownedInv && ownedInv !== reqInv ? `Yours: ${ownedInv}` : 'Ready in your roster');
    }
    return parts.join(' · ');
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
      return id !== undefined ? collectionIconUrlForNodes(id, assignment.assigned.nodes) : null;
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
      ? ` (inferred from ${slot.collectionSourceDetail ?? 'replaced hero'} — not listed in guide)`
      : slot.collectionSource === 'class'
        ? ` (inferred from ${slot.collectionSourceDetail ?? 'similar heroes'} — not listed in guide)`
        : slot.collectionSource === 'mode'
          ? ' (mode consensus)'
          : slot.collectionSource === 'global'
            ? ' (global consensus)'
            : '';
    if (assignment.assigned) {
      const owned = assignment.assigned;
      const ownedLvl = assignment.assignedLevel ? `Lv.${assignment.assignedLevel}` : '';
      const statsText = this.formatOwnedNodes(owned);
      const prefix = assignment.status === 'exact'
        ? 'Equip your'
        : assignment.status === 'close'
          ? 'Closest owned match:'
          : 'Fallback same-class owned:';
      return `${prefix} ${owned.name} (${ownedLvl}${statsText ? `, ${statsText}` : ''}). Target: ${targetName} ${targetLvl}${inferredNote}`.trim();
    }
    return `Missing collection: target ${targetName} ${targetLvl}${inferredNote}`.trim();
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
