# UI Components & Design System — Common Elements Rule

When building or updating UI in `src/app/`, **ALWAYS** reuse the project's shared components, directives, and CSS design tokens instead of rolling raw HTML elements or ad-hoc styles:

1. **Selects / Dropdowns — ALWAYS use `<app-select>`**
   - Import `AppSelectComponent` and `AppSelectOption` from `src/app/shared/components/app-select/app-select.component.ts`.
   - **NEVER** write a raw `<select>` element in feature templates. `<app-select>` standardizes height (`--app-control-height`), border radius (`--app-radius-sm`), theme colors, custom chevron SVG, focus ring, and `ControlValueAccessor` / `[value]` + `(valueChange)` bindings.
   - Use class `full-width` on `<app-select class="full-width">` when it should fill its container.

2. **Tooltips — ALWAYS use `[appTooltip]` with Multi-Line Tier-List Format**
   - Import `AppTooltipDirective` from `src/app/shared/directives/app-tooltip.directive.ts` for rich/multiline hover & focus tooltips instead of browser-native `title` attributes.
   - Format multi-fact hero/pet/collection tooltips as clean newline-separated lines (`lines.join('\n')`), matching `TierListPageComponent`:
     - Line 1: Entity name (optionally with brief subtitle, e.g. `Name · Faction Class`).
     - Subsequent lines: one `Label: value` fact per line (e.g. `Target: ...`, `Min viable: ...`, `Yours: ...`), using parentheses for qualifiers rather than square brackets.
     - **NEVER** concatenate 3+ facts into a single ` · `-separated paragraph that wraps awkwardly mid-phrase.

3. **Hero & Pet Portraits — ALWAYS use `<app-hero-icon>`**
   - Import `HeroIconComponent` from `src/app/core/hero-icons/hero-icon.component.ts` for hero and pet portraits so ascension borders, SI/furniture/engraving badges, and Awakened/Highborn art render consistently.
   - Pass `displayHeroName(hero)` (not raw `hero.name`) when resolving Awakened hero portrait art.

4. **Buttons & Controls — Use Angular Material + Global Control Heights**
   - Use Angular Material button directives (`mat-flat-button`, `mat-stroked-button`, `mat-button` from `@angular/material/button`) with `.btn` / `.btn.primary` for page actions (submit, export, reset, confirm).
   - Keep text/search inputs aligned with `--app-control-height` (`36px`), `--app-radius-sm` (`8px`), `1px solid var(--app-line)`, and `background: var(--app-panel)`.

5. **Theme & Design Tokens — ALWAYS use `--app-*` CSS Variables**
   - Use the tokens defined in `src/styles.scss` (`--app-bg`, `--app-panel`, `--app-panel-variant`, `--app-board`, `--app-ink`, `--app-muted`, `--app-line`, `--app-primary`, `--app-on-primary`, `--app-error`, `--app-warning`, `--app-control-height`, `--app-space-*`, `--app-radius*`).
   - Avoid hardcoded dark/light hex colors on surfaces, borders, or text so both `.theme-light` and `.theme-dark` stay consistent.

6. **PNG / Image Export — Use `html-to-image`**
   - Lazy-import `toPng` from `html-to-image` (`await import('html-to-image')`) with `{ pixelRatio: 2, backgroundColor: getComputedStyle(document.body).backgroundColor, cacheBust: true }`, disable the export button while `exporting()` is true, and surface errors via `LineupsStore.showToast(...)`.

7. **Formation `.hero` Slot Invariant — Strict 2-Child Grid & Both Orientations**
   - In `front-right` orientation, `.hero` uses a 2-column CSS grid (`portrait | collection`). **NEVER** add a 3rd direct child to `.hero` (doing so pushes the collection onto a second row and breaks alignment).
   - All hero-level tags (`SP`, `merc`, `sub`) MUST live inside `.hero-portrait` using absolute positioning (`.sp-tag`, `.tag`).
   - Whenever modifying formation boards (`LineupCardComponent`, `LineupRecommenderPageComponent`), verify both **Front top** and **Front right** orientations.

8. **Board Density & Single Entry Point — No Portrait Clutter or Duplicate Controls**
   - **NEVER** overlay interactive action badges (e.g. swap counters) on top of hero portraits—they obscure ascension/SI/furniture/engraving frames and collide with adjacent collection icons in `front-right` mode.
   - **NEVER** duplicate the same action in multiple places on a single board (e.g. portrait badges + multi-row pill lists at the bottom). Keep hero-level hints concise and scoped to blocking gaps (`missing` heroes only), and consolidate per-team actions into a single quiet header control (`+N subs`, `Swap`) that opens a slide-over drawer.

9. **Shared Board Primitives & Overlay Styles — Single Source of Truth**
   - Keep visual primitives shared across formation views (`LineupCardComponent`, `LineupRecommenderPageComponent`, and any future formation card) identical — including `.board-note` (inset `--app-panel` box with `2px solid var(--app-line)` left border), slide-over drawers, status pills, and hero tags.
   - Define those shared styles once in `src/styles.scss` instead of duplicating slightly divergent copies in component `.scss` files (which also keeps component stylesheets within Angular's `anyComponentStyle` budget).
