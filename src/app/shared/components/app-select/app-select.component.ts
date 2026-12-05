import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  forwardRef,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';

export interface AppSelectOption {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean;
}

@Component({
  selector: 'app-select',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [
    {
      provide: NG_VALUE_ACCESSOR,
      useExisting: forwardRef(() => AppSelectComponent),
      multi: true,
    },
  ],
  template: `
    <span class="app-select-wrap" [class.disabled]="isDisabled()">
      <select
        #selectEl
        class="app-select-native"
        [attr.aria-label]="ariaLabel() || null"
        [disabled]="isDisabled()"
        (change)="onNativeChange($event)"
        (blur)="onNativeBlur()"
      >
        @for (opt of options(); track opt.value + '::' + opt.label) {
          <option
            [value]="opt.value"
            [disabled]="opt.disabled ?? false"
            [selected]="opt.value === currentValue()"
          >{{ opt.label }}</option>
        }
      </select>
      <svg
        class="app-select-chevron"
        viewBox="0 0 16 16"
        width="16"
        height="16"
        aria-hidden="true"
        focusable="false"
      >
        <path
          d="M4.25 6.25 8 10l3.75-3.75"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
    </span>
  `,
  styles: `
    :host {
      display: inline-block;
      max-width: 100%;
    }

    :host(.full-width) {
      display: block;
      width: 100%;
    }

    .app-select-wrap {
      position: relative;
      display: inline-flex;
      align-items: center;
      width: 100%;
      color: var(--app-ink);
    }

    .app-select-native {
      appearance: none;
      -webkit-appearance: none;
      -moz-appearance: none;
      width: 100%;
      height: var(--app-control-height);
      min-height: var(--app-control-height);
      padding: var(--app-space-2) 34px var(--app-space-2) var(--app-space-3);
      border: 1px solid var(--app-line);
      border-radius: var(--app-radius-sm);
      background-color: var(--app-panel);
      background-image: none;
      color: var(--app-ink);
      font: inherit;
      line-height: 1.2;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      cursor: pointer;
      transition: border-color 120ms ease, background-color 120ms ease;
    }

    .app-select-native::picker-icon {
      display: none;
    }

    .app-select-native:hover:not(:disabled) {
      border-color: color-mix(in srgb, var(--app-primary) 55%, var(--app-line));
    }

    .app-select-native:focus-visible {
      outline: 2px solid var(--app-primary);
      outline-offset: 2px;
    }

    .app-select-native:disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }

    .app-select-chevron {
      position: absolute;
      right: 10px;
      top: 50%;
      transform: translateY(-50%);
      width: 16px;
      height: 16px;
      color: var(--app-muted);
      pointer-events: none;
      transition: color 120ms ease;
    }

    .app-select-wrap:hover:not(.disabled) .app-select-chevron {
      color: var(--app-ink);
    }

    .app-select-wrap.disabled .app-select-chevron {
      opacity: 0.5;
    }
  `,
})
export class AppSelectComponent implements ControlValueAccessor {
  readonly options = input<readonly AppSelectOption[]>([]);
  readonly value = input<string | number | null | undefined>(undefined);
  readonly disabled = input<boolean>(false);
  readonly ariaLabel = input<string | null>(null);

  readonly valueChange = output<string>();

  private readonly selectEl = viewChild<ElementRef<HTMLSelectElement>>('selectEl');
  private readonly cvaValue = signal<string | null>(null);
  private readonly cvaDisabled = signal<boolean>(false);

  private onChangeFn: (value: string) => void = () => {};
  private onTouchedFn: () => void = () => {};

  readonly currentValue = computed(() => {
    const ext = this.value();
    if (ext !== undefined) return ext === null ? '' : String(ext);
    return this.cvaValue() ?? '';
  });

  readonly isDisabled = computed(() => this.disabled() || this.cvaDisabled());

  constructor() {
    // Keep the native <select> DOM value synchronized whenever value or options change.
    effect(() => {
      const val = this.currentValue();
      this.options();
      const el = this.selectEl()?.nativeElement;
      if (el && el.value !== val) {
        el.value = val;
      }
    });
  }

  writeValue(value: string | number | null | undefined): void {
    this.cvaValue.set(value === null || value === undefined ? '' : String(value));
  }

  registerOnChange(fn: (value: string) => void): void {
    this.onChangeFn = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouchedFn = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    this.cvaDisabled.set(isDisabled);
  }

  onNativeChange(event: Event): void {
    const next = (event.target as HTMLSelectElement).value;
    this.cvaValue.set(next);
    this.onChangeFn(next);
    this.valueChange.emit(next);
  }

  onNativeBlur(): void {
    this.onTouchedFn();
  }
}
