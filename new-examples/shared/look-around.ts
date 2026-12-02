import { MathUtils } from 'three';
import type { PerspectiveCamera } from 'three';

/**
 * Turns a camera that stays in place: drag (mouse or touch) to look around. While `autoRotate` is on the camera pans
 * slowly; the first drag turns it off.
 */
export class LookAroundControls {
  public yaw = 0;
  public pitch = 0;
  public minPitch = -1.2;
  public maxPitch = 0.6;
  public autoRotate = true;
  /** Radians per second while `autoRotate` is on. */
  public autoRotateSpeed = 0.12;
  /** Called when a drag turns `autoRotate` off. */
  public onInteract: (() => void) | null = null;
  private readonly _camera: PerspectiveCamera;
  private _pointer = -1;
  private _x = 0;
  private _y = 0;

  public constructor(camera: PerspectiveCamera, element: HTMLElement) {
    this._camera = camera;
    element.addEventListener('pointerdown', (event) => {
      if (this._pointer !== -1) return;
      this._pointer = event.pointerId;
      this._x = event.clientX;
      this._y = event.clientY;
      element.setPointerCapture(event.pointerId);
      if (this.autoRotate) {
        this.autoRotate = false;
        this.onInteract?.();
      }
    });
    element.addEventListener('pointermove', (event) => {
      if (event.pointerId !== this._pointer) return;
      // Dragging across the full height turns the view by its field of view: the ground follows the pointer.
      const speed = MathUtils.degToRad(this._camera.fov) / element.clientHeight;
      this.yaw += (event.clientX - this._x) * speed;
      this.pitch = MathUtils.clamp(this.pitch + (event.clientY - this._y) * speed, this.minPitch, this.maxPitch);
      this._x = event.clientX;
      this._y = event.clientY;
    });
    const release = (event: PointerEvent): void => {
      if (event.pointerId === this._pointer) this._pointer = -1;
    };
    element.addEventListener('pointerup', release);
    element.addEventListener('pointercancel', release);
  }

  public update(delta: number): void {
    if (this.autoRotate) this.yaw += this.autoRotateSpeed * delta;
    this._camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    this._camera.updateMatrixWorld();
  }
}
