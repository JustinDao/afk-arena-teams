import { inject } from '@angular/core';
import { Router, Routes } from '@angular/router';

const redirectToRecommendedLineups = () =>
  inject(Router).createUrlTree(['/nightmare-corridor/recommended']);

export const MODE_PATHS: Readonly<Record<string, string>> = {
  'treasure-scramble': '/treasure-scramble',
  'cursed-realm': '/cursed-realm',
  'nightmare-corridor': '/nightmare-corridor',
  'temporal-rift': '/temporal-rift',
  'hunting-fields-contract': '/hunting-fields-contract',
  'abyssal-expedition': '/abyssal-expedition',
};

export const MODE_SLUGS_BY_PATH: Readonly<Record<string, string>> = {
  ts: 'treasure-scramble',
  'treasure-scramble': 'treasure-scramble',
  cr: 'cursed-realm',
  'cursed-realm': 'cursed-realm',
  nc: 'nightmare-corridor',
  'nightmare-corridor': 'nightmare-corridor',
  trift: 'temporal-rift',
  'temporal-rift': 'temporal-rift',
  hfc: 'hunting-fields-contract',
  'hunting-fields-contract': 'hunting-fields-contract',
  abex: 'abyssal-expedition',
  'abyssal-expedition': 'abyssal-expedition',
};

const INVESTMENT_TABS = new Set(['heroes', 'collections', 'pets']);
const matchInvestmentTab = (_route: unknown, segments: readonly { path: string }[]) =>
  segments.length === 2 && segments[0]?.path === 'investments' && INVESTMENT_TABS.has(segments[1]?.path ?? '');

const TIER_LIST_TABS = new Set(['heroes', 'pets', 'collections']);
const matchTierListTab = (_route: unknown, segments: readonly { path: string }[]) =>
  segments.length === 2 && segments[0]?.path === 'tier-list' && TIER_LIST_TABS.has(segments[1]?.path ?? '');

const tierListPage = () =>
  import('./features/lineups/pages/tier-list/tier-list-page.component').then(
    (m) => m.TierListPageComponent,
  );

const investmentRecommendationsV2 = () =>
  import('./features/lineups/pages/recommender-v2/investment-recommendations-v2.component').then(
    (m) => m.InvestmentRecommendationsV2Component,
  );

const lineupsPage = () => import('./features/lineups/pages/lineups-page.component').then((m) => m.LineupsPageComponent);

