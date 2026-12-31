import { CdkTrapFocus } from '@angular/cdk/a11y'
import { ChangeDetectionStrategy, Component, DestroyRef, HostListener, ViewEncapsulation, effect, inject, signal } from '@angular/core'
import { takeUntilDestroyed } from '@angular/core/rxjs-interop'
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms'
import { MatButtonModule } from '@angular/material/button'
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { User } from '@supabase/supabase-js';
import { filter } from 'rxjs';
import { MODE_PATHS } from './app.routes';
import { AuthService } from './core/auth/auth.service'
import { HeroIconService } from './core/hero-icons/hero-icon.service'
import { LineupsStore } from './features/lineups/lineups.store'
import { LineupViewPreferencesService } from './features/lineups/lineup-view-preferences.service';
import { UPCOMING_MODES } from './features/lineups/models'

type ThemeMode = 'system' | 'light' | 'dark';

// Styles are global (not emulated) so the routed page components share the same design tokens and classes.
@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CdkTrapFocus, MatButtonModule, ReactiveFormsModule, RouterLink, RouterLinkActive, RouterOutlet],
  templateUrl: './app.component.html',
  styleUrl: './app.component.scss',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AppComponent {
  readonly store = inject(LineupsStore);
  readonly lineupView = inject(LineupViewPreferencesService);
  readonly auth = inject(AuthService);
  private readonly heroIcons = inject(HeroIconService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly router = inject(Router);
  readonly upcomingModes = UPCOMING_MODES;
  readonly theme = signal<ThemeMode>('system');
  readonly onRoster = signal(false);
  readonly mobilePrefsOpen = signal(false);
  readonly accountOpen = signal(false);
  readonly accountMode = signal<'sign-in' | 'sign-up' | 'reset'>('sign-in');
  readonly accountBusy = signal(false);
  readonly accountMessage = signal<string | null>(null);
  readonly showPassword = signal(false);

  readonly accountForm = new FormGroup({
    email: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.email] }),
    password: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.minLength(8)] }),
  });

  constructor() {
    void this.heroIcons.initialize();
    this.router.events
      .pipe(filter((event): event is NavigationEnd => event instanceof NavigationEnd), takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        const path = this.routePath();
        this.onRoster.set(this.isStandalonePage(path));
        this.mobilePrefsOpen.set(false);
        if (path === 'submit') void this.store.loadCollections();
        if (path.startsWith('recommendations') || path.startsWith('lineup-recommender') || path.startsWith('recommender-v2')) {
          void this.store.loadRosterDetails();
          void this.store.loadCollections();
        }
      });
    this.onRoster.set(this.isStandalonePage(this.routePath()));
    this.auth.onUserChange((user) => {
      void this.initializePageData(user);
      this.accountMessage.set(null);
      if (user) this.accountOpen.set(false);
    });
    void this.auth.initialize().then(() => this.initializePageData(this.auth.user()));
    this.readTheme();
    if (this.auth.accountDialogRequest) {
      effect(() => {
        if (this.auth.accountDialogRequest() > 0) this.openAccount();
      });
    }
  }

  openAccount(): void {
    this.mobilePrefsOpen.set(false);
    this.accountOpen.set(true);
    this.accountMode.set('sign-in');
    this.accountMessage.set(null);
    this.showPassword.set(false);
    this.auth.clearError();
  }

  closeAccount(): void {
    this.accountOpen.set(false);
    this.accountMessage.set(null);
    this.showPassword.set(false);
    this.auth.clearError();
  }

  selectAccountMode(mode: 'sign-in' | 'sign-up' | 'reset'): void {
    if (this.accountMode() !== mode) {
      this.accountForm.controls.password.reset('');
    }
    this.accountMode.set(mode);
    this.accountMessage.set(null);
    this.showPassword.set(false);
    this.auth.clearError();
  }

  togglePasswordVisibility(): void {
    this.showPassword.update((visible) => !visible);
  }

  async submitAccount(): Promise<void> {
    this.accountBusy.set(true);
    this.accountMessage.set(null);
    this.auth.clearError();
    const { email, password } = this.accountForm.getRawValue();
    try {
      if (this.accountMode() === 'reset') {
        if (await this.auth.resetPassword(email.trim())) {
          this.accountMessage.set('Check your email for a password reset link.');
        }
      } else if (this.accountMode() === 'sign-up') {
        await this.auth.signUp(email.trim(), password);
        if (!this.auth.error()) {
          this.accountMessage.set(this.auth.user()
            ? 'Account created and signed in.'
            : 'Check your email to confirm your account, then sign in.');
        }
      } else {
        await this.auth.signIn(email.trim(), password);
      }
    } finally {
      this.accountBusy.set(false);
    }
  }

  async signInWithGoogle(): Promise<void> {
    this.accountBusy.set(true);
    try {
      await this.auth.signInWithGoogle();
    } finally {
      this.accountBusy.set(false);
    }
  }

  async linkGoogle(): Promise<void> {
    this.accountBusy.set(true);
    this.auth.clearError();
    try {
      await this.auth.linkGoogle();
    } finally {
      this.accountBusy.set(false);
    }
  }

  async signOut(): Promise<void> {
    if (await this.auth.signOut()) this.closeAccount();
  }

  navigateToMode(slug: string): void {
    const keepRecommended = this.routePath().endsWith('/recommended');
    this.store.setMode(slug);
    const base = this.modePath(slug);
    void this.router.navigateByUrl(keepRecommended ? `${base}/recommended` : base);
  }

  private async initializePageData(user: User | null): Promise<void> {
    await this.store.initializeBackend(user);
    const path = this.routePath();
    if (this.routeNeedsRosterDetails(path)) await this.store.loadRosterDetails();
    if (this.routeNeedsCollections(path)) await this.store.loadCollections();
  }

  private routeNeedsRosterDetails(path: string): boolean {
    return path.startsWith('roster')
      || path.startsWith('recommendations')
      || path.startsWith('lineup-recommender')
      || path.startsWith('recommender-v2')
      || path.endsWith('/recommended');
  }

  private routeNeedsCollections(path: string): boolean {
    return path === 'roster/collections'
      || path === 'submit'
      || path.startsWith('submit/')
      || path.startsWith('recommendations')
      || path.startsWith('lineup-recommender')
      || path.startsWith('recommender-v2')
      || path.endsWith('/recommended');
  }

  private isStandalonePage(path: string): boolean {
    return path.startsWith('roster')
      || path.startsWith('recommendations')
      || path.startsWith('tier-list')
      || path.startsWith('submit')
      || path.startsWith('lineup-recommender')
      || path.startsWith('recommender-v2');
  }

  activeModePath(): string {
    return MODE_PATHS[this.store.mode()] ?? '/nightmare-corridor';
  }

  toggleMobilePrefs(event: MouseEvent): void {
    event.stopPropagation();
    this.mobilePrefsOpen.update((open) => !open);
  }

  closeMobilePrefs(): void {
    this.mobilePrefsOpen.set(false);
  }

  private routePath(): string {
    return this.router.url.split(/[?#]/, 1)[0].replace(/^\/+|\/+$/g, '');
  }

  private modePath(slug: string): string {
    const path = MODE_PATHS[slug];
    if (!path) throw new Error(`No route is configured for game mode "${slug}".`);
    return path;
  }

  hasGoogleLinked(): boolean {
    return !!this.auth.user()?.identities?.some((identity) => identity.provider === 'google');
  }

  toggleTheme(): void {
    const nextTheme: ThemeMode = this.theme() === 'system' ? 'dark' : this.theme() === 'dark' ? 'light' : 'system';
    this.theme.set(nextTheme);
    this.applyTheme(nextTheme);
    try {
      localStorage.setItem('ll.theme', nextTheme);
    } catch (error) {
      console.warn('Could not save the selected theme.', error);
    }
  }

  toggleLineupOrientation(): void {
    this.lineupView.toggleOrientation();
  }

  lineupOrientationLabel(): string {
    return this.lineupView.orientation() === 'front-right' ? 'Front right' : 'Front top';
  }

  onBackdropClick(event: MouseEvent): void {
    if (event.target === event.currentTarget) this.closeAccount();
  }

  @HostListener('document:visibilitychange')
  onVisibilityChange(): void {
    if (document.visibilityState === 'visible') {
      this.refetchOnFocus();
    }
  }

  @HostListener('window:focus')
  onWindowFocus(): void {
    if (document.visibilityState !== 'hidden') {
      this.refetchOnFocus();
    }
  }

  private refetchOnFocus(): void {
    void this.heroIcons.initialize();
    const path = this.routePath();
    void this.store.refreshInBackground({
      includeRosterDetails: this.routeNeedsRosterDetails(path),
      includeCollections: this.routeNeedsCollections(path),
    });
  }

  @HostListener('document:keydown.escape')
  closeOnEscape(): void {
    if (this.accountOpen()) this.closeAccount();
    if (this.mobilePrefsOpen()) this.closeMobilePrefs();
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    if (!this.mobilePrefsOpen()) return;
    const target = event.target as HTMLElement | null;
    if (!target?.closest('.mobile-prefs-wrap')) {
      this.closeMobilePrefs();
    }
  }

  private readTheme(): void {
    try {
      const savedTheme = localStorage.getItem('ll.theme');
      if (savedTheme === 'dark' || savedTheme === 'light' || savedTheme === 'system') {
        this.theme.set(savedTheme);
      }
    } catch (error) {
      console.warn('Could not read the saved theme.', error);
    }
    this.applyTheme(this.theme());
  }

  private applyTheme(theme: ThemeMode): void {
    document.documentElement.classList.toggle('theme-dark', theme === 'dark');
    document.documentElement.classList.toggle('theme-light', theme === 'light');
  }
}
