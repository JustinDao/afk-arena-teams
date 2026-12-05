import { Injectable, computed, effect, inject, signal } from '@angular/core';
import { LineupsStore } from '../lineups.store';
import {
  MetaTierListData,
  computeMetaTierList,
  computeTierListFingerprint,
} from './meta-tier-list';

export const TIER_LIST_STORAGE_KEY = 'afk-arena-teams:meta-tier-list:v1';

function readCachedTierList(): MetaTierListData | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(TIER_LIST_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<MetaTierListData> | null;
    if (
      !parsed
      || typeof parsed.fingerprint !== 'string'
      || typeof parsed.computedAt !== 'number'
      || !parsed.meta
      || !Array.isArray(parsed.heroes)
      || !Array.isArray(parsed.pets)
      || !Array.isArray(parsed.collectionBuilds)
      || !Array.isArray(parsed.collectionGroups)
    ) {
      return null;
    }
    return parsed as MetaTierListData;
  } catch {
    return null;
  }
}

function writeCachedTierList(data: MetaTierListData): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(TIER_LIST_STORAGE_KEY, JSON.stringify(data));
  } catch {
    // Ignore quota / private browsing errors.
  }
}

@Injectable({ providedIn: 'root' })
export class MetaTierListService {
  private readonly store = inject(LineupsStore);

  private readonly cachedState = signal<MetaTierListData | null>(readCachedTierList());
  private readonly forceRefreshTick = signal(0);
  private readonly cacheHit = signal<boolean>(this.cachedState() !== null);

  readonly data = computed(() => this.cachedState());
  readonly isFromCache = computed(() => this.cacheHit());
  readonly loading = computed(() => !this.store.backendReady() && this.cachedState() === null);

  constructor() {
    effect(() => {
      // Read refresh tick so manual refresh re-runs this effect.
      const tick = this.forceRefreshTick();
      const ready = this.store.backendReady();
      const submissions = this.store.submissions();
      const heroes = this.store.heroes();
      const pets = this.store.pets();
      const collectionCatalog = this.store.collectionCatalog();

      if (!ready || submissions.length === 0 || heroes.length === 0) return;

      const fingerprint = computeTierListFingerprint(submissions);
      const existing = this.cachedState();
      if (tick === 0 && existing && existing.fingerprint === fingerprint) {
        this.cacheHit.set(true);
        return;
      }

      const fresh = computeMetaTierList({
        submissions,
        heroes,
        pets,
        collectionCatalog,
      });
      this.cachedState.set(fresh);
      this.cacheHit.set(false);
      writeCachedTierList(fresh);
    });
  }

  refresh(): void {
    this.forceRefreshTick.update((n) => n + 1);
  }
}
