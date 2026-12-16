import { ChangeDetectionStrategy, Component, ElementRef, afterNextRender, computed, output, signal, viewChild } from '@angular/core';

/** Point in the unit square of the drawing area, so strokes survive resizing and rotating the device. */
export type SignaturePoint = { x: number; y: number };
export type SignatureStroke = SignaturePoint[];

export type SignatureResult = {
  /** Opaque JPEG (white background) of the signature. */
  jpeg: Blob;
  thumbnail: Blob;
  width: number;
  height: number;
  strokeCount: number;
  signerName: string;
};

/** Width / height of the drawing area. */
export const SIGNATURE_ASPECT = 1.5;
const EXPORT_WIDTH = 1200;
const THUMBNAIL_WIDTH = 240;
const JPEG_QUALITY = 0.92;
/** Pen width as a fraction of the drawing width. */
const PEN_WIDTH_RATIO = 0.004;

export function drawSignature(context: CanvasRenderingContext2D, strokes: readonly SignatureStroke[], width: number, height: number): void {
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.lineWidth = Math.max(1.5, width * PEN_WIDTH_RATIO);
  context.strokeStyle = '#111';
  context.fillStyle = '#111';
  for (const stroke of strokes) {
    if (!stroke.length) continue;
    const points = stroke.map((point) => ({ x: point.x * width, y: point.y * height }));
    if (points.length === 1) {
      context.beginPath();
      context.arc(points[0].x, points[0].y, context.lineWidth / 2, 0, Math.PI * 2);
      context.fill();
      continue;
    }
    context.beginPath();
    context.moveTo(points[0].x, points[0].y);
    for (let index = 1; index < points.length - 1; index += 1) {
      const middle = { x: (points[index].x + points[index + 1].x) / 2, y: (points[index].y + points[index + 1].y) / 2 };
      context.quadraticCurveTo(points[index].x, points[index].y, middle.x, middle.y);
    }
    const last = points[points.length - 1];
    context.lineTo(last.x, last.y);
    context.stroke();
  }
}

function renderJpeg(strokes: readonly SignatureStroke[], width: number): Promise<Blob> {
  const height = Math.round(width / SIGNATURE_ASPECT);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return Promise.reject(new Error('Canvas 2D context is unavailable.'));
  // JPEG has no transparency: paint a white background first.
  context.fillStyle = '#fff';
  context.fillRect(0, 0, width, height);
  drawSignature(context, strokes, width, height);
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The signature image could not be encoded.'))), 'image/jpeg', JPEG_QUALITY));
}

