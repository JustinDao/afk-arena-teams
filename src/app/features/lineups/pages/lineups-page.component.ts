import { ChangeDetectionStrategy, Component, DestroyRef, ViewEncapsulation, computed, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { AuthService } from '../../../core/auth/auth.service';
import { AppSelectComponent, AppSelectOption } from '../../../shared/components/app-select/app-select.component';
import { AppTooltipDirective } from '../../../shared/directives/app-tooltip.directive';
import { LineupCardComponent } from '../components/lineup-card/lineup-card.component';
import { LineupsStore } from '../lineups.store';
import { countLabel } from '../plural';

@Component({
  selector: 'app-lineups-page',
  standalone: true,
  imports: [AppSelectComponent, AppTooltipDirective, LineupCardComponent, MatButtonModule, RouterLink],
  templateUrl: './lineups-page.component.html',
  styleUrl: './lineups-page.component.scss',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LineupsPageComponent {
  readonly countLabel = countLabel;
  readonly store = inject(LineupsStore);
  readonly auth = inject(AuthService);

  constructor() {
    inject(ActivatedRoute).data
      .pipe(takeUntilDestroyed(inject(DestroyRef)))
      .subscribe(({ mode }) => {
        if (typeof mode === 'string' && this.store.mode() !== mode) this.store.setMode(mode);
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

  readonly hfcBossOptions = computed((): readonly AppSelectOption[] => [
    { value: '', label: 'All bosses' },
    ...this.hfcBosses().map((boss) => ({ value: boss, label: boss })),
  ]);

  readonly hfcBuffOptions = computed((): readonly AppSelectOption[] => [
    { value: '', label: 'All buffs' },
    ...this.hfcBuffs().map((buff) => ({ value: buff, label: buff })),
  ]);

  readonly ncTargetOptions = computed((): readonly AppSelectOption[] => [
    { value: '', label: this.store.activeMode().targetAll },
    ...this.store.activeMode().targets.map((target) => ({ value: target, label: target })),
  ]);

  setSortValue(value: string): void {
    this.store.setSort(value === 'fewest' || value === 'new' ? value : 'votes');
  }

  setTargetValue(value: string): void {
    this.store.setTarget(value || null);
  }

  setTargetBossValue(value: string): void {
    const boss = value || null;
    this.store.setTargetBoss(boss);
    const currentBuff = this.store.targetBuff();
    if (currentBuff && !this.hfcBuffs().includes(currentBuff)) {
      this.store.setTargetBuff(null);
    }
  }

  setTargetBuffValue(value: string): void {
    this.store.setTargetBuff(value || null);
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
  }
}
