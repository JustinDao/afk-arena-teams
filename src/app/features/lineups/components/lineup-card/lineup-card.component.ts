import { countLabel, pluralNoun } from '../../plural';
import { ChangeDetectionStrategy, Component, HostListener, computed, inject, input, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { CollectionNode, CollectionSnapshot, EvaluatedSubmission, FORMATION_LAYOUT, Formation, HeroPick, HeroStatus, Investment, PetKind } from '../../models';
import { formatDamage, formatInvestment, formatKillTime, heroName, resultLine } from '../../lineup-display';
import { HeroIconComponent } from '../../../../core/hero-icons/hero-icon.component';
import { HeroIconService } from '../../../../core/hero-icons/hero-icon.service';
import { PetBadgeComponent } from '../pet-badge/pet-badge.component';
import { collectionIconUrlForSnapshot, collectionNodeIconUrl, collectionNodeLabel } from '../../collection-catalog';
import { rosterFilterColor } from '../../roster-filter-colors';
import { PETS } from '../../lineup-data';
import { LineupViewPreferencesService } from '../../lineup-view-preferences.service';
import { MetaTierListService } from '../../tier-list/meta-tier-list.service';
import { HeroTierEntry } from '../../tier-list/meta-tier-list';

@Component({
  selector: 'app-lineup-card',
  standalone: true,
  imports: [HeroIconComponent, RouterLink, MatButtonModule, PetBadgeComponent],
  templateUrl: './lineup-card.component.html',
  styleUrl: './lineup-card.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LineupCardComponent {
  readonly countLabel = countLabel;
  private readonly heroIcons = inject(HeroIconService);
  private readonly tierList = inject(MetaTierListService, { optional: true });
  readonly lineupView = inject(LineupViewPreferencesService);
  readonly row = input.required<EvaluatedSubmission>();
  readonly scope = input.required<'all' | 'slot'>();
  readonly voted = input.required<boolean>();
  readonly voteCount = input.required<number>();
  readonly vote = output<number>();
  readonly share = output<number>();
  readonly detail = input(false);
  readonly hideActions = input(false);
  readonly layout = FORMATION_LAYOUT;

  /** Currently open substitutes drawer formation index (null when closed). */
  readonly drawerFormIndex = signal<number | null>(null);
  /** Optional per-slot previewed substitute index keyed by `${submissionId}:${formationKey}`. */
  readonly previewSubBySlot = signal<Readonly<Record<string, number>>>({});

  readonly activeDrawerContext = computed(() => {
    const idx = this.drawerFormIndex();
    if (idx === null) return null;
    const primary = this.row().submission.forms[idx];
    if (!primary) return null;
    const subs = this.substitutesFor(primary);
    if (subs.length === 0) return null;
    const primaryHeroIds = new Set(primary.heroes.map((h) => h.hid));
    return {
      formIndex: idx,
      primary,
      subs,
      primaryHeroIds,
    };
  });

  @HostListener('document:keydown.escape')
  onEscapeKey(): void {
    if (this.drawerFormIndex() !== null) {
      this.closeSubstitutesDrawer();
    }
  }

  private slotPreviewKey(formation: Formation): string {
    return `${this.row().submission.id}:${formation.key}`;
  }

  substitutesFor(formation: Formation): readonly Formation[] {
    const allSubs = this.row().submission.substituteForms;
    if (!allSubs || allSubs.length === 0) return [];
    const targetKey = formation.key;
    const targetLabel = formation.label.toLowerCase();
    return allSubs.filter((sub) =>
      sub.heroes.length > 0 && (
        sub.parentSlotKey === targetKey
        || sub.key === targetKey
        || (!sub.parentSlotKey && sub.label.toLowerCase() === targetLabel)
      ),
    );
  }

  previewedSubIndex(formation: Formation): number | null {
    const idx = this.previewSubBySlot()[this.slotPreviewKey(formation)];
    if (idx === undefined) return null;
    const subs = this.substitutesFor(formation);
    return idx >= 0 && idx < subs.length ? idx : null;
  }

  /** Tier list hero entries keyed by heroId for recommended investment fallback on sub heroes. */
  private readonly tierHeroById = computed((): ReadonlyMap<number, HeroTierEntry> => {
    const heroes = this.tierList?.data()?.heroes ?? [];
    const map = new Map<number, HeroTierEntry>();
    for (const h of heroes) map.set(h.heroId, h);
    return map;
  });

  /** Recorded hero builds from top-level (primary) formations in this submission, keyed by heroId. */
  private readonly topLevelHeroById = computed((): ReadonlyMap<number, HeroPick> => {
    const map = new Map<number, HeroPick>();
    for (const form of this.row().submission.forms) {
      for (const h of form.heroes) {
        if (this.hasRecordedInvestment(h.inv) && !map.has(h.hid)) {
          map.set(h.hid, h);
        }
      }
    }
    return map;
  });

  private hasRecordedInvestment(inv: Investment | null): boolean {
    return Boolean(inv && (inv.si !== null || inv.furn !== null || inv.eng !== null));
  }

  /**
   * Resolves display investment/ascension for a hero in a substitute formation:
   * 1. Keep the substitute hero's own recorded investment if present.
   * 2. Otherwise keep the hero's investment from the top-level lineup if present.
   * 3. Otherwise fall back to the Meta Tier List recommended investment.
   */
  resolveSubHeroDisplay(hero: HeroPick, primary: Formation): {
    readonly inv: Investment | null;
    readonly ascension: HeroPick['ascension'];
    readonly isTierRecommended: boolean;
  } {
    if (this.hasRecordedInvestment(hero.inv)) {
      return { inv: hero.inv, ascension: hero.ascension, isTierRecommended: false };
    }
    const fromSamePrimary = primary.heroes.find((h) => h.hid === hero.hid && this.hasRecordedInvestment(h.inv));
    if (fromSamePrimary) {
      return { inv: fromSamePrimary.inv, ascension: fromSamePrimary.ascension, isTierRecommended: false };
    }
    const fromTopLevel = this.topLevelHeroById().get(hero.hid);
    if (fromTopLevel) {
      return { inv: fromTopLevel.inv, ascension: fromTopLevel.ascension, isTierRecommended: false };
    }
    const tierEntry = this.tierHeroById().get(hero.hid);
    if (tierEntry?.recInvestment) {
      return {
        inv: tierEntry.recInvestment,
        ascension: tierEntry.recAscension,
        isTierRecommended: true,
      };
    }
    return { inv: hero.inv, ascension: hero.ascension, isTierRecommended: false };
  }

  /** Resolves hero display for a board (applies tier-list fallback only when previewing a substitute). */
  resolveBoardHeroDisplay(hero: HeroPick, primary: Formation, isPreviewingSub: boolean): {
    readonly inv: Investment | null;
    readonly ascension: HeroPick['ascension'];
    readonly isTierRecommended: boolean;
  } {
    if (!isPreviewingSub) {
      return { inv: hero.inv, ascension: hero.ascension, isTierRecommended: false };
    }
    return this.resolveSubHeroDisplay(hero, primary);
  }

  subHeroSummary(hero: HeroPick, primary: Formation, isChanged: boolean): string {
    const resolved = this.resolveSubHeroDisplay(hero, primary);
    const base = this.heroSummary({ ...hero, inv: resolved.inv, ascension: resolved.ascension }, '');
    const notes: string[] = [];
    if (resolved.isTierRecommended) notes.push('Recommended investment (from tier list)');
    if (isChanged) notes.push('Changed from primary');
    return notes.length ? `${base} · ${notes.join(' · ')}` : base;
  }

  displayedFormation(formation: Formation): Formation {
    const subIdx = this.previewedSubIndex(formation);
    if (subIdx === null) return formation;
    return this.substitutesFor(formation)[subIdx] ?? formation;
  }

  openSubstitutesDrawer(formIndex: number): void {
    this.drawerFormIndex.set(formIndex);
  }

  closeSubstitutesDrawer(): void {
    this.drawerFormIndex.set(null);
  }

  previewSubstitute(formation: Formation, subIndex: number | null): void {
    const key = this.slotPreviewKey(formation);
    this.previewSubBySlot.update((prev) => {
      const next = { ...prev };
      if (subIndex === null) {
        delete next[key];
      } else {
        next[key] = subIndex;
      }
      return next;
    });
  }

  substituteDisplayLabel(sub: Formation, index: number, primary: Formation): string {
    let raw = (sub.label || '').trim();
    const primaryLabel = (primary.label || '').trim();
    if (raw && primaryLabel && raw.toLowerCase().startsWith(primaryLabel.toLowerCase())) {
      raw = raw.slice(primaryLabel.length).trim().replace(/^[-–—:·]\s*/, '');
      if (raw.startsWith('(') && raw.endsWith(')')) {
        raw = raw.slice(1, -1).trim();
      }
    }
    return raw || `Sub #${index + 1}`;
  }

  heroStatus(formIndex: number, heroIndex: number): HeroStatus | '' {
    const primary = this.row().submission.forms[formIndex];
    if (primary && this.previewedSubIndex(primary) !== null) return '';
    return this.row().forms[formIndex]?.statuses[heroIndex] ?? '';
  }

  isRunable(formIndex: number): boolean {
    const row = this.row();
    const primary = row.submission.forms[formIndex];
    if (primary && this.previewedSubIndex(primary) !== null) return false;
    return row.active
      && primary?.heroes.length === 5
      && row.forms[formIndex]?.missing === 0;
  }

  missingSummary(): string {
    const row = this.row();
    const names = row.missingHeroes.map(heroName);
    const missing = names.length
      ? `missing ${names.slice(0, 6).join(', ')}${names.length > 6 ? ` and ${names.length - 6} more` : ''}`
      : '';
    const low = row.lowInvestmentHeroes.length
      ? `needs more investment on ${row.lowInvestmentHeroes.slice(0, 4).map(heroName).join(', ')}`
      : '';
    const missingPets = row.missingPetNames.length
      ? `missing ${pluralNoun(row.missingPetNames.length, 'pet')} ${row.missingPetNames.slice(0, 4).join(', ')}`
      : '';
    const lowPetLevels = row.underLevelPetNames.length
      ? `needs higher ${pluralNoun(row.underLevelPetNames.length, 'pet level')} for ${row.underLevelPetNames.slice(0, 4).join(', ')}`
      : '';
    const lowHeroLevel = row.heroLevelMismatch
      ? `requires hero level ${row.heroLevelMismatch.required}, yours is ${row.heroLevelMismatch.owned}`
      : '';
    return [missing, low, missingPets, lowPetLevels, lowHeroLevel].filter(Boolean).join('; ');
  }

  ageLabel(days: number): string {
    return days === 0 ? 'just now' : `${days}d ago`;
  }

  collectionSummary(collection: CollectionSnapshot): string {
    const level = collection.recommendation?.level
      ?? collection.nodes.filter(({ stat }) => stat === 'skill_level').length + 1;
    if (collection.recommendation) {
      const attack = collection.recommendation.attackStats.length
        ? `Attack: ${collection.recommendation.attackStats.map(collectionNodeLabel).join(' or ')}`
        : '';
      const defense = collection.recommendation.defenseStats.length
        ? `Defense: ${collection.recommendation.defenseStats.map(collectionNodeLabel).join(' or ')}`
        : '';
      const stats = [attack, defense].filter(Boolean).join('; ');
      return stats
        ? `${collection.name}; Level ${level}; ${stats}, as many as possible`
        : `${collection.name}; Level ${level}`;
    }
    return `${collection.name}; Level ${level}`;
  }

  heroSummary(hero: Pick<HeroPick, 'hid' | 'name' | 'inv' | 'ascension'>, status: HeroStatus | ''): string {
    const name = hero.name ?? heroName(hero.hid);
    const investment = this.investmentLabel(hero.inv);
    const ascension = hero.ascension === null
      ? ''
      : hero.ascension === 'ascended'
        ? 'A'
        : hero.ascension.startsWith('ascended_')
          ? `A${hero.ascension.slice('ascended_'.length)}*`
          : hero.ascension[0].toUpperCase();
    const details = [name, ascension, investment].filter(Boolean);
    if (status === 'under') details.push(`Below your build: ${investment}`);
    else if (status === 'missing') details.push('Not in your roster');
    return details.join('; ');
  }

  collectionIcon(collection: CollectionSnapshot): string | null {
    const catalogId = collection.catalogId;
    return catalogId === undefined
      ? null
      : collectionIconUrlForSnapshot(catalogId, collection);
  }

  collectionStats(collection: CollectionSnapshot): readonly { readonly stat: string; readonly tier: CollectionNode['tier'] }[] {
    return collection.recommendation
      ? [...collection.recommendation.attackStats, ...collection.recommendation.defenseStats]
        .map((stat) => ({ stat, tier: 'mythic' }))
      : collection.nodes.map(({ stat, tier }) => ({ stat, tier }));
  }

  collectionNodeIcon(stat: string, tier: CollectionNode['tier']): string {
    return collectionNodeIconUrl(stat, tier);
  }

  heroFactionColor(hero: { readonly name?: string; readonly faction?: string | null }, heroId: number): string {
    const faction = hero.faction ?? this.heroIcons.factionFor(hero.name ?? heroName(heroId));
    return rosterFilterColor('faction', faction ?? '');
  }

  petTone(petName: string): PetKind | null {
    return PETS.find((p) => p.name.toLowerCase() === petName.toLowerCase())?.kind ?? null;
  }

  readonly heroName = heroName;
  readonly investmentLabel = formatInvestment;
  readonly resultLabel = resultLine;
  readonly killTimeLabel = formatKillTime;
  readonly damageLabel = formatDamage;
}