@Component({
  selector: 'app-signature-pad',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="pad-surface">
      <canvas #canvas aria-label="Signature drawing area. Sign with a finger, a stylus or a mouse." role="img"
        (pointerdown)="start($event)" (pointermove)="move($event)" (pointerup)="end($event)" (pointercancel)="end($event)"></canvas>
      @if (!hasInk()) { <span class="hint" aria-hidden="true">Sign here</span> }
    </div>
    <label class="signer">Signer name (optional)
      <input type="text" autocomplete="off" [value]="signerName()" (input)="signerName.set($any($event.target).value)" />
    </label>
    @if (error(); as message) { <p class="error" role="alert">{{ message }}</p> }
    <div class="pad-actions">
      <button type="button" class="text-button" [disabled]="!hasInk() || saving()" (click)="clear()">Clear</button>
      <button type="button" class="text-button" [disabled]="saving()" (click)="cancelled.emit()">Cancel</button>
      <button type="button" class="capture-mode-button" [disabled]="!hasInk() || saving()" (click)="save()">Save signature</button>
    </div>
  `,
  styles: `
    :host { display: block; margin: 12px 0; padding: 12px; border: 1px solid #c7ced9; border-radius: 8px; background: #f7f9fc; }
    .pad-surface { position: relative; border: 2px dashed #8a94a6; border-radius: 8px; background: #fff; }
    canvas { display: block; width: 100%; aspect-ratio: 1.5; touch-action: none; cursor: crosshair; }
    .hint { position: absolute; inset: 0; display: grid; place-items: center; color: #9aa3b2; font-size: 1.4rem; pointer-events: none; }
    .signer { display: grid; gap: 4px; margin-top: 12px; }
    .signer input { min-height: 44px; padding: 0 10px; font: inherit; }
    .error { color: #b00020; }
    .pad-actions { display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end; margin-top: 12px; }
    .pad-actions button { min-height: 44px; min-width: 96px; }
  `,
})
export class SignaturePad {
  readonly signed = output<SignatureResult>();
  readonly cancelled = output<void>();
  protected readonly canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');
  protected readonly signerName = signal('');
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);
  private readonly strokeCount = signal(0);
  protected readonly hasInk = computed(() => this.strokeCount() > 0);
  private strokes: SignatureStroke[] = [];
  private activePointer: number | null = null;

  constructor() {
    afterNextRender(() => {
      this.resize();
      if (typeof ResizeObserver !== 'undefined') {
        const observer = new ResizeObserver(() => this.resize());
        observer.observe(this.canvas().nativeElement);
        // Disconnected with the element when the panel is closed.
      }
    });
  }

  protected start(event: PointerEvent): void {
    if (this.activePointer !== null || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.preventDefault();
    this.activePointer = event.pointerId;
    try {
      this.canvas().nativeElement.setPointerCapture(event.pointerId);
    } catch {
      // Capture is best-effort: drawing still works while the pointer stays over the canvas.
    }
    this.strokes.push([this.toPoint(event)]);
    this.strokeCount.set(this.strokes.length);
    this.error.set(null);
    this.redraw();
  }

  protected move(event: PointerEvent): void {
    if (event.pointerId !== this.activePointer) return;
    event.preventDefault();
    this.strokes[this.strokes.length - 1].push(this.toPoint(event));
    this.redraw();
  }

  protected end(event: PointerEvent): void {
    if (event.pointerId !== this.activePointer) return;
    this.activePointer = null;
    this.redraw();
  }

  protected clear(): void {
    this.strokes = [];
    this.activePointer = null;
    this.strokeCount.set(0);
    this.redraw();
  }

  protected async save(): Promise<void> {
    if (!this.strokes.length || this.saving()) return;
    this.saving.set(true);
    this.error.set(null);
    try {
      const strokes = this.strokes.map((stroke) => [...stroke]);
      const [jpeg, thumbnail] = await Promise.all([renderJpeg(strokes, EXPORT_WIDTH), renderJpeg(strokes, THUMBNAIL_WIDTH)]);
      this.signed.emit({
        jpeg,
        thumbnail,
        width: EXPORT_WIDTH,
        height: Math.round(EXPORT_WIDTH / SIGNATURE_ASPECT),
        strokeCount: strokes.length,
        signerName: this.signerName().trim(),
      });
    } catch (error: unknown) {
      this.error.set(error instanceof Error ? error.message : 'The signature could not be saved.');
    } finally {
      this.saving.set(false);
    }
  }

  private toPoint(event: PointerEvent): SignaturePoint {
    const rect = this.canvas().nativeElement.getBoundingClientRect();
    const x = rect.width ? (event.clientX - rect.left) / rect.width : 0;
    const y = rect.height ? (event.clientY - rect.top) / rect.height : 0;
    return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
  }

  /** Matches the bitmap to the displayed size and device pixel ratio, then redraws the kept strokes. */
  private resize(): void {
    const canvas = this.canvas().nativeElement;
    const ratio = window.devicePixelRatio || 1;
    const width = Math.round(canvas.clientWidth * ratio);
    const height = Math.round(canvas.clientHeight * ratio);
    if (!width || !height) return;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    this.redraw();
  }

  private redraw(): void {
    const canvas = this.canvas().nativeElement;
    const context = canvas.getContext('2d');
    if (!context) return;
    context.clearRect(0, 0, canvas.width, canvas.height);
    drawSignature(context, this.strokes, canvas.width, canvas.height);
  }
}
