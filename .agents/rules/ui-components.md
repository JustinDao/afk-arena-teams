# UI Components & Design System — Common Elements Rule

When building or updating UI in `src/app/`, **ALWAYS** reuse the project's shared components, directives, and CSS design tokens instead of rolling raw HTML elements or ad-hoc styles:

1. **Selects / Dropdowns — ALWAYS use `<app-select>`**
   - Import `AppSelectComponent` and `AppSelectOption` from `src/app/shared/components/app-select/app-select.component.ts`.
   - **NEVER** write a raw `<select>` element in feature templates. `<app-select>` standardizes height (`--app-control-height`), border radius (`--app-radius-sm`), theme colors, custom chevron SVG, focus ring, and `ControlValueAccessor` / `[value]` + `(valueChange)` bindings.
   - Use class `full-width` on `<app-select class="full-width">` when it should fill its container.

2. **Tooltips — ALWAYS use `[appTooltip]`**
   - Import `AppTooltipDirective` from `src/app/shared/directives/app-tooltip.directive.ts` for rich/multiline hover & focus tooltips instead of browser-native `title` attributes.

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
