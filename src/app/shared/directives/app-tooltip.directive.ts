import { DOCUMENT } from '@angular/common';
import { Directive, ElementRef, HostListener, inject, input, OnDestroy } from '@angular/core';

@Directive({
  selector: '[appTooltip]',
  standalone: true,
})
export class AppTooltipDirective implements OnDestroy {
  readonly appTooltip = input<string>('');

  private readonly el = inject(ElementRef<HTMLElement>);
  private readonly doc = inject(DOCUMENT);
  private tipEl: HTMLElement | null = null;
  private showTimer: ReturnType<typeof setTimeout> | null = null;
  private lastX = 0;
  private lastY = 0;

  @HostListener('mouseenter', ['$event'])
  onMouseEnter(event: MouseEvent): void {
    const text = this.appTooltip().trim();
    if (!text) return;
    this.lastX = event.clientX;
    this.lastY = event.clientY;
    this.clearTimer();
    this.showTimer = setTimeout(() => this.showAtPointer(this.lastX, this.lastY), 120);
  }

  @HostListener('mousemove', ['$event'])
  onMouseMove(event: MouseEvent): void {
    this.lastX = event.clientX;
    this.lastY = event.clientY;
    if (this.tipEl) {
      this.positionNearPoint(event.clientX, event.clientY);
    }
  }

  @HostListener('mouseleave')
  onMouseLeave(): void {
    this.hide();
  }

  @HostListener('mousedown')
  onMouseDown(): void {
    this.hide();
  }

  @HostListener('focus')
  onFocus(): void {
    const text = this.appTooltip().trim();
    if (!text) return;
    const rect = this.el.nativeElement.getBoundingClientRect();
    this.showAtPointer(rect.left + rect.width / 2, rect.top);
  }

  @HostListener('blur')
  onBlur(): void {
    this.hide();
  }

  ngOnDestroy(): void {
    this.hide();
  }

  private showAtPointer(clientX: number, clientY: number): void {
    const text = this.appTooltip().trim();
    if (!text) return;
    if (!this.tipEl) {
      const tip = this.doc.createElement('div');
      tip.className = 'app-tooltip-popup';
      tip.setAttribute('role', 'tooltip');
      this.doc.body.appendChild(tip);
      this.tipEl = tip;
    }
    this.tipEl.textContent = text;
    this.positionNearPoint(clientX, clientY);
  }

  private positionNearPoint(clientX: number, clientY: number): void {
    const tip = this.tipEl;
    if (!tip) return;
    const margin = 10;
    const offset = 14;
    const rect = tip.getBoundingClientRect();
    const vw = this.doc.defaultView?.innerWidth ?? 1280;
    const vh = this.doc.defaultView?.innerHeight ?? 800;

    let left = clientX + offset;
    if (left + rect.width + margin > vw) {
      left = clientX - rect.width - offset;
    }
    left = Math.max(margin, Math.min(left, vw - rect.width - margin));

    let top = clientY + offset;
    if (top + rect.height + margin > vh) {
      top = clientY - rect.height - offset;
    }
    top = Math.max(margin, Math.min(top, vh - rect.height - margin));

    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
  }

  private clearTimer(): void {
    if (this.showTimer !== null) {
      clearTimeout(this.showTimer);
      this.showTimer = null;
    }
  }

  private hide(): void {
    this.clearTimer();
    if (this.tipEl) {
      this.tipEl.remove();
      this.tipEl = null;
    }
  }
}
