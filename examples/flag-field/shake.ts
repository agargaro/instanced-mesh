import { Vector3 } from 'three';
import type { PerspectiveCamera } from 'three';
import type { Tornado } from './tornado.js';

/**
 * Distances from the tornado over which the shake fades out, in reaches of its wind: full within {@link NEAR}, none beyond
 * {@link FAR}.
 */
const NEAR = 0.8;
const FAR = 2;
/** Largest offset of the camera (m) and largest tilt (rad). */
const OFFSET = 0.25;
const TILT = 0.015;
/** How fast the shake follows the distance (1/s), so it builds up and dies down. */
const RESPONSE = 3;

/**
 * Shakes the camera near the tornado, more the closer it is: a smooth tremor of sums of sines, not random jumps.
 * The offset is removed before anything else moves the camera ({@link settle}), so the controls never see it, and the tilt is
 * applied after them, which point the camera again every frame.
 */
export class CameraShake {
  private readonly _camera: PerspectiveCamera;
  private readonly _tornado: Tornado;
  private readonly _offset = new Vector3();
  private _strength = 0;
  private _time = 0;

  public constructor(camera: PerspectiveCamera, tornado: Tornado) {
    this._camera = camera;
    this._tornado = tornado;
  }

  /** Removes the offset of the last frame: call before the controls or anything else move the camera. */
  public settle(): void {
    this._camera.position.sub(this._offset);
    this._offset.set(0, 0, 0);
  }

  /** Shakes the camera for this frame, `dt` seconds after the last one: call after the controls. */
  public apply(dt: number): void {
    this._time += dt;
    const camera = this._camera;
    const tornado = this._tornado;
    const reach = tornado.reach;
    const distance = Math.hypot(camera.position.x - tornado.x, camera.position.z - tornado.z);
    const t = Math.min(Math.max((distance - NEAR * reach) / ((FAR - NEAR) * reach), 0), 1);
    const target = 1 - t * t * (3 - 2 * t);
    this._strength += (target - this._strength) * (1 - Math.exp(-RESPONSE * dt));
    const strength = this._strength * this._strength;
    if (strength < 1e-3) return;

    const time = this._time;
    this._offset.set(
      Math.sin(time * 31) + 0.6 * Math.sin(time * 53 + 1.3) + 0.3 * Math.sin(time * 89 + 2.1),
      Math.sin(time * 37 + 0.7) + 0.6 * Math.sin(time * 61 + 2.4),
      Math.sin(time * 29 + 1.9) + 0.6 * Math.sin(time * 47 + 0.4) + 0.3 * Math.sin(time * 97)
    ).multiplyScalar(OFFSET * strength);
    camera.position.add(this._offset);
    camera.rotateZ(TILT * strength * (Math.sin(time * 23 + 0.5) + 0.5 * Math.sin(time * 41)));
    camera.rotateX(TILT * strength * 0.6 * (Math.sin(time * 27 + 1.1) + 0.5 * Math.sin(time * 59)));
  }
}
