import { Vector2 } from 'three';

/** Moves shorter than this, in CSS pixels, between press and release are taps; longer ones drag the view. */
const tapDistance = 6;

/** The pointer over an element in normalized device coordinates, as `Raycaster.setFromCamera` expects, and its taps. */
export class Pointer {
  /** From -1 to 1 on both axes, y up. */
  public readonly position = new Vector2();
  /** Whether the pointer is over the element. */
  public inside = false;
  private readonly _element: HTMLElement;
  private _downX = 0;
  private _downY = 0;

  public constructor(element: HTMLElement) {
    this._element = element;
    element.addEventListener('pointermove', (event) => {
      this.update(event);
    });
    element.addEventListener('pointerleave', () => {
      this.inside = false;
    });
    element.addEventListener('pointerdown', (event) => {
      this._downX = event.clientX;
      this._downY = event.clientY;
      this.update(event);
    });
  }

  /** Calls `callback` with the pointer position after a press and release without drag. */
  public onTap(callback: (position: Vector2) => void): void {
    this._element.addEventListener('pointerup', (event) => {
      if (event.button !== 0 || Math.hypot(event.clientX - this._downX, event.clientY - this._downY) > tapDistance) return;
      this.update(event);
      callback(this.position);
    });
  }

  private update(event: PointerEvent): void {
    const rect = this._element.getBoundingClientRect();
    this.position.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    this.inside = true;
  }
}
