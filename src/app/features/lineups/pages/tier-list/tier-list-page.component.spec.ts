import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { APP_ROUTES } from '../../../../app.routes';
import { UserDataService } from '../../../../core/data/user-data.service';
import { HeroIconService } from '../../../../core/hero-icons/hero-icon.service';
import { MetaTierListService } from '../../tier-list/meta-tier-list.service';
import { TierListPageComponent } from './tier-list-page.component';

describe('TierListPageComponent routing', () => {
  let router: Router;
  let harness: RouterTestingHarness;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      providers: [
        provideRouter(APP_ROUTES),
        {
          provide: HeroIconService,
          useValue: {
            initialize: async () => {},
            unitIdFor: () => null,
            iconUrl: () => '',
            framedIconUrl: () => '',
            lowestAscensionFor: () => 'epic',
            factionFor: () => null,
            classFor: () => null,
          },
        },
        { provide: UserDataService, useValue: { configured: false } },
        {
          provide: MetaTierListService,
          useValue: {
            data: signal(null),
            loading: signal(false),
            updatedAt: signal<string | null>(null),
          },
        },
      ],
    }).compileComponents();

    router = TestBed.inject(Router);
    harness = await RouterTestingHarness.create();
  });

  it('redirects /tier-list to /tier-list/heroes', async () => {
    const comp = await harness.navigateByUrl('/tier-list', TierListPageComponent);
    expect(router.url).toBe('/tier-list/heroes');
    expect(comp.activeTab()).toBe('heroes');
  });

  it('loads /tier-list/pets and /tier-list/collections directly', async () => {
    const petsComp = await harness.navigateByUrl('/tier-list/pets', TierListPageComponent);
    expect(router.url).toBe('/tier-list/pets');
    expect(petsComp.activeTab()).toBe('pets');

    const collectionsComp = await harness.navigateByUrl('/tier-list/collections', TierListPageComponent);
    expect(router.url).toBe('/tier-list/collections');
    expect(collectionsComp.activeTab()).toBe('collections');
  });

  it('redirects unknown /tier-list/:tab values to /tier-list/heroes', async () => {
    const comp = await harness.navigateByUrl('/tier-list/invalid-tab', TierListPageComponent);
    expect(router.url).toBe('/tier-list/heroes');
    expect(comp.activeTab()).toBe('heroes');
  });

  it('navigates via tab links and resets search/faction/class filters', async () => {
    const comp = await harness.navigateByUrl('/tier-list/heroes', TierListPageComponent);
    comp.searchQuery.set('rem');
    comp.selectedFaction.set('Dimensional');
    comp.selectedClass.set('Warrior');
    harness.detectChanges();

    const tabs = harness.routeNativeElement?.querySelectorAll('a.cat-tab') as NodeListOf<HTMLAnchorElement>;
    expect(tabs.length).toBe(3);
    expect(tabs[0].getAttribute('href')).toBe('/tier-list/heroes');
    expect(tabs[1].getAttribute('href')).toBe('/tier-list/pets');
    expect(tabs[2].getAttribute('href')).toBe('/tier-list/collections');

    await harness.navigateByUrl('/tier-list/pets', TierListPageComponent);
    harness.detectChanges();

    expect(comp.activeTab()).toBe('pets');
    expect(comp.searchQuery()).toBe('');
    expect(comp.selectedFaction()).toBe('all');
    expect(comp.selectedClass()).toBe('all');
  });
});
