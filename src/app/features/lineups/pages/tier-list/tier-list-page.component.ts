import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, signal, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { HeroIconComponent } from '../../../../core/hero-icons/hero-icon.component';
import { AppSelectComponent, AppSelectOption } from '../../../../shared/components/app-select/app-select.component';
import { AppTooltipDirective } from '../../../../shared/directives/app-tooltip.directive';
import { collectionIconUrl, collectionNodeIconUrl } from '../../collection-catalog';
import { LineupsStore } from '../../lineups.store';
import { CollectionCatalogItem } from '../../models';
import {
  CollectionBuildTierEntry,
  CollectionGroupEntry,
  HeroTierEntry,
  PetTierEntry,
  TierListModeFilter,
  TierRank,
  collectionUsesForMode,
  groupCollectionBuildsByTier,
  groupHeroesByTier,
  groupPetsByTier,
  heroScoreForMode,
  petScoreForMode,
} from '../../tier-list/meta-tier-list';
import { MetaTierListService } from '../../tier-list/meta-tier-list.service';

type TierListTab = 'heroes' | 'pets' | 'collections';
type CollectionViewMode = 'board' | 'grouped';

const MODE_OPTIONS: readonly { readonly value: TierListModeFilter; readonly label: string }[] = [
  { value: 'overall', label: 'Overall' },
  { value: 'cursed-realm', label: 'CR' },
  { value: 'nightmare-corridor', label: 'NC' },
  { value: 'treasure-scramble', label: 'TS' },
];

const HERO_FACTIONS = [
  'Lightbearer',
  'Mauler',
  'Wilder',
  'Graveborn',
  'Celestial',
  'Hypogean',
  'Dimensional',
  'Draconis',
] as const;

const UNIT_CLASSES: readonly CollectionCatalogItem['class'][] = [
  'Warrior',
  'Tank',
  'Ranger',
  'Mage',
  'Support',
];

const FACTION_OPTIONS: readonly AppSelectOption[] = [
  { value: 'all', label: 'All Factions' },
  ...HERO_FACTIONS.map((faction) => ({ value: faction, label: faction })),
];

const CLASS_OPTIONS: readonly AppSelectOption[] = [
  { value: 'all', label: 'All Classes' },
  ...UNIT_CLASSES.map((cls) => ({ value: cls, label: cls })),
];

