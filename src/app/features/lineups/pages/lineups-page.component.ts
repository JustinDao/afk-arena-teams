import { ChangeDetectionStrategy, Component, DestroyRef, ViewEncapsulation, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { ActivatedRoute, ParamMap, Params, Router, RouterLink } from '@angular/router';
import { combineLatest } from 'rxjs';
import { MODE_PATHS } from '../../../app.routes';
import { AuthService } from '../../../core/auth/auth.service';
import { AppSelectComponent, AppSelectOption } from '../../../shared/components/app-select/app-select.component';
import { AppTooltipDirective } from '../../../shared/directives/app-tooltip.directive';
import { LineupCardComponent } from '../components/lineup-card/lineup-card.component';
import { LineupsStore } from '../lineups.store';
import { countLabel } from '../plural';
import { RECOMMENDED_LINEUP_MODE_SLUGS } from '../recommender/lineup-recommender';
import { LineupRecommenderPageComponent } from './lineup-recommender/lineup-recommender-page.component';

export type LineupsPageView = 'guides' | 'recommended';

@Component({
  selector: 'app-lineups-page',
  standalone: true,
  imports: [
    AppSelectComponent,
    AppTooltipDirective,
    LineupCardComponent,
    LineupRecommenderPageComponent,
    MatButtonModule,
    RouterLink,
  ],
  templateUrl: './lineups-page.component.html',
  styleUrl: './lineups-page.component.scss',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LineupsPageComponent {
  readonly countLabel = countLabel;
  readonly store = inject(LineupsStore);
  readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly view = signal<LineupsPageView>('guides');

  readonly supportsRecommended = computed(() =>
    (RECOMMENDED_LINEUP_MODE_SLUGS as readonly string[]).includes(this.store.mode()),
  );

  readonly activeView = computed<LineupsPageView>(() =>
    this.supportsRecommended() ? this.view() : 'guides',
  );

  constructor() {
    const destroyRef = inject(DestroyRef);
    combineLatest([this.route.data, this.route.queryParamMap])
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe(([data, params]) => {
        const mode = data['mode'];
        if (typeof mode === 'string' && this.store.mode() !== mode) {
          this.store.setMode(mode);
        }
        const routeView: LineupsPageView = data['view'] === 'recommended' ? 'recommended' : 'guides';
        if (this.view() !== routeView) {
          this.view.set(routeView);
        }
        this.applyQueryParams(params);
      });
  }

  setView(next: LineupsPageView): void {
    if (next === this.activeView()) return;
    const base = MODE_PATHS[this.store.mode()] ?? `/${this.store.mode()}`;
    const targetPath = next === 'recommended' ? `${base}/recommended` : base;
    const sharedParams: Params = {
      target: this.store.target() || null,
      boss: this.store.targetBoss() || null,
      buff: this.store.targetBuff() || null,
      teams: this.store.teamCount() !== null ? String(this.store.teamCount()) : null,
    };
    void this.router.navigate([targetPath], { queryParams: sharedParams });
  }

  private applyQueryParams(params: ParamMap): void {
    const target = params.get('target');
    if (this.store.target() !== (target || null)) {
      this.store.setTarget(target || null);
    }

    const boss = params.get('boss');
    if (this.store.targetBoss() !== (boss || null)) {
      this.store.setTargetBoss(boss || null);
    }

    const buff = params.get('buff');
    if (this.store.targetBuff() !== (buff || null)) {
      this.store.setTargetBuff(buff || null);
    }

    const teamsRaw = params.get('teams');
    const parsedTeams = teamsRaw !== null && /^\d+$/.test(teamsRaw) ? Number(teamsRaw) : null;
    if (this.store.teamCount() !== parsedTeams) {
      this.store.setTeamCount(parsedTeams);
    }

    const sortRaw = params.get('sort');
    const sort: 'votes' | 'fewest' | 'new' =
      sortRaw === 'fewest' || sortRaw === 'new' ? sortRaw : 'votes';
    if (this.store.sort() !== sort) {
      this.store.setSort(sort);
    }

    const rosterRaw = params.get('roster');
    if (rosterRaw === '1' || rosterRaw === '0') {
      const useRoster = rosterRaw === '1';
      if (this.store.useRoster() !== useRoster) {
        this.store.setUseRoster(useRoster);
      }
    }

    const matchRaw = params.get('match');
    if (matchRaw === 'strict' || matchRaw === 'partial') {
      if (this.store.match() !== matchRaw) {
        this.store.setMatch(matchRaw);
      }
    }

    const scopeRaw = params.get('scope');
    if (scopeRaw === 'all' || scopeRaw === 'slot') {
      if (this.store.scope() !== scopeRaw) {
        this.store.setScope(scopeRaw);
      }
    }

    const invRaw = params.get('inv');
    if (invRaw === '1' || invRaw === '0') {
      const checkInv = invRaw === '1';
      if (this.store.checkInvestment() !== checkInv) {
        this.store.setCheckInvestment(checkInv);
      }
    }
  }

  private syncQueryParams(partial: Params): void {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: partial,
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }

  checkboxValue(event: Event): boolean {
    const input = event.target;
    return input instanceof HTMLInputElement && input.checked;
  }

  selectValue(event: Event): 'votes' | 'fewest' | 'new' {
    const select = event.target;
    if (select instanceof HTMLSelectElement && (select.value === 'fewest' || select.value === 'new')) {
      return select.value;
    }
    return 'votes';
  }

  teamCounts(variable: { readonly min: number; readonly max: number }): readonly number[] {
    return Array.from({ length: variable.max - variable.min + 1 }, (_, index) => variable.min + index);
  }

  readonly hfcBosses = computed(() => {
    const bosses = new Set<string>();
    for (const target of this.store.activeMode().targets) {
      const [boss] = target.split(' — ');
      if (boss?.trim()) bosses.add(boss.trim());
    }
    return [...bosses].sort((a, b) => a.localeCompare(b));
  });

  readonly hfcBuffs = computed(() => {
    const selectedBoss = this.store.targetBoss();
    const buffs = new Set<string>();
    for (const target of this.store.activeMode().targets) {
      const [boss, buff] = target.split(' — ');
      if (selectedBoss && boss?.trim() !== selectedBoss) continue;
      if (buff?.trim()) buffs.add(buff.trim());
    }
    return [...buffs].sort((a, b) => a.localeCompare(b));
  });

  readonly sortOptions: readonly AppSelectOption[] = [
    { value: 'votes', label: 'Most upvoted' },
    { value: 'fewest', label: 'Fewest missing' },
    { value: 'new', label: 'Newest' },
  ];

  readonly hfcBossOptions = computed((): readonly AppSelectOption[] => {
    const items = this.hfcBosses().map((boss) => ({ value: boss, label: boss }));
    return this.activeView() === 'recommended'
      ? items
      : [{ value: '', label: 'All bosses' }, ...items];
  });

  readonly hfcBuffOptions = computed((): readonly AppSelectOption[] => {
    const items = this.hfcBuffsForActiveBoss().map((buff) => ({ value: buff, label: buff }));
    return this.activeView() === 'recommended'
      ? items
      : [{ value: '', label: 'All buffs' }, ...items];
  });

  readonly ncTargetOptions = computed((): readonly AppSelectOption[] => {
    const items = this.store.activeMode().targets.map((target) => ({ value: target, label: target }));
    return this.activeView() === 'recommended'
      ? items
      : [{ value: '', label: this.store.activeMode().targetAll }, ...items];
  });

  readonly recommendedTarget = computed((): string | null => {
    const mode = this.store.activeMode();
    if (mode.slug === 'temporal-rift' || mode.slug === 'abyssal-expedition') return null;
    const targets = mode.targets;
    if (targets.length === 0) return null;

    if (mode.slug === 'hunting-fields-contract') {
      const boss = this.store.targetBoss();
      const buff = this.store.targetBuff();
      if (boss && buff) {
        const combined = `${boss} — ${buff}`;
        if (targets.includes(combined)) return combined;
      }
      if (boss) {
        const match = targets.find((t) => t.startsWith(`${boss} — `));
        if (match) return match;
      }
    } else {
      const explicit = this.store.target();
      if (explicit && targets.includes(explicit)) return explicit;
    }

    const counts: Record<string, number> = {};
    for (const sub of this.store.submissions()) {
      if (sub.mode === mode.slug) counts[sub.target] = (counts[sub.target] ?? 0) + 1;
    }
    if (mode.slug === 'nightmare-corridor') {
      for (let i = targets.length - 1; i >= 0; i--) {
        if ((counts[targets[i]] ?? 0) > 0) return targets[i];
      }
      return targets[targets.length - 1];
    }
    return targets.find((t) => (counts[t] ?? 0) > 0) ?? targets[0];
  });

  readonly activeHfcBossValue = computed((): string => {
    if (this.activeView() !== 'recommended') return this.store.targetBoss() ?? '';
    const explicit = this.store.targetBoss();
    if (explicit) return explicit;
    const [boss] = (this.recommendedTarget() ?? '').split(' — ');
    return boss?.trim() || this.hfcBosses()[0] || '';
  });

  readonly hfcBuffsForActiveBoss = computed((): readonly string[] => {
    const boss = this.activeHfcBossValue();
    const buffs = new Set<string>();
    for (const target of this.store.activeMode().targets) {
      const [b, buff] = target.split(' — ');
      if (boss && b?.trim() !== boss) continue;
      if (buff?.trim()) buffs.add(buff.trim());
    }
    return [...buffs].sort((a, b) => a.localeCompare(b));
  });

  readonly activeHfcBuffValue = computed((): string => {
    if (this.activeView() !== 'recommended') return this.store.targetBuff() ?? '';
    const explicit = this.store.targetBuff();
    if (explicit && this.hfcBuffsForActiveBoss().includes(explicit)) return explicit;
    const [, buff] = (this.recommendedTarget() ?? '').split(' — ');
    if (buff?.trim() && this.hfcBuffsForActiveBoss().includes(buff.trim())) return buff.trim();
    return this.hfcBuffsForActiveBoss()[0] || '';
  });

  readonly activeNcTargetValue = computed((): string =>
    this.activeView() === 'recommended'
      ? (this.recommendedTarget() ?? '')
      : (this.store.target() ?? ''),
  );

  readonly activeRecommendedTeamCount = computed((): number | null => {
    const v = this.store.activeMode().variable;
    if (!v) return null;
    const chosen = this.store.teamCount();
    if (chosen !== null && chosen >= v.min && chosen <= v.max) return chosen;
    return v.default ?? v.max;
  });

  setSortValue(value: string): void {
    const next: 'votes' | 'fewest' | 'new' = value === 'fewest' || value === 'new' ? value : 'votes';
    this.store.setSort(next);
    this.syncQueryParams({ sort: next === 'votes' ? null : next });
  }

  setTargetValue(value: string | null): void {
    const next = value || null;
    this.store.setTarget(next);
    this.syncQueryParams({ target: next });
  }

  setTeamCountValue(count: number | null): void {
    this.store.setTeamCount(count);
    this.syncQueryParams({ teams: count !== null ? String(count) : null });
  }

  setTargetBossValue(value: string): void {
    const boss = value || null;
    this.store.setTargetBoss(boss);
    const currentBuff = this.store.targetBuff();
    let nextBuff = currentBuff;
    if (currentBuff && !this.hfcBuffs().includes(currentBuff)) {
      this.store.setTargetBuff(null);
      nextBuff = null;
    }
    this.syncQueryParams({ boss, buff: nextBuff });
  }

  setTargetBuffValue(value: string): void {
    const buff = value || null;
    this.store.setTargetBuff(buff);
    this.syncQueryParams({ buff });
  }

  setUseRosterValue(enabled: boolean): void {
    this.store.setUseRoster(enabled);
    this.syncQueryParams({
      roster: enabled ? '1' : null,
      match: enabled && this.store.match() !== 'strict' ? this.store.match() : null,
      scope: enabled && this.store.scope() !== 'all' ? this.store.scope() : null,
      inv: enabled && this.store.checkInvestment() ? '1' : null,
    });
  }

  setMatchValue(match: 'strict' | 'partial'): void {
    this.store.setMatch(match);
    this.syncQueryParams({ match: match === 'strict' ? null : match });
  }

  setScopeValue(scope: 'all' | 'slot'): void {
    this.store.setScope(scope);
    this.syncQueryParams({ scope: scope === 'all' ? null : scope });
  }

  setCheckInvestmentValue(enabled: boolean): void {
    this.store.setCheckInvestment(enabled);
    this.syncQueryParams({ inv: enabled ? '1' : null });
  }

  hasActiveFilters(): boolean {
    return this.store.target() !== null
      || this.store.targetBoss() !== null
      || this.store.targetBuff() !== null
      || this.store.teamCount() !== null;
  }

  clearFilters(): void {
    this.store.setTarget(null);
    this.store.setTargetBoss(null);
    this.store.setTargetBuff(null);
    this.store.setTeamCount(null);
    this.syncQueryParams({ target: null, boss: null, buff: null, teams: null });
  }
}
