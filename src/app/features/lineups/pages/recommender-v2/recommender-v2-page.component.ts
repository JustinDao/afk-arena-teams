import { ChangeDetectionStrategy, Component, effect, inject } from '@angular/core';
import { RouterLink, RouterOutlet } from '@angular/router';
import { LineupsStore } from '../../lineups.store';

@Component({
  selector: 'app-recommender-v2-page',
  standalone: true,
  imports: [RouterLink, RouterOutlet],
  template: `
    <main class="recommender-v2-page">
      <section class="panel" aria-labelledby="recommender-v2-title">
        <div class="panel-header">
          <div>
            <h2 id="recommender-v2-title">Investment recommendations</h2>
            <p class="rules">
              Personalized hero, pet, and collection upgrade priorities modeled from community submissions.
              For roster-based team lineups, open the
              <a routerLink="/nightmare-corridor" [queryParams]="{ view: 'recommended' }">Recommended tab</a>
              on any game mode.
            </p>
          </div>
        </div>

        <router-outlet />
      </section>
    </main>
  `,
  styles: `
    .recommender-v2-page {
      max-width: 1120px;
      margin-inline: auto;
    }

    .recommender-v2-page .panel {
      width: 100%;
      border: 0;
      border-radius: 0;
    }

    .recommender-v2-page .rules a {
      color: var(--app-primary);
      text-decoration: underline;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RecommenderV2PageComponent {
  readonly store = inject(LineupsStore);

  constructor() {
    effect(() => {
      if (this.store.backendReady()) {
        void this.store.loadRosterDetails();
        void this.store.loadCollections();
      }
    });
  }
}
