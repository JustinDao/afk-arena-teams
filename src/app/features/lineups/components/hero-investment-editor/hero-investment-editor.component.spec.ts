import { TestBed } from '@angular/core/testing';
import { HeroIconService } from '../../../../core/hero-icons/hero-icon.service';
import { AscensionRank, Hero } from '../../models';
import { HeroInvestmentEditorComponent } from './hero-investment-editor.component';

describe('HeroInvestmentEditorComponent', () => {
  function createIconServiceStub(lowestByHero: Readonly<Record<string, AscensionRank>> = {}) {
    return {
      initialize: async () => {},
      unitIdFor: () => null,
      iconUrl: () => '',
      framedIconUrl: () => '',
      lowestAscensionFor: (name: string) => lowestByHero[name] ?? 'epic',
      factionFor: () => null,
      classFor: () => null,
    };
  }

  function optionValues(element: HTMLElement): string[] {
    const options = element.querySelectorAll('app-select select option') as NodeListOf<HTMLOptionElement>;
    return Array.from(options, (opt) => opt.value);
  }

  it('includes Epic and Epic+ for standard elite-minimum heroes', async () => {
    await TestBed.configureTestingModule({
      imports: [HeroInvestmentEditorComponent],
      providers: [{ provide: HeroIconService, useValue: createIconServiceStub() }],
    }).compileComponents();

    const fixture = TestBed.createComponent(HeroInvestmentEditorComponent);
    const hero: Hero = { id: 52, name: 'Rowan', rarity: 'elite' };
    fixture.componentRef.setInput('hero', hero);
    fixture.componentRef.setInput('ascension', 'epic');
    fixture.detectChanges();

    const values = optionValues(fixture.nativeElement);
    expect(values.slice(0, 4)).toEqual(['epic', 'epic_plus', 'legendary', 'legendary_plus']);
  });

  it('removes Epic and Epic+ for Awakened heroes and clamps legacy epic selections to Legendary', async () => {
    await TestBed.configureTestingModule({
      imports: [HeroInvestmentEditorComponent],
      providers: [{ provide: HeroIconService, useValue: createIconServiceStub() }],
    }).compileComponents();

    const fixture = TestBed.createComponent(HeroInvestmentEditorComponent);
    const emitted: (AscensionRank | null)[] = [];
    fixture.componentInstance.ascensionChange.subscribe((rank) => emitted.push(rank));

    const maetria: Hero = { id: 157, name: 'Maetria', isAwakened: true, rarity: 'legendary' };
    fixture.componentRef.setInput('hero', maetria);
    fixture.componentRef.setInput('ascension', 'epic');
    fixture.detectChanges();

    const values = optionValues(fixture.nativeElement);
    expect(values).not.toContain('epic');
    expect(values).not.toContain('epic_plus');
    expect(values[0]).toBe('legendary');

    const select = fixture.nativeElement.querySelector('app-select select') as HTMLSelectElement;
    expect(select.value).toBe('legendary');

    fixture.componentInstance.setAscensionValue('epic');
    fixture.componentInstance.setAscensionValue('epic_plus');
    expect(emitted).toEqual([]);

    fixture.componentInstance.setAscensionValue('mythic');
    expect(emitted).toEqual(['mythic']);
  });

  it('removes Epic and Epic+ for Highborn heroes identified by name or CDN metadata', async () => {
    await TestBed.configureTestingModule({
      imports: [HeroInvestmentEditorComponent],
      providers: [
        {
          provide: HeroIconService,
          useValue: createIconServiceStub({ Lan: 'legendary' }),
        },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(HeroInvestmentEditorComponent);
    fixture.componentRef.setInput('hero', { id: 186, name: 'Gwyneth (Highborn)' } satisfies Hero);
    fixture.componentRef.setInput('ascension', 'legendary');
    fixture.detectChanges();

    expect(optionValues(fixture.nativeElement)).not.toContain('epic');
    expect(optionValues(fixture.nativeElement)).not.toContain('epic_plus');
    expect(optionValues(fixture.nativeElement)[0]).toBe('legendary');

    fixture.componentRef.setInput('hero', { id: 199, name: 'Lan' } satisfies Hero);
    fixture.detectChanges();

    expect(optionValues(fixture.nativeElement)).not.toContain('epic');
    expect(optionValues(fixture.nativeElement)).not.toContain('epic_plus');
    expect(optionValues(fixture.nativeElement)[0]).toBe('legendary');
  });
});
