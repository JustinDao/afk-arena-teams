import { ChangeDetectionStrategy, Component, computed, effect, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { Meta, Title } from '@angular/platform-browser';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { map } from 'rxjs';
import { AuthService } from '../../../core/auth/auth.service';
import { LineupCardComponent } from '../components/lineup-card/lineup-card.component';
import { LineupsStore } from '../lineups.store';
import { EvaluatedSubmission } from '../models';
import { countLabel } from '../plural';

const MAX_BATCH_IDS = 50;

function parseIdsParam(raw: string | null): readonly number[] {
  if (!raw) return [];
  const seen = new Set<number>();
  const result: number[] = [];
  for (const part of raw.split(',')) {
    const id = Number(part.trim());
    if (Number.isInteger(id) && id > 0 && !seen.has(id)) {
      seen.add(id);
      result.push(id);
      if (result.length >= MAX_BATCH_IDS) break;
    }
  }
  return result;
}

@Component({
  selector: 'app-lineups-by-ids-page',
  standalone: true,
  imports: [LineupCardComponent, MatButtonModule, RouterLink],
  template: `
    <main class="submit-page lineups-by-ids">
      <div class="panel-header">
        <h2>
          @if (rows().length > 0) {
            Source lineups ({{ rows().length }})
          } @else {
            Source lineups
          }
        </h2>
        <div class="header-actions">
          <a mat-button class="btn" routerLink="/recommendations/lineups">Back to recommendations</a>
          <a mat-button class="btn" routerLink="/">All lineups</a>
        </div>
      </div>

      @if (loading()) {
        <div class="empty">
          <p class="empty-message" role="status">Loading {{ countLabel(ids().length, 'lineup') }}…</p>
        </div>
      } @else if (loadError()) {
        <div class="empty">
          <p class="empty-message" role="alert">{{ loadError() }}</p>
          <a mat-button class="btn" routerLink="/recommendations/lineups">Back to recommendations</a>
        </div>
      } @else if (ids().length === 0) {
        <div class="empty">
          <p class="empty-message">No lineup IDs were specified in the URL.</p>
          <a mat-button class="btn" routerLink="/">Browse lineups</a>
        </div>
      } @else if (rows().length === 0) {
        <div class="empty">
          <p class="empty-message">None of the requested lineups could be found.</p>
          <a mat-button class="btn" routerLink="/recommendations/lineups">Back to recommendations</a>
        </div>
      } @else {
        @for (row of rows(); track row.submission.id) {
          <app-lineup-card
            [row]="row"
            scope="all"
            [voted]="store.votes().has(row.submission.id)"
            [voteCount]="store.voteCount(row.submission)"
            (vote)="store.toggleVote($event)"
            (share)="store.shareLineup($event)"
          />
        }
      }
    </main>
  `,
  styles: `
    .header-actions {
      display: flex;
      flex-wrap: wrap;
      gap: var(--app-space-2);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LineupsByIdsPageComponent {
  readonly store = inject(LineupsStore);
  readonly auth = inject(AuthService);
  readonly countLabel = countLabel;
  private readonly title = inject(Title);
  private readonly meta = inject(Meta);
  private readonly route = inject(ActivatedRoute);

  readonly ids = toSignal(
    this.route.queryParamMap.pipe(map((params) => parseIdsParam(params.get('ids')))),
    { initialValue: [] as readonly number[] },
  );
  readonly loading = signal(false);
  readonly loadError = signal<string | null>(null);
  private readonly fetchedRows = signal<readonly EvaluatedSubmission[]>([]);

  readonly rows = computed((): readonly EvaluatedSubmission[] => {
    const requestedIds = this.ids();
    if (requestedIds.length === 0) return [];
    const fetchedById = new Map(this.fetchedRows().map((r) => [r.submission.id, r]));
    return requestedIds
      .map((id) => this.store.evaluatedSubmission(id) ?? fetchedById.get(id))
      .filter((r): r is EvaluatedSubmission => r !== undefined);
  });

  constructor() {
    effect((onCleanup) => {
      const requestedIds = this.ids();
      this.fetchedRows.set([]);
      this.loadError.set(null);
      if (requestedIds.length === 0 || !this.auth.configured) {
        this.loading.set(false);
        return;
      }
      const missingIds = requestedIds.filter((id) => !this.store.evaluatedSubmission(id));
      if (missingIds.length === 0) {
        this.loading.set(false);
        return;
      }
      let cancelled = false;
      onCleanup(() => {
        cancelled = true;
      });
      this.loading.set(true);
      void this.store.loadSubmissionsByIds(missingIds).then(
        (result) => {
          if (cancelled) return;
          this.fetchedRows.set(result);
          this.loading.set(false);
        },
        (err: unknown) => {
          if (cancelled) return;
          this.loadError.set(err instanceof Error ? err.message : 'Could not load lineups.');
          this.loading.set(false);
        },
      );
    });

    effect(() => {
      const count = this.rows().length || this.ids().length;
      if (count > 0) {
        this.title.setTitle(`Source lineups (${count}) · AFK Arena Team Lineups`);
        this.meta.updateTag({
          name: 'description',
          content: `Viewing ${countLabel(count, 'source lineup')} from AFK Arena Team Lineups.`,
        });
      }
    });
  }
}
