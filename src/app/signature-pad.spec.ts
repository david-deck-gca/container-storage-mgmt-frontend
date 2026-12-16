import { TestBed } from '@angular/core/testing';
import { SignaturePad } from './signature-pad';

function pointer(type: string, x: number, y: number, id = 1): PointerEvent {
  const event = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
  Object.assign(event, { pointerId: id, pointerType: 'touch', clientX: x, clientY: y, button: 0 });
  return event;
}

describe('SignaturePad', () => {
  function setup() {
    const fixture = TestBed.createComponent(SignaturePad);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const canvas = root.querySelector('canvas')!;
    canvas.setPointerCapture = () => undefined;
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 80, right: 200, bottom: 80, x: 0, y: 0, toJSON: () => ({}) });
    const buttons = () => Array.from(root.querySelectorAll<HTMLButtonElement>('.pad-actions button'));
    return { fixture, root, canvas, buttons };
  }

  it('keeps Save and Clear disabled until something is drawn', () => {
    const { buttons } = setup();

    expect(buttons().map((button) => [button.textContent?.trim(), button.disabled])).toEqual([['Clear', true], ['Cancel', false], ['Save signature', true]]);
  });

  it('records a stroke from pointer events and clears it', () => {
    const { fixture, canvas, buttons, root } = setup();

    canvas.dispatchEvent(pointer('pointerdown', 10, 10));
    canvas.dispatchEvent(pointer('pointermove', 50, 30));
    canvas.dispatchEvent(pointer('pointerup', 50, 30));
    fixture.detectChanges();

    expect(buttons()[2].disabled).toBe(false);
    expect(root.querySelector('.hint')).toBeNull();

    buttons()[0].click();
    fixture.detectChanges();
    expect(buttons()[2].disabled).toBe(true);
    expect(root.querySelector('.hint')).not.toBeNull();
  });

  it('ignores moves from a pointer that is not drawing', () => {
    const { fixture, canvas, buttons } = setup();

    canvas.dispatchEvent(pointer('pointermove', 10, 10, 7));
    fixture.detectChanges();

    expect(buttons()[2].disabled).toBe(true);
  });

  it('emits cancelled without saving', () => {
    const { fixture, buttons } = setup();
    const cancelled = vi.fn();
    fixture.componentInstance.cancelled.subscribe(cancelled);

    buttons()[1].click();

    expect(cancelled).toHaveBeenCalledTimes(1);
  });
});