export const APP_ROUTES: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'nightmare-corridor' },
  { path: 'ts', pathMatch: 'full', redirectTo: 'treasure-scramble' },
  { path: 'cr', pathMatch: 'full', redirectTo: 'cursed-realm' },
  { path: 'nc', pathMatch: 'full', redirectTo: 'nightmare-corridor' },
  { path: 'trift', pathMatch: 'full', redirectTo: 'temporal-rift' },
  { path: 'hfc', pathMatch: 'full', redirectTo: 'hunting-fields-contract' },
  { path: 'abex', pathMatch: 'full', redirectTo: 'abyssal-expedition' },
  { path: 'treasure-scramble', loadComponent: lineupsPage, data: { mode: 'treasure-scramble', view: 'guides' } },
  { path: 'treasure-scramble/recommended', loadComponent: lineupsPage, data: { mode: 'treasure-scramble', view: 'recommended' } },
  { path: 'cursed-realm', loadComponent: lineupsPage, data: { mode: 'cursed-realm', view: 'guides' } },
  { path: 'cursed-realm/recommended', loadComponent: lineupsPage, data: { mode: 'cursed-realm', view: 'recommended' } },
  { path: 'nightmare-corridor', loadComponent: lineupsPage, data: { mode: 'nightmare-corridor', view: 'guides' } },
  { path: 'nightmare-corridor/recommended', loadComponent: lineupsPage, data: { mode: 'nightmare-corridor', view: 'recommended' } },
  { path: 'temporal-rift', loadComponent: lineupsPage, data: { mode: 'temporal-rift', view: 'guides' } },
  { path: 'temporal-rift/recommended', loadComponent: lineupsPage, data: { mode: 'temporal-rift', view: 'recommended' } },
  { path: 'hunting-fields-contract', loadComponent: lineupsPage, data: { mode: 'hunting-fields-contract', view: 'guides' } },
  { path: 'hunting-fields-contract/recommended', loadComponent: lineupsPage, data: { mode: 'hunting-fields-contract', view: 'recommended' } },
  { path: 'abyssal-expedition', loadComponent: lineupsPage, data: { mode: 'abyssal-expedition', view: 'guides' } },
  { path: 'abyssal-expedition/recommended', loadComponent: lineupsPage, data: { mode: 'abyssal-expedition', view: 'recommended' } },
  {
    path: 'lineup/:id',
    loadComponent: () => import('./features/lineups/pages/lineup-detail-page.component').then((m) => m.LineupDetailPageComponent),
  },
  {
    path: 'lineups',
    loadComponent: () => import('./features/lineups/pages/lineups-by-ids-page.component').then((m) => m.LineupsByIdsPageComponent),
  },
  {
    path: 'import-helper',
    redirectTo: 'submit/from-image',
    pathMatch: 'full',
  },
  {
    path: 'submit',
    loadComponent: () => import('./features/lineups/pages/submit-page.component').then((m) => m.SubmitPageComponent),
  },
  {
    path: 'submit/from-image',
    loadComponent: () =>
      import('./features/lineups/pages/submit-from-image-page.component').then((m) => m.SubmitFromImagePageComponent),
  },
  {
    path: 'lineup-recommender',
    pathMatch: 'full',
    redirectTo: redirectToRecommendedLineups,
  },
  {
    path: 'recommender-v2',
    pathMatch: 'full',
    redirectTo: 'recommendations/investments',
  },
  {
    path: 'recommender-v2/lineups',
    pathMatch: 'full',
    redirectTo: redirectToRecommendedLineups,
  },
  {
    path: 'recommender-v2/investments',
    pathMatch: 'full',
    redirectTo: 'recommendations/investments',
  },
  {
    path: 'tier-list',
    pathMatch: 'full',
    redirectTo: 'tier-list/heroes',
  },
  {
    path: 'tier-list/:tab',
    canMatch: [matchTierListTab],
    loadComponent: tierListPage,
  },
  {
    path: 'tier-list/:tab',
    redirectTo: 'tier-list/heroes',
  },
  {
    path: 'investments',
    pathMatch: 'full',
    redirectTo: 'recommendations/investments/heroes',
  },
  {
    path: 'investments/:tab',
    redirectTo: 'recommendations/investments/:tab',
  },
  {
    path: 'recommendations',
    loadComponent: () =>
      import('./features/lineups/pages/recommender-v2/recommender-v2-page.component').then(
        (m) => m.RecommenderV2PageComponent,
      ),
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'investments/heroes' },
      { path: 'heroes', pathMatch: 'full', redirectTo: 'investments/heroes' },
      { path: 'collections', pathMatch: 'full', redirectTo: 'investments/collections' },
      { path: 'pets', pathMatch: 'full', redirectTo: 'investments/pets' },
      { path: 'investments', pathMatch: 'full', redirectTo: 'investments/heroes' },
      {
        path: 'investments/:tab',
        canMatch: [matchInvestmentTab],
        loadComponent: investmentRecommendationsV2,
      },
      { path: 'investments/:tab', redirectTo: 'investments/heroes' },
      {
        path: 'lineups',
        pathMatch: 'full',
        redirectTo: redirectToRecommendedLineups,
      },
    ],
  },
  {
    path: 'roster',
    loadComponent: () => import('./features/lineups/pages/roster/roster-page.component').then((m) => m.RosterPageComponent),
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'heroes' },
      {
        path: 'heroes',
        loadComponent: () => import('./features/lineups/pages/roster/roster-heroes.component').then((m) => m.RosterHeroesComponent),
      },
      {
        path: 'pets',
        loadComponent: () => import('./features/lineups/pages/roster/roster-pets.component').then((m) => m.RosterPetsComponent),
      },
      {
        path: 'collections',
        loadComponent: () => import('./features/lineups/pages/roster/roster-collections.component').then((m) => m.RosterCollectionsComponent),
      },
    ],
  },
  { path: '**', redirectTo: 'nightmare-corridor' },
];