@Component({
  selector: 'app-tier-list-page',
  standalone: true,
  imports: [AppSelectComponent, AppTooltipDirective, HeroIconComponent, MatButtonModule, RouterLink],
  templateUrl: './tier-list-page.component.html',
  styleUrl: './tier-list-page.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TierListPageComponent {
  readonly tierService = inject(MetaTierListService);
  private readonly store = inject(LineupsStore);
  private readonly route = inject(ActivatedRoute);
  private readonly paramMap = toSignal(this.route.paramMap, {
    initialValue: this.route.snapshot.paramMap,
  });

  private readonly captureRef = viewChild<ElementRef<HTMLElement>>('tierListCapture');

  readonly modeOptions = MODE_OPTIONS;
  readonly factionOptions = FACTION_OPTIONS;
  readonly classOptions = CLASS_OPTIONS;

  readonly activeTab = computed((): TierListTab => {
    const raw = this.paramMap().get('tab');
    return raw === 'pets' || raw === 'collections' ? raw : 'heroes';
  });
  readonly selectedMode = signal<TierListModeFilter>('overall');
  readonly searchQuery = signal('');
  readonly selectedFaction = signal<string>('all');
  readonly selectedClass = signal<string>('all');
  readonly collectionView = signal<CollectionViewMode>('board');
  readonly exporting = signal(false);

  constructor() {
    effect(() => {
      this.activeTab();
      this.searchQuery.set('');
      this.selectedFaction.set('all');
      this.selectedClass.set('all');
    });
  }

  readonly data = this.tierService.data;
  readonly loading = this.tierService.loading;
  readonly updatedAt = this.tierService.updatedAt;

  readonly formattedUpdatedOn = computed(() => {
    const raw = this.updatedAt();
    if (!raw) return '';
    const date = new Date(raw);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  });

  readonly filteredHeroes = computed((): readonly HeroTierEntry[] => {
    const all = this.data()?.heroes ?? [];
    const q = this.searchQuery().trim().toLowerCase();
    const faction = this.selectedFaction();
    const heroClass = this.selectedClass();
    return all.filter((h) => {
      if (faction !== 'all' && h.faction !== faction) return false;
      if (heroClass !== 'all' && h.heroClass !== heroClass) return false;
      if (q && !h.name.toLowerCase().includes(q) && !h.faction.toLowerCase().includes(q)) return false;
      return true;
    });
  });

  readonly heroTiers = computed(() => groupHeroesByTier(this.filteredHeroes(), this.selectedMode()));

  readonly filteredPets = computed((): readonly PetTierEntry[] => {
    const all = this.data()?.pets ?? [];
    const q = this.searchQuery().trim().toLowerCase();
    if (!q) return all;
    return all.filter((p) => p.name.toLowerCase().includes(q));
  });

  readonly petTiers = computed(() => groupPetsByTier(this.filteredPets(), this.selectedMode()));

  readonly filteredCollectionBuilds = computed((): readonly CollectionBuildTierEntry[] => {
    const all = this.data()?.collectionBuilds ?? [];
    const q = this.searchQuery().trim().toLowerCase();
    const cls = this.selectedClass();
    return all.filter((b) => {
      if (cls !== 'all' && b.collectionClass !== cls) return false;
      if (
        q
        && !b.collectionName.toLowerCase().includes(q)
        && !b.nodeLabel.toLowerCase().includes(q)
        && !b.topHeroes.some((h) => h.toLowerCase().includes(q))
      ) {
        return false;
      }
      return true;
    });
  });

  readonly collectionBuildTiers = computed(() =>
    groupCollectionBuildsByTier(this.filteredCollectionBuilds(), this.selectedMode()),
  );

  readonly filteredCollectionGroups = computed((): readonly CollectionGroupEntry[] => {
    const all = this.data()?.collectionGroups ?? [];
    const q = this.searchQuery().trim().toLowerCase();
    const cls = this.selectedClass();
    return all.filter((g) => {
      if (cls !== 'all' && g.collectionClass !== cls) return false;
      if (
        q
        && !g.collectionName.toLowerCase().includes(q)
        && !g.levels.some((lv) =>
          lv.nodes.some(
            (n) =>
              n.nodeLabel.toLowerCase().includes(q)
              || n.topHeroes.some((h) => h.toLowerCase().includes(q)),
          ),
        )
      ) {
        return false;
      }
      return true;
    });
  });

  readonly metaSummary = computed(() => {
    const meta = this.data()?.meta;
    if (!meta) return '';
    const cr = meta.submissionsByMode['cursed-realm'] ?? 0;
    const nc = meta.submissionsByMode['nightmare-corridor'] ?? 0;
    const ts = meta.submissionsByMode['treasure-scramble'] ?? 0;
    return `Computed from ${meta.totalMainFormations.toLocaleString()} formations across ${meta.totalSubmissions.toLocaleString()} submissions (CR ${cr} · NC ${nc} · TS ${ts})`;
  });

  onSearchInput(event: Event): void {
    const target = event.target as HTMLInputElement | null;
    this.searchQuery.set(target?.value ?? '');
  }

  tierClass(rank: TierRank): string {
    switch (rank) {
      case 'S+': return 'tier--s-plus';
      case 'S': return 'tier--s';
      case 'A': return 'tier--a';
      case 'B': return 'tier--b';
      case 'C': return 'tier--c';
      case 'D': return 'tier--d';
    }
  }

  heroScoreText(hero: HeroTierEntry): string {
    const mode = this.selectedMode();
    return mode === 'overall' ? `${hero.overallScore.toFixed(1)}` : `${heroScoreForMode(hero, mode)}%`;
  }

  petScoreText(pet: PetTierEntry): string {
    const mode = this.selectedMode();
    return mode === 'overall' ? `${pet.overallScore.toFixed(1)}` : `${petScoreForMode(pet, mode)}%`;
  }

  collectionBuildUses(build: CollectionBuildTierEntry): number {
    return collectionUsesForMode(build, this.selectedMode());
  }

  heroTooltip(hero: HeroTierEntry): string {
    const lines = [
      `${hero.name} · ${hero.faction} ${hero.heroClass}`,
      `Score: ${hero.overallScore.toFixed(1)} · CR ${hero.crPct}% · NC ${hero.ncPct}% · TS ${hero.tsPct}% (${hero.totalUses} uses)`,
      `Rec. Invest: ${hero.recInvestDetail}`,
    ];
    if (hero.maxInvestLabel) {
      lines.push(`Max Invest: ${hero.maxInvestLabel}`);
    }
    if (hero.topCollection) {
      lines.push(`Top Collection: ${hero.topCollection}`);
    }
    return lines.join('\n');
  }

  petTooltip(pet: PetTierEntry): string {
    const lines = [
      `${pet.name} · Score: ${pet.overallScore.toFixed(1)}`,
      `CR ${pet.crPct}% · NC ${pet.ncPct}% · TS ${pet.tsPct}% (${pet.totalUses} uses)`,
      `Rec. Level: ${pet.recLevelLabel}`,
    ];
    if (pet.recordedLevels > 0 && pet.pct27Plus > 0) {
      lines.push(`Recorded levels (${pet.recordedLevels}): ${pet.pct27Plus}% at Lv.27+, ${pet.pct36}% at Lv.36`);
    }
    return lines.join('\n');
  }

  collectionBuildTooltip(build: CollectionBuildTierEntry): string {
    const lines = [
      `${build.collectionName} (${build.collectionClass}) · Lv. ${build.level} · ${build.nodeLabel}`,
      `${build.uses} uses (CR ${build.crUses} · NC ${build.ncUses} · TS ${build.tsUses})`,
    ];
    if (build.topHeroes.length > 0) {
      lines.push(`Top Heroes: ${build.topHeroes.join(', ')}`);
    }
    return lines.join('\n');
  }

  collectionIcon(catalogId: number, level: number): string {
    return collectionIconUrl(catalogId, level > 0 ? level : 1);
  }

  nodeIcon(stat: string): string {
    return collectionNodeIconUrl(stat, 'mythic');
  }

  readonly hasExportableContent = computed(() => {
    if (this.loading() || !this.data()) return false;
    const tab = this.activeTab();
    if (tab === 'heroes') return this.heroTiers().length > 0;
    if (tab === 'pets') return this.petTiers().length > 0;
    return this.collectionView() === 'board'
      ? this.collectionBuildTiers().length > 0
      : this.filteredCollectionGroups().length > 0;
  });

  readonly exportHeading = computed(() => {
    const tabLabel = this.activeTab() === 'heroes'
      ? 'Heroes'
      : this.activeTab() === 'pets'
        ? 'Pets'
        : 'Collections';
    const modeLabel = MODE_OPTIONS.find((m) => m.value === this.selectedMode())?.label ?? 'Overall';
    const parts = [`Meta Tier List · ${tabLabel}`, modeLabel];
    if (this.activeTab() === 'heroes' && this.selectedFaction() !== 'all') {
      parts.push(this.selectedFaction());
    }
    if ((this.activeTab() === 'heroes' || this.activeTab() === 'collections') && this.selectedClass() !== 'all') {
      parts.push(this.selectedClass());
    }
    return parts.join(' · ');
  });

  async exportImage(): Promise<void> {
    const node = this.captureRef()?.nativeElement;
    if (!node || !this.hasExportableContent() || this.exporting()) return;
    this.exporting.set(true);
    try {
      const { toCanvas } = await import('html-to-image');
      const bodyStyle = getComputedStyle(document.body);
      const rootStyle = getComputedStyle(document.documentElement);
      const background = bodyStyle.backgroundColor || '#0e1117';
      const ink = rootStyle.getPropertyValue('--app-ink').trim() || bodyStyle.color || '#eef2f9';
      const muted = rootStyle.getPropertyValue('--app-muted').trim() || '#9ba6bc';
      const line = rootStyle.getPropertyValue('--app-line').trim() || '#2b3345';
      const fontFamily = bodyStyle.fontFamily || "'IBM Plex Sans', system-ui, sans-serif";

      const scale = 2;
      const boardCanvas = await toCanvas(node, {
        pixelRatio: scale,
        backgroundColor: background,
        cacheBust: true,
      });

      const pad = 20 * scale;
      const headerH = 44 * scale;
      const out = document.createElement('canvas');
      out.width = boardCanvas.width + pad * 2;
      out.height = boardCanvas.height + pad * 2 + headerH;
      const ctx = out.getContext('2d');
      if (!ctx) throw new Error('Canvas 2D context unavailable');

      ctx.fillStyle = background;
      ctx.fillRect(0, 0, out.width, out.height);

      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = ink;
      ctx.font = `700 ${18 * scale}px ${fontFamily}`;
      ctx.fillText(this.exportHeading(), pad, pad + 22 * scale);

      const updatedOn = this.formattedUpdatedOn();
      if (updatedOn) {
        ctx.fillStyle = muted;
        ctx.font = `500 ${13 * scale}px ${fontFamily}`;
        ctx.textAlign = 'right';
        ctx.fillText(`Updated ${updatedOn}`, out.width - pad, pad + 22 * scale);
        ctx.textAlign = 'left';
      }

      ctx.fillStyle = line;
      ctx.fillRect(pad, pad + 32 * scale, out.width - pad * 2, Math.max(1, scale));

      ctx.drawImage(boardCanvas, pad, pad + headerH);
      const dataUrl = out.toDataURL('image/png');
      const slugParts = [
        'afk-tier-list',
        this.activeTab(),
        this.selectedMode(),
        this.activeTab() === 'heroes' && this.selectedFaction() !== 'all' ? this.selectedFaction() : '',
        (this.activeTab() === 'heroes' || this.activeTab() === 'collections') && this.selectedClass() !== 'all'
          ? this.selectedClass()
          : '',
      ]
        .filter(Boolean)
        .join('-')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
      const link = document.createElement('a');
      link.download = `${slugParts}.png`;
      link.href = dataUrl;
      link.click();
    } catch {
      this.store.showToast('Could not export tier list image. Check that icons finished loading and try again.');
    } finally {
      this.exporting.set(false);
    }
  }

  isHighInvest(hero: HeroTierEntry): boolean {
    return (hero.recInvestment?.si ?? 0) >= 40;
  }
}
