import { vi } from 'vitest';

/** Makes the next `new Float32Array(...)` throw `error`, as an allocation the engine refuses, then restores the global. */
export function failNextArrayAllocation(error: Error): void {
  vi.stubGlobal('Float32Array', function () {
    vi.unstubAllGlobals();
    throw error;
  });
}

/** Makes the next `Float32Array.prototype.set` write one value at index 0, then throw `error`: a copy interrupted midway. */
export function failNextArrayCopy(error: Error): void {
  const set = Float32Array.prototype.set;

  vi.spyOn(Float32Array.prototype, 'set').mockImplementationOnce(function (this: Float32Array) {
    set.call(this, [255]);
    throw error;
  });
}
