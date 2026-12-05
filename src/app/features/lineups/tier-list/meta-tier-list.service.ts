import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { LineupsStore } from '../lineups.store';
import {
  MetaTierListData,
  computeMetaTierList,
  computeTierListFingerprint,
} from './meta-tier-list';

export const TIER_LIST_STORAGE_KEY = 'afk-arena-teams:meta-tier-list:v4';

interface StoredTierListCache {
  readonly data: MetaTierListData;
  readonly updatedAt: string;
}

function readCachedTierList(): StoredTierListCache | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(TIER_LIST_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredTierListCache> | null;
    const d = parsed?.data;
    if (
      !parsed
      || typeof parsed.updatedAt !== 'string'
      || !d
      || typeof d.fingerprint !== 'string'
      || !d.meta
      || !Array.isArray(d.heroes)
      || !Array.isArray(d.pets)
      || !Array.isArray(d.collectionBuilds)
      || !Array.isArray(d.collectionGroups)
    ) {
      return null;
    }
    return { data: d, updatedAt: parsed.updatedAt };
  } catch {
    return null;
  }
}

function writeCachedTierList(cache: StoredTierListCache): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(TIER_LIST_STORAGE_KEY, JSON.stringify(cache));
  } catch {
    // Ignore quota / private browsing errors.
  }
}

@Injectable({ providedIn: 'root' })
export class MetaTierListService {
  private readonly store = inject(LineupsStore);

  private readonly cached = signal<StoredTierListCache | null>(readCachedTierList());
  private readonly computing = signal<boolean>(false);

  readonly data = computed(() => this.cached()?.data ?? null);
  readonly updatedAt = computed(() => this.cached()?.updatedAt ?? null);
  readonly loading = computed(
    () => (this.computing() || !this.store.backendReady()) && this.cached() === null,
  );

  constructor() {
    effect(() => {
      const ready = this.store.backendReady();
      const submissions = this.store.submissions();
      const heroes = this.store.heroes();
      const pets = this.store.pets();
      const collectionCatalog = this.store.collectionCatalog();

      if (!ready || submissions.length === 0 || heroes.length === 0) return;

      const fingerprint = computeTierListFingerprint(submissions);
      const existing = untracked(() => this.cached());
      if (existing && existing.data.fingerprint === fingerprint) return;

      this.computing.set(true);
      try {
        const fresh = computeMetaTierList({
          submissions,
          heroes,
          pets,
          collectionCatalog,
        });
        const next: StoredTierListCache = {
          data: fresh,
          updatedAt: new Date(fresh.computedAt).toISOString(),
        };
        this.cached.set(next);
        writeCachedTierList(next);
      } finally {
        this.computing.set(false);
      }
    });
  }
}
