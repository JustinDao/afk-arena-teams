import { Component, signal } from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { TestBed } from '@angular/core/testing';
import { AppSelectComponent, AppSelectOption } from './app-select.component';

@Component({
  standalone: true,
  imports: [AppSelectComponent, ReactiveFormsModule],
  template: `
    <app-select
      [options]="options()"
      [value]="selected()"
      ariaLabel="Boss selector"
      (valueChange)="selected.set($event)"
    />
    <app-select
      class="full-width"
      [options]="options()"
      [formControl]="control"
      ariaLabel="Form selector"
    />
  `,
})
class TestHostComponent {
  readonly options = signal<readonly AppSelectOption[]>([
    { value: 'a', label: 'Alpha' },
    { value: 'b', label: 'Beta' },
    { value: 'c', label: 'Gamma', disabled: true },
  ]);
  readonly selected = signal('b');
  readonly control = new FormControl('a', { nonNullable: true });
}

describe('AppSelectComponent', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [TestHostComponent],
    }).compileComponents();
  });

  it('renders options, keeps selected value synced, and emits valueChange', () => {
    const fixture = TestBed.createComponent(TestHostComponent);
    fixture.detectChanges();

    const selects = fixture.nativeElement.querySelectorAll('select') as NodeListOf<HTMLSelectElement>;
    expect(selects.length).toBe(2);
    expect(selects[0].value).toBe('b');
    expect(selects[0].options.length).toBe(3);
    expect(selects[0].options[2].disabled).toBeTrue();

    selects[0].value = 'a';
    selects[0].dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(fixture.componentInstance.selected()).toBe('a');
  });

  it('supports Reactive Forms ControlValueAccessor and disabled state', () => {
    const fixture = TestBed.createComponent(TestHostComponent);
    fixture.detectChanges();

    const selects = fixture.nativeElement.querySelectorAll('select') as NodeListOf<HTMLSelectElement>;
    expect(selects[1].value).toBe('a');

    selects[1].value = 'b';
    selects[1].dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(fixture.componentInstance.control.value).toBe('b');

    fixture.componentInstance.control.disable();
    fixture.detectChanges();
    expect(selects[1].disabled).toBeTrue();
  });

  it('renders a custom SVG chevron icon alongside each native select', () => {
    const fixture = TestBed.createComponent(TestHostComponent);
    fixture.detectChanges();

    const chevrons = fixture.nativeElement.querySelectorAll('svg.app-select-chevron');
    expect(chevrons.length).toBe(2);
  });
});
